import { createHash } from 'node:crypto';
import {
  CompareEnterpriseBidResponses,
  EnterpriseBidComparison,
  ProjectRfqResponseList,
} from '@fieldline/contracts';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { enterpriseReviewedRfqs as drafts } from '../../db/schema/enterpriseReviewedRfq';
import { enterpriseRfqInvitations as invitations } from '../../db/schema/enterpriseRfqInvitations';
import {
  enterpriseRfqResponseAttachments as attachments,
  enterpriseRfqResponses as responses,
} from '../../db/schema/enterpriseRfqResponses';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { safeFileName } from '../../storage';
import { rfqResponseDto } from '../portal/vendorRfqResponses';
import { checkEnabled, checkProject } from './access';
import { compareBidResponses } from './bidComparison';
import { loadBidFxRates } from './bidFxData';
import { getPackage } from './bidding';
import { companyPricing } from './salesEstimateSources';
import type { DeliveryScope } from './rfqDeliveryData';

const root = '/enterprise/projects/:projectId/reviewed-rfqs/:packageId/responses';
const params = z.object({ projectId: z.uuid(), packageId: z.uuid() });
const config = { permission: 'org:settings_update' } as const;
const tags = ['enterprise'];
const cache = 'private, no-store';

function scopeWhere(
  table: typeof responses | typeof attachments | typeof invitations | typeof drafts,
  scope: DeliveryScope,
) {
  return and(
    eq(table.orgId, scope.orgId),
    eq(table.projectId, scope.projectId),
    eq(table.packageId, scope.packageId),
  );
}

const rfqBidResponses: FastifyPluginAsyncZod = async (app) => {
  app.get(
    root,
    {
      config,
      schema: { tags, params, response: { 200: ProjectRfqResponseList } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const items = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        const [draft] = await tx
          .select({ id: drafts.packageId })
          .from(drafts)
          .where(scopeWhere(drafts, scope));
        if (!draft) throw problem('not_found');
        const found = await tx
          .select({ row: responses, vendorName: invitations.vendorName })
          .from(responses)
          .innerJoin(
            invitations,
            and(scopeWhere(invitations, scope), eq(invitations.id, responses.invitationId)),
          )
          .where(scopeWhere(responses, scope))
          .orderBy(desc(responses.receivedAt), asc(responses.id))
          .limit(100);
        if (!found.length) return [];
        const files = await tx
          .select({
            id: attachments.id,
            responseId: attachments.responseId,
            filename: attachments.filename,
            bytes: attachments.bytes,
            sha256Hex: attachments.sha256Hex,
          })
          .from(attachments)
          .where(
            and(
              scopeWhere(attachments, scope),
              inArray(
                attachments.responseId,
                found.map(({ row }) => row.id),
              ),
            ),
          )
          .orderBy(asc(attachments.position));
        return found.map(({ vendorName, row }) => ({
          ...rfqResponseDto(row, files),
          vendorName,
          invitationId: row.invitationId,
        }));
      });
      return reply.header('cache-control', cache).send({ items });
    },
  );

  app.post(
    root + '/compare',
    {
      config,
      schema: {
        tags,
        params,
        body: CompareEnterpriseBidResponses,
        response: { 200: EnterpriseBidComparison },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const { bidPackageId, normalizeCurrency, responseRevisionIds } = request.body;
      if (bidPackageId !== scope.packageId) throw problem('not_found');
      const data = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        const pack = await getPackage(tx, orgId, scope.projectId, scope.packageId);
        const [found, pricing] = await Promise.all([
          tx
            .select({ row: responses, vendorName: invitations.vendorName })
            .from(responses)
            .innerJoin(
              invitations,
              and(scopeWhere(invitations, scope), eq(invitations.id, responses.invitationId)),
            )
            .where(and(scopeWhere(responses, scope), inArray(responses.id, responseRevisionIds))),
          companyPricing(tx, orgId),
        ]);
        const byId = new Map(found.map(({ row, vendorName }) => [row.id, { row, vendorName }]));
        if (byId.size !== responseRevisionIds.length) throw problem('not_found');
        const sourceRows = responseRevisionIds.map((id) => {
          const { row, vendorName } = byId.get(id)!;
          return {
            id,
            vendorName,
            createdAt: row.receivedAt,
            amountMinor: row.subtotalMinor,
            leadDays: row.leadTimeDays,
            validThrough: row.validUntil,
            qualifications: row.inclusions.join(' · '),
            comparisonDetails: {
              sourceCurrency: row.currency,
              sourceBaseMinor: row.subtotalMinor,
              baseLines: row.lines,
              taxMinor: row.taxMinor,
              alternates: row.alternates,
              exclusions: row.exclusions,
            },
          };
        });
        const rates = await loadBidFxRates(
          tx,
          orgId,
          found.map(({ row }) => row.currency),
          normalizeCurrency,
          pricing.effectiveOn,
        );
        return {
          bidPackageId,
          packageRevision: pack.revision,
          scope: pack.scope,
          normalizeCurrency,
          readAt: new Date().toISOString(),
          responses: compareBidResponses(
            sourceRows,
            normalizeCurrency,
            pricing.effectiveOn,
            new Set(),
            rates,
          ),
        };
      });
      return reply.header('cache-control', cache).send(data);
    },
  );

  app.get(
    root + '/attachments/:attachmentId',
    {
      config,
      schema: { tags, params: params.extend({ attachmentId: z.uuid() }) },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = {
        orgId,
        projectId: request.params.projectId,
        packageId: request.params.packageId,
      };
      const file = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        const [row] = await tx
          .select()
          .from(attachments)
          .where(
            and(scopeWhere(attachments, scope), eq(attachments.id, request.params.attachmentId)),
          );
        if (!row) throw problem('not_found');
        return row;
      });
      if (createHash('sha256').update(file.pdfBytes).digest('hex') !== file.sha256Hex)
        throw problem('dependency_unavailable', 'The verified attachment is unavailable.');
      return reply
        .header('cache-control', cache)
        .header('x-content-type-options', 'nosniff')
        .header('content-disposition', 'attachment; filename="' + safeFileName(file.filename) + '"')
        .type('application/pdf')
        .send(file.pdfBytes);
    },
  );
};
export default rfqBidResponses;
