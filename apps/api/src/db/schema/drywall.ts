// Tables owned by the `drywall` module: drywall material estimates,
// site receipts, and planned deliveries.
//
//   * drywall_estimates: one estimate per job (or per phase of a job).
//     `inputs` holds every contractor-entered assumption (wall height,
//     sheet size, compound coverage, piece length, waste, prices) —
//     NULL inside means "not entered", and the API names it missing
//     instead of assuming a value. `sources` snapshots the House Studio
//     rooms and/or plan-takeoff measurements the quantities came from,
//     with ids, so every number links back to its source. `results`
//     holds the computed lines; a line quantity is null whenever an
//     input it needs is missing. `supplier_order_id` is the original PO
//     the estimate is tied to; `invoice_id` is set once, on completion,
//     to the DRAFT invoice the completion created (sending stays on the
//     existing mailer-gated invoice flow).
//   * drywall_receipts: entered on-site confirmations per material.
//     On-site inventory is the sum of these rows — nothing else.
//   * drywall_deliveries: planned deliveries, optionally anchored to a
//     stored schedule task. Dates are entered or read from the linked
//     task; conflicts are computed and flagged, never auto-rescheduled.
import { sql } from 'drizzle-orm';
import { date, jsonb, numeric, text, uuid } from 'drizzle-orm/pg-core';
import type {
  DrywallDeliveryMaterial,
  DrywallInputs,
  DrywallResults,
  DrywallSources,
} from '@fieldline/contracts';
import { currencyColumn, revisionColumn, tsColumn } from './_columns';
import { tenantTable } from './_tenant';
import { studioHouses } from './homeBuilder';
import { invoices } from './invoices';
import { jobs, supplierOrders } from './jobs';
import { planTakeoffProjects } from './planTakeoff';
import { scheduleTasks } from './projectManagement';

export type DrywallEstimateStatus = 'draft' | 'approved' | 'completed';
export type DrywallDeliveryStatus = 'planned' | 'delivered' | 'cancelled';
export type DrywallMaterialKey = 'board' | 'compound' | 'framing';

export const drywallEstimates = tenantTable(
  'drywall_estimates',
  {
    jobId: uuid('job_id').notNull(),
    label: text('label').notNull(),
    status: text('status').$type<DrywallEstimateStatus>().notNull().default('draft'),
    studioHouseId: uuid('studio_house_id'),
    takeoffProjectId: uuid('takeoff_project_id'),
    inputs: jsonb('inputs').$type<DrywallInputs>().notNull(),
    sources: jsonb('sources').$type<DrywallSources>().notNull(),
    results: jsonb('results').$type<DrywallResults>().notNull(),
    missingInputs: jsonb('missing_inputs')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    supplierOrderId: uuid('supplier_order_id'),
    invoiceId: uuid('invoice_id'),
    completedAt: tsColumn('completed_at'),
    completedByUserId: uuid('completed_by_user_id'),
    currency: currencyColumn(),
    revision: revisionColumn(),
  },
  (_t, h) => [
    h.fk('jobId', () => jobs),
    h.fk('studioHouseId', () => studioHouses),
    h.fk('takeoffProjectId', () => planTakeoffProjects),
    h.fk('supplierOrderId', () => supplierOrders),
    h.fk('invoiceId', () => invoices),
    h.idx('orgId', 'jobId', 'status'),
    h.idx('orgId', 'invoiceId'),
  ],
);

export const drywallReceipts = tenantTable(
  'drywall_receipts',
  {
    estimateId: uuid('estimate_id').notNull(),
    jobId: uuid('job_id').notNull(),
    supplierOrderId: uuid('supplier_order_id'),
    materialKey: text('material_key').$type<DrywallMaterialKey>().notNull(),
    /** Entered quantity received on site. Stored exact, never rounded. */
    quantity: numeric('quantity', { precision: 18, scale: 6 }).notNull(),
    unit: text('unit').notNull(),
    receivedOn: date('received_on').notNull(),
    note: text('note'),
    enteredByUserId: uuid('entered_by_user_id'),
  },
  (_t, h) => [
    h.fk('estimateId', () => drywallEstimates, 'cascade'),
    h.fk('jobId', () => jobs),
    h.fk('supplierOrderId', () => supplierOrders),
    h.idx('orgId', 'estimateId', 'materialKey'),
    h.idx('orgId', 'jobId'),
  ],
);

export const drywallDeliveries = tenantTable(
  'drywall_deliveries',
  {
    estimateId: uuid('estimate_id').notNull(),
    jobId: uuid('job_id').notNull(),
    scheduleTaskId: uuid('schedule_task_id'),
    supplierOrderId: uuid('supplier_order_id'),
    label: text('label').notNull(),
    plannedOn: date('planned_on').notNull(),
    materials: jsonb('materials')
      .$type<DrywallDeliveryMaterial[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    status: text('status').$type<DrywallDeliveryStatus>().notNull().default('planned'),
    deliveredOn: date('delivered_on'),
    note: text('note'),
    revision: revisionColumn(),
  },
  (_t, h) => [
    h.fk('estimateId', () => drywallEstimates, 'cascade'),
    h.fk('jobId', () => jobs),
    h.fk('scheduleTaskId', () => scheduleTasks),
    h.fk('supplierOrderId', () => supplierOrders),
    h.idx('orgId', 'estimateId', 'plannedOn'),
    h.idx('orgId', 'jobId', 'status'),
  ],
);
