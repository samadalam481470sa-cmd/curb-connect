import { z } from 'zod';
import { CurrencyCodeSchema, MinorUnitsSchema } from './common';
import { EnterpriseEstimateUnit } from './enterpriseEstimates';

const id = z.uuid();
const dimension = z
  .string()
  .trim()
  .regex(/^\d{1,12}(\.\d{1,8})?$/, 'Enter a nonnegative decimal.');
const positiveDimension = dimension.refine(
  (value) => /[1-9]/.test(value),
  'Enter a quantity above zero.',
);
const reason = z.string().trim().min(3).max(1000);

export const EstimateAssemblyComponent = z
  .strictObject({
    code: z.string().trim().min(1).max(40),
    label: z.string().trim().min(2).max(200),
    kind: z.enum(['material', 'labor', 'equipment']),
    unit: EnterpriseEstimateUnit,
    quantityPerDriver: positiveDimension,
    wastePercent: dimension.refine((value) => Number(value) <= 200, 'Enter waste from 0 to 200%.'),
    packageQuantity: positiveDimension.optional(),
    unitPriceMinor: MinorUnitsSchema.nonnegative().nullable(),
  })
  .refine(({ kind, packageQuantity }) => packageQuantity === undefined || kind === 'material', {
    message: 'Package quantities apply to material components.',
    path: ['packageQuantity'],
  });

export const PublishEstimateAssembly = z.strictObject({
  previousRevisionId: id.optional(),
  name: z.string().trim().min(2).max(180),
  currency: CurrencyCodeSchema,
  driverUnit: EnterpriseEstimateUnit,
  components: z
    .array(EstimateAssemblyComponent)
    .min(1)
    .max(60)
    .refine(
      (items) => new Set(items.map(({ code }) => code.toUpperCase())).size === items.length,
      'Use each component code once.',
    ),
  reason,
  clientRequestId: id,
});

export const PublishedEstimateAssembly = PublishEstimateAssembly.omit({
  clientRequestId: true,
  previousRevisionId: true,
}).extend({
  id,
  assemblyId: id,
  previousRevisionId: id.nullable(),
  revisionNumber: z.number().int().positive(),
  publishedAt: z.iso.datetime(),
});

export const ProjectEstimateAssemblies = z.object({
  items: z.array(PublishedEstimateAssembly),
});

export const PreviewEstimateAssembly = z.strictObject({
  assemblyRevisionId: id,
  driverQuantity: positiveDimension,
  unit: EnterpriseEstimateUnit,
  overrides: z
    .array(
      z.strictObject({
        componentCode: z.string().trim().min(1).max(40),
        quantity: dimension,
        reason,
      }),
    )
    .max(60)
    .default([]),
});

export const ApplyEstimateAssembly = PreviewEstimateAssembly.extend({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  clientRequestId: id,
});

export const EstimateAssemblyPreview = z.strictObject({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  assemblyRevisionId: id,
  name: z.string(),
  revisionNumber: z.number().int().positive(),
  driverQuantity: z.string(),
  unit: EnterpriseEstimateUnit,
  currency: CurrencyCodeSchema,
  estimateRevision: z.number().int().positive(),
  lines: z.array(
    z.strictObject({
      component: EstimateAssemblyComponent,
      calculatedQuantity: z.string(),
      quantity: z.string(),
      overrideReason: z.string().nullable(),
    }),
  ),
});
