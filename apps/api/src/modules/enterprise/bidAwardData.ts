import type {
  BidAwardFxConversion,
  EnterpriseBidAwardApproval,
  EnterpriseBidAwardBudget,
  EnterpriseBidAwardRecord,
  SelectedBidAwardAlternate,
} from '@fieldline/contracts';
import { and, asc, desc, eq, notExists, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
  enterpriseBidApprovedAwards as awards,
  enterpriseBidAwardApprovals as approvals,
} from '../../db/schema/enterpriseBidAward';
import {
  enterpriseBidQuotes as quotes,
  enterpriseBidQuoteReviews as reviews,
} from '../../db/schema/enterpriseBidding';
import { financeBudgetBaselines as budgets } from '../../db/schema/enterpriseFinance';
import {
  enterprisePurchaseCostCodes as codes,
  enterprisePurchaseOrders as orders,
} from '../../db/schema/enterprisePurchasing';
import type { Tx } from '../../db/runtime';
import { problem } from '../../http/problem';
import { convertBidMinor, loadBidFxRates, lockBidExchangeRates } from './bidFxData';
import { assertReviewedVendorQuoteCurrent } from './rfqReviewSources';
import { approvedBudgetAllocation } from './budgetAllocation';
import { projectPurchaseCommitments } from './purchaseCommitmentData';

export type BidAwardScope = { orgId: string; projectId: string; packageId: string };
type Project = Omit<BidAwardScope, 'packageId'>;
type Approval = typeof approvals.$inferSelect;
type Award = typeof awards.$inferSelect;

export function scopedBidApproval(scope: BidAwardScope) {
  return and(
    eq(approvals.orgId, scope.orgId),
    eq(approvals.projectId, scope.projectId),
    eq(approvals.packageId, scope.packageId),
  );
}
export function scopedApprovedAwards(scope: BidAwardScope) {
  return and(
    eq(awards.orgId, scope.orgId),
    eq(awards.projectId, scope.projectId),
    eq(awards.packageId, scope.packageId),
  );
}
function quoteScope(scope: BidAwardScope) {
  return and(
    eq(quotes.orgId, scope.orgId),
    eq(quotes.projectId, scope.projectId),
    eq(quotes.packageId, scope.packageId),
  );
}

export function awardApprovalDto(row: Approval): z.infer<typeof EnterpriseBidAwardApproval> {
  return {
    id: row.id,
    responseRevisionId: row.quoteId,
    costCodeId: row.costCodeId,
    reviewId: row.reviewId,
    checkedPackageRevision: row.checkedPackageRevision,
    amountMinor: String(row.amountMinor),
    ...(row.autoDraftDeliveryAddressId && { autoDraftDeliveryAddressId: row.autoDraftDeliveryAddressId }),
    ...(row.fxConversion && { fxConversion: row.fxConversion }),
    ...(row.selectedAlternates.length && { selectedAlternates: row.selectedAlternates }),
    budget: row.budget,
    reason: row.reason,
    approvedAt: row.approvedAt.toISOString(),
  };
}
export function approvedAwardDto(row: Award): z.infer<typeof EnterpriseBidAwardRecord> {
  return {
    id: row.id,
    approvalId: row.approvalId,
    quoteId: row.quoteId,
    packageRevision: row.packageRevision,
    reason: row.reason,
    awardedAt: row.awardedAt.toISOString(),
    ...(row.fxConversion && { fxConversion: row.fxConversion }),
    ...(row.selectedAlternates.length && { selectedAlternates: row.selectedAlternates }),
    outcomes: row.outcomes,
  };
}
export async function bidAwardCodes(tx: Tx, scope: Project) {
  return tx
    .select({ id: codes.id, code: codes.code, label: codes.label })
    .from(codes)
    .where(and(eq(codes.orgId, scope.orgId), eq(codes.projectId, scope.projectId)))
    .orderBy(asc(codes.code));
}

