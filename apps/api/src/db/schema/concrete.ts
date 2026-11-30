// Tables owned by the `concrete` module (blueprint gap 5): mix designs
// (contractor-entered), concrete orders, and per-load tickets. Trucks come
// from the existing fleet registry (fleet_assets); drivers and plants are
// entered text. Status is advanced manually — there is no GPS/ETA provider,
// so ETA is an entered value, never faked live tracking. Signature on a load
// ticket is a typed-name attestation, same as change orders.
import { sql } from 'drizzle-orm';
import { boolean, date, integer, jsonb, numeric, text, uuid } from 'drizzle-orm/pg-core';
import { minorUnits, rateColumn, revisionColumn, tsColumn } from './_columns';
import { tenantTable } from './_tenant';
import { invoices } from './invoices';
import { jobs } from './jobs';
import { fleetAssets } from './projectManagement';

const refs = (name: string) =>
  jsonb(name)
    .notNull()
    .default(sql`'[]'::jsonb`);

export const concreteMixDesigns = tenantTable(
  'concrete_mix_designs',
  {
    name: text('name').notNull(),
    /** Strength as entered (e.g. "4000 psi"). */
    strength: text('strength'),
    slump: text('slump'),
    aggregate: text('aggregate'),
    admixtures: text('admixtures'),
    /** Contractor-entered price per cubic yard, minor units. */
    pricePerYardMinor: minorUnits('price_per_yard_minor'),
    /** Contractor-entered fresh-concrete spec ranges (0124). Null = no spec entered. */
    targetSlumpIn: numeric('target_slump_in', { precision: 18, scale: 6 }),
    slumpToleranceIn: numeric('slump_tolerance_in', { precision: 18, scale: 6 }),
    airMinPct: numeric('air_min_pct', { precision: 18, scale: 6 }),
    airMaxPct: numeric('air_max_pct', { precision: 18, scale: 6 }),
    tempMinF: numeric('temp_min_f', { precision: 18, scale: 6 }),
    tempMaxF: numeric('temp_max_f', { precision: 18, scale: 6 }),
    unitWeightTargetLbFt3: numeric('unit_weight_target_lb_ft3', { precision: 18, scale: 6 }),
    unitWeightToleranceLbFt3: numeric('unit_weight_tolerance_lb_ft3', { precision: 18, scale: 6 }),
    active: boolean('active').notNull().default(true),
    revision: revisionColumn(),
  },
  (t, h) => [h.uniq('orgId', 'name'), h.idx('orgId', 'active')],
);

export type ConcreteOrderStatus =
  | 'scheduled'
  | 'batched'
  | 'en_route'
  | 'on_site'
  | 'pouring'
  | 'complete'
  | 'cancelled';

export const concreteOrders = tenantTable(
  'concrete_orders',
  {
    jobId: uuid('job_id').notNull(),
    mixDesignId: uuid('mix_design_id').notNull(),
    pourLocation: text('pour_location').notNull(),
    volumeYards: rateColumn('volume_yards').notNull(),
    requestedOn: date('requested_on').notNull(),
    /** Requested window as entered text (e.g. "07:00"–"09:00"). */
    windowStart: text('window_start'),
    windowEnd: text('window_end'),
    pumpNeeded: boolean('pump_needed').notNull().default(false),
    contactName: text('contact_name'),
    contactPhone: text('contact_phone'),
    status: text('status').$type<ConcreteOrderStatus>().notNull().default('scheduled'),
    /** Plant name as entered (no plant registry exists). */
    plantName: text('plant_name'),
    /** Assigned truck from the fleet registry. */
    truckAssetId: uuid('truck_asset_id'),
    driverName: text('driver_name'),
    /** Manually entered ETA (no GPS provider connected). */
    enteredEta: text('entered_eta'),
    /** Draft invoice generated from delivered yards, when created. */
    invoiceId: uuid('invoice_id'),
    note: text('note'),
    // --- Dispatch pilot (0122): all nullable/additive; legacy rows keep working.
    /** Pilot plant this order is dispatched from. */
    plantId: uuid('plant_id'),
    /** Real requested delivery window (the text window above stays for legacy entry). */
    windowStartAt: tsColumn('window_start_at'),
    windowEndAt: tsColumn('window_end_at'),
    /** Required spacing between loads of the same pour, dispatcher-entered. */
    spacingMinutes: integer('spacing_minutes'),
    /** Dispatcher-entered plant→site travel estimate (never live GPS). */
    travelMinutes: integer('travel_minutes'),
    /** Delay minutes recorded against this order by the dispatcher. */
    delayMinutes: integer('delay_minutes').notNull().default(0),
    /** Org-entered discharge limit from batch time (ASTM C94 reference: 90 min). */
    dischargeLimitMinutes: integer('discharge_limit_minutes'),
    /** Contractor-entered wait-time rate; charges are never invented. */
    waitRateMinorPerHour: minorUnits('wait_rate_minor_per_hour'),
    /** Clearly-labeled sample data created by the pilot sample-data action. */
    isSample: boolean('is_sample').notNull().default(false),
    revision: revisionColumn(),
  },
  (t, h) => [
    h.fk('jobId', () => jobs),
    h.fk('mixDesignId', () => concreteMixDesigns),
    h.fk('truckAssetId', () => fleetAssets),
    h.fk('invoiceId', () => invoices),
    h.fk('plantId', () => concretePlants),
    h.idx('orgId', 'requestedOn', 'status'),
    h.idx('orgId', 'jobId', 'status'),
    h.idx('orgId', 'plantId'),
  ],
);

