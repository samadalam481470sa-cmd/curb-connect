// Mixer-truck telematics + dispatch parity contracts (0123). Canonical
// telemetry is modeled on ISO 15143-3 (AEMP 2.0) signal names where they
// exist (location, cumulative operating hours, fuel, faults). Every signal
// is nullable: missing means the device did not report it — never defaulted.
import { z } from 'zod';
import { UuidSchema } from './common';

export const AdapterKindSchema = z.enum([
  'j1939_gateway',
  'obd2_light',
  'j1708_legacy',
  'oem_api',
  'aux_sensor',
  'manual',
]);
export type AdapterKind = z.infer<typeof AdapterKindSchema>;

export const ConnectorTypeSchema = z.enum([
  '9pin_black_type1',
  '9pin_green_type2',
  '6pin',
  '16pin_obd2',
  'rp1226',
  'oem_builtin',
  'aux_input',
  'none',
]);
export type ConnectorType = z.infer<typeof ConnectorTypeSchema>;

export const DeviceStatusSchema = z.enum(['registered', 'not_installed', 'disabled']);

export const FaultCodeSchema = z.object({
  /** J1939 Suspect Parameter Number, when reported as SPN+FMI. */
  spn: z.number().int().nullable().optional(),
  /** J1939 Failure Mode Identifier. */
  fmi: z.number().int().nullable().optional(),
  /** OBD-II diagnostic trouble code, when reported as DTC. */
  dtc: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
});

export const DrumDirectionSchema = z.enum(['mixing', 'discharging', 'stopped', 'unknown']);

/** Canonical normalized truck report. All signals nullable. */
export const CanonicalTelemetrySchema = z.object({
  reportedAt: z.iso.datetime(),
  latitude: z.number().min(-90).max(90).nullable(),
  longitude: z.number().min(-180).max(180).nullable(),
  speedKmh: z.number().min(0).nullable(),
  engineRpm: z.number().min(0).nullable(),
  /** ISO 15143-3 CumulativeOperatingHours equivalent. */
  engineHours: z.number().min(0).nullable(),
  fuelLevelPct: z.number().min(0).max(100).nullable(),
  odometerKm: z.number().min(0).nullable(),
  faultCodes: z.array(FaultCodeSchema),
  drumRpm: z.number().min(0).nullable(),
  drumDirection: DrumDirectionSchema.nullable(),
  drumRevolutions: z.number().min(0).nullable(),
  hydraulicPressure: z.number().min(0).nullable(),
  waterAddedLiters: z.number().min(0).nullable(),
  ptoOn: z.boolean().nullable(),
  ambientTempC: z.number().nullable(),
});
export type CanonicalTelemetry = z.infer<typeof CanonicalTelemetrySchema>;

export const TruckDeviceSchema = z.object({
  id: UuidSchema,
  truckAssetId: UuidSchema,
  truckName: z.string(),
  adapterKind: AdapterKindSchema,
  connectorType: ConnectorTypeSchema,
  protocol: z.string().nullable(),
  serial: z.string().nullable(),
  installedOn: z.string().nullable(),
  status: DeviceStatusSchema,
  hasApiKey: z.boolean(),
  lastSeenAt: z.string().nullable(),
  /** True only when a device is registered AND has actually reported. */
  connected: z.boolean(),
  revision: z.number().int(),
});
export type TruckDevice = z.infer<typeof TruckDeviceSchema>;

export const CreateDeviceRequestSchema = z.object({
  truckAssetId: UuidSchema,
  adapterKind: AdapterKindSchema,
  connectorType: ConnectorTypeSchema,
  protocol: z.string().trim().max(60).nullable().optional(),
  serial: z.string().trim().max(120).nullable().optional(),
  installedOn: z.iso.date().nullable().optional(),
  status: DeviceStatusSchema.default('not_installed'),
});

export const UpdateDeviceRequestSchema = z.object({
  adapterKind: AdapterKindSchema.optional(),
  connectorType: ConnectorTypeSchema.optional(),
  protocol: z.string().trim().max(60).nullable().optional(),
  serial: z.string().trim().max(120).nullable().optional(),
  installedOn: z.iso.date().nullable().optional(),
  status: DeviceStatusSchema.optional(),
});

export const DeviceCreatedResponseSchema = z.object({
  device: TruckDeviceSchema,
  /** Shown once. Store it in the gateway; only a hash is kept server-side. */
  apiKey: z.string(),
});

export const TelemetryRecordSchema = CanonicalTelemetrySchema.extend({
  id: UuidSchema,
  truckAssetId: UuidSchema,
  deviceId: UuidSchema.nullable(),
  adapterKind: AdapterKindSchema,
  receivedAt: z.string(),
});
export type TelemetryRecord = z.infer<typeof TelemetryRecordSchema>;

export const IngestRequestSchema = z.object({
  adapterKind: AdapterKindSchema,
  /** Device/vendor payload in that adapter's shape; normalized server-side. */
  payload: z.record(z.string(), z.unknown()),
});

export const IngestResponseSchema = z.object({
  accepted: z.boolean(),
  telemetryId: UuidSchema,
  stageEventsCreated: z.number().int(),
});

export const GeofenceZoneSchema = z.object({
  id: UuidSchema,
  name: z.string(),
  kind: z.enum(['plant', 'jobsite', 'washout']),
  centerLatitude: z.number(),
  centerLongitude: z.number(),
  radiusMeters: z.number().int(),
  plantId: UuidSchema.nullable(),
  jobId: UuidSchema.nullable(),
  active: z.boolean(),
});

