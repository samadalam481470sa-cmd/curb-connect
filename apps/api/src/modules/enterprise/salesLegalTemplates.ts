import { createHash } from 'node:crypto';
import {
  ApproveSalesLegalTemplate,
  SalesLegalTemplate,
  SalesLegalTemplates,
} from '@fieldline/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Tx } from '../../db/runtime';
import { salesLegalTemplateRevisions as templates } from '../../db/schema/enterpriseSalesContracts';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { auditRequest } from '../../services/audit';
import { checkEnabled } from './access';

const path = '/enterprise/sales/legal-templates';
const config = { permission: 'enterprise_sales:manage' } as const;
const tags = ['enterprise'];
const cache = 'private, no-store';

export function legalTemplateDto(row: typeof templates.$inferSelect) {
  const { id, name, jurisdiction, terms, revision, approvalReason, createdAt } = row;
  return {
    id,
    name,
    jurisdiction,
    terms,
    revision,
    approvalReason,
    approvedAt: createdAt.toISOString(),
  };
}

export function salesLegalTemplates(tx: Tx, orgId: string) {
  return tx
    .selectDistinctOn([sql`lower(${templates.name})`])
    .from(templates)
    .where(eq(templates.orgId, orgId))
    .orderBy(sql`lower(${templates.name})`, desc(templates.revision))
    .limit(100);
}

export const salesLegalTemplateRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    {
      config,
      schema: { tags, response: { 200: SalesLegalTemplates } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        return { items: (await salesLegalTemplates(tx, orgId)).map(legalTemplateDto) };
      });
      return reply.header('cache-control', cache).send(result);
    },
  );

  app.post(
    path + '/approval',
    {
      config,
      schema: {
        tags,
        body: ApproveSalesLegalTemplate,
        response: { 200: SalesLegalTemplate, 201: SalesLegalTemplate },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const expected = parseIfMatch(request);
      const input = request.body;
      const hash = createHash('sha256')
        .update(JSON.stringify([input, expected]))
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        const guard = 'sales-legal-template:' + orgId + ':' + input.name.toLowerCase();
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${guard}, 0))`);
        const [prior] = await tx
          .select()
          .from(templates)
          .where(
            and(eq(templates.orgId, orgId), eq(templates.clientRequestId, input.clientRequestId)),
          );
        if (prior) {
          if (prior.requestHash !== hash || prior.approvedByUserId !== userId) {
            throw problem(
              'conflict',
              'This request already approved another legal template revision.',
            );
          }
          return { created: false, row: prior };
        }
        const [current] = await tx
          .select({ revision: templates.revision })
          .from(templates)
          .where(
            and(eq(templates.orgId, orgId), sql`lower(${templates.name}) = lower(${input.name})`),
          )
          .orderBy(desc(templates.revision))
          .limit(1);
        assertRevision(current?.revision ?? 0, expected);
        const [row] = await tx
          .insert(templates)
          .values({
            ...input,
            orgId,
            revision: expected + 1,
            approvedByUserId: userId,
            requestHash: hash,
          })
          .returning();
        if (!row) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'sales.legal_template_approved',
          resourceType: 'enterprise_sales_legal_template',
          resourceId: row.id,
          reason: row.approvalReason,
          after: { name: row.name, revision: row.revision, jurisdiction: row.jurisdiction },
        });
        return { created: true, row };
      });
      setEtag(reply, result.row.revision);
      return reply
        .code(result.created ? 201 : 200)
        .header('cache-control', cache)
        .send(legalTemplateDto(result.row));
    },
  );
};
