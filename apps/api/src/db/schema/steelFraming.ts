// Tables owned by the `steelFraming` module: steel frame/panel tracking,
// production logs, material forecasts, load manifests with signed delivery
// dockets, and the machine registry. Every quantity is contractor-entered —
// NULL means not entered, never defaulted or invented. Machine monitoring is
// gated: the registry records machines and their entered capacity, but no
// roll-former feed is connected, so connection_state stays 'not_connected'
// and no readings are stored.
import { sql } from 'drizzle-orm';
import { date, integer, jsonb, numeric, text, uuid } from 'drizzle-orm/pg-core';
import { revisionColumn, tsColumn } from './_columns';
import { tenantTable } from './_tenant';
import { studioHouses } from './homeBuilder';
import { crews, jobs } from './jobs';
import { landHouses } from './landManagement';
import { planTakeoffProjects } from './planTakeoff';
import { fleetAssets, scheduleTasks } from './projectManagement';

export type SteelFrameStage =
  | 'not_fabricated'
  | 'fabricated'
  | 'loaded'
  | 'delivered'
  | 'installed';

export type SteelFrameKind =
  | 'wall_panel'
  | 'roof_truss'
  | 'floor_joist'
  | 'beam'
  | 'column'
  | 'other';

const steelQty = (name: string) => numeric(name, { precision: 18, scale: 3 });

const refs = (name: string) =>
  jsonb(name)
    .notNull()
    .default(sql`'[]'::jsonb`);

export const steelFrames = tenantTable(
  'steel_frames',
  {
    jobId: uuid('job_id').notNull(),
    /** The land-management house this frame belongs to, when known. */
    landHouseId: uuid('land_house_id'),
    /** The House Studio plan this frame belongs to (3D overlay hook). */
    studioHouseId: uuid('studio_house_id'),
    /** Linked PM schedule task; rescheduling shifts it with the frame. */
    scheduleTaskId: uuid('schedule_task_id'),
    label: text('label').notNull(),
    kind: text('kind').$type<SteelFrameKind>().notNull().default('wall_panel'),
    stage: text('stage').$type<SteelFrameStage>().notNull().default('not_fabricated'),
    /** Contractor-entered total steel for this frame, pounds. NULL = not entered. */
    plannedSteelLb: steelQty('planned_steel_lb'),
    /** Contractor-entered steel produced so far, pounds. NULL = not entered. */
    producedSteelLb: steelQty('produced_steel_lb'),
    plannedOn: date('planned_on'),
    fabricatedAt: tsColumn('fabricated_at'),
    loadedAt: tsColumn('loaded_at'),
    deliveredAt: tsColumn('delivered_at'),
    installedAt: tsColumn('installed_at'),
    crewId: uuid('crew_id'),
    /** Machine name as entered (registry name or free text). No live feed. */
    machineName: text('machine_name'),
    /** Room/level label as entered, for the house-model overlay. */
    positionLabel: text('position_label'),
    notes: text('notes'),
    revision: revisionColumn(),
  },
  (_t, h) => [
    h.fk('jobId', () => jobs),
    h.fk('landHouseId', () => landHouses),
    h.fk('studioHouseId', () => studioHouses),
    h.fk('scheduleTaskId', () => scheduleTasks),
    h.fk('crewId', () => crews),
    h.idx('orgId', 'jobId', 'stage'),
    h.idx('orgId', 'studioHouseId'),
    h.idx('orgId', 'plannedOn'),
  ],
);

export const steelProductionLogs = tenantTable(
  'steel_production_logs',
  {
    jobId: uuid('job_id').notNull(),
    frameId: uuid('frame_id'),
    logDate: date('log_date').notNull(),
    /** Steel produced that day, pounds, as entered. NULL = not recorded. */
    steelProducedLb: steelQty('steel_produced_lb'),
    framesCompleted: integer('frames_completed'),
    crewId: uuid('crew_id'),
    machineName: text('machine_name'),
    notes: text('notes'),
    createdByUserId: uuid('created_by_user_id'),
  },
  (_t, h) => [
    h.fk('jobId', () => jobs),
    h.fk('frameId', () => steelFrames),
    h.fk('crewId', () => crews),
    h.idx('orgId', 'jobId', 'logDate'),
    h.idx('orgId', 'logDate'),
  ],
);

