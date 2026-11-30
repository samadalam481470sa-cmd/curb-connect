import { z } from 'zod';
import { CurrencyCodeSchema } from './common';

const positiveMinor = z.string().regex(/^\d+$/);
export const MapEstimateBudgetLine = z.strictObject({
  estimateLineId: z.uuid(),
  costCodeId: z.uuid(),
});
export const ConvertEstimateToProjectBudget = z
  .strictObject({
    proposalId: z.uuid(),
    mappings: z.array(MapEstimateBudgetLine).min(1).max(2000),
    overheadCostCodeId: z.uuid().nullable(),
    reason: z.string().trim().min(3).max(500),
    clientRequestId: z.uuid(),
  })
  .refine(
    ({ mappings }) =>
      new Set(mappings.map(({ estimateLineId }) => estimateLineId)).size === mappings.length,
    {
      path: ['mappings'],
      message: 'Map each estimate line once.',
    },
  );

export const AcceptedEstimateBudgetSources = z.object({
  proposalId: z.uuid(),
  proposalNumber: z.string(),
  acceptedAt: z.iso.datetime(),
  currency: CurrencyCodeSchema,
  lines: z.array(z.object({ id: z.uuid(), description: z.string(), amountMinor: positiveMinor })),
  overheadMinor: positiveMinor,
});

export const EstimateBudgetConversionReceipt = z.object({
  id: z.uuid(),
  budgetId: z.uuid(),
  proposalId: z.uuid(),
  estimateRevisionId: z.uuid(),
  budgetRevision: z.number().int().positive(),
  currency: CurrencyCodeSchema,
  totalMinor: positiveMinor,
  approvedAt: z.iso.datetime(),
  lines: z.array(
    z.object({
      costCodeId: z.uuid(),
      code: z.string(),
      label: z.string(),
      amountMinor: positiveMinor,
      sourceEstimateLineIds: z.array(z.uuid()),
      overheadMinor: positiveMinor,
    }),
  ),
});

export const EstimateBudgetConversionOptions = z.object({
  estimateVersion: z.number().int().positive(),
  accepted: AcceptedEstimateBudgetSources.nullable(),
  costCodes: z.array(z.object({ id: z.uuid(), code: z.string(), label: z.string() })),
  existingBudget: z.boolean(),
  receipt: EstimateBudgetConversionReceipt.nullable(),
});
