// Steel framing production contracts: frame tracking, production dashboard,
// production rescheduling, material forecasting, load manifests with signed
// delivery dockets, and gated machine monitoring.
//
// Honesty rules, same as the rest of Field Pro: every quantity here is
// contractor-entered or computed from entered quantities. A blank quantity
// stays null and displays as missing — never invented, never defaulted.
// Machine monitoring ships as an honest not-connected state: no roll-former
// feed is connected, so no machine readings are modeled or faked.
import { z } from 'zod';
import { IsoDateSchema, IsoDateTimeSchema, UuidSchema } from './common';

// ---------------------------------------------------------------- frames

/** The five production stages a frame/panel moves through, in order. */
export const SteelFrameStageSchema = z.enum([
  'not_fabricated',
  'fabricated',
  'loaded',
  'delivered',
  'installed',
]);
export type SteelFrameStage = z.infer<typeof SteelFrameStageSchema>;

export const STEEL_FRAME_STAGES: readonly SteelFrameStage[] = [
  'not_fabricated',
  'fabricated',
  'loaded',
  'delivered',
  'installed',
];

export const STEEL_FRAME_STAGE_LABELS: Record<SteelFrameStage, string> = {
  not_fabricated: 'Not fabricated',
  fabricated: 'Fabricated',
  loaded: 'Loaded',
  delivered: 'Delivered',
  installed: 'Installed',
};

/** Status colors for the frame list and the house-model overlay. */
export const STEEL_FRAME_STAGE_COLORS: Record<SteelFrameStage, string> = {
  not_fabricated: '#9ca3af',
  fabricated: '#2563eb',
  loaded: '#d97706',
  delivered: '#7c3aed',
  installed: '#16a34a',
};

export const SteelFrameKindSchema = z.enum([
  'wall_panel',
  'roof_truss',
  'floor_joist',
  'beam',
  'column',
  'other',
]);
export type SteelFrameKind = z.infer<typeof SteelFrameKindSchema>;

/** Stage progress: 0 / 25 / 50 / 75 / 100 by stage position. */
export function steelStageProgressPercent(stage: SteelFrameStage): number {
  const index = STEEL_FRAME_STAGES.indexOf(stage);
  return index <= 0 ? 0 : (index / (STEEL_FRAME_STAGES.length - 1)) * 100;
}

/**
 * Quantity progress from entered steel quantities only. Null when either
 * side is missing or the total is not positive — never a guess.
 */
export function steelQuantityProgressPercent(
  producedLb: number | null,
  totalLb: number | null,
): number | null {
  if (producedLb === null || totalLb === null || totalLb <= 0) return null;
  return Math.round((producedLb / totalLb) * 1000) / 10;
}

const SteelQuantitySchema = z.number().nonnegative().max(100_000_000);

