import { z } from 'zod';
import { BidAwardFxConversion } from './enterpriseBidAward';
import { BidComparisonLine, BidComparisonUnit } from './enterpriseBidComparison';

const money = z.string().regex(/^\d+$/);
const signed = z.string().regex(/^-?\d+$/);
export const PurchaseSourceLine = z.strictObject({
  scopeCode: BidComparisonLine.shape.scopeCode,
  label: BidComparisonLine.shape.label,
  quantity: z.string().regex(/^\d+(?:\.\d+)?$/),
  unit: BidComparisonUnit,
  unitPriceMinor: money,
  extendedMinor: money,
  costCode: z.string().min(1).max(24),
  sourceUnitPriceMinor: money.optional(),
  sourceExtendedMinor: money.optional(),
});
export const PurchaseAwardSource = z.strictObject({
  awardId: z.uuid(),
  quoteRevisionId: z.uuid(),
  approvalId: z.uuid(),
  currency: z.literal('USD'),
  fxConversion: BidAwardFxConversion.optional(),
  sourceTaxMinor: money.optional(),
  alternateAdjustments: z.array(z.object({
    scopeCode: BidComparisonLine.shape.scopeCode,
    label: BidComparisonLine.shape.label,
    amountMinor: signed,
    sourceAmountMinor: signed.optional(),
    costCode: z.string().min(1).max(24),
  })).optional(),
  lines: z.array(PurchaseSourceLine).min(1).max(60),
  baseMinor: money,
  taxMinor: money,
  totalMinor: money,
});
