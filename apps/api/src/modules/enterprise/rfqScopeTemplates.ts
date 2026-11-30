import { createHash, randomUUID } from 'node:crypto';
import { PublishRfqScopeTemplate, PublishedRfqScopeTemplate } from '@fieldline/contracts';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseBidScopeTemplates as templates } from '../../db/schema/enterpriseReviewedRfq';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { audit, checkEnabled } from './access';

const path = '/enterprise/bidding/scope-templates';
const cache = 'private, no-store';
const tags = ['enterprise'];

export function rfqTemplateDto(row: typeof templates.$inferSelect) {
  const { id, tradeId, trade, name, scope, revision, approvedAt } = row;
  return PublishedRfqScopeTemplate.parse({
    id,
    tradeId,
    trade,
    name,
    scope,
    revision,
    approvedAt: approvedAt.toISOString(),
  });
}

export function currentRfqTemplateChoice(tx: Tx, orgId: string) {
  const latest = tx
    .selectDistinctOn([templates.tradeId])
    .from(templates)
    .where(eq(templates.orgId, orgId))
    .orderBy(templates.tradeId, desc(templates.revision))
    .as('current_rfq_templates');
  return tx.select().from(latest).orderBy(asc(latest.trade)).limit(200);
}

const rfqScopeTemplates: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    {
      config: { permission: 'org:settings_update' },
      schema: { tags, response: { 200: z.object({ items: z.array(PublishedRfqScopeTemplate) }) } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const items = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        return (await currentRfqTemplateChoice(tx, orgId)).map(rfqTemplateDto);
      });
      return reply.header('cache-control', cache).send({ items });
    },
  );
  app.post(
    path,
    {
      config: { permission: 'org:settings_update', rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags,
        body: PublishRfqScopeTemplate,
        response: { 200: PublishedRfqScopeTemplate, 201: PublishedRfqScopeTemplate },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const input = request.body;
      const expected = parseIfMatch(request);
      const requestHash = createHash('sha256')
        .update(JSON.stringify([expected, input]))
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        const guard = 'enterprise-rfq-templates:' + orgId;
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${guard}, 0))`);
        const [previous] = await tx
          .select()
          .from(templates)
          .where(
            and(eq(templates.orgId, orgId), eq(templates.clientRequestId, input.clientRequestId)),
          );
        if (previous) {
          if (previous.approvedByUserId !== userId || previous.requestHash !== requestHash)
            throw problem('conflict', 'This request already approved a different scope template.');
          return { created: false, row: previous };
        }
        const [current] = input.tradeId
          ? await tx
              .select()
              .from(templates)
              .where(and(eq(templates.orgId, orgId), eq(templates.tradeId, input.tradeId)))
              .orderBy(desc(templates.revision))
              .limit(1)
          : [];
        if (input.tradeId && !current) throw problem('not_found');
        assertRevision(current?.revision ?? 0, expected);
        if (current && input.trade !== current.trade)
          throw problem('validation_failed', 'The approved trade name stays with the trade ID.');
        if (!current) {
          const [named] = await tx
            .select({ id: templates.id })
            .from(templates)
            .where(
              and(
                eq(templates.orgId, orgId),
                eq(templates.revision, 1),
                sql`lower(${templates.trade}) = lower(${input.trade})`,
              ),
            );
          if (named)
            throw problem(
              'conflict',
              'Select the existing approved trade before publishing a revision.',
            );
        }
        const [saved] = await tx
          .insert(templates)
          .values({
            ...input,
            orgId,
            tradeId: current?.tradeId ?? randomUUID(),
            approvedByUserId: userId,
            revision: expected + 1,
            requestHash,
          })
          .returning();
        if (!saved) throw problem('internal');
        await audit(
          tx,
          orgId,
          userId,
          'bid_scope_template',
          saved.id,
          'bid.scope_template_approved',
          null,
          { tradeId: saved.tradeId, revision: saved.revision, reason: saved.reason },
        );
        return { created: true, row: saved };
      });
      setEtag(reply, result.row.revision);
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(rfqTemplateDto(result.row));
    },
  );
};

export default rfqScopeTemplates;