export const SteelFrameSchema = z.object({
  id: UuidSchema,
  jobId: UuidSchema,
  jobNumber: z.string(),
  jobTitle: z.string(),
  landHouseId: UuidSchema.nullable(),
  studioHouseId: UuidSchema.nullable(),
  scheduleTaskId: UuidSchema.nullable(),
  label: z.string(),
  kind: SteelFrameKindSchema,
  stage: SteelFrameStageSchema,
  /** Contractor-entered total steel for this frame, pounds. Null = not entered. */
  plannedSteelLb: SteelQuantitySchema.nullable(),
  /** Contractor-entered steel produced so far, pounds. Null = not entered. */
  producedSteelLb: SteelQuantitySchema.nullable(),
  stageProgressPercent: z.number(),
  quantityProgressPercent: z.number().nullable(),
  plannedOn: IsoDateSchema.nullable(),
  fabricatedAt: IsoDateTimeSchema.nullable(),
  loadedAt: IsoDateTimeSchema.nullable(),
  deliveredAt: IsoDateTimeSchema.nullable(),
  installedAt: IsoDateTimeSchema.nullable(),
  crewId: UuidSchema.nullable(),
  crewName: z.string().nullable(),
  /** Machine name as entered (registry name or free text). No live feed. */
  machineName: z.string().nullable(),
  /** Where the frame sits in the house model (room/level label as entered). */
  positionLabel: z.string().nullable(),
  notes: z.string().nullable(),
  revision: z.number().int(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type SteelFrame = z.infer<typeof SteelFrameSchema>;

export const CreateSteelFrameSchema = z.strictObject({
  jobId: UuidSchema,
  landHouseId: UuidSchema.nullable().default(null),
  studioHouseId: UuidSchema.nullable().default(null),
  scheduleTaskId: UuidSchema.nullable().default(null),
  label: z.string().trim().min(1).max(200),
  kind: SteelFrameKindSchema.default('wall_panel'),
  plannedSteelLb: SteelQuantitySchema.nullable().default(null),
  producedSteelLb: SteelQuantitySchema.nullable().default(null),
  plannedOn: IsoDateSchema.nullable().default(null),
  crewId: UuidSchema.nullable().default(null),
  machineName: z.string().trim().min(1).max(120).nullable().default(null),
  positionLabel: z.string().trim().min(1).max(200).nullable().default(null),
  notes: z.string().trim().max(2000).nullable().default(null),
});
export type CreateSteelFrame = z.infer<typeof CreateSteelFrameSchema>;

export const UpdateSteelFrameSchema = z.strictObject({
  label: z.string().trim().min(1).max(200).optional(),
  kind: SteelFrameKindSchema.optional(),
  stage: SteelFrameStageSchema.optional(),
  landHouseId: UuidSchema.nullable().optional(),
  studioHouseId: UuidSchema.nullable().optional(),
  scheduleTaskId: UuidSchema.nullable().optional(),
  plannedSteelLb: SteelQuantitySchema.nullable().optional(),
  producedSteelLb: SteelQuantitySchema.nullable().optional(),
  plannedOn: IsoDateSchema.nullable().optional(),
  crewId: UuidSchema.nullable().optional(),
  machineName: z.string().trim().min(1).max(120).nullable().optional(),
  positionLabel: z.string().trim().min(1).max(200).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});
export type UpdateSteelFrame = z.infer<typeof UpdateSteelFrameSchema>;

export const SteelFrameListSchema = z.object({ items: z.array(SteelFrameSchema) });
export type SteelFrameList = z.infer<typeof SteelFrameListSchema>;

/** Frames grouped for the house-model overlay, keyed by stage. */
export const SteelHouseOverlaySchema = z.object({
  studioHouseId: UuidSchema,
  totalFrames: z.number().int(),
  byStage: z.array(
    z.object({
      stage: SteelFrameStageSchema,
      label: z.string(),
      color: z.string(),
      frames: z.array(SteelFrameSchema),
    }),
  ),
});
export type SteelHouseOverlay = z.infer<typeof SteelHouseOverlaySchema>;

// ---------------------------------------------------------------- dashboard

export const SteelJobSummarySchema = z.object({
  jobId: UuidSchema,
  jobNumber: z.string(),
  jobTitle: z.string(),
  /** Derived from frame stages: no frames yet, in production, or all installed. */
  productionStatus: z.enum(['no_frames', 'in_production', 'complete']),
  frameCount: z.number().int(),
  installedCount: z.number().int(),
  /** Sum of entered planned steel; null when no frame has a quantity entered. */
  plannedSteelLb: z.number().nullable(),
  /** Sum of entered produced steel; null when none entered. */
  producedSteelLb: z.number().nullable(),
  framesMissingPlanned: z.number().int(),
  framesMissingProduced: z.number().int(),
  quantityProgressPercent: z.number().nullable(),
});
export type SteelJobSummary = z.infer<typeof SteelJobSummarySchema>;

export const SteelOutputBucketSchema = z.object({
  /** Day (YYYY-MM-DD) or week-start (YYYY-MM-DD, Monday) the output falls in. */
  periodStart: IsoDateSchema,
  /** Sum of entered produced steel in the bucket; null when no log carried a quantity. */
  steelProducedLb: z.number().nullable(),
  logCount: z.number().int(),
  logsWithoutQuantity: z.number().int(),
});
export type SteelOutputBucket = z.infer<typeof SteelOutputBucketSchema>;

export const SteelDashboardSchema = z.object({
  jobs: z.array(SteelJobSummarySchema),
  framesByStage: z.array(
    z.object({ stage: SteelFrameStageSchema, label: z.string(), count: z.number().int() }),
  ),
  outputByDay: z.array(SteelOutputBucketSchema),
  outputByWeek: z.array(SteelOutputBucketSchema),
  /** Named gaps so the UI can say exactly what is missing. */
  missing: z.array(z.string()),
});
export type SteelDashboard = z.infer<typeof SteelDashboardSchema>;

// ---------------------------------------------------------------- production logs

export const SteelProductionLogSchema = z.object({
  id: UuidSchema,
  jobId: UuidSchema,
  jobNumber: z.string(),
  frameId: UuidSchema.nullable(),
  frameLabel: z.string().nullable(),
  logDate: IsoDateSchema,
  /** Steel produced that day, pounds, as entered. Null = not recorded. */
  steelProducedLb: SteelQuantitySchema.nullable(),
  framesCompleted: z.number().int().nonnegative().nullable(),
  crewId: UuidSchema.nullable(),
  crewName: z.string().nullable(),
  machineName: z.string().nullable(),
  notes: z.string().nullable(),
  createdAt: IsoDateTimeSchema,
});
export type SteelProductionLog = z.infer<typeof SteelProductionLogSchema>;

export const CreateSteelProductionLogSchema = z.strictObject({
  jobId: UuidSchema,
  frameId: UuidSchema.nullable().default(null),
  logDate: IsoDateSchema,
  steelProducedLb: SteelQuantitySchema.nullable().default(null),
  framesCompleted: z.number().int().nonnegative().max(100_000).nullable().default(null),
  crewId: UuidSchema.nullable().default(null),
  machineName: z.string().trim().min(1).max(120).nullable().default(null),
  notes: z.string().trim().max(2000).nullable().default(null),
});
export type CreateSteelProductionLog = z.infer<typeof CreateSteelProductionLogSchema>;

export const UpdateSteelProductionLogSchema = z.strictObject({
  frameId: UuidSchema.nullable().optional(),
  logDate: IsoDateSchema.optional(),
  steelProducedLb: SteelQuantitySchema.nullable().optional(),
  framesCompleted: z.number().int().nonnegative().max(100_000).nullable().optional(),
  crewId: UuidSchema.nullable().optional(),
  machineName: z.string().trim().min(1).max(120).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});
export type UpdateSteelProductionLog = z.infer<typeof UpdateSteelProductionLogSchema>;

export const SteelProductionLogListSchema = z.object({
  items: z.array(SteelProductionLogSchema),
});
export type SteelProductionLogList = z.infer<typeof SteelProductionLogListSchema>;

// ---------------------------------------------------------------- reschedule

export const SteelRescheduleRequestSchema = z.strictObject({
  jobId: UuidSchema,
  /** The frame whose planned date the builder moved. */
  movedFrameId: UuidSchema,
  newPlannedOn: IsoDateSchema,
});
export type SteelRescheduleRequest = z.infer<typeof SteelRescheduleRequestSchema>;

export const SteelRescheduleChangeSchema = z.object({
  frameId: UuidSchema,
  frameLabel: z.string(),
  beforePlannedOn: IsoDateSchema.nullable(),
  afterPlannedOn: IsoDateSchema,
  shiftDays: z.number().int(),
  /** Why this frame moved, in plain words. */
  reason: z.string(),
  /** Linked schedule task that shifts with the frame, when one is linked. */
  scheduleTaskId: UuidSchema.nullable(),
  scheduleTaskTitle: z.string().nullable(),
  taskBeforeStartsOn: IsoDateSchema.nullable(),
  taskAfterStartsOn: IsoDateSchema.nullable(),
  taskBeforeEndsOn: IsoDateSchema.nullable(),
  taskAfterEndsOn: IsoDateSchema.nullable(),
  /** True when the linked task sits on the job's critical path. */
  onCriticalPath: z.boolean(),
});
export type SteelRescheduleChange = z.infer<typeof SteelRescheduleChangeSchema>;

export const SteelReschedulePreviewSchema = z.object({
  jobId: UuidSchema,
  changes: z.array(SteelRescheduleChangeSchema),
  unchangedCount: z.number().int(),
  /** Inputs that were missing and therefore not enforced (named, never guessed). */
  missingInputs: z.array(z.string()),
  /** Critical-path state for the job's schedule, when it can be computed. */
  criticalPathState: z.enum(['computed', 'empty', 'cycle']),
  message: z.string(),
});
export type SteelReschedulePreview = z.infer<typeof SteelReschedulePreviewSchema>;

export const SteelRescheduleApplySchema = SteelRescheduleRequestSchema.extend({
  /** Applying never happens without an explicit confirmation. */
  confirm: z.literal(true),
});
export type SteelRescheduleApply = z.infer<typeof SteelRescheduleApplySchema>;

export const SteelRescheduleApplyResultSchema = z.object({
  applied: z.boolean(),
  message: z.string(),
  preview: SteelReschedulePreviewSchema,
});
export type SteelRescheduleApplyResult = z.infer<typeof SteelRescheduleApplyResultSchema>;

// ---------------------------------------------------------------- forecast

export const SteelForecastLineSchema = z.object({
  material: z.string(),
  unit: z.string(),
  /** Required quantity; null when a needed input is missing. */
  requiredQuantity: z.number().nullable(),
  /** Where the quantity came from. */
  source: z.enum(['frame_plan', 'takeoff_assembly', 'entered']),
  /** Frames or measurements behind the line. */
  basisCount: z.number().int(),
  /** Named missing inputs for this line (empty when complete). */
  missing: z.array(z.string()),
});
export type SteelForecastLine = z.infer<typeof SteelForecastLineSchema>;

export const SteelForecastSchema = z.object({
  id: UuidSchema,
  jobId: UuidSchema,
  jobNumber: z.string(),
  takeoffProjectId: UuidSchema.nullable(),
  neededBy: IsoDateSchema.nullable(),
  /** Contractor-entered supplier lead time in days. Null = not entered. */
  leadTimeDays: z.number().int().nullable(),
  /** Contractor-entered waste allowance, percent. Null = not entered. */
  wastePercent: z.number().nullable(),
  /** neededBy minus lead time; null when either input is missing. */
  orderBy: IsoDateSchema.nullable(),
  lines: z.array(SteelForecastLineSchema),
  missingInputs: z.array(z.string()),
  createdAt: IsoDateTimeSchema,
});
export type SteelForecast = z.infer<typeof SteelForecastSchema>;

export const CreateSteelForecastSchema = z.strictObject({
  jobId: UuidSchema,
  takeoffProjectId: UuidSchema.nullable().default(null),
  neededBy: IsoDateSchema.nullable().default(null),
  leadTimeDays: z.number().int().min(0).max(3650).nullable().default(null),
  wastePercent: z.number().min(0).max(100).nullable().default(null),
});
export type CreateSteelForecast = z.infer<typeof CreateSteelForecastSchema>;

export const SteelForecastListSchema = z.object({ items: z.array(SteelForecastSchema) });
export type SteelForecastList = z.infer<typeof SteelForecastListSchema>;

// ---------------------------------------------------------------- manifests + dockets

export const SteelManifestStatusSchema = z.enum(['draft', 'loaded', 'delivered', 'signed']);
export type SteelManifestStatus = z.infer<typeof SteelManifestStatusSchema>;

export const SteelPhotoRefSchema = z.object({
  label: z.string().max(200),
  reference: z.string().min(1).max(500),
});
export type SteelPhotoRef = z.infer<typeof SteelPhotoRefSchema>;

export const SteelManifestSchema = z.object({
  id: UuidSchema,
  jobId: UuidSchema,
  jobNumber: z.string(),
  jobTitle: z.string(),
  truckAssetId: UuidSchema.nullable(),
  truckName: z.string().nullable(),
  driverName: z.string().nullable(),
  plannedOn: IsoDateSchema.nullable(),
  status: SteelManifestStatusSchema,
  frames: z.array(SteelFrameSchema),
  photoRefs: z.array(SteelPhotoRefSchema),
  /** Typed-name attestation on the delivery docket (no e-sign provider). */
  signatureName: z.string().nullable(),
  signedAt: IsoDateTimeSchema.nullable(),
  documentSha256: z.string().nullable(),
  notes: z.string().nullable(),
  revision: z.number().int(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type SteelManifest = z.infer<typeof SteelManifestSchema>;

export const CreateSteelManifestSchema = z.strictObject({
  jobId: UuidSchema,
  truckAssetId: UuidSchema.nullable().default(null),
  driverName: z.string().trim().min(1).max(200).nullable().default(null),
  plannedOn: IsoDateSchema.nullable().default(null),
  frameIds: z.array(UuidSchema).max(500).default([]),
  photoRefs: z.array(SteelPhotoRefSchema).max(50).default([]),
  notes: z.string().trim().max(2000).nullable().default(null),
});
export type CreateSteelManifest = z.infer<typeof CreateSteelManifestSchema>;

export const UpdateSteelManifestSchema = z.strictObject({
  truckAssetId: UuidSchema.nullable().optional(),
  driverName: z.string().trim().min(1).max(200).nullable().optional(),
  plannedOn: IsoDateSchema.nullable().optional(),
  status: SteelManifestStatusSchema.optional(),
  photoRefs: z.array(SteelPhotoRefSchema).max(50).optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});
export type UpdateSteelManifest = z.infer<typeof UpdateSteelManifestSchema>;

export const SteelManifestFramesSchema = z.strictObject({
  frameIds: z.array(UuidSchema).min(1).max(500),
});
export type SteelManifestFrames = z.infer<typeof SteelManifestFramesSchema>;

export const SignSteelManifestSchema = z.strictObject({
  signerName: z.string().trim().min(2).max(200),
  typedSignature: z.string().trim().min(2).max(200),
  /** When true, loaded frames on the manifest advance to delivered on signing. */
  advanceFrames: z.boolean().default(false),
});
export type SignSteelManifest = z.infer<typeof SignSteelManifestSchema>;

export const SteelManifestListSchema = z.object({ items: z.array(SteelManifestSchema) });
export type SteelManifestList = z.infer<typeof SteelManifestListSchema>;

// ---------------------------------------------------------------- machines (gated)

export const SteelMachineSchema = z.object({
  id: UuidSchema,
  name: z.string(),
  kind: z.string(),
  /** Frames per day this machine can produce, as entered. Null = not entered. */
  capacityPerDay: z.number().int().nullable(),
  /** Always not_connected until a real machine feed is connected. */
  connectionState: z.enum(['not_connected', 'connected']),
  lastSeenAt: IsoDateTimeSchema.nullable(),
  notes: z.string().nullable(),
  revision: z.number().int(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type SteelMachine = z.infer<typeof SteelMachineSchema>;

export const CreateSteelMachineSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  kind: z.string().trim().min(1).max(80).default('roll_former'),
  capacityPerDay: z.number().int().min(1).max(100_000).nullable().default(null),
  notes: z.string().trim().max(2000).nullable().default(null),
});
export type CreateSteelMachine = z.infer<typeof CreateSteelMachineSchema>;

export const UpdateSteelMachineSchema = z.strictObject({
  name: z.string().trim().min(1).max(200).optional(),
  kind: z.string().trim().min(1).max(80).optional(),
  capacityPerDay: z.number().int().min(1).max(100_000).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});
export type UpdateSteelMachine = z.infer<typeof UpdateSteelMachineSchema>;

export const SteelMachineListSchema = z.object({ items: z.array(SteelMachineSchema) });
export type SteelMachineList = z.infer<typeof SteelMachineListSchema>;

export const SteelMachineStatusSchema = z.object({
  state: z.enum(['not_connected', 'connected']),
  message: z.string(),
  /** What the owner must connect before live machine data can appear. */
  missing: z.array(z.string()),
  machines: z.array(SteelMachineSchema),
});
export type SteelMachineStatus = z.infer<typeof SteelMachineStatusSchema>;

export const SteelTelemetryResultSchema = z.object({
  state: z.enum(['not_connected', 'accepted']),
  message: z.string(),
});
export type SteelTelemetryResult = z.infer<typeof SteelTelemetryResultSchema>;

// ---------------------------------------------------------------- job picker

export const SteelJobOptionSchema = z.object({
  id: UuidSchema,
  number: z.string(),
  title: z.string(),
  frameCount: z.number().int(),
});
export type SteelJobOption = z.infer<typeof SteelJobOptionSchema>;

export const SteelJobOptionListSchema = z.object({ items: z.array(SteelJobOptionSchema) });
export type SteelJobOptionList = z.infer<typeof SteelJobOptionListSchema>;
