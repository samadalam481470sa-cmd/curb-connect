import { z } from 'zod';
import { CurrencyCodeSchema } from './common';
import { EnterpriseEstimateUnit } from './enterpriseEstimates';

const percent = z
  .string()
  .trim()
  .regex(/^\d{1,3}(\.\d{1,4})?$/, 'Enter a percentage with up to four decimal places.');
const boundedPercent = (limit: number) =>
  percent.refine((value) => Number(value) <= limit, 'Percentage must be at most ' + limit + '.');

export const ProjectEstimatePricingInput = z.strictObject({
  overheadPercent: boundedPercent(100),
  pricingMode: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('cost_only') }),
    z.strictObject({ kind: z.literal('markup'), percent: boundedPercent(999) }),
    z.strictObject({
      kind: z.literal('target_margin'),
      percent: percent.refine(
        (value) => Number(value) < 100,
        'A target margin must be below 100%.',
      ),
    }),
  ]),
  tax: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('no_tax'), reason: z.string().trim().min(3).max(500) }),
    z.strictObject({
      kind: z.literal('whole_subtotal'),
      percent: boundedPercent(100),
      ruleReference: z.string().trim().min(3).max(300),
    }),
  ]),
});

const amount = z.string().regex(/^\d+$/);
const decimal = z.string().regex(/^-?\d+(\.\d+)?$/);
const source = z.object({
  id: z.uuid(),
  ordinal: z.number().int().positive(),
  description: z.string(),
  quantity: decimal,
  unit: EnterpriseEstimateUnit,
  unitPriceMinor: amount,
  exactExtensionMinor: decimal,
  extensionMinor: amount,
});

export const ProjectEstimatePricingCalculation = z.object({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  formulaVersion: z.literal(1),
  currency: CurrencyCodeSchema,
  pricing: ProjectEstimatePricingInput,
  lines: z.array(source),
  rounding: z.array(
    z.object({
      operation: z.enum(['line_extension', 'overhead', 'sell_subtotal', 'tax']),
      lineId: z.uuid().nullable(),
      exactMinor: decimal,
      roundedMinor: amount,
    }),
  ),
  totals: z.object({
    directMinor: amount,
    overheadMinor: amount,
    costBasisMinor: amount,
    markupMinor: amount,
    subtotalMinor: amount,
    taxMinor: amount,
    totalMinor: amount,
    grossMarginPercent: decimal.nullable(),
  }),
});
export const ProjectEstimatePricingChanges = z.array(
  z.object({
    lineId: z.uuid(),
    change: z.enum(['added', 'edited', 'removed']),
    before: source.nullable(),
    after: source.nullable(),
  }),
);
export const ProjectEstimatePricingPreview = z.object({
  estimateVersion: z.number().int().positive(),
  calculation: ProjectEstimatePricingCalculation,
  changes: ProjectEstimatePricingChanges,
});
export const ConfirmProjectEstimatePricing = ProjectEstimatePricingInput.extend({
  fingerprint: ProjectEstimatePricingCalculation.shape.fingerprint,
  clientRequestId: z.uuid(),
});

export const SavedProjectEstimatePricing = z.object({
  id: z.uuid(),
  usedEstimateVersion: z.number().int().positive(),
  savedEstimateVersion: z.number().int().positive(),
  savedAt: z.iso.datetime(),
  calculation: ProjectEstimatePricingCalculation,
});
export const ProjectEstimatePricingStatus = z.object({
  estimateVersion: z.number().int().positive(),
  current: SavedProjectEstimatePricing.nullable(),
});