export const concreteLoads = tenantTable(
  'concrete_loads',
  {
    orderId: uuid('order_id').notNull(),
    truckAssetId: uuid('truck_asset_id'),
    driverName: text('driver_name'),
    batchTime: tsColumn('batch_time'),
    yardsLoaded: rateColumn('yards_loaded'),
    yardsDelivered: rateColumn('yards_delivered'),
    yardsReturned: rateColumn('yards_returned'),
    /** Ticket number as entered from the paper/electronic ticket. */
    ticketNumber: text('ticket_number'),
    status: text('status')
      .$type<'scheduled' | 'batched' | 'en_route' | 'on_site' | 'pouring' | 'complete' | 'cancelled'>()
      .notNull()
      .default('scheduled'),
    /** [{label, reference}] photo references from the existing media/upload flow. */
    photoRefs: refs('photo_refs'),
    /** Typed-name attestation (same pattern as change orders; no e-sign provider). */
    signatureName: text('signature_name'),
    signedAt: tsColumn('signed_at'),
    note: text('note'),
    // --- Dispatch pilot (0122).
    /** Requested arrival time for this individual load. */
    requestedArrivalAt: tsColumn('requested_arrival_at'),
    /** Delay minutes recorded against this load by the dispatcher. */
    delayMinutes: integer('delay_minutes').notNull().default(0),
    /** When a dispatcher approved the current truck assignment. */
    assignedAt: tsColumn('assigned_at'),
    assignedByUserId: uuid('assigned_by_user_id'),
    /** Drum revolutions for this load (device-reported or entered, labeled in UI). */
    drumRevolutions: rateColumn('drum_revolutions'),
    /** [{at, liters, source}] water-added events for this load. */
    waterAddedEvents: refs('water_added_events'),
    isSample: boolean('is_sample').notNull().default(false),
    revision: revisionColumn(),
  },
  (t, h) => [
    h.fk('orderId', () => concreteOrders, 'cascade'),
    h.fk('truckAssetId', () => fleetAssets),
    h.idx('orgId', 'orderId', 'status'),
    h.idx('orgId', 'truckAssetId', 'status'),
  ],
);

// ---------------------------------------------------------------------------
// Dispatch pilot (0122): one-plant, dispatcher-approved ready-mix dispatch.
// All scheduling inputs are dispatcher-entered estimates — no GPS/telematics
// provider exists, so nothing here is presented as live tracking.

export const concretePlants = tenantTable(
  'concrete_plants',
  {
    name: text('name').notNull(),
    /** Dispatcher-entered loading time per load at this plant. */
    loadingMinutesPerLoad: integer('loading_minutes_per_load'),
    /** Current plant delay (dispatcher-entered simulation/operations input). */
    plantDelayMinutes: integer('plant_delay_minutes').notNull().default(0),
    active: boolean('active').notNull().default(true),
    revision: revisionColumn(),
  },
  (t, h) => [h.uniq('orgId', 'name'), h.idx('orgId', 'active')],
);

export const concretePlantMixes = tenantTable(
  'concrete_plant_mixes',
  {
    plantId: uuid('plant_id').notNull(),
    mixDesignId: uuid('mix_design_id').notNull(),
    /** Whether this mix can currently be batched at this plant. */
    available: boolean('available').notNull().default(true),
    revision: revisionColumn(),
  },
  (t, h) => [
    h.fk('plantId', () => concretePlants, 'cascade'),
    h.fk('mixDesignId', () => concreteMixDesigns),
    h.uniq('orgId', 'plantId', 'mixDesignId'),
  ],
);

export type TruckDispatchStatus = 'available' | 'unavailable' | 'out_of_service';

