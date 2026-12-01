// Drywall materials contracts: material estimator from House Studio rooms
// and/or plan-takeoff measurements, inventory by job site, delivery
// timing against the crew schedule, and a completion-to-draft-invoice
// link tied to the original purchase order.
//
// Honesty rules, same as the rest of Field Pro: every quantity here is
// contractor-entered or computed from entered quantities and stored
// room/measurement geometry. A blank input stays missing and is named as
// missing — never defaulted, never shown as zero. Every coverage rate,
// sheet size, spacing, waste percent and price is an entered assumption
// stored on the estimate, labeled as entered. Inventory "ordered" comes
// only from stored purchase-order lines, "on-site" only from entered
// receipts, and "still needed" is null whenever an input it needs is
// missing. Delivery dates come from the stored schedule or entered dates;
// conflicts are flagged, never auto-rescheduled. Completion creates a
// DRAFT invoice only — sending stays on the existing mailer-gated flow.
import { z } from 'zod';
import { CurrencyCodeSchema, IsoDateSchema, IsoDateTimeSchema, UuidSchema } from './common';

// ---------------------------------------------------------------- materials

export const DrywallMaterialKeySchema = z.enum(['board', 'compound', 'framing']);
export type DrywallMaterialKey = z.infer<typeof DrywallMaterialKeySchema>;

export const DRYWALL_MATERIAL_LABELS: Record<DrywallMaterialKey, string> = {
  board: 'Gypsum board',
  compound: 'Joint compound',
  framing: 'Framing',
};

/** Plain keywords used to match stored PO lines to a material. */
export const DRYWALL_MATERIAL_KEYWORDS: Record<DrywallMaterialKey, string[]> = {
  board: ['board', 'drywall', 'gypsum', 'sheetrock'],
  compound: ['compound', 'joint', 'mud'],
  framing: ['framing', 'stud', 'track', 'metal framing'],
};

export const DrywallEstimateStatusSchema = z.enum(['draft', 'approved', 'completed']);
export type DrywallEstimateStatus = z.infer<typeof DrywallEstimateStatusSchema>;

export const DRYWALL_ESTIMATE_STATUS_LABELS: Record<DrywallEstimateStatus, string> = {
  draft: 'Draft',
  approved: 'Approved',
  completed: 'Completed',
};

export const DrywallDeliveryStatusSchema = z.enum(['planned', 'delivered', 'cancelled']);
export type DrywallDeliveryStatus = z.infer<typeof DrywallDeliveryStatusSchema>;

// ---------------------------------------------------------------- inputs

/**
 * Contractor-entered assumptions for one estimate. Every field is
 * nullable: null means "not entered yet" and the estimate names it as
 * missing instead of assuming a value.
 */
export const DrywallInputsSchema = z.object({
  /** Wall height in feet, entered. Null = not entered. */
  wallHeightFt: z.number().positive().max(100).nullable(),
  /** Whether ceilings are included in the board area. */
  includeCeilings: z.boolean(),
  /** Square feet per board sheet, entered (for example 32 for a 4x8 sheet). */
  boardSheetSqFt: z.number().positive().max(10000).nullable(),
  /** Board unit label as entered, for example "sheet". */
  boardUnit: z.string().trim().min(1).max(40),
  /** Square feet one compound unit covers, entered. */
  compoundCoverageSqFtPerUnit: z.number().positive().max(1000000).nullable(),
  /** Compound unit label as entered, for example "bucket". */
  compoundUnit: z.string().trim().min(1).max(40),
  /** Framing piece length in feet, entered (for example 10). */
  framingPieceLengthFt: z.number().positive().max(1000).nullable(),
  /** Framing unit label as entered, for example "stud". */
  framingUnit: z.string().trim().min(1).max(40),
  /** Stud spacing in inches as entered; recorded as an assumption note. */
  studSpacingIn: z.number().positive().max(48).nullable(),
  /** Waste percent, entered. Null = not entered (no waste added). */
  wastePercent: z.number().min(0).max(100).nullable(),
  /** Entered unit prices in minor units. Null = price missing. */
  boardUnitPriceMinor: z.number().int().min(0).max(1000000000000).nullable(),
  compoundUnitPriceMinor: z.number().int().min(0).max(1000000000000).nullable(),
  framingUnitPriceMinor: z.number().int().min(0).max(1000000000000).nullable(),
});
export type DrywallInputs = z.infer<typeof DrywallInputsSchema>;

