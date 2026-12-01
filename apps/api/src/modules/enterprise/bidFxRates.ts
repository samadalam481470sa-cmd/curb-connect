import { createHash } from 'node:crypto';
import {
  BidFxRate,
  BidFxRateList,
  CurrencyCodeSchema,
  RecordBidFxRate,
} from '@fieldline/contracts';
import { dec } from '@fieldline/pricing';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { enterpriseBidFxRates as rates } from '../../db/schema/enterpriseBidFx';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { audit, checkEnabled } from './access';
import { bidFxSource } from './bidFxData';

const root = '/enterprise/bidding/exchange-rates';
const tags = ['enterprise'];
const access = { permission: 'org:settings_update' } as const;
const cache = 'private, no-store';
function rateDto(row: typeof rates.$inferSelect) {
  return BidFxRate.parse({
    ...bidFxSource(row),
    approvalReason: row.approvalReason,
    recordedAt: row.recordedAt.toISOString(),
  });
}

const bidFxRates: FastifyPluginAsyncZod = async (app) => {
  app.get(
    root,
    {
      config: access,
      schema: {
        tags,
        response: { 200: BidFxRateList },
        querystring: z.object({
          sourceCurrency: CurrencyCodeSchema.optional(),
          targetCurrency: CurrencyCodeSchema.optional(),
          effectiveOn: z.iso.date().optional(),
        }),
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const { sourceCurrency, targetCurrency, effectiveOn } = request.query;
      const rows = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        return tx
          .select()
          .from(rates)
          .where(
            and(
              eq(rates.orgId, orgId),
              sourceCurrency ? eq(rates.sourceCurrency, sourceCurrency) : undefined,
              targetCurrency ? eq(rates.targetCurrency, targetCurrency) : undefined,
              effectiveOn ? eq(rates.effectiveOn, effectiveOn) : undefined,
            ),
          )
          .orderBy(desc(rates.effectiveOn), desc(rates.revision), desc(rates.recordedAt))
          .limit(100);
      });
      return reply.header('cache-control', cache).send({ items: rows.map(rateDto) });
    },
  );
  app.post(
    root,
    {
      config: { ...access, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { tags, body: RecordBidFxRate, response: { 200: BidFxRate, 201: BidFxRate } },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { clientRequestId, expectedRevision, ...source } = request.body;
      const rate = dec(source.rate).toFixed();
      const input = { ...source, rate };
      const requestHash = createHash('sha256')
        .update(JSON.stringify({ input, expectedRevision }))
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        const lock = 'enterprise-bid-fx:' + orgId;
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lock}, 0))`);
        const [prior] = await tx
          .select()
          .from(rates)
          .where(and(eq(rates.orgId, orgId), eq(rates.clientRequestId, clientRequestId)));
        if (prior) {
          if (prior.recordedByUserId !== userId || prior.requestHash !== requestHash)
            throw problem('conflict', 'This request recorded a different exchange rate.');
          return { created: false, receipt: rateDto(prior) };
        }
        const [latest] = await tx
          .select()
          .from(rates)
          .where(
            and(
              eq(rates.orgId, orgId),
              eq(rates.sourceCurrency, input.sourceCurrency),
              eq(rates.targetCurrency, input.targetCurrency),
              eq(rates.effectiveOn, input.effectiveOn),
            ),
          )
          .orderBy(desc(rates.revision))
          .limit(1);
        assertRevision(latest?.revision ?? 0, expectedRevision);
        const [saved] = await tx
          .insert(rates)
          .values({
            ...input,
            orgId,
            revision: expectedRevision + 1,
            recordedByUserId: userId,
            clientRequestId,
            requestHash,
          })
          .returning();
        if (!saved) throw problem('internal');
        const receipt = rateDto(saved);
        await audit(
          tx,
          orgId,
          userId,
          'bid_fx_rate',
          saved.id,
          'bid.fx_rate_recorded',
          latest ? rateDto(latest) : null,
          receipt,
        );
        await enqueue(tx, {
          orgId,
          task: 'bid.fx_rate_recorded',
          aggregateType: 'bid_fx_rate',
          aggregateId: saved.id,
          payload: { rateId: saved.id },
          correlationId: request.id,
          jobKey: 'bid.fx_rate_recorded:' + saved.id,
        });
        return { created: true, receipt };
      });
      setEtag(reply, result.receipt.revision);
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(result.receipt);
    },
  );
};
export default bidFxRates;