export const concreteTruckProfiles = tenantTable(
  'concrete_truck_profiles',
  {
    truckAssetId: uuid('truck_asset_id').notNull(),
    /** Drum capacity in cubic yards, dispatcher-entered. */
    capacityYards: rateColumn('capacity_yards'),
    homePlantId: uuid('home_plant_id'),
    dispatchStatus: text('dispatch_status').$type<TruckDispatchStatus>().notNull().default('available'),
    /** Earliest time the truck can start loading again, when known. */
    availableFrom: tsColumn('available_from'),
    /** Dispatcher-entered location label (e.g. "At plant", "Job 12 pour"). Not GPS. */
    locationLabel: text('location_label'),
    /** Dispatcher-entered empty (deadhead) travel estimate back to plant. */
    emptyTravelMinutes: integer('empty_travel_minutes'),
    driverName: text('driver_name'),
    /** Dispatcher-entered hours when no telemetry device reports them. */
    enteredEngineHours: rateColumn('entered_engine_hours'),
    enteredDrumHours: rateColumn('entered_drum_hours'),
    isSample: boolean('is_sample').notNull().default(false),
    revision: revisionColumn(),
  },
  (t, h) => [
    h.fk('truckAssetId', () => fleetAssets, 'cascade'),
    h.fk('homePlantId', () => concretePlants),
    h.uniq('orgId', 'truckAssetId'),
    h.idx('orgId', 'dispatchStatus'),
  ],
);

export type AssignmentAction = 'assign' | 'reassign' | 'unassign' | 'override';

/** Append-only log of dispatcher assignment decisions and overrides. */
export const concreteAssignments = tenantTable(
  'concrete_assignments',
  {
    loadId: uuid('load_id').notNull(),
    truckAssetId: uuid('truck_asset_id'),
    previousTruckAssetId: uuid('previous_truck_asset_id'),
    action: text('action').$type<AssignmentAction>().notNull(),
    reason: text('reason'),
    actorUserId: uuid('actor_user_id'),
    /** Scheduler projection at decision time (estimate, dispatcher-entered inputs). */
    projectedArrivalAt: tsColumn('projected_arrival_at'),
    projectedLatenessMinutes: integer('projected_lateness_minutes'),
  },
  (t, h) => [
    h.fk('loadId', () => concreteLoads, 'cascade'),
    h.fk('truckAssetId', () => fleetAssets),
    h.fk('previousTruckAssetId', () => fleetAssets),
    h.idx('orgId', 'loadId'),
  ],
);

// ------------------------------------------------------- quality (0124)
export type QualitySource = 'entered_test' | 'sensor' | 'estimate';

/** Per-load fresh-concrete measurements. Every value is source-labeled. */
export const concreteQualityMeasurements = tenantTable(
  'concrete_quality_measurements',
  {
    loadId: uuid('load_id').notNull(),
    measuredAt: tsColumn('measured_at').notNull(),
    source: text('source').$type<QualitySource>().notNull().default('entered_test'),
    testMethod: text('test_method'),
    testerName: text('tester_name'),
    concreteTempF: numeric('concrete_temp_f', { precision: 18, scale: 6 }),
    slumpIn: numeric('slump_in', { precision: 18, scale: 6 }),
    airContentPct: numeric('air_content_pct', { precision: 18, scale: 6 }),
    unitWeightLbFt3: numeric('unit_weight_lb_ft3', { precision: 18, scale: 6 }),
    waterAddedGal: numeric('water_added_gal', { precision: 18, scale: 6 }),
    waterAddedLocation: text('water_added_location'),
    ambientTempF: numeric('ambient_temp_f', { precision: 18, scale: 6 }),
    ambientHumidityPct: numeric('ambient_humidity_pct', { precision: 18, scale: 6 }),
    drumRevolutions: numeric('drum_revolutions', { precision: 18, scale: 6 }),
    note: text('note'),
    revision: revisionColumn(),
  },
  (t, h) => [h.fk('loadId', () => concreteLoads, 'cascade'), h.idx('orgId', 'loadId')],
);

/** Cylinder strength results (ASTM C31/C39), entered when the lab reports. */
export const concreteCylinderResults = tenantTable(
  'concrete_cylinder_results',
  {
    measurementId: uuid('measurement_id'),
    loadId: uuid('load_id').notNull(),
    ageDays: integer('age_days').notNull(),
    strengthPsi: integer('strength_psi').notNull(),
    labName: text('lab_name'),
    reportedAt: tsColumn('reported_at').notNull(),
    revision: revisionColumn(),
  },
  (t, h) => [
    h.fk('loadId', () => concreteLoads, 'cascade'),
    h.fk('measurementId', () => concreteQualityMeasurements),
    h.idx('orgId', 'loadId'),
  ],
);
