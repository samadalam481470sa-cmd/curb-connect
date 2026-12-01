// Concrete live operations (0140): read models over stored dispatch,
// telematics, and quality records. Every value is either stored data or a
// labeled computation from stored data — null means "not recorded / not
// computable from stored data", never a guessed position, ETA, or reading.
import { z } from 'zod';
import { UuidSchema } from './common';

export const LiveOpsTruckSchema = z.object({
  truckAssetId: UuidSchema,
  truckName: z.string(),
  driverName: z.string().nullable(),
  dispatchStatus: z.string(),
  /** True only when a registered device has actually reported. */
  deviceConnected: z.boolean(),
  /** Latest reported position; null when no device reported one. Never guessed. */
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  speedKmh: z.number().nullable(),
  drumDirection: z.string().nullable(),
  lastSeenAt: z.string().nullable(),
  /** Dispatcher-entered location label (not GPS), when no position exists. */
  locationLabel: z.string().nullable(),
  activeLoadId: UuidSchema.nullable(),
  activeLoadStatus: z.string().nullable(),
});
export type LiveOpsTruck = z.infer<typeof LiveOpsTruckSchema>;

export const LiveOpsSiteSchema = z.object({
  orderId: UuidSchema,
  jobId: UuidSchema,
  jobNumber: z.string(),
  jobTitle: z.string(),
  pourLocation: z.string(),
  plantId: UuidSchema.nullable(),
  plantName: z.string().nullable(),
  status: z.string(),
  /** Geofence center when a jobsite zone is linked to this job; else null. */
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  zoneName: z.string().nullable(),
});
export type LiveOpsSite = z.infer<typeof LiveOpsSiteSchema>;

export const EtaBasisSchema = z.enum(['entered', 'requested_arrival', 'batch_plus_travel', 'none']);

export const LiveOpsLoadSchema = z.object({
  loadId: UuidSchema,
  orderId: UuidSchema,
  jobNumber: z.string(),
  pourLocation: z.string(),
  truckAssetId: UuidSchema.nullable(),
  truckName: z.string().nullable(),
  driverName: z.string().nullable(),
  status: z.string(),
  ticketNumber: z.string().nullable(),
  batchTime: z.string().nullable(),
  yardsLoaded: z.number().nullable(),
  yardsDelivered: z.number().nullable(),
  yardsReturned: z.number().nullable(),
  /** ETA only when computable from stored data; basis names the inputs. */
  etaAt: z.string().nullable(),
  etaBasis: EtaBasisSchema,
  enteredEta: z.string().nullable(),
  /** Latest stored slump with its source; sensor only when a device reported it. */
  latestSlumpIn: z.number().nullable(),
  latestSlumpSource: z.enum(['entered_test', 'sensor', 'estimate']).nullable(),
  latestWaterAddedGal: z.number().nullable(),
  latestWaterSource: z.enum(['entered_test', 'sensor', 'estimate']).nullable(),
});
export type LiveOpsLoad = z.infer<typeof LiveOpsLoadSchema>;

export const LiveOpsBoardSchema = z.object({
  date: z.string(),
  generatedAt: z.string(),
  trucks: z.array(LiveOpsTruckSchema),
  sites: z.array(LiveOpsSiteSchema),
  loads: z.array(LiveOpsLoadSchema),
  plants: z.array(z.object({ id: UuidSchema, name: z.string(), active: z.boolean() })),
  notes: z.array(z.string()),
});
export type LiveOpsBoard = z.infer<typeof LiveOpsBoardSchema>;

export const AttentionFlagKindSchema = z.enum([
  'water_added',
  'returned_concrete',
  'long_wait',
  'out_of_tolerance',
  'past_discharge_limit',
]);

export const AttentionFlagSchema = z.object({
  /** Deterministic key derived from the stored record; read state keys on it. */
  flagKey: z.string(),
  kind: AttentionFlagKindSchema,
  loadId: UuidSchema,
  orderId: UuidSchema,
  jobNumber: z.string(),
  pourLocation: z.string(),
  truckName: z.string().nullable(),
  /** Human-readable detail citing the stored values. */
  detail: z.string(),
  /** Where the flag came from (stored log/test/device), always shown. */
  source: z.string(),
  occurredAt: z.string().nullable(),
  read: z.boolean(),
  readAt: z.string().nullable(),
});
export type AttentionFlag = z.infer<typeof AttentionFlagSchema>;