export const DRYWALL_INPUT_LABELS: Record<string, string> = {
  wallHeightFt: 'Wall height (ft)',
  boardSheetSqFt: 'Board sheet size (sq ft per sheet)',
  compoundCoverageSqFtPerUnit: 'Joint compound coverage (sq ft per unit)',
  framingPieceLengthFt: 'Framing piece length (ft)',
  wastePercent: 'Waste percent',
  boardUnitPriceMinor: 'Board unit price',
  compoundUnitPriceMinor: 'Joint compound unit price',
  framingUnitPriceMinor: 'Framing unit price',
  rooms: 'House Studio rooms (or takeoff measurements)',
  measurements: 'Takeoff measurements (or House Studio rooms)',
};

// ---------------------------------------------------------------- sources

/** One room that fed the estimate, linked back to the stored house spec. */
export const DrywallRoomSourceSchema = z.object({
  roomId: z.string(),
  name: z.string(),
  kind: z.string(),
  level: z.number().int(),
  widthFt: z.number(),
  depthFt: z.number(),
  /** Perimeter in feet, from the stored room rectangle. */
  perimeterFt: z.number(),
  /** Floor area in square feet, from the stored room rectangle. */
  floorAreaSqFt: z.number(),
  /** Wall area in square feet. Null when wall height was not entered. */
  wallAreaSqFt: z.number().nullable(),
  /** Ceiling area counted toward board. Null when ceilings are excluded. */
  ceilingAreaSqFt: z.number().nullable(),
});
export type DrywallRoomSource = z.infer<typeof DrywallRoomSourceSchema>;

/** One takeoff measurement that fed the estimate, linked by id. */
export const DrywallMeasurementSourceSchema = z.object({
  measurementId: UuidSchema,
  label: z.string(),
  kind: z.string(),
  unit: z.string(),
  /** Stored quantity. Null when the sheet was never calibrated. */
  quantity: z.number().nullable(),
  trade: z.string().nullable(),
});
export type DrywallMeasurementSource = z.infer<typeof DrywallMeasurementSourceSchema>;

export const DrywallSourcesSchema = z.object({
  studioHouseId: UuidSchema.nullable(),
  studioHouseName: z.string().nullable(),
  takeoffProjectId: UuidSchema.nullable(),
  rooms: z.array(DrywallRoomSourceSchema),
  measurements: z.array(DrywallMeasurementSourceSchema),
});
export type DrywallSources = z.infer<typeof DrywallSourcesSchema>;

// ---------------------------------------------------------------- results

export const DrywallResultLineSchema = z.object({
  materialKey: DrywallMaterialKeySchema,
  label: z.string(),
  unit: z.string(),
  /** Computed quantity (rounded up to whole units). Null when an input is missing. */
  quantity: z.number().nullable(),
  /** Quantity before rounding up, for transparency. Null when missing. */
  quantityExact: z.number().nullable(),
  /** Basis in plain words, for example "wall area + ceiling area with waste". */
  basis: z.string(),
  /** Entered unit price. Null = price missing. */
  unitPriceMinor: z.number().int().nullable(),
  /** quantity × unit price. Null when either side is missing. */
  totalMinor: z.number().int().nullable(),
});
export type DrywallResultLine = z.infer<typeof DrywallResultLineSchema>;

export const DrywallResultsSchema = z.object({
  /** Total board area (walls + ceilings + takeoff area) before waste. Null when unknown. */
  boardAreaSqFt: z.number().nullable(),
  /** Total wall length before waste. Null when unknown. */
  wallLengthFt: z.number().nullable(),
  lines: z.array(DrywallResultLineSchema),
  /** Sum of priced lines only. Null when no line is priced. */
  pricedTotalMinor: z.number().int().nullable(),
  /** True when every line with a quantity also has an entered price. */
  fullyPriced: z.boolean(),
});
export type DrywallResults = z.infer<typeof DrywallResultsSchema>;

// ---------------------------------------------------------------- estimate