export const CreateZoneRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(['plant', 'jobsite', 'washout']),
  centerLatitude: z.number().min(-90).max(90),
  centerLongitude: z.number().min(-180).max(180),
  radiusMeters: z.number().int().min(10).max(100000),
  plantId: UuidSchema.nullable().optional(),
  jobId: UuidSchema.nullable().optional(),
});

export const LoadStageSchema = z.enum(['loading', 'travel', 'arrival', 'wait', 'pour', 'washout', 'departure']);

export const StageEventSchema = z.object({
  id: UuidSchema,
  loadId: UuidSchema,
  stage: LoadStageSchema,
  occurredAt: z.string(),
  source: z.enum(['gps', 'manual', 'device']),
  zoneId: UuidSchema.nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  note: z.string().nullable(),
});

export const CreateStageEventRequestSchema = z.object({
  stage: LoadStageSchema,
  occurredAt: z.iso.datetime(),
  note: z.string().trim().max(500).nullable().optional(),
});

export const BatchClockSchema = z.object({
  batchTime: z.string(),
  limitMinutes: z.number().int(),
  elapsedMinutes: z.number().int(),
  remainingMinutes: z.number().int(),
  state: z.enum(['ok', 'near_limit', 'past_limit']),
});

export const WaterEventSchema = z.object({
  at: z.string(),
  liters: z.number(),
  source: z.enum(['device', 'driver_entered', 'dispatcher_entered']),
});

export const AddWaterEventRequestSchema = z.object({
  liters: z.number().positive().max(100000),
  at: z.iso.datetime().optional(),
  source: z.enum(['driver_entered', 'dispatcher_entered']).default('dispatcher_entered'),
});

export const WaitCycleRowSchema = z.object({
  loadId: UuidSchema,
  orderId: UuidSchema,
  jobNumber: z.string(),
  pourLocation: z.string(),
  waitMinutes: z.number().int().nullable(),
  cycleMinutes: z.number().int().nullable(),
  /** waitMinutes × contractor-entered rate; null when no rate is entered. */
  waitChargeMinor: z.number().int().nullable(),
});

export const ServiceItemSchema = z.object({
  id: UuidSchema,
  truckAssetId: UuidSchema,
  truckName: z.string(),
  name: z.string(),
  basis: z.enum(['engine_hours', 'drum_hours']),
  intervalHours: z.number(),
  lastDoneHours: z.number().nullable(),
  lastDoneAt: z.string().nullable(),
  /** Latest known hours and where they came from. Null = not reported/entered. */
  currentHours: z.number().nullable(),
  currentHoursSource: z.enum(['telemetry', 'entered', 'unknown']),
  due: z.boolean(),
  hoursRemaining: z.number().nullable(),
});

export const CreateServiceItemRequestSchema = z.object({
  truckAssetId: UuidSchema,
  name: z.string().trim().min(1).max(120),
  basis: z.enum(['engine_hours', 'drum_hours']).default('engine_hours'),
  intervalHours: z.number().positive().max(1000000),
  lastDoneHours: z.number().min(0).nullable().optional(),
  lastDoneAt: z.iso.datetime().nullable().optional(),
});

export const MIXER_DVIR_ITEMS = [
  { key: 'drum_rollers', label: 'Drum rollers / raceway' },
  { key: 'chute_lock', label: 'Chute lock & chute condition' },
  { key: 'hydraulic_discharge', label: 'Hydraulic drum drive / discharge' },
  { key: 'water_tank', label: 'Water tank & spray bar' },
  { key: 'washout', label: 'Washout / drum cleanliness' },
  { key: 'lights', label: 'Lights & reflectors' },
  { key: 'tires', label: 'Tires & wheels' },
  { key: 'brakes', label: 'Brakes' },
  { key: 'leaks', label: 'Fluid leaks' },
  { key: 'safety', label: 'Safety equipment (cones, extinguisher)' },
] as const;

export const DvirItemSchema = z.object({
  key: z.string(),
  label: z.string(),
  status: z.enum(['ok', 'defect', 'na']),
  note: z.string().nullable().optional(),
});

export const DvirInspectionSchema = z.object({
  id: UuidSchema,
  truckAssetId: UuidSchema,
  truckName: z.string(),
  inspectionDate: z.string(),
  kind: z.enum(['pre_trip', 'post_trip']),
  inspectorName: z.string().nullable(),
  items: z.array(DvirItemSchema),
  defectsFound: z.boolean(),
  clearedAt: z.string().nullable(),
});

export const CreateDvirRequestSchema = z.object({
  truckAssetId: UuidSchema,
  inspectionDate: z.iso.date(),
  kind: z.enum(['pre_trip', 'post_trip']),
  inspectorName: z.string().trim().max(120).nullable().optional(),
  items: z.array(DvirItemSchema).min(1).max(30),
});

export const PourVerificationSchema = z.object({
  loadId: UuidSchema,
  arrivalAt: z.string().nullable(),
  pourStartAt: z.string().nullable(),
  pourCompleteAt: z.string().nullable(),
  departureAt: z.string().nullable(),
  gps: z
    .object({ latitude: z.number(), longitude: z.number(), source: z.string() })
    .nullable(),
  photoRefs: z.array(z.object({ label: z.string(), reference: z.string() })),
  stageEvents: z.array(StageEventSchema),
  drumRevolutions: z.number().nullable(),
  waterAddedEvents: z.array(WaterEventSchema),
});

export const DriverEventSchema = z.object({
  id: UuidSchema,
  truckAssetId: UuidSchema,
  truckName: z.string(),
  eventType: z.enum(['speeding', 'harsh_braking', 'harsh_acceleration', 'harsh_cornering', 'other']),
  occurredAt: z.string(),
  value: z.number().nullable(),
});
