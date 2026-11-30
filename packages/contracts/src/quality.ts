// Concrete Quality Measurements (0124): fresh-concrete field tests per load
// (temp ASTM C1064, slump ASTM C143, air ASTM C231/C173, unit weight ASTM
// C138, sampling ASTM C172, cylinders ASTM C31/C39). Every value is
// source-labeled: entered_test | sensor | estimate. Estimates are never
// rendered as measured values. Spec ranges are contractor-entered on the
// mix design; no range entered = "no spec entered", never a default pass.
import { z } from 'zod';
import { UuidSchema } from './common';

export const QualitySourceSchema = z.enum(['entered_test', 'sensor', 'estimate']);
export type QualitySource = z.infer<typeof QualitySourceSchema>;

export const TestMethodSchema = z.enum([
  'ASTM C1064',
  'ASTM C143',
  'ASTM C231',
  'ASTM C173',
  'ASTM C138',
  'ASTM C172',
  'sensor',
  'other',
]);

export const QualityMeasurementSchema = z.object({
  id: UuidSchema,
  loadId: UuidSchema,
  measuredAt: z.iso.datetime(),
  source: QualitySourceSchema,
  testMethod: TestMethodSchema.nullable(),
  testerName: z.string().nullable(),
  concreteTempF: z.number().nullable(),
  slumpIn: z.number().nullable(),
  airContentPct: z.number().nullable(),
  unitWeightLbFt3: z.number().nullable(),
  waterAddedGal: z.number().nullable(),
  waterAddedLocation: z.enum(['plant', 'site']).nullable(),
  ambientTempF: z.number().nullable(),
  ambientHumidityPct: z.number().nullable(),
  drumRevolutions: z.number().nullable(),
  note: z.string().nullable(),
  /** Server-side spec check against the mix design's entered ranges. */
  specChecks: z.array(
    z.object({
      property: z.enum(['slump', 'air_content', 'concrete_temp', 'unit_weight']),
      status: z.enum(['in_spec', 'out_of_spec', 'no_spec_entered', 'not_measured']),
      detail: z.string(),
    }),
  ),
  outOfSpec: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type QualityMeasurement = z.infer<typeof QualityMeasurementSchema>;

export const CreateQualityMeasurementRequestSchema = z.object({
  measuredAt: z.iso.datetime().optional(),
  source: QualitySourceSchema.default('entered_test'),
  testMethod: TestMethodSchema.nullable().optional(),
  testerName: z.string().trim().max(120).nullable().optional(),
  concreteTempF: z.number().min(-50).max(250).nullable().optional(),
  slumpIn: z.number().min(0).max(20).nullable().optional(),
  airContentPct: z.number().min(0).max(100).nullable().optional(),
  unitWeightLbFt3: z.number().min(1).max(300).nullable().optional(),
  waterAddedGal: z.number().min(0).max(1000).nullable().optional(),
  waterAddedLocation: z.enum(['plant', 'site']).nullable().optional(),
  ambientTempF: z.number().min(-80).max(200).nullable().optional(),
  ambientHumidityPct: z.number().min(0).max(100).nullable().optional(),
  drumRevolutions: z.number().min(0).nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
});

export const CylinderResultSchema = z.object({
  id: UuidSchema,
  measurementId: UuidSchema.nullable(),
  loadId: UuidSchema,
  ageDays: z.number().int(),
  strengthPsi: z.number().int(),
  labName: z.string().nullable(),
  reportedAt: z.iso.datetime(),
});
export type CylinderResult = z.infer<typeof CylinderResultSchema>;

export const CreateCylinderResultRequestSchema = z.object({
  measurementId: UuidSchema.nullable().optional(),
  ageDays: z.number().int().min(1).max(365),
  strengthPsi: z.number().int().min(0).max(30000),
  labName: z.string().trim().max(120).nullable().optional(),
});

/** Contractor-entered spec ranges on a mix design (null = no spec entered). */
export const MixSpecRangesSchema = z.object({
  targetSlumpIn: z.number().nullable(),
  slumpToleranceIn: z.number().nullable(),
  airMinPct: z.number().nullable(),
  airMaxPct: z.number().nullable(),
  tempMinF: z.number().nullable(),
  tempMaxF: z.number().nullable(),
  unitWeightTargetLbFt3: z.number().nullable(),
  unitWeightToleranceLbFt3: z.number().nullable(),
});
export type MixSpecRanges = z.infer<typeof MixSpecRangesSchema>;

export const UpdateMixSpecRangesRequestSchema = z.object({
  targetSlumpIn: z.number().min(0).max(20).nullable().optional(),
  slumpToleranceIn: z.number().min(0).max(10).nullable().optional(),
  airMinPct: z.number().min(0).max(100).nullable().optional(),
  airMaxPct: z.number().min(0).max(100).nullable().optional(),
  tempMinF: z.number().min(-50).max(250).nullable().optional(),
  tempMaxF: z.number().min(-50).max(250).nullable().optional(),
  unitWeightTargetLbFt3: z.number().min(1).max(300).nullable().optional(),
  unitWeightToleranceLbFt3: z.number().min(0).max(50).nullable().optional(),
});

export const QualityReportRowSchema = z.object({
  loadId: UuidSchema,
  orderId: UuidSchema,
  jobNumber: z.string(),
  mixName: z.string(),
  ticketNumber: z.string().nullable(),
  measurementCount: z.number().int(),
  outOfSpecCount: z.number().int(),
  latest: QualityMeasurementSchema.nullable(),
  cylinders: z.array(CylinderResultSchema),
});

export const QualityReportSchema = z.object({
  items: z.array(QualityReportRowSchema),
});
