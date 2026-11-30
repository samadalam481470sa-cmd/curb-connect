// Plan takeoff (Plan-to-Bid): measure directly on a PDF plan sheet.
//
// A takeoff project is one uploaded plan PDF (bytes in object storage, never
// in Postgres). Sheets are its pages, each with its own scale calibration:
// real feet per PDF point, set from two picked points on a known dimension or
// from a stated architectural scale. Measurements are polygons (area),
// polylines (length) and marker sets (count) drawn on a sheet; every row
// records provenance — sheet, the scale its quantity was computed at, how it
// was made (manual, or an AI proposal a person accepted) and who measured it.
//
// Honesty rules: a sheet with no calibrated scale yields no area/length
// quantities (quantity stays NULL — never an assumed scale); counts are
// scale-independent. AI proposals sit in status 'proposed' and never count
// toward a takeoff line until a person accepts them. Quantities come only
// from points a person drew or accepted — nothing is invented.
import { sql } from 'drizzle-orm';
import { bigint, doublePrecision, integer, jsonb, text, uuid } from 'drizzle-orm/pg-core';
import type {
  PlanTakeoffAssemblyLine,
  PlanTakeoffCalibrationInput,
  PlanTakeoffKind,
  PlanTakeoffMethod,
  PlanTakeoffPoint,
  PlanTakeoffScaleMethod,
  PlanTakeoffStatus,
} from '@fieldline/contracts';
import { revisionColumn, tsColumn } from './_columns';
import { tenantTable } from './_tenant';

export const planTakeoffProjects = tenantTable(
  'plan_takeoff_projects',
  {
    name: text('name').notNull(),
    fileName: text('file_name'),
    /** Object-storage key of the uploaded plan PDF (orgs/<orgId>/plan-takeoff/<id>). */
    storageKey: text('storage_key').notNull(),
    byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
    sha256Hex: text('sha256_hex').notNull(),
    sheetCount: integer('sheet_count').notNull().default(0),
    createdByUserId: uuid('created_by_user_id'),
    revision: revisionColumn(),
  },
  (_t, h) => [h.idx('orgId', 'createdAt')],
);

export const planTakeoffSheets = tenantTable(
  'plan_takeoff_sheets',
  {
    projectId: uuid('project_id').notNull(),
    pageNumber: integer('page_number').notNull(),
    pageLabel: text('page_label').notNull(),
    widthPoints: doublePrecision('width_points').notNull(),
    heightPoints: doublePrecision('height_points').notNull(),
    rotation: integer('rotation').$type<0 | 90 | 180 | 270>().notNull().default(0),
    /** Real feet per PDF point; NULL until the sheet is calibrated. */
    unitsPerPoint: doublePrecision('units_per_point'),
    scaleMethod: text('scale_method').$type<PlanTakeoffScaleMethod>(),
    scaleLabel: text('scale_label'),
    /** The calibration input as entered, kept for audit. */
    calibration: jsonb('calibration').$type<PlanTakeoffCalibrationInput>(),
    calibratedByUserId: uuid('calibrated_by_user_id'),
    calibratedAt: tsColumn('calibrated_at'),
    revision: revisionColumn(),
  },
  (_t, h) => [
    h.uniq('orgId', 'projectId', 'pageNumber'),
    h.fk('projectId', () => planTakeoffProjects, 'cascade'),
    h.idx('orgId', 'projectId'),
  ],
);

export const planTakeoffAssemblies = tenantTable(
  'plan_takeoff_assemblies',
  {
    name: text('name').notNull(),
    /** Plan-to-Bid trade value (contracts PlanToBidTradeSchema). */
    trade: text('trade').notNull(),
    /** The measurement unit this assembly applies to (SF, LF, ea…). */
    unit: text('unit').notNull(),
    /** [{material, qtyPerUnit, unit, wastePercent, unitPriceCents}] — prices contractor-entered or null. */
    lines: jsonb('lines').$type<PlanTakeoffAssemblyLine[]>().notNull().default(sql`'[]'::jsonb`),
    revision: revisionColumn(),
  },
  (_t, h) => [h.uniq('orgId', 'name'), h.idx('orgId', 'trade')],
);

export const planTakeoffMeasurements = tenantTable(
  'plan_takeoff_measurements',
  {
    projectId: uuid('project_id').notNull(),
    sheetId: uuid('sheet_id').notNull(),
    kind: text('kind').$type<PlanTakeoffKind>().notNull(),
    /** 'proposed' = AI suggestion awaiting review; never counted until accepted. */
    status: text('status').$type<PlanTakeoffStatus>().notNull().default('active'),
    method: text('method').$type<PlanTakeoffMethod>().notNull().default('manual'),
    label: text('label').notNull(),
    trade: text('trade'),
    /** Vertices/markers in PDF points (scale 1, rotation 0). */
    points: jsonb('points').$type<PlanTakeoffPoint[]>().notNull().default(sql`'[]'::jsonb`),
    /** Computed from points at scaleUnitsPerPoint; NULL when not measurable yet. */
    quantity: doublePrecision('quantity'),
    unit: text('unit').notNull(),
    /** Scale snapshot the stored quantity was computed at (provenance). */
    scaleUnitsPerPoint: doublePrecision('scale_units_per_point'),
    scaleMethod: text('scale_method').$type<PlanTakeoffScaleMethod>(),
    assemblyId: uuid('assembly_id'),
    /** Client takeoff-line key this measurement feeds, when linked in Plan-to-Bid. */
    linkedLineKey: text('linked_line_key'),
    linkedLineLabel: text('linked_line_label'),
    createdByUserId: uuid('created_by_user_id'),
    acceptedByUserId: uuid('accepted_by_user_id'),
    acceptedAt: tsColumn('accepted_at'),
    revision: revisionColumn(),
  },
  (_t, h) => [
    h.fk('projectId', () => planTakeoffProjects, 'cascade'),
    h.fk('sheetId', () => planTakeoffSheets, 'cascade'),
    h.fk('assemblyId', () => planTakeoffAssemblies, 'set null'),
    h.idx('orgId', 'projectId', 'sheetId'),
    h.idx('orgId', 'status'),
  ],
);
