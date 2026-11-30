// Mixer-truck telematics + dispatch parity tables (0123). Everything here is
// gated on real data: no registered/reported device means no telemetry rows.
// Manual dispatcher-entered values stay the source of truth until a real
// device reports; nothing in this file represents simulated tracking.
import { sql } from 'drizzle-orm';
import { boolean, date, integer, jsonb, text, uuid } from 'drizzle-orm/pg-core';
import { rateColumn, revisionColumn, tsColumn } from './_columns';
import { tenantTable } from './_tenant';
import { concreteLoads, concretePlants } from './concrete';
import { jobs } from './jobs';
import { fleetAssets } from './projectManagement';

export type AdapterKind = 'j1939_gateway' | 'obd2_light' | 'j1708_legacy' | 'oem_api' | 'aux_sensor' | 'manual';
export type ConnectorType =
  | '9pin_black_type1'
  | '9pin_green_type2'
  | '6pin'
  | '16pin_obd2'
  | 'rp1226'
  | 'oem_builtin'
  | 'aux_input'
  | 'none';
export type DeviceStatus = 'registered' | 'not_installed' | 'disabled';

export const truckDevices = tenantTable(
  'truck_devices',
  {
    truckAssetId: uuid('truck_asset_id').notNull(),
    adapterKind: text('adapter_kind').$type<AdapterKind>().notNull(),
    connectorType: text('connector_type').$type<ConnectorType>().notNull(),
    protocol: text('protocol'),
    serial: text('serial'),
    installedOn: date('installed_on'),
    status: text('status').$type<DeviceStatus>().notNull().default('not_installed'),
    /** SHA-256 hash of the per-device ingestion key (shown once at creation). */
    apiKeyHash: text('api_key_hash'),
    lastSeenAt: tsColumn('last_seen_at'),
    revision: revisionColumn(),
  },
  (t, h) => [h.fk('truckAssetId', () => fleetAssets, 'cascade'), h.idx('orgId', 'truckAssetId')],
);

export type DrumDirection = 'mixing' | 'discharging' | 'stopped' | 'unknown';

/** One canonical normalized truck report. Every signal is nullable. */
export const truckTelemetry = tenantTable(
  'truck_telemetry',
  {
    deviceId: uuid('device_id'),
    truckAssetId: uuid('truck_asset_id').notNull(),
    adapterKind: text('adapter_kind').$type<AdapterKind>().notNull(),
    reportedAt: tsColumn('reported_at').notNull(),
    latitude: rateColumn('latitude'),
    longitude: rateColumn('longitude'),
    speedKmh: rateColumn('speed_kmh'),
    engineRpm: rateColumn('engine_rpm'),
    engineHours: rateColumn('engine_hours'),
    fuelLevelPct: rateColumn('fuel_level_pct'),
    odometerKm: rateColumn('odometer_km'),
    /** [{spn, fmi}] J1939 faults or [{dtc}] OBD-II codes, as reported. */
    faultCodes: jsonb('fault_codes').notNull().default(sql`'[]'::jsonb`),
    drumRpm: rateColumn('drum_rpm'),
    drumDirection: text('drum_direction').$type<DrumDirection>(),
    drumRevolutions: rateColumn('drum_revolutions'),
    hydraulicPressure: rateColumn('hydraulic_pressure'),
    waterAddedLiters: rateColumn('water_added_liters'),
    ptoOn: boolean('pto_on'),
    ambientTempC: rateColumn('ambient_temp_c'),
    /** Original device/vendor payload, retained verbatim. */
    rawPayload: jsonb('raw_payload').notNull().default(sql`'{}'::jsonb`),
  },
  (t, h) => [
    h.fk('deviceId', () => truckDevices),
    h.fk('truckAssetId', () => fleetAssets, 'cascade'),
    h.idx('orgId', 'truckAssetId', 'reportedAt'),
  ],
);