export interface SteelForecastLineRow {
  material: string;
  unit: string;
  requiredQuantity: number | null;
  source: 'frame_plan' | 'takeoff_assembly' | 'entered';
  basisCount: number;
  missing: string[];
}

export const steelForecasts = tenantTable(
  'steel_forecasts',
  {
    jobId: uuid('job_id').notNull(),
    takeoffProjectId: uuid('takeoff_project_id'),
    neededBy: date('needed_by'),
    /** Contractor-entered supplier lead time in days. NULL = not entered. */
    leadTimeDays: integer('lead_time_days'),
    /** Contractor-entered waste allowance, percent. NULL = not entered. */
    wastePercent: numeric('waste_percent', { precision: 8, scale: 3 }),
    /** neededBy minus lead time; NULL when either input is missing. */
    orderBy: date('order_by'),
    lines: jsonb('lines').$type<SteelForecastLineRow[]>().notNull().default(sql`'[]'::jsonb`),
    missingInputs: jsonb('missing_inputs')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdByUserId: uuid('created_by_user_id'),
  },
  (_t, h) => [
    h.fk('jobId', () => jobs),
    h.fk('takeoffProjectId', () => planTakeoffProjects),
    h.idx('orgId', 'jobId', 'createdAt'),
  ],
);

export type SteelManifestStatus = 'draft' | 'loaded' | 'delivered' | 'signed';

export const steelManifests = tenantTable(
  'steel_manifests',
  {
    jobId: uuid('job_id').notNull(),
    truckAssetId: uuid('truck_asset_id'),
    driverName: text('driver_name'),
    plannedOn: date('planned_on'),
    status: text('status').$type<SteelManifestStatus>().notNull().default('draft'),
    /** [{label, reference}] photo references from the existing media/upload flow. */
    photoRefs: refs('photo_refs'),
    /** Typed-name attestation on the delivery docket (same pattern as change orders). */
    signatureName: text('signature_name'),
    signedAt: tsColumn('signed_at'),
    /** SHA-256 of the exact docket terms that were signed. */
    documentSha256: text('document_sha256'),
    notes: text('notes'),
    revision: revisionColumn(),
  },
  (_t, h) => [
    h.fk('jobId', () => jobs),
    h.fk('truckAssetId', () => fleetAssets),
    h.idx('orgId', 'jobId', 'status'),
  ],
);

export const steelManifestFrames = tenantTable(
  'steel_manifest_frames',
  {
    manifestId: uuid('manifest_id').notNull(),
    frameId: uuid('frame_id').notNull(),
  },
  (_t, h) => [
    h.fk('manifestId', () => steelManifests, 'cascade'),
    h.fk('frameId', () => steelFrames),
    h.uniq('orgId', 'manifestId', 'frameId'),
    h.idx('orgId', 'frameId'),
  ],
);

export const steelMachines = tenantTable(
  'steel_machines',
  {
    name: text('name').notNull(),
    kind: text('kind').notNull().default('roll_former'),
    /** Frames per day this machine can produce, as entered. NULL = not entered. */
    capacityPerDay: integer('capacity_per_day'),
    /** Always 'not_connected' until a real machine feed is connected. */
    connectionState: text('connection_state')
      .$type<'not_connected' | 'connected'>()
      .notNull()
      .default('not_connected'),
    lastSeenAt: tsColumn('last_seen_at'),
    notes: text('notes'),
    revision: revisionColumn(),
  },
  (_t, h) => [h.uniq('orgId', 'name'), h.idx('orgId', 'connectionState')],
);
