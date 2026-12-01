import { z } from 'zod';
import { BidFxRateSource } from './enterpriseBidFx';
import { BidComparisonAlternate } from './enterpriseBidComparison';

const id = z.uuid();
const money = z.string().regex(/^\d+$/);
const signed = z.string().regex(/^-?\d+$/);
const reason = z.string().trim().min(3).max(1000);

const alternateCodes = z.array(BidComparisonAlternate.shape.scopeCode).max(30)
  .refine((codes) => new Set(codes).size === codes.length, 'Choose each alternate once.');
export const SelectedBidAwardAlternate = BidComparisonAlternate.extend({
  amountMinor: BidComparisonAlternate.shape.amountMinor.unwrap(),
});
export type SelectedBidAwardAlternate = z.infer<typeof SelectedBidAwardAlternate>;

export const ApproveEnterpriseBidAward = z.strictObject({
  responseRevisionId: id,
  costCodeId: id,
  alternateCodes: alternateCodes.optional(),
  autoDraftDeliveryAddressId: id.optional(),
  reason,
  clientRequestId: id,
});
export const EnterpriseBidAwardBudget = z.object({
  budgetId: id,
  budgetVersion: z.number().int().positive(),
  costCodeId: id,
  costCode: z.string(),
  allocationMinor: money,
  openAwardsMinor: money,
  committedMinor: money,
  availableMinor: signed,
});
export const BidAwardFxConversion = z.object({
  rate: BidFxRateSource,
  sourceAmountMinor: money,
  budgetAmountMinor: money,
});
export const EnterpriseBidAwardApproval = ApproveEnterpriseBidAward.omit({
  clientRequestId: true,
}).extend({
  id,
  reviewId: id,
  checkedPackageRevision: z.number().int().positive(),
  amountMinor: money,
  fxConversion: BidAwardFxConversion.optional(),
  selectedAlternates: z.array(SelectedBidAwardAlternate).optional(),
  budget: EnterpriseBidAwardBudget,
  approvedAt: z.iso.datetime(),
});
export const EnterpriseBidAwardOptions = z.object({
  costCodes: z.array(z.object({ id, code: z.string(), label: z.string() })),
  approvals: z.array(EnterpriseBidAwardApproval),
  alternates: z.array(BidComparisonAlternate).optional(),
  automaticDrafts: z.object({
    enabled: z.boolean(),
    addresses: z.array(z.object({ id, label: z.string(), address: z.string() })),
  }).optional(),
});
export const EnterpriseBidPackageDecision = z.strictObject({
  quoteId: id.nullable(),
  note: reason,
  approvalId: id.optional(),
});
export const EnterpriseBidAwardRecord = z.object({
  id,
  approvalId: id,
  quoteId: id,
  packageRevision: z.number().int().positive(),
  reason,
  awardedAt: z.iso.datetime(),
  fxConversion: BidAwardFxConversion.optional(),
  selectedAlternates: z.array(SelectedBidAwardAlternate).optional(),
  outcomes: z.array(
    z.object({ responseRevisionId: id, outcome: z.enum(['selected', 'declined']) }),
  ),
});

export const ChangeBidPurchasePolicy = z.strictObject({
  enabled: z.boolean(),
  reason: z.string().trim().min(3).max(700),
  expectedRevision: z.number().int().nonnegative(),
  clientRequestId: id,
});
export const BidPurchasePolicyRevision = z.object({
  id,
  revision: z.number().int().positive(),
  enabled: z.boolean(),
  reason: z.string(),
  recordedAt: z.iso.datetime(),
});
export const BidPurchasePolicy = z.object({
  revision: z.number().int().nonnegative(),
  enabled: z.boolean(),
  history: z.array(BidPurchasePolicyRevision),
});
