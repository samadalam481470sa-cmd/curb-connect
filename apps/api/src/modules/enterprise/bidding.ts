import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, lte } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  ApproveEnterpriseBidAward,
  EnterpriseBidAwardApproval,
  EnterpriseBidAwardOptions,
  EnterpriseBidPackageDecision,
  BidComparisonDetails,
  CompareEnterpriseBidResponses,
  EnterpriseBidCollection,
  EnterpriseBidComparison,
  EnterpriseBidPackage,
  EnterpriseBidPackageInput,
  EnterpriseBidPackagePage,
  EnterpriseBidQuote,
  EnterpriseBidQuoteInput,
  EnterpriseBidReview,
  EnterpriseBidReviewInput,
} from '@fieldline/contracts';
import {
  enterpriseBidPackages as packages,
  enterpriseBidQuotes as quotes,
  enterpriseBidQuoteReviews as reviews,
} from '../../db/schema/enterpriseBidding';
import {
  enterpriseBidApprovedAwards as approvedAwards,
  enterpriseBidAwardApprovals as awardApprovals,
} from '../../db/schema/enterpriseBidAward';
import type { Tx } from '../../db/runtime';
import { requireOrg, tenantTx } from '../../http/context';
import { beforeCursor, decodeCursor, msTrunc, pageResult } from '../../http/pagination';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { audit, checkEnabled, checkProject } from './access';
import { compareBidResponses } from './bidComparison';
import { loadBidFxRates } from './bidFxData';
import { automaticDraftOptions, enabledAutoPurchaseDrafts, lockBidPurchasePolicy } from './bidPurchasePolicy';
import { createPurchaseDraftFromAward } from './purchaseAwardDraft';
import { resolvePurchaseDeliveryAddress } from './purchaseDeliveryAddresses';
import { assertReviewedVendorQuoteCurrent } from './rfqReviewSources';
import { freezeVendorRfqOutcomes } from './rfqOutcomes';
import { requireBudgetProject } from './budgetAccess';
import { companyPricing } from './salesEstimateSources';
import {
  approvedAwardDto,
  awardApprovalDto,
  awardQuoteFunding,
  bidAwardBudget,
  bidAwardCodes,
  createApprovedBidAward,
  qualifiedBid,
  scopedApprovedAwards,
  selectAwardAlternates,
  scopedBidApproval,
} from './bidAwardData';

const ProjectParams = z.object({ projectId: z.uuid() });
const PackageParams = ProjectParams.extend({ packageId: z.uuid() });
const QuoteParams = PackageParams.extend({ quoteId: z.uuid() });
const path = '/enterprise/projects/:projectId/bid-packages';
const writes = { permission: 'job:write', rateLimit: { max: 30, timeWindow: '1 minute' } } as const;
const manages = {
  permission: 'org:settings_update',
  rateLimit: { max: 15, timeWindow: '1 minute' },
} as const;
const read = { permission: 'job:read' } as const;

type Quote = typeof quotes.$inferSelect;
function quoteDto(row: Quote, includeDetails = false) {
  const { comparisonDetails, ...quote } = row;
  return {
    ...quote,
    ...(includeDetails && comparisonDetails ? { comparisonDetails } : {}),
    ...(comparisonDetails
      ? { requiresAwardApproval: true as const, sourceCurrency: comparisonDetails.sourceCurrency }
      : {}),
    createdAt: row.createdAt.toISOString(),
  };
}
function reviewDto(row: typeof reviews.$inferSelect) {
  return { ...row, reviewedAt: row.reviewedAt.toISOString() };
}
function packageScope(orgId: string, projectId: string) {
  return and(eq(packages.orgId, orgId), eq(packages.projectId, projectId));
}
function quoteScope(orgId: string, projectId: string, packageId: string) {
  return and(
    eq(quotes.orgId, orgId),
    eq(quotes.projectId, projectId),
    eq(quotes.packageId, packageId),
  );
}
function reviewScope(orgId: string, projectId: string, packageId: string) {
  return and(
    eq(reviews.orgId, orgId),
    eq(reviews.projectId, projectId),
    eq(reviews.packageId, packageId),
  );
}
export async function getPackage(
  tx: Tx,
  orgId: string,
  projectId: string,
  packageId: string,
  lock = false,
) {
  const query = tx
    .select()
    .from(packages)
    .where(and(packageScope(orgId, projectId), eq(packages.id, packageId)));
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw problem('not_found');
  return row;
}
function checkCollecting(row: typeof packages.$inferSelect) {
  if (row.status !== 'collecting')
    throw problem('conflict', 'The bid package has a final decision.');
}

