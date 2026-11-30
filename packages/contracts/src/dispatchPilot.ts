// Dispatch Pilot contracts (0122): dispatcher-approved ready-mix dispatch
// for one plant, on top of the existing concrete dispatch (0097). Every
// scheduling input is a dispatcher-entered estimate — there is no GPS or
// telematics provider, so projections are labeled estimates, never live
// tracking. AI only explains scheduler facts; recommendations work without it.
import { z } from 'zod';
import { UuidSchema } from './common';

export const TruckDispatchStatusSchema = z.enum(['available', 'unavailable', 'out_of_service']);
export type TruckDispatchStatus = z.infer<typeof TruckDispatchStatusSchema>;

export const PlantSchema = z.object({
  id: UuidSchema,
  name: z.string(),
  loadingMinutesPerLoad: z.number().int().nullable(),
  plantDelayMinutes: z.number().int(),
  active: z.boolean(),
  revision: z.number().int(),
  updatedAt: z.string(),
});
export type Plant = z.infer<typeof PlantSchema>;

export const CreatePlantRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
  loadingMinutesPerLoad: z.number().int().min(0).max(1440).nullable().optional(),
});

export const UpdatePlantRequestSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  loadingMinutesPerLoad: z.number().int().min(0).max(1440).nullable().optional(),
  plantDelayMinutes: z.number().int().min(0).max(10080).optional(),
  active: z.boolean().optional(),
});

export const PlantMixSchema = z.object({
  mixDesignId: UuidSchema,
  mixName: z.string(),
  available: z.boolean(),
});

export const SetPlantMixRequestSchema = z.object({
  mixDesignId: UuidSchema,
  available: z.boolean(),
});

export const TruckProfileSchema = z.object({
  truckAssetId: UuidSchema,
  truckName: z.string(),
  identifier: z.string().nullable(),
  fleetStatus: z.string(),
  capacityYards: z.number().nullable(),
  homePlantId: UuidSchema.nullable(),
  dispatchStatus: TruckDispatchStatusSchema,
  availableFrom: z.string().nullable(),
  locationLabel: z.string().nullable(),
  emptyTravelMinutes: z.number().int().nullable(),
  driverName: z.string().nullable(),
  isSample: z.boolean(),
  updatedAt: z.string().nullable(),
  /** Latest device telemetry when a real device has reported; null otherwise. */
  telemetry: z
    .object({
      connected: z.boolean(),
      lastSeenAt: z.string().nullable(),
      adapterKind: z.string().nullable(),
      latitude: z.number().nullable(),
      longitude: z.number().nullable(),
      speedKmh: z.number().nullable(),
      drumDirection: z.string().nullable(),
      engineHours: z.number().nullable(),
      /** Seconds since the last report; null when never reported. */
      ageSeconds: z.number().int().nullable(),
    })
    .nullable()
    .optional(),
  enteredEngineHours: z.number().nullable().optional(),
  enteredDrumHours: z.number().nullable().optional(),
  /** Uncleared DVIR defect gates this truck out of the scheduler. */
  dvirDefectOpen: z.boolean().optional(),
});
export type TruckProfile = z.infer<typeof TruckProfileSchema>;

export const UpsertTruckProfileRequestSchema = z.object({
  capacityYards: z.number().positive().max(1000).nullable().optional(),
  homePlantId: UuidSchema.nullable().optional(),
  dispatchStatus: TruckDispatchStatusSchema.optional(),
  availableFrom: z.iso.datetime().nullable().optional(),
  locationLabel: z.string().trim().max(200).nullable().optional(),
  emptyTravelMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  driverName: z.string().trim().max(120).nullable().optional(),
  enteredEngineHours: z.number().min(0).nullable().optional(),
  enteredDrumHours: z.number().min(0).nullable().optional(),
});

