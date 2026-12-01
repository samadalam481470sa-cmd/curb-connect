import { createHash } from 'node:crypto';
import {
  CompareEnterpriseBidResponses,
  EnterpriseBidComparison,
  PrepareVendorResponseReview,
  ProjectRfqResponseList,
  VendorResponseReviewReceipt,
} from '@fieldline/contracts';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  enterpriseBidPackages as packages,
  enterpriseBidQuotes as quotes,
} from '../../db/schema/enterpriseBidding';
import { enterpriseRfqReviewSources as reviewedSources } from '../../db/schema/enterpriseRfqReviewSources';
import { enterpriseReviewedRfqs as drafts } from '../../db/schema/enterpriseReviewedRfq';
import { enterpriseRfqInvitations as invitations } from '../../db/schema/enterpriseRfqInvitations';
import { enterpriseRfqOutcomes as outcomes } from '../../db/schema/enterpriseRfqOutcomes';
import {
  enterpriseRfqResponseAttachments as attachments,
  enterpriseRfqResponses as responses,
} from '../../db/schema/enterpriseRfqResponses';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { safeFileName } from '../../storage';
import { rfqResponseDto } from '../portal/vendorRfqResponses';
import { audit, checkEnabled, checkProject } from './access';
import { compareBidResponses } from './bidComparison';
import { loadBidFxRates } from './bidFxData';
import { getPackage } from './bidding';
import { companyPricing } from './salesEstimateSources';
import type { DeliveryScope } from './rfqDeliveryData';
import { currentReviewedVendorResponse, reviewSourceScope } from './rfqReviewSources';

const root = '/enterprise/projects/:projectId/reviewed-rfqs/:packageId/responses';
const params = z.object({ projectId: z.uuid(), packageId: z.uuid() });
const config = { permission: 'org:settings_update' } as const;
const tags = ['enterprise'];
const cache = 'private, no-store';

function scopeWhere(
  table: typeof responses | typeof attachments | typeof invitations | typeof drafts | typeof outcomes,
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
          .select({
            row: responses,
            vendorName: invitations.vendorName,
            preparedQuoteId: reviewedSources.quoteId,
            awardOutcome: outcomes,
          })
          .from(responses)
          .leftJoin(
            reviewedSources,
            and(reviewSourceScope(scope), eq(reviewedSources.responseId, responses.id)),
          )
          .leftJoin(
            outcomes,
            and(
              scopeWhere(outcomes, scope),
              eq(outcomes.responseId, responses.id),
              eq(outcomes.invitationId, responses.invitationId),
            ),
          )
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
        return found.map(({ vendorName, preparedQuoteId, awardOutcome, row }) => ({
          ...rfqResponseDto(row, files),
          vendorName,
          invitationId: row.invitationId,
          preparedQuoteId,
          ...(awardOutcome && {
            awardOutcome: {
              decision: awardOutcome.outcome,
              notification: awardOutcome.notification,
              updatedAt: awardOutcome.notificationUpdatedAt?.toISOString() ?? null,
            },
          }),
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

  app.post(
    root + '/:responseId/prepare-review',
    {
      config: { ...config, rateLimit: { max: 15, timeWindow: '1 minute' } },
      schema: {
        tags,
        params: params.extend({ responseId: z.uuid() }),
        body: PrepareVendorResponseReview,
        response: { 200: VendorResponseReviewReceipt, 201: VendorResponseReviewReceipt },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { projectId, packageId, responseId } = request.params;
      const { expectedPackageRevision, clientRequestId } = request.body;
      const scope = { orgId, projectId, packageId };
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId, 'share');
        const pack = await getPackage(tx, orgId, projectId, packageId, true);
        const [prior] = await tx
          .select()
          .from(reviewedSources)
          .where(and(reviewSourceScope(scope), eq(reviewedSources.responseId, responseId)));
        if (prior) return { row: prior, created: false };
        assertRevision(pack.revision, expectedPackageRevision);
        if (pack.status !== 'collecting')
          throw problem('conflict', 'The bid package has a final decision.');
        const [response] = await tx
          .select({ invitationId: responses.invitationId })
          .from(responses)
          .where(and(scopeWhere(responses, scope), eq(responses.id, responseId)));
        if (!response) throw problem('not_found');
        const { latest, vendorName } = await currentReviewedVendorResponse(
          tx,
          scope,
          response.invitationId,
          responseId,
        );
        const currentQuotes = await tx
          .select({ requestId: quotes.clientRequestId })
          .from(quotes)
          .where(
            and(
              eq(quotes.orgId, orgId),
              eq(quotes.projectId, projectId),
              eq(quotes.packageId, packageId),
            ),
          );
        if (currentQuotes.some(({ requestId }) => requestId === clientRequestId))
          throw problem('conflict', 'This request recorded another quote.');
        if (currentQuotes.length >= 100)
          throw problem('conflict', 'This package has reached its 100-quote limit.');
        const qualificationText = latest.inclusions.join(' · ');
        const qualifications =
          qualificationText.length <= 4000
            ? qualificationText
            : qualificationText.slice(0, 3900).trimEnd() + '… See the original vendor response for the complete text.';
        const [native] = await tx
          .insert(quotes)
          .values({
            ...scope,
            vendorName,
            amountMinor: latest.totalMinor,
            leadDays: latest.leadTimeDays,
            validThrough: latest.validUntil,
            qualifications,
            comparisonDetails: {
              sourceCurrency: latest.currency,
              sourceBaseMinor: latest.subtotalMinor,
              baseLines: latest.lines,
              taxMinor: latest.taxMinor,
              alternates: latest.alternates,
              exclusions: latest.exclusions,
            },
            clientRequestId,
            createdByUserId: userId,
            createdAt: latest.receivedAt,
          })
          .returning({ id: quotes.id });
        if (!native) throw problem('internal');
        const [linked] = await tx
          .insert(reviewedSources)
          .values({
            ...scope,
            quoteId: native.id,
            responseId,
            invitationId: latest.invitationId,
            preparedByUserId: userId,
            packageRevision: pack.revision + 1,
          })
          .returning();
        if (!linked) throw problem('internal');
        await tx
          .update(packages)
          .set({ revision: linked.packageRevision })
          .where(
            and(
              eq(packages.orgId, orgId),
              eq(packages.projectId, projectId),
              eq(packages.id, packageId),
            ),
          );
        await audit(
          tx,
          orgId,
          userId,
          'bid_package',
          packageId,
          'bid.vendor_response_review_prepared',
          null,
          {
            responseId,
            quoteId: native.id,
            invitationId: latest.invitationId,
            packageRevision: linked.packageRevision,
          },
        );
        await enqueue(tx, {
          orgId,
          task: 'bid.vendor_response_review_prepared',
          aggregateType: 'bid_rfq_response',
          aggregateId: responseId,
          payload: { projectId, packageId, responseId },
          correlationId: request.id,
          jobKey: 'bid.vendor_response_review_prepared:' + responseId,
        });
        return { row: linked, created: true };
      });
      const { quoteId, packageRevision, preparedAt } = result.row;
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send({ responseId, quoteId, packageRevision, preparedAt: preparedAt.toISOString() });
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