export const DrywallEstimateSchema = z.object({
  id: UuidSchema,
  jobId: UuidSchema,
  jobNumber: z.string(),
  jobTitle: z.string(),
  label: z.string(),
  status: DrywallEstimateStatusSchema,
  inputs: DrywallInputsSchema,
  sources: DrywallSourcesSchema,
  results: DrywallResultsSchema,
  /** Names of inputs still missing, in plain words. Empty when complete. */
  missingInputs: z.array(z.string()),
  /** The original purchase order this estimate is tied to, when linked. */
  supplierOrderId: UuidSchema.nullable(),
  /** Draft invoice created on completion. Null until completed. */
  invoiceId: UuidSchema.nullable(),
  invoiceNumber: z.string().nullable(),
  completedAt: IsoDateTimeSchema.nullable(),
  completedByUserId: UuidSchema.nullable(),
  currency: CurrencyCodeSchema,
  revision: z.number().int(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type DrywallEstimate = z.infer<typeof DrywallEstimateSchema>;

export const CreateDrywallEstimateRequestSchema = z.object({
  jobId: UuidSchema,
  label: z.string().trim().min(1).max(200),
  /** House Studio house whose stored rooms feed the estimate. */
  studioHouseId: UuidSchema.nullable().optional(),
  /** Plan-takeoff project whose active measurements feed the estimate. */
  takeoffProjectId: UuidSchema.nullable().optional(),
  /** Limit takeoff input to these measurement ids. Empty/absent = all active. */
  measurementIds: z.array(UuidSchema).max(200).optional(),
  inputs: DrywallInputsSchema,
  supplierOrderId: UuidSchema.nullable().optional(),
});
export type CreateDrywallEstimateRequest = z.infer<typeof CreateDrywallEstimateRequestSchema>;

export const UpdateDrywallEstimateRequestSchema = z.object({
  label: z.string().trim().min(1).max(200).optional(),
  inputs: DrywallInputsSchema.optional(),
  supplierOrderId: UuidSchema.nullable().optional(),
});
export type UpdateDrywallEstimateRequest = z.infer<typeof UpdateDrywallEstimateRequestSchema>;

// ---------------------------------------------------------------- inventory

export const DrywallReceiptSchema = z.object({
  id: UuidSchema,
  estimateId: UuidSchema,
  jobId: UuidSchema,
  supplierOrderId: UuidSchema.nullable(),
  materialKey: DrywallMaterialKeySchema,
  quantity: z.number(),
  unit: z.string(),
  receivedOn: IsoDateSchema,
  note: z.string().nullable(),
  enteredByUserId: UuidSchema.nullable(),
  createdAt: IsoDateTimeSchema,
});
export type DrywallReceipt = z.infer<typeof DrywallReceiptSchema>;

export const CreateDrywallReceiptRequestSchema = z.object({
  materialKey: DrywallMaterialKeySchema,
  quantity: z.number().positive().max(1000000),
  unit: z.string().trim().min(1).max(40),
  receivedOn: IsoDateSchema,
  supplierOrderId: UuidSchema.nullable().optional(),
  note: z.string().trim().max(2000).nullable().optional(),
});
export type CreateDrywallReceiptRequest = z.infer<typeof CreateDrywallReceiptRequestSchema>;

/** One material row in the job-site inventory view. */
export const DrywallInventoryLineSchema = z.object({
  materialKey: DrywallMaterialKeySchema,
  label: z.string(),
  unit: z.string(),
  /** Estimated quantity needed. Null when the estimate is incomplete. */
  needed: z.number().nullable(),
  /** Ordered quantity from stored PO lines matched to this material. */
  ordered: z.number(),
  /** On-site quantity from entered receipts. */
  onSite: z.number(),
  /** needed − onSite. Null when needed is unknown. Never negative. */
  stillNeeded: z.number().nullable(),
});
export type DrywallInventoryLine = z.infer<typeof DrywallInventoryLineSchema>;

/** A stored PO line that matched no drywall material, shown for honesty. */
export const DrywallUnmatchedPoLineSchema = z.object({
  supplierOrderId: UuidSchema,
  supplierName: z.string(),
  reference: z.string().nullable(),
  label: z.string(),
  quantity: z.number(),
  unit: z.string(),
});
export type DrywallUnmatchedPoLine = z.infer<typeof DrywallUnmatchedPoLineSchema>;

export const DrywallInventorySchema = z.object({
  estimateId: UuidSchema,
  jobId: UuidSchema,
  lines: z.array(DrywallInventoryLineSchema),
  receipts: z.array(DrywallReceiptSchema),
  unmatchedPoLines: z.array(DrywallUnmatchedPoLineSchema),
  /** Plain notes about what could not be matched or computed. */
  notes: z.array(z.string()),
});
export type DrywallInventory = z.infer<typeof DrywallInventorySchema>;

// ---------------------------------------------------------------- deliveries

export const DrywallDeliveryMaterialSchema = z.object({
  materialKey: DrywallMaterialKeySchema,
  quantity: z.number().positive().max(1000000),
  unit: z.string().trim().min(1).max(40),
});
export type DrywallDeliveryMaterial = z.infer<typeof DrywallDeliveryMaterialSchema>;

export const DrywallDeliverySchema = z.object({
  id: UuidSchema,
  estimateId: UuidSchema,
  jobId: UuidSchema,
  scheduleTaskId: UuidSchema.nullable(),
  scheduleTaskTitle: z.string().nullable(),
  /** Stored schedule dates for the linked task, when linked. */
  taskStartsOn: IsoDateSchema.nullable(),
  taskEndsOn: IsoDateSchema.nullable(),
  supplierOrderId: UuidSchema.nullable(),
  label: z.string(),
  plannedOn: IsoDateSchema,
  materials: z.array(DrywallDeliveryMaterialSchema),
  status: DrywallDeliveryStatusSchema,
  deliveredOn: IsoDateSchema.nullable(),
  note: z.string().nullable(),
  /** Plain conflict flags, for example delivery before the crew task starts. */
  flags: z.array(z.string()),
  revision: z.number().int(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type DrywallDelivery = z.infer<typeof DrywallDeliverySchema>;

export const CreateDrywallDeliveryRequestSchema = z.object({
  label: z.string().trim().min(1).max(200),
  plannedOn: IsoDateSchema,
  scheduleTaskId: UuidSchema.nullable().optional(),
  supplierOrderId: UuidSchema.nullable().optional(),
  materials: z.array(DrywallDeliveryMaterialSchema).min(1).max(50),
  note: z.string().trim().max(2000).nullable().optional(),
});
export type CreateDrywallDeliveryRequest = z.infer<typeof CreateDrywallDeliveryRequestSchema>;

export const UpdateDrywallDeliveryRequestSchema = z.object({
  label: z.string().trim().min(1).max(200).optional(),
  plannedOn: IsoDateSchema.optional(),
  scheduleTaskId: UuidSchema.nullable().optional(),
  supplierOrderId: UuidSchema.nullable().optional(),
  materials: z.array(DrywallDeliveryMaterialSchema).min(1).max(50).optional(),
  status: DrywallDeliveryStatusSchema.optional(),
  deliveredOn: IsoDateSchema.nullable().optional(),
  note: z.string().trim().max(2000).nullable().optional(),
});
export type UpdateDrywallDeliveryRequest = z.infer<typeof UpdateDrywallDeliveryRequestSchema>;

/** A stored schedule task offered as a delivery anchor. */
export const DrywallScheduleTaskOptionSchema = z.object({
  id: UuidSchema,
  title: z.string(),
  startsOn: IsoDateSchema,
  endsOn: IsoDateSchema,
  status: z.string(),
  trade: z.string().nullable(),
  crewId: UuidSchema.nullable(),
});
export type DrywallScheduleTaskOption = z.infer<typeof DrywallScheduleTaskOptionSchema>;

// ---------------------------------------------------------------- completion

export const DrywallCompleteResultSchema = z.object({
  estimate: DrywallEstimateSchema,
  /** The draft invoice created (or the one already created). */
  invoiceId: UuidSchema,
  invoiceNumber: z.string(),
  /** True when this call created the invoice; false when it already existed. */
  created: z.boolean(),
});
export type DrywallCompleteResult = z.infer<typeof DrywallCompleteResultSchema>;

export const DrywallEstimateListSchema = z.object({ items: z.array(DrywallEstimateSchema) });
export const DrywallDeliveryListSchema = z.object({ items: z.array(DrywallDeliverySchema) });
export const DrywallScheduleTaskOptionListSchema = z.object({
  items: z.array(DrywallScheduleTaskOptionSchema),
});