export const PilotOrderSchema = z.object({
  id: UuidSchema,
  jobId: UuidSchema,
  jobNumber: z.string(),
  jobTitle: z.string(),
  mixDesignId: UuidSchema,
  mixName: z.string(),
  pourLocation: z.string(),
  volumeYards: z.number(),
  requestedOn: z.string(),
  windowStartAt: z.string().nullable(),
  windowEndAt: z.string().nullable(),
  spacingMinutes: z.number().int().nullable(),
  travelMinutes: z.number().int().nullable(),
  delayMinutes: z.number().int(),
  /** Org-entered discharge limit from batch time (ASTM C94 reference: 90 min). */
  dischargeLimitMinutes: z.number().int().nullable().optional(),
  waitRateMinorPerHour: z.number().int().nullable().optional(),
  plantId: UuidSchema.nullable(),
  status: z.string(),
  isSample: z.boolean(),
  updatedAt: z.string(),
});
export type PilotOrder = z.infer<typeof PilotOrderSchema>;

export const UpdatePilotOrderRequestSchema = z.object({
  plantId: UuidSchema.nullable().optional(),
  windowStartAt: z.iso.datetime().nullable().optional(),
  windowEndAt: z.iso.datetime().nullable().optional(),
  spacingMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  travelMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  dischargeLimitMinutes: z.number().int().min(1).max(1440).nullable().optional(),
  waitRateMinorPerHour: z.number().int().min(0).nullable().optional(),
});

export const PilotLoadSchema = z.object({
  id: UuidSchema,
  orderId: UuidSchema,
  truckAssetId: UuidSchema.nullable(),
  truckName: z.string().nullable(),
  driverName: z.string().nullable(),
  batchTime: z.string().nullable(),
  requestedArrivalAt: z.string().nullable(),
  yardsLoaded: z.number().nullable(),
  yardsDelivered: z.number().nullable(),
  ticketNumber: z.string().nullable(),
  status: z.string(),
  delayMinutes: z.number().int(),
  assignedAt: z.string().nullable(),
  isSample: z.boolean(),
  /** Projection from dispatcher-entered estimates; null when inputs are missing. */
  projectedArrivalAt: z.string().nullable(),
  projectedLatenessMinutes: z.number().int().nullable(),
  atRisk: z.boolean(),
  riskReasons: z.array(z.string()),
  /** Time-since-batch vs the org-entered discharge limit, when both are known. */
  batchClock: z
    .object({
      batchTime: z.string(),
      limitMinutes: z.number().int(),
      elapsedMinutes: z.number().int(),
      remainingMinutes: z.number().int(),
      state: z.enum(['ok', 'near_limit', 'past_limit']),
    })
    .nullable()
    .optional(),
  drumRevolutions: z.number().nullable().optional(),
  /** Latest quality measurement out-of-spec flag (0124); null = no measurement. */
  qualityOutOfSpec: z.boolean().nullable().optional(),
  qualityReasons: z.array(z.string()).optional(),
  waterAddedEvents: z
    .array(
      z.object({
        at: z.string(),
        liters: z.number(),
        source: z.enum(['device', 'driver_entered', 'dispatcher_entered']),
      }),
    )
    .optional(),
  updatedAt: z.string(),
});
export type PilotLoad = z.infer<typeof PilotLoadSchema>;

export const CreatePilotLoadRequestSchema = z.object({
  requestedArrivalAt: z.iso.datetime().nullable().optional(),
  yardsLoaded: z.number().min(0).max(100000).nullable().optional(),
  ticketNumber: z.string().trim().max(60).nullable().optional(),
  driverName: z.string().trim().max(120).nullable().optional(),
});

export const DataFreshnessSchema = z.object({
  plantUpdatedAt: z.string().nullable(),
  trucksUpdatedAt: z.string().nullable(),
  ordersUpdatedAt: z.string().nullable(),
  loadsUpdatedAt: z.string().nullable(),
  generatedAt: z.string(),
  /** Scheduling inputs are dispatcher-entered estimates, not live GPS/telematics. */
  estimateNotice: z.string(),
});

export const PilotBoardResponseSchema = z.object({
  date: z.string(),
  plant: PlantSchema.nullable(),
  plantMixes: z.array(PlantMixSchema),
  trucks: z.array(TruckProfileSchema),
  orders: z.array(PilotOrderSchema),
  loads: z.array(PilotLoadSchema),
  freshness: DataFreshnessSchema,
});
export type PilotBoardResponse = z.infer<typeof PilotBoardResponseSchema>;