export async function qualifiedBid(
  tx: Tx,
  scope: BidAwardScope,
  quoteId: string,
  companyDay: string,
) {
  const [quote] = await tx
    .select()
    .from(quotes)
    .where(and(quoteScope(scope), eq(quotes.id, quoteId)));
  if (!quote) throw problem('not_found');
  await assertReviewedVendorQuoteCurrent(tx, scope, quoteId);
  if (quote.validThrough < companyDay) throw problem('conflict', 'The selected quote expired.');
  const [review] = await tx
    .select()
    .from(reviews)
    .where(
      and(
        eq(reviews.orgId, scope.orgId),
        eq(reviews.projectId, scope.projectId),
        eq(reviews.packageId, scope.packageId),
        eq(reviews.quoteId, quoteId),
      ),
    )
    .orderBy(desc(reviews.packageRevision))
    .limit(1);
  if (
    review?.outcome !== 'responsive' ||
    !review.checklist.some(
      ({ criterion, result }) => criterion === 'qualifications' && result === 'meets',
    )
  ) {
    throw problem('conflict', 'Record a current responsive review with vendor qualifications met.');
  }
  return { quote, review };
}

export function selectAwardAlternates(
  quote: typeof quotes.$inferSelect,
  codes: string[],
): SelectedBidAwardAlternate[] {
  const quoted = new Map(quote.comparisonDetails?.alternates.map((item) => [item.scopeCode, item]));
  return [...codes].sort().map((code) => {
    const line = quoted.get(code);
    if (!line || line.amountMinor === null || (line.inclusion && line.inclusion !== 'optional'))
      throw problem('validation_failed', 'Choose a separately priced optional alternate for ' + code + '.');
    return { ...line, amountMinor: line.amountMinor };
  });
}

export async function awardQuoteFunding(
  tx: Tx,
  orgId: string,
  quote: typeof quotes.$inferSelect,
  companyDay: string,
  alternates: SelectedBidAwardAlternate[],
): Promise<{ amountMinor: number; fxConversion: z.infer<typeof BidAwardFxConversion> | null }> {
  const sourceAmount = alternates.reduce((sum, line) => sum + line.amountMinor, quote.amountMinor);
  if (sourceAmount < 1 || sourceAmount > 1_000_000_000_000)
    throw problem('conflict', 'The selected award amount falls outside the supported commitment range.');
  const currency = quote.comparisonDetails?.sourceCurrency ?? 'USD';
  if (currency === 'USD') return { amountMinor: sourceAmount, fxConversion: null };
  await lockBidExchangeRates(tx, orgId);
  const rates = await loadBidFxRates(tx, orgId, [currency], 'USD', companyDay);
  const rate = rates.get(currency);
  if (!rate) throw problem('conflict', 'Record a current approved exchange rate to USD for this quote.');
  const amountMinor = convertBidMinor(sourceAmount, rate);
  if (amountMinor === null || amountMinor < 1 || amountMinor > 1_000_000_000_000)
    throw problem('conflict', 'The converted quote total falls outside the supported USD commitment range.');
  return {
    amountMinor,
    fxConversion: {
      rate,
      sourceAmountMinor: String(sourceAmount),
      budgetAmountMinor: String(amountMinor),
    },
  };
}