export const AttentionResponseSchema = z.object({
  items: z.array(AttentionFlagSchema),
  unreadCount: z.number().int(),
  longWaitThresholdMinutes: z.number().int(),
});

export const MarkAttentionReadRequestSchema = z.object({
  flagKey: z.string().trim().min(1).max(200),
});

export const BackAtPlantRowSchema = z.object({
  truckAssetId: UuidSchema,
  truckName: z.string(),
  loadId: UuidSchema,
  jobNumber: z.string(),
  loadStatus: z.string(),
  /** Estimated plant return; null when stored data cannot support an estimate. */
  estimatedReturnAt: z.string().nullable(),
  estimateBasis: z.string().nullable(),
  /** Why no estimate exists, when estimatedReturnAt is null. */
  missingReason: z.string().nullable(),
  within60Minutes: z.boolean(),
});
export type BackAtPlantRow = z.infer<typeof BackAtPlantRowSchema>;

export const BackAtPlantResponseSchema = z.object({
  generatedAt: z.string(),
  items: z.array(BackAtPlantRowSchema),
  notes: z.array(z.string()),
});

export const SitePanelSchema = z.object({
  orderId: UuidSchema,
  jobId: UuidSchema,
  jobNumber: z.string(),
  jobTitle: z.string(),
  pourLocation: z.string(),
  plantName: z.string().nullable(),
  status: z.string(),
  volumeYardsOrdered: z.number(),
  yardsBatched: z.number(),
  yardsDelivered: z.number(),
  yardsReturned: z.number(),
  loadCount: z.number().int(),
  completedLoadCount: z.number().int(),
  trucksOnSite: z.array(z.object({ truckAssetId: UuidSchema, truckName: z.string(), loadStatus: z.string() })),
  nextArrivalAt: z.string().nullable(),
  nextArrivalBasis: EtaBasisSchema,
  averageCycleMinutes: z.number().nullable(),
});

export const PlantPanelSchema = z.object({
  plantId: UuidSchema.nullable(),
  plantName: z.string(),
  orderCount: z.number().int(),
  loadCount: z.number().int(),
  yardsBatched: z.number(),
  yardsDelivered: z.number(),
  yardsReturned: z.number(),
  trucksOnSiteCount: z.number().int(),
  nextArrivalAt: z.string().nullable(),
  averageCycleMinutes: z.number().nullable(),
});

export const PanelsResponseSchema = z.object({
  date: z.string(),
  plantCount: z.number().int(),
  /** True when the org has one plant (or none) — multi-plant rollup is then a single row. */
  singlePlant: z.boolean(),
  sites: z.array(SitePanelSchema),
  plants: z.array(PlantPanelSchema),
  notes: z.array(z.string()),
});

export const PeaksRowSchema = z.object({
  place: z.string(),
  placeKind: z.enum(['plant', 'site']),
  loadCount: z.number().int(),
  totalWaitMinutes: z.number().int().nullable(),
  loadsWithWaitData: z.number().int(),
  totalWaterAddedGal: z.number().nullable(),
  loadsWithWaterData: z.number().int(),
  totalReturnedYards: z.number().nullable(),
  incidentCount: z.number().int(),
});

export const PeaksResponseSchema = z.object({
  from: z.string(),
  to: z.string(),
  rows: z.array(PeaksRowSchema),
  notes: z.array(z.string()),
});

export const ReplayEventSchema = z.object({
  at: z.string(),
  kind: z.enum(['stage', 'telemetry', 'quality', 'load_status']),
  loadId: UuidSchema.nullable(),
  truckAssetId: UuidSchema.nullable(),
  truckName: z.string().nullable(),
  jobNumber: z.string().nullable(),
  label: z.string(),
  source: z.string(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
});

export const ReplayResponseSchema = z.object({
  date: z.string(),
  events: z.array(ReplayEventSchema),
  notes: z.array(z.string()),
});