export const RecommendationSchema = z.object({
  truckAssetId: UuidSchema,
  truckName: z.string(),
  projectedBatchStartAt: z.string(),
  projectedArrivalAt: z.string(),
  projectedLatenessMinutes: z.number().int(),
  emptyTravelMinutes: z.number().int().nullable(),
  notes: z.array(z.string()),
});

export const IneligibleTruckSchema = z.object({
  truckAssetId: UuidSchema,
  truckName: z.string(),
  reasons: z.array(z.string()),
});

export const RecommendationsResponseSchema = z.object({
  loadId: UuidSchema,
  eligible: z.array(RecommendationSchema),
  ineligible: z.array(IneligibleTruckSchema),
  /** Plant-level blockers that apply to every truck (mix unavailable, missing inputs). */
  plantReasons: z.array(z.string()),
  /** Explicit insufficient-data notes — missing inputs are never silently defaulted. */
  insufficientData: z.array(z.string()),
  freshness: DataFreshnessSchema,
});
export type RecommendationsResponse = z.infer<typeof RecommendationsResponseSchema>;

export const AssignLoadRequestSchema = z.object({
  truckAssetId: UuidSchema.nullable(),
  /** Must be true: a recommendation is never saved without dispatcher approval. */
  approve: z.literal(true),
  /** Required when saving a truck the scheduler did not rank eligible. */
  override: z.boolean().default(false),
  reason: z.string().trim().max(1000).nullable().optional(),
});

export const RecordDelayRequestSchema = z.object({
  delayMinutes: z.number().int().min(0).max(10080),
  reason: z.string().trim().max(1000).nullable().optional(),
});

export const SetTruckStatusRequestSchema = z.object({
  dispatchStatus: TruckDispatchStatusSchema,
  availableFrom: z.iso.datetime().nullable().optional(),
  reason: z.string().trim().max(1000).nullable().optional(),
});

export const CsvImportKindSchema = z.enum(['orders', 'trucks']);

export const CsvImportRequestSchema = z.object({
  kind: CsvImportKindSchema,
  csv: z.string().min(1).max(200_000),
});

export const CsvRowResultSchema = z.object({
  line: z.number().int(),
  valid: z.boolean(),
  errors: z.array(z.string()),
  /** Parsed row values (strings as entered) for preview display. */
  values: z.record(z.string(), z.string()),
});

export const CsvPreviewResponseSchema = z.object({
  kind: CsvImportKindSchema,
  columns: z.array(z.string()),
  rows: z.array(CsvRowResultSchema),
  validCount: z.number().int(),
  invalidCount: z.number().int(),
});
export type CsvPreviewResponse = z.infer<typeof CsvPreviewResponseSchema>;

export const CsvConfirmResponseSchema = z.object({
  kind: CsvImportKindSchema,
  savedCount: z.number().int(),
  rows: z.array(CsvRowResultSchema),
});
export type CsvConfirmResponse = z.infer<typeof CsvConfirmResponseSchema>;

export const ExplainResponseSchema = z.object({
  loadId: UuidSchema,
  aiConnected: z.boolean(),
  /** AI-written explanation of the scheduler facts, or null when no AI is configured. */
  explanation: z.string().nullable(),
  message: z.string(),
  recommendations: RecommendationsResponseSchema,
});
export type ExplainResponse = z.infer<typeof ExplainResponseSchema>;

export const SampleDataRequestSchema = z.object({
  jobId: UuidSchema,
  mixDesignId: UuidSchema,
  /** ISO date the sample orders are requested on. */
  requestedOn: z.iso.date(),
});

export const SampleDataResponseSchema = z.object({
  plantId: UuidSchema,
  truckAssetIds: z.array(UuidSchema),
  orderIds: z.array(UuidSchema),
  loadIds: z.array(UuidSchema),
  message: z.string(),
});
