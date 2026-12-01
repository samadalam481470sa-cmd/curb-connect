import { createHash, randomUUID } from 'node:crypto';
import { ApprovedRfqVendor, ApproveRfqVendor } from '@fieldline/contracts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseBidScopeTemplates as templates } from '../../db/schema/enterpriseReviewedRfq';
import { enterpriseRfqVendorProfiles as profiles } from '../../db/schema/enterpriseRfqInvitations';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { audit, checkEnabled } from './access';

const path = '/enterprise/bidding/vendors';
const privateCache = 'private, no-store';
const config = { permission: 'org:settings_update' } as const;

export function rfqVendorDto({ id, reviewedAt, ...row }: typeof profiles.$inferSelect) {
  return ApprovedRfqVendor.parse({
    ...row,
    profileId: id,
    reviewedAt: reviewedAt.toISOString(),
  });
}

export function latestRfqVendorProfiles(tx: Tx, orgId: string, vendorIds?: string[]) {
  return tx
    .selectDistinctOn([profiles.vendorId])
    .from(profiles)
    .where(and(eq(profiles.orgId, orgId), vendorIds && inArray(profiles.vendorId, vendorIds)))
    .orderBy(profiles.vendorId, desc(profiles.revision));
}

export function lockRfqVendors(tx: Tx, orgId: string) {
  return tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${'enterprise-rfq-vendors:' + orgId}, 0))`,
  );
}

const rfqVendors: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    {
      config,
      schema: {
        tags: ['enterprise'],
        response: { 200: z.object({ items: z.array(ApprovedRfqVendor) }) },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const items = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        const latest = latestRfqVendorProfiles(tx, orgId).as('latest_vendor_profiles');
        return (
          await tx.select().from(latest).orderBy(asc(latest.name), asc(latest.vendorId)).limit(300)
        ).map(rfqVendorDto);
      });
      return reply.header('cache-control', privateCache).send({ items });
    },
  );

  app.post(
    path,
    {
      config: { ...config, rateLimit: { max: 25, timeWindow: '1 minute' } },
      schema: {
        tags: ['enterprise'],
        body: ApproveRfqVendor,
        response: { 200: ApprovedRfqVendor, 201: ApprovedRfqVendor },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const expected = parseIfMatch(request);
      const input = {
        ...request.body,
        tradeIds: [...request.body.tradeIds].sort(),
        regions: [...request.body.regions].sort(),
      };
      const requestHash = createHash('sha256')
        .update(JSON.stringify([expected, input]))
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await lockRfqVendors(tx, orgId);
        const [prior] = await tx
          .select()
          .from(profiles)
          .where(
            and(eq(profiles.orgId, orgId), eq(profiles.clientRequestId, input.clientRequestId)),
          );
        if (prior) {
          if (prior.reviewedByUserId !== userId || prior.requestHash !== requestHash)
            throw problem(
              'conflict',
              'This request already saved a different vendor qualification.',
            );
          return { row: prior, created: false };
        }
        const [current] = input.vendorId
          ? await latestRfqVendorProfiles(tx, orgId, [input.vendorId])
          : [];
        if (input.vendorId && !current) throw problem('not_found');
        assertRevision(current?.revision ?? 0, expected);

        const trades = await tx
          .selectDistinct({ id: templates.tradeId })
          .from(templates)
          .where(and(eq(templates.orgId, orgId), inArray(templates.tradeId, input.tradeIds)));
        if (trades.length !== input.tradeIds.length)
          throw problem('validation_failed', 'Choose approved trades from this company.');
        const [row] = await tx
          .insert(profiles)
          .values({
            ...input,
            orgId,
            vendorId: current?.vendorId ?? randomUUID(),
            revision: expected + 1,
            reviewedByUserId: userId,
            requestHash,
          })
          .returning();
        if (!row) throw problem('internal');
        await audit(tx, orgId, userId, 'bid_vendor', row.vendorId, 'bid.vendor_qualified', null, {
          profileId: row.id,
          revision: row.revision,
          approvalReason: row.approvalReason,
        });
        return { row, created: true };
      });
      setEtag(reply, result.row.revision);
      return reply
        .header('cache-control', privateCache)
        .code(result.created ? 201 : 200)
        .send(rfqVendorDto(result.row));
    },
  );
};

export default rfqVendors;