export async function bidAwardBudget(
  tx: Tx,
  scope: Project,
  costCodeId: string,
  companyDay: string,
  amountMinor: number,
): Promise<z.infer<typeof EnterpriseBidAwardBudget>> {
  const [budget] = await tx
    .select()
    .from(budgets)
    .where(and(eq(budgets.orgId, scope.orgId), eq(budgets.projectId, scope.projectId)));
  const costCode = (await bidAwardCodes(tx, scope)).find(({ id }) => id === costCodeId);
  if (!costCode) throw problem('not_found');
  if (!budget || budget.currency !== 'USD' || budget.effectiveOn > companyDay) {
    throw problem('conflict', 'Approve a current USD project budget before awarding this quote.');
  }
  const allocation = await approvedBudgetAllocation(tx, { ...scope, budgetId: budget.id });
  const onCode = allocation?.byCostCode.get(costCodeId);
  if (!allocation || onCode === undefined)
    throw problem('conflict', 'Approve a budget allocation for this cost code.');
  const commitment = await projectPurchaseCommitments(tx, scope);
  const committed = BigInt(
    commitment.rows.find(({ costCodeId: id }) => id === costCodeId)?.amountMinor ?? '0',
  );
  const issued = tx
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.orgId, awards.orgId),
        eq(orders.projectId, awards.projectId),
        eq(orders.bidPackageId, awards.packageId),
        eq(orders.quoteId, awards.quoteId),
        eq(orders.status, 'issued'),
        eq(orders.costCode, costCode.code),
      ),
    );
  const [balance] = await tx
    .select({
      reserved: sql<string>`coalesce(sum(${approvals.amountMinor}), 0)::text`,
    })
    .from(awards)
    .innerJoin(
      approvals,
      and(
        eq(approvals.orgId, awards.orgId),
        eq(approvals.projectId, awards.projectId),
        eq(approvals.packageId, awards.packageId),
        eq(approvals.quoteId, awards.quoteId),
        eq(approvals.id, awards.approvalId),
      ),
    )
    .where(
      and(
        eq(awards.orgId, scope.orgId),
        eq(awards.projectId, scope.projectId),
        eq(approvals.costCodeId, costCodeId),
        notExists(issued),
      ),
    );
  const reserved = BigInt(balance?.reserved ?? '0');
  const available = onCode - committed - reserved;
  if (available < BigInt(amountMinor))
    throw problem('conflict', 'The selected cost code has insufficient available budget.');
  return {
    budgetId: budget.id,
    budgetVersion: allocation.version,
    costCodeId,
    costCode: costCode.code,
    allocationMinor: String(onCode),
    openAwardsMinor: String(reserved),
    committedMinor: String(committed),
    availableMinor: String(available),
  };
}

export async function createApprovedBidAward(
  tx: Tx,
  scope: BidAwardScope,
  record: {
    approvalId: string;
    quoteId: string;
    userId: string;
    reason: string;
    packageRevision: number;
    companyDay: string;
  },
) {
  const [approval] = await tx
    .select()
    .from(approvals)
    .where(
      and(
        scopedBidApproval(scope),
        eq(approvals.id, record.approvalId),
        eq(approvals.quoteId, record.quoteId),
      ),
    );
  if (!approval) throw problem('not_found');
  if (approval.checkedPackageRevision !== record.packageRevision) {
    throw problem('precondition_failed', 'The bid package changed since award approval.');
  }
  const { quote, review } = await qualifiedBid(tx, scope, record.quoteId, record.companyDay);
  if (review.id !== approval.reviewId)
    throw problem('precondition_failed', 'Review the exact current bid before awarding.');
  const funding = await awardQuoteFunding(tx, scope.orgId, quote, record.companyDay, approval.selectedAlternates);
  if (funding.amountMinor !== approval.amountMinor ||
      funding.fxConversion?.rate.id !== approval.fxConversion?.rate.id)
    throw problem('precondition_failed', 'The converted quote changed. Record a new award approval.');
  const budget = await bidAwardBudget(
    tx,
    scope,
    approval.costCodeId,
    record.companyDay,
    funding.amountMinor,
  );
  if (
    budget.budgetVersion !== approval.budget.budgetVersion ||
    budget.budgetId !== approval.budget.budgetId
  ) {
    throw problem('precondition_failed', 'The project budget changed since award approval.');
  }
  const responses = await tx
    .select({ id: quotes.id })
    .from(quotes)
    .where(quoteScope(scope))
    .orderBy(asc(quotes.id));
  const [award] = await tx
    .insert(awards)
    .values({
      ...scope,
      quoteId: record.quoteId,
      approvalId: record.approvalId,
      packageRevision: record.packageRevision + 1,
      reason: record.reason,
      fxConversion: funding.fxConversion,
      selectedAlternates: approval.selectedAlternates,
      budget,
      awardedByUserId: record.userId,
      outcomes: responses.map(({ id }) => ({
        responseRevisionId: id,
        outcome: id === record.quoteId ? 'selected' : 'declined',
      })),
    })
    .returning();
  if (!award) throw problem('internal');
  return { award, autoDraftDeliveryAddressId: approval.autoDraftDeliveryAddressId };
}