/** Driver events exist ONLY when a real device reports them. Never simulated. */
export const driverEvents = tenantTable(
  'driver_events',
  {
    deviceId: uuid('device_id'),
    truckAssetId: uuid('truck_asset_id').notNull(),
    eventType: text('event_type')
      .$type<'speeding' | 'harsh_braking' | 'harsh_acceleration' | 'harsh_cornering' | 'other'>()
      .notNull(),
    occurredAt: tsColumn('occurred_at').notNull(),
    value: rateColumn('value'),
    rawPayload: jsonb('raw_payload').notNull().default(sql`'{}'::jsonb`),
  },
  (t, h) => [
    h.fk('deviceId', () => truckDevices),
    h.fk('truckAssetId', () => fleetAssets, 'cascade'),
    h.idx('orgId', 'truckAssetId', 'occurredAt'),
  ],
);

export const geofenceZones = tenantTable(
  'geofence_zones',
  {
    name: text('name').notNull(),
    kind: text('kind').$type<'plant' | 'jobsite' | 'washout'>().notNull(),
    centerLatitude: rateColumn('center_latitude').notNull(),
    centerLongitude: rateColumn('center_longitude').notNull(),
    radiusMeters: integer('radius_meters').notNull(),
    plantId: uuid('plant_id'),
    jobId: uuid('job_id'),
    active: boolean('active').notNull().default(true),
    revision: revisionColumn(),
  },
  (t, h) => [h.fk('plantId', () => concretePlants), h.fk('jobId', () => jobs)],
);

export type LoadStage = 'loading' | 'travel' | 'arrival' | 'wait' | 'pour' | 'washout' | 'departure';

export const loadStageEvents = tenantTable(
  'load_stage_events',
  {
    loadId: uuid('load_id').notNull(),
    stage: text('stage').$type<LoadStage>().notNull(),
    occurredAt: tsColumn('occurred_at').notNull(),
    source: text('source').$type<'gps' | 'manual' | 'device'>().notNull(),
    zoneId: uuid('zone_id'),
    latitude: rateColumn('latitude'),
    longitude: rateColumn('longitude'),
    note: text('note'),
  },
  (t, h) => [
    h.fk('loadId', () => concreteLoads, 'cascade'),
    h.fk('zoneId', () => geofenceZones),
    h.idx('orgId', 'loadId', 'occurredAt'),
  ],
);

export const truckServiceItems = tenantTable(
  'truck_service_items',
  {
    truckAssetId: uuid('truck_asset_id').notNull(),
    name: text('name').notNull(),
    basis: text('basis').$type<'engine_hours' | 'drum_hours'>().notNull().default('engine_hours'),
    intervalHours: rateColumn('interval_hours').notNull(),
    lastDoneHours: rateColumn('last_done_hours'),
    lastDoneAt: tsColumn('last_done_at'),
    revision: revisionColumn(),
  },
  (t, h) => [h.fk('truckAssetId', () => fleetAssets, 'cascade'), h.idx('orgId', 'truckAssetId')],
);

export const dvirInspections = tenantTable(
  'dvir_inspections',
  {
    truckAssetId: uuid('truck_asset_id').notNull(),
    inspectionDate: date('inspection_date').notNull(),
    kind: text('kind').$type<'pre_trip' | 'post_trip'>().notNull(),
    inspectorName: text('inspector_name'),
    /** [{key, label, status: 'ok'|'defect'|'na', note}] mixer-specific checklist. */
    items: jsonb('items').notNull().default(sql`'[]'::jsonb`),
    defectsFound: boolean('defects_found').notNull().default(false),
    clearedAt: tsColumn('cleared_at'),
    clearedByUserId: uuid('cleared_by_user_id'),
    revision: revisionColumn(),
  },
  (t, h) => [h.fk('truckAssetId', () => fleetAssets, 'cascade'), h.idx('orgId', 'truckAssetId', 'inspectionDate')],
);
