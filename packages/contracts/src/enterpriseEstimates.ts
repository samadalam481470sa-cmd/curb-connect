import { z } from 'zod';
import { CurrencyCodeSchema, MinorUnitsSchema } from './common';
import { SalesEstimateSnapshot, SalesEstimateTemplateControls } from './enterpriseSalesEstimate';

export const EnterpriseEstimateUnit = z.enum([
  'ft',
  'in',
  'yd',
  'm',
  'cm',
  'mm',
  'sq_ft',
  'sq_in',
  'sq_yd',
  'sq_m',
  'sq_cm',
  'sq_mm',
  'ea',
  'hr',
  'day',
]);
export type EnterpriseEstimateUnit = z.infer<typeof EnterpriseEstimateUnit>;
export const EnterpriseEstimateStatus = z.enum(['draft', 'approved', 'superseded']);
export const EnterpriseEstimatePrecision = z.number().int().min(0).max(8);
const Quantity = z
  .string()
  .regex(/^\d{1,16}(\.\d{1,8})?$/, 'Enter a nonnegative decimal quantity.');
const SavedQuantity = z.string().regex(/^\d+(\.\d+)?$/);
const Revision = z.number().int().positive();
const Reason = z.string().trim().min(3).max(1000);
const UnitPriceMinor = MinorUnitsSchema.nonnegative();

export const ProjectEstimatePricingSnapshot = SalesEstimateSnapshot.pick({
  pricingAsOf: true,
  catalog: true,
  template: true,
  defaultLaborRates: true,
}).extend({
  requestedCatalogRevisionId: z.uuid().nullable(),
});
export const ProjectEstimateCreateOptions = z.object({
  currency: CurrencyCodeSchema,
  pricingAsOf: z.iso.date(),
  catalogs: z.array(SalesEstimateSnapshot.shape.catalog.unwrap()),
  approvedTemplates: SalesEstimateTemplateControls.shape.approved,
});

export const CreateEnterpriseEstimate = z
  .object({
    title: z.string().trim().min(2).max(180),
    currency: CurrencyCodeSchema,
    quantityPrecision: EnterpriseEstimatePrecision.default(3),
    templateRevisionId: z.uuid().optional(),
    catalogRevisionId: z.uuid().optional(),
    clientRequestId: z.uuid(),
  })
  .strict();

export const CreateEnterpriseEstimateLine = z
  .object({
    description: z.string().trim().min(2).max(300),
    unit: EnterpriseEstimateUnit,
    quantity: Quantity.nullable(),
    unitPriceMinor: UnitPriceMinor.nullable().default(null),
    clientRequestId: z.uuid(),
  })
  .strict();

export const EditEnterpriseEstimateLine = CreateEnterpriseEstimateLine.extend({
  quantity: Quantity.nullable().optional(),
  reason: Reason,
});

export const ApproveEnterpriseEstimate = z.object({ reason: Reason }).strict();
export const ReviseEnterpriseEstimate = z
  .object({ reason: Reason, clientRequestId: z.uuid() })
  .strict();
export const EstimateAssemblyLineSource = z.object({
  applicationId: z.uuid(),
  assemblyRevisionId: z.uuid(),
  assemblyName: z.string(),
  assemblyRevisionNumber: z.number().int().positive(),
  componentCode: z.string(),
  componentKind: z.enum(['material', 'labor', 'equipment']),
  driverQuantity: z.string(),
  driverUnit: EnterpriseEstimateUnit,
  calculatedQuantity: z.string(),
  savedQuantity: z.string(),
  wastePercent: z.string(),
  packageQuantity: z.string().optional(),
  overrideReason: z.string().nullable(),
});

export const EnterpriseEstimateLine = z.object({
  id: z.uuid(),
  ordinal: Revision,
  description: z.string(),
  unit: EnterpriseEstimateUnit,
  quantity: SavedQuantity.nullable(),
  sourceReviewId: z.uuid().nullable(),
  assemblySource: EstimateAssemblyLineSource.optional(),
  unitPriceMinor: UnitPriceMinor.nullable(),
  extendedPriceMinor: z.string().regex(/^\d+$/).nullable(),
  lastChangeReason: Reason.nullable(),
});

export const EnterpriseEstimateLineEditResult = z.object({
  revision: Revision,
  line: EnterpriseEstimateLine,
});

export const EnterpriseEstimateRevision = z.object({
  id: z.uuid(),
  estimateId: z.uuid(),
  title: z.string(),
  revisionNumber: Revision,
  revision: Revision,
  currency: CurrencyCodeSchema,
  quantityPrecision: EnterpriseEstimatePrecision,
  status: EnterpriseEstimateStatus,
  createdAt: z.iso.datetime(),
  approvedAt: z.iso.datetime().nullable(),
  approvedByUserId: z.uuid().nullable(),
  approvalReason: Reason.nullable(),
  sourceRevisionId: z.uuid().nullable(),
  revisionReason: Reason.nullable(),
  pricingSnapshot: ProjectEstimatePricingSnapshot.optional(),
});
export const EnterpriseEstimateDetail = EnterpriseEstimateRevision.extend({
  lines: z.array(EnterpriseEstimateLine),
});
export const EnterpriseEstimatePage = z.object({
  items: z.array(EnterpriseEstimateRevision),
  nextCursor: z.string().nullable(),
});

export const EnterpriseEstimateComparison = z.object({
  source: EnterpriseEstimateRevision,
  target: EnterpriseEstimateRevision,
  rows: z.array(
    z.object({
      lineageId: z.uuid(),
      change: z.enum(['added', 'removed', 'changed', 'unchanged']),
      before: EnterpriseEstimateLine.nullable(),
      after: EnterpriseEstimateLine.nullable(),
    }),
  ),
});