const enterpriseBiddingModule: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    {
      config: read,
      schema: {
        tags: ['enterprise'],
        params: ProjectParams,
        querystring: z.object({ cursor: z.string().max(256).optional() }),
        response: { 200: EnterpriseBidPackagePage },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const { projectId } = request.params;
      const cursor = decodeCursor(request.query.cursor);
      return tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId);
        const limit = 30;
        const rows = await tx
          .select()
          .from(packages)
          .where(
            and(
              packageScope(orgId, projectId),
              beforeCursor(packages.createdAt, packages.id, cursor),
            ),
          )
          .orderBy(desc(msTrunc(packages.createdAt)), desc(packages.id))
          .limit(limit + 1);
        return pageResult(
          rows,
          limit,
          (row) => ({ at: row.createdAt, id: row.id }),
          (row) => row,
        );
      });
    },
  );

  app.post(
    path,
    {
      config: writes,
      schema: {
        tags: ['enterprise'],
        params: ProjectParams,
        body: EnterpriseBidPackageInput,
        response: { 200: EnterpriseBidPackage, 201: EnterpriseBidPackage },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { projectId } = request.params;
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId, true);
        const [prior] = await tx
          .select()
          .from(packages)
          .where(
            and(
              packageScope(orgId, projectId),
              eq(packages.clientRequestId, request.body.clientRequestId),
            ),
          );
        if (prior) return { row: prior, created: false };
        const [row] = await tx
          .insert(packages)
          .values({ ...request.body, orgId, projectId, createdByUserId: userId })
          .returning();
        if (!row) throw new Error('Bid package insertion failed.');
        await audit(tx, orgId, userId, 'bid_package', row.id, 'bid_package.created', null, row);
        return { row, created: true };
      });
      return reply.code(result.created ? 201 : 200).send(result.row);
    },
  );

  app.get(
    path + '/:packageId',
    {
      config: read,
      schema: {
        tags: ['enterprise'],
        params: PackageParams,
        response: { 200: EnterpriseBidCollection },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const { projectId, packageId } = request.params;
      return tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        const row = await getPackage(tx, orgId, projectId, packageId);
        const items = await tx
          .select()
          .from(quotes)
          .where(quoteScope(orgId, projectId, packageId))
          .orderBy(asc(quotes.amountMinor), asc(quotes.leadDays), asc(quotes.id));
        const assessments = await tx
          .selectDistinctOn([reviews.quoteId])
          .from(reviews)
          .where(
            and(
              reviewScope(orgId, projectId, packageId),
              lte(reviews.packageRevision, row.revision),
            ),
          )
          .orderBy(asc(reviews.quoteId), desc(reviews.packageRevision));
        const [award] =
          row.status === 'awarded'
            ? await tx
                .select()
                .from(approvedAwards)
                .where(scopedApprovedAwards({ orgId, projectId, packageId }))
            : [];
        return {
          package: award ? { ...row, award: approvedAwardDto(award) } : row,
          quotes: items.map((quote) => quoteDto(quote)),
          reviews: assessments.map(reviewDto),
        };
      });
    },
  );

  app.post(
    path + '/:packageId/compare',
    {
      config: manages,
      schema: {
        tags: ['enterprise'],
        params: PackageParams,
        body: CompareEnterpriseBidResponses,
        response: { 200: EnterpriseBidComparison },
      },
    },
    async (request, reply) => {
      const { projectId, packageId } = request.params;
      const { bidPackageId, responseRevisionIds, normalizeCurrency } = request.body;
      if (bidPackageId !== packageId) throw problem('not_found');
      const data = await tenantTx(request, async (tx) => {
        const { org } = await requireBudgetProject(request, tx, projectId);
        const pack = await getPackage(tx, org.orgId, projectId, packageId);
        const [items, assessments, pricing] = await Promise.all([
          tx
            .select()
            .from(quotes)
            .where(
              and(
                quoteScope(org.orgId, projectId, packageId),
                inArray(quotes.id, responseRevisionIds),
              ),
            ),
          tx
            .selectDistinctOn([reviews.quoteId])
            .from(reviews)
            .where(
              and(
                reviewScope(org.orgId, projectId, packageId),
                inArray(reviews.quoteId, responseRevisionIds),
                lte(reviews.packageRevision, pack.revision),
              ),
            )
            .orderBy(asc(reviews.quoteId), desc(reviews.packageRevision)),
          companyPricing(tx, org.orgId),
        ]);
        const keyed = new Map(items.map((row) => [row.id, row]));
        if (keyed.size !== responseRevisionIds.length) throw problem('not_found');
        const nonresponsive = new Set(
          assessments
            .filter(({ outcome }) => outcome === 'nonresponsive')
            .map(({ quoteId }) => quoteId),
        );
        const rates = await loadBidFxRates(
          tx,
          org.orgId,
          items.flatMap(({ comparisonDetails }) =>
            comparisonDetails ? [comparisonDetails.sourceCurrency] : [],
          ),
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
            responseRevisionIds.map((id) => keyed.get(id)!),
            normalizeCurrency,
            pricing.effectiveOn,
            nonresponsive,
            rates,
          ),
        };
      });
      return reply.header('cache-control', 'private, no-store').send(data);
    },
  );

  app.post(
    path + '/:packageId/quotes',
    {
      config: writes,
      schema: {
        tags: ['enterprise'],
        params: PackageParams,
        body: EnterpriseBidQuoteInput,
        response: { 200: EnterpriseBidQuote, 201: EnterpriseBidQuote },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const { orgId, userId } = actor;
      if (request.body.comparisonDetails && !actor.permissions.has('org:settings_update')) {
        throw problem(
          'forbidden',
          'Only purchasing managers can record the structured comparison terms.',
        );
      }
      const { projectId, packageId } = request.params;
      const revision = parseIfMatch(request);
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        const pack = await getPackage(tx, orgId, projectId, packageId, true);
        const scope = quoteScope(orgId, projectId, packageId);
        const items = await tx.select().from(quotes).where(scope);
        const prior = items.find((row) => row.clientRequestId === request.body.clientRequestId);
        if (prior) {
          const requested = request.body;
          if (
            (prior.comparisonDetails || requested.comparisonDetails) &&
            (prior.createdByUserId !== userId ||
              prior.vendorName !== requested.vendorName ||
              prior.amountMinor !== requested.amountMinor ||
              prior.leadDays !== requested.leadDays ||
              prior.validThrough !== requested.validThrough ||
              prior.qualifications !== requested.qualifications ||
              JSON.stringify(
                prior.comparisonDetails && BidComparisonDetails.parse(prior.comparisonDetails),
              ) !== JSON.stringify(requested.comparisonDetails ?? null))
          ) {
            throw problem('conflict', 'This request already recorded a different vendor quote.');
          }
          return { row: prior, created: false };
        }
        assertRevision(pack.revision, revision);
        checkCollecting(pack);
        if (items.length >= 100)
          throw problem('conflict', 'This package has reached its 100-quote limit.');
        const [row] = await tx
          .insert(quotes)
          .values({ ...request.body, orgId, projectId, packageId, createdByUserId: userId })
          .returning();
        if (!row) throw new Error('Quote insertion failed.');
        await tx
          .update(packages)
          .set({ revision: pack.revision + 1 })
          .where(and(packageScope(orgId, projectId), eq(packages.id, packageId)));
        await audit(
          tx,
          orgId,
          userId,
          'bid_package',
          packageId,
          'bid_package.quote_recorded',
          null,
          { quoteId: row.id, vendorName: row.vendorName },
        );
        return { row, created: true };
      });
      return reply
        .code(result.created ? 201 : 200)
        .send(quoteDto(result.row, actor.permissions.has('org:settings_update')));
    },
  );

  app.post(
    path + '/:packageId/quotes/:quoteId/reviews',
    {
      config: manages,
      schema: {
        tags: ['enterprise'],
        params: QuoteParams,
        body: EnterpriseBidReviewInput,
        response: { 200: EnterpriseBidReview, 201: EnterpriseBidReview },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { projectId, packageId, quoteId } = request.params;
      const revision = parseIfMatch(request);
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        const pack = await getPackage(tx, orgId, projectId, packageId, true);
        const scope = and(reviewScope(orgId, projectId, packageId), eq(reviews.quoteId, quoteId));
        const [prior] = await tx
          .select()
          .from(reviews)
          .where(and(scope, eq(reviews.clientRequestId, request.body.clientRequestId)));
        if (prior) return { row: prior, created: false };

        assertRevision(pack.revision, revision);
        checkCollecting(pack);
        const [quote] = await tx
          .select({ id: quotes.id, comparisonDetails: quotes.comparisonDetails })
          .from(quotes)
          .where(and(quoteScope(orgId, projectId, packageId), eq(quotes.id, quoteId)));
        if (!quote) throw problem('not_found');
        await assertReviewedVendorQuoteCurrent(tx, { orgId, projectId, packageId }, quoteId);
        const hasMissingScope = quote.comparisonDetails?.baseLines.some(
          ({ quantity, unitPriceMinor }) => quantity === null || unitPriceMinor === null,
        );
        const scopeReview = request.body.checklist.find(({ criterion }) => criterion === 'scope');
        if (
          hasMissingScope &&
          request.body.outcome === 'responsive' &&
          (scopeReview?.result !== 'does_not_meet' || !request.body.exceptionNote)
        ) {
          throw problem(
            'conflict',
            'Record the missing scope quantities or prices in the scope checklist and document an exception before marking the quote responsive.',
          );
        }

        const [row] = await tx
          .insert(reviews)
          .values({
            ...request.body,
            orgId,
            projectId,
            packageId,
            quoteId,
            packageRevision: pack.revision + 1,
            reviewedByUserId: userId,
          })
          .returning();
        if (!row) throw new Error('Bid review insertion failed.');
        await tx
          .update(packages)
          .set({ revision: row.packageRevision })
          .where(and(packageScope(orgId, projectId), eq(packages.id, packageId)));
        await audit(
          tx,
          orgId,
          userId,
          'bid_package',
          packageId,
          'bid_package.quote_reviewed',
          null,
          row,
        );
        return { row, created: true };
      });
      setEtag(reply, result.row.packageRevision);
      return reply.code(result.created ? 201 : 200).send(reviewDto(result.row));
    },
  );

  app.get(
    path + '/:packageId/award-approvals',
    {
      config: manages,
      schema: {
        tags: ['enterprise'],
        params: PackageParams,
        querystring: z.object({ quoteId: z.uuid().optional() }),
        response: { 200: EnterpriseBidAwardOptions },
      },
    },
    async (request, reply) => {
      const { projectId, packageId } = request.params;
      const result = await tenantTx(request, async (tx) => {
        const { org } = await requireBudgetProject(request, tx, projectId);
        const scope = { orgId: org.orgId, projectId, packageId };
        await getPackage(tx, org.orgId, projectId, packageId);
        const [costCodes, rows] = await Promise.all([
          bidAwardCodes(tx, scope),
          tx
            .select()
            .from(awardApprovals)
            .where(scopedBidApproval(scope))
            .orderBy(desc(awardApprovals.approvedAt))
            .limit(100),
        ]);
        const { quoteId } = request.query;
        if (!quoteId) return { costCodes, approvals: rows.map(awardApprovalDto) };
        const [quote] = await tx
          .select({ comparisonDetails: quotes.comparisonDetails })
          .from(quotes)
          .where(and(quoteScope(scope.orgId, projectId, packageId), eq(quotes.id, quoteId)));
        if (!quote) throw problem('not_found');
        return {
          costCodes,
          approvals: rows.map(awardApprovalDto),
          alternates: quote.comparisonDetails?.alternates ?? [],
          ...(quote.comparisonDetails && {
            automaticDrafts: await automaticDraftOptions(tx, org.orgId, projectId),
          }),
        };
      });
      return reply.header('cache-control', 'private, no-store').send(result);
    },
  );

  app.post(
    path + '/:packageId/award-approvals',
    {
      config: manages,
      schema: {
        tags: ['enterprise'],
        params: PackageParams,
        body: ApproveEnterpriseBidAward,
        response: { 200: EnterpriseBidAwardApproval, 201: EnterpriseBidAwardApproval },
      },
    },
    async (request, reply) => {
      const { projectId, packageId } = request.params;
      const expected = parseIfMatch(request);
      const { alternateCodes = [], ...original } = request.body;
      const { responseRevisionId, costCodeId, reason, clientRequestId, autoDraftDeliveryAddressId } = original;
      const hash = createHash('sha256')
        .update(JSON.stringify([expected, {
          ...original,
          ...(alternateCodes.length && { alternateCodes: [...alternateCodes].sort() }),
        }]))
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        const { org } = await requireBudgetProject(request, tx, projectId, true);
        if (!org.permissions.has('enterprise_budget:approve'))
          throw problem('forbidden', 'Award approval requires budget approval authority.');
        const scope = { orgId: org.orgId, projectId, packageId };
        const pack = await getPackage(tx, org.orgId, projectId, packageId, true);
        const [prior] = await tx
          .select()
          .from(awardApprovals)
          .where(
            and(scopedBidApproval(scope), eq(awardApprovals.clientRequestId, clientRequestId)),
          );
        if (prior) {
          if (prior.approvedByUserId !== org.userId || prior.requestHash !== hash)
            throw problem('conflict', 'This request already recorded a different award approval.');
          return { created: false, data: awardApprovalDto(prior) };
        }
        assertRevision(pack.revision, expected);
        checkCollecting(pack);
        const { effectiveOn } = await companyPricing(tx, org.orgId);
        const { quote, review } = await qualifiedBid(tx, scope, responseRevisionId, effectiveOn);
        if (autoDraftDeliveryAddressId) {
          await lockBidPurchasePolicy(tx, org.orgId, true);
          if (!(await enabledAutoPurchaseDrafts(tx, org.orgId)))
            throw problem('conflict', 'Enable automatic purchase drafts before selecting a draft delivery address.');
          if (!quote.comparisonDetails || quote.comparisonDetails.taxMinor === null ||
              quote.comparisonDetails.baseLines.some(({ quantity, unitPriceMinor }) =>
                quantity === null || unitPriceMinor === null))
            throw problem('conflict', 'Record complete winning lines and tax before requesting an automatic draft.');
          await resolvePurchaseDeliveryAddress(tx, scope, { deliveryAddressId: autoDraftDeliveryAddressId });
        }
        const selectedAlternates = selectAwardAlternates(quote, alternateCodes);
        const funding = await awardQuoteFunding(tx, org.orgId, quote, effectiveOn, selectedAlternates);
        const budget = await bidAwardBudget(tx, scope, costCodeId, effectiveOn, funding.amountMinor);
        const [approval] = await tx
          .insert(awardApprovals)
          .values({
            ...scope,
            quoteId: quote.id,
            reviewId: review.id,
            costCodeId,
            checkedPackageRevision: expected,
            amountMinor: funding.amountMinor,
            fxConversion: funding.fxConversion,
            selectedAlternates,
            autoDraftDeliveryAddressId,
            budget,
            reason,
            approvedByUserId: org.userId,
            clientRequestId,
            requestHash: hash,
          })
          .returning();
        if (!approval) throw problem('internal');
        const data = awardApprovalDto(approval);
        await audit(
          tx,
          org.orgId,
          org.userId,
          'bid_package',
          packageId,
          'bid_package.award_approved',
          null,
          data,
        );
        await enqueue(tx, {
          orgId: org.orgId,
          task: 'bid.award_approved',
          aggregateType: 'bid_package',
          aggregateId: packageId,
          payload: { projectId, packageId, recordId: approval.id },
          correlationId: request.id,
          jobKey: 'bid.award_approved:' + approval.id,
        });
        return { created: true, data };
      });
      return reply
        .header('cache-control', 'private, no-store')
        .code(result.created ? 201 : 200)
        .send(result.data);
    },
  );

  app.post(
    path + '/:packageId/decision',
    {
      config: manages,
      schema: {
        tags: ['enterprise'],
        params: PackageParams,
        body: EnterpriseBidPackageDecision,
        response: { 200: EnterpriseBidPackage },
      },
    },
    async (request) => {
      const { orgId, userId } = requireOrg(request);
      const { projectId, packageId } = request.params;
      const { quoteId, note, approvalId } = request.body;
      const revision = parseIfMatch(request);
      return tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId, true);
        const pack = await getPackage(tx, orgId, projectId, packageId, true);
        assertRevision(pack.revision, revision);
        checkCollecting(pack);
        let award;
        let automatic: { quote: Quote; deliveryAddressId: string } | undefined;
        if (!quoteId && approvalId)
          throw problem('validation_failed', 'Choose the approved quote before making an award.');
        if (quoteId) {
          const [quote] = await tx
            .select()
            .from(quotes)
            .where(and(quoteScope(orgId, projectId, packageId), eq(quotes.id, quoteId)));
          if (!quote) throw problem('validation_failed', 'Choose a quote from this bid package.');
          if (quote.validThrough < new Date().toISOString().slice(0, 10))
            throw problem(
              'conflict',
              'This quote has expired. Record a current quote before awarding.',
            );
          const [review] = await tx
            .select({ outcome: reviews.outcome })
            .from(reviews)
            .where(and(reviewScope(orgId, projectId, packageId), eq(reviews.quoteId, quoteId)))
            .orderBy(desc(reviews.packageRevision))
            .limit(1);
          if (review?.outcome === 'nonresponsive')
            throw problem(
              'conflict',
              'Resolve the nonresponsive review before awarding this quote.',
            );
          if (quote.comparisonDetails && !approvalId)
            throw problem(
              'conflict',
              'Record an approved budget and qualification check before awarding this quote.',
            );
          if (approvalId) {
            const { org } = await requireBudgetProject(request, tx, projectId, true);
            if (!org.permissions.has('enterprise_budget:approve')) throw problem('forbidden');
            const { effectiveOn } = await companyPricing(tx, orgId);
            const result = await createApprovedBidAward(
              tx,
              { orgId, projectId, packageId },
              {
                approvalId,
                quoteId,
                userId,
                reason: note,
                packageRevision: revision,
                companyDay: effectiveOn,
              },
            );
            award = result.award;
            if (result.autoDraftDeliveryAddressId) {
              await lockBidPurchasePolicy(tx, orgId, true);
              if (await enabledAutoPurchaseDrafts(tx, orgId))
                automatic = { quote, deliveryAddressId: result.autoDraftDeliveryAddressId };
            }
            await freezeVendorRfqOutcomes(tx, { orgId, projectId, packageId }, quoteId, award.id, request.id);
          }
        }
        const [updated] = await tx
          .update(packages)
          .set({
            awardedQuoteId: quoteId,
            status: quoteId ? 'awarded' : 'closed',
            decisionNote: note,
            revision: pack.revision + 1,
          })
          .where(and(packageScope(orgId, projectId), eq(packages.id, packageId)))
          .returning();
        if (!updated) throw problem('not_found');
        await audit(
          tx,
          orgId,
          userId,
          'bid_package',
          packageId,
          quoteId ? 'bid_package.awarded' : 'bid_package.closed',
          pack,
          award ? { ...updated, award: approvedAwardDto(award) } : updated,
        );
        if (award && automatic) {
          await createPurchaseDraftFromAward(tx, updated, automatic.quote, award, userId, {
            costCode: award.budget.costCode, deliveryAddressId: automatic.deliveryAddressId,
          }, request.id);
        }
        if (award) {
          await enqueue(tx, {
            orgId,
            task: 'bid.award_awarded',
            aggregateType: 'bid_package',
            aggregateId: packageId,
            payload: { projectId, packageId, recordId: award.id },
            correlationId: request.id,
            jobKey: 'bid.award_awarded:' + award.id,
          });
        }
        return award ? { ...updated, award: approvedAwardDto(award) } : updated;
      });
    },
  );
};

export default enterpriseBiddingModule;
