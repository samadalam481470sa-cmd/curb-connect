// Tables owned by the `vendorPayments` module: spreadsheet invoice intake
// runs + rows, payment batches + items with remittance records.
//   * Intake preview is stateless (nothing stored); confirm stores the run
//     and every row with its errors/warnings so exceptions stay auditable.
//     Valid rows create AP invoices (source 'vendor_intake') linked back
//     here; invalid/duplicate/unmatched rows are stored as skipped with
//     plain reasons. Nothing is auto-approved.
//   * Batches group APPROVED AP invoices into a pay run. Totals are sums of
//     stored item amounts only. Recording a batch payment marks each AP
//     invoice payment_recorded (same three-way-match gate and job-cost
//     booking as the AP decide flow) and writes a remittance reference per
//     item. recorded_via 'provider' is never set until a regulated payments
//     provider is connected and the payout wiring is live — until then
//     payouts refuse honestly and 'recorded' stays distinct from 'paid via
//     provider'.
// Every amount is vendor/contractor-entered or carried from a stored AP
// invoice — never invented. NULL amount on an intake row means the entered
// amount could not be parsed; it displays as missing, never $0.
import { sql } from 'drizzle-orm';
import { date, integer, jsonb, text, uuid } from 'drizzle-orm/pg-core';
import { currencyColumn, minorUnits, revisionColumn, tsColumn } from './_columns';
import { tenantTable } from './_tenant';
import { apInvoices } from './jobCost';
import { jobs, supplierOrders } from './jobs';

export type VendorBatchStatus = 'draft' | 'approved' | 'recorded' | 'cancelled';

export const vendorInvoiceIntakes = tenantTable(
  'vendor_invoice_intakes',
  {
    fileName: text('file_name'),
    rowCount: integer('row_count').notNull().default(0),
    createdCount: integer('created_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    createdByUserId: uuid('created_by_user_id'),
    confirmedAt: tsColumn('confirmed_at').notNull().defaultNow(),
    revision: revisionColumn(),
  },
  (_t, h) => [h.idx('orgId', 'createdAt')],
);

export const vendorInvoiceIntakeRows = tenantTable(
  'vendor_invoice_intake_rows',
  {
    intakeId: uuid('intake_id').notNull(),
    lineNumber: integer('line_number').notNull(),
    vendorName: text('vendor_name'),
    invoiceNumber: text('invoice_number'),
    poReference: text('po_reference'),
    jobNumber: text('job_number'),
    costCode: text('cost_code'),
    /** Exact cents from the entered decimal amount. NULL = could not be parsed. */
    amountMinor: minorUnits('amount_minor'),
    currency: currencyColumn(),
    dueOn: text('due_on'),
    /** Raw CSV cell values for this row, verbatim. */
    raw: jsonb('raw').$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    /** Blocking problems (invalid field, duplicate, unmatched PO/job). */
    errors: jsonb('errors').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Non-blocking flags (for example amount differs from the PO total). */
    warnings: jsonb('warnings').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    supplierOrderId: uuid('supplier_order_id'),
    jobId: uuid('job_id'),
    apInvoiceId: uuid('ap_invoice_id'),
    disposition: text('disposition').$type<'created' | 'skipped'>().notNull().default('skipped'),
  },
  (_t, h) => [
    h.fk('intakeId', () => vendorInvoiceIntakes, 'cascade'),
    h.fk('supplierOrderId', () => supplierOrders),
    h.fk('jobId', () => jobs),
    h.fk('apInvoiceId', () => apInvoices),
    h.idx('orgId', 'intakeId', 'lineNumber'),
    h.idx('orgId', 'apInvoiceId'),
  ],
);

export const vendorPaymentBatches = tenantTable(
  'vendor_payment_batches',
  {
    label: text('label').notNull(),
    status: text('status').$type<VendorBatchStatus>().notNull().default('draft'),
    payOn: date('pay_on'),
    currency: currencyColumn(),
    /** Sum of stored item amounts; maintained whenever items change. */
    totalMinor: minorUnits('total_minor').notNull().default(0),
    itemCount: integer('item_count').notNull().default(0),
    note: text('note'),
    approvedByUserId: uuid('approved_by_user_id'),
    approvedAt: tsColumn('approved_at'),
    recordedByUserId: uuid('recorded_by_user_id'),
    recordedAt: tsColumn('recorded_at'),
    /** 'recorded_by_hand' until a regulated provider actually moves money. */
    recordedVia: text('recorded_via').$type<'recorded_by_hand' | 'provider'>(),
    revision: revisionColumn(),
  },
  (_t, h) => [h.idx('orgId', 'status'), h.idx('orgId', 'payOn')],
);

export const vendorPaymentBatchItems = tenantTable(
  'vendor_payment_batch_items',
  {
    batchId: uuid('batch_id').notNull(),
    apInvoiceId: uuid('ap_invoice_id').notNull(),
    /** Snapshot of the AP invoice amount when added (stored amount only). */
    amountMinor: minorUnits('amount_minor').notNull(),
    vendorName: text('vendor_name').notNull(),
    invoiceNumber: text('invoice_number'),
    /** Remittance reference written when the batch payment is recorded. */
    remittanceReference: text('remittance_reference'),
    remittanceNote: text('remittance_note'),
    recordedAt: tsColumn('recorded_at'),
  },
  (_t, h) => [
    h.fk('batchId', () => vendorPaymentBatches, 'cascade'),
    h.fk('apInvoiceId', () => apInvoices),
    h.uniq('orgId', 'batchId', 'apInvoiceId'),
    h.idx('orgId', 'apInvoiceId'),
  ],
);
