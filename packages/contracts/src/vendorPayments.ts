// Vendor payments contracts: spreadsheet invoice intake, payment batches
// with vendor statements and remittance records, and per-vendor payment
// tracking with lien-waiver state.
//
// Honesty rules, same as the rest of Field Pro: every amount here is
// vendor/contractor-entered or carried from a stored AP invoice — never
// invented. A blank amount stays missing and is named as missing, never
// shown as $0. "Recorded" (payment recorded by hand in Field Pro) and
// "paid via provider" (money moved by a regulated payments provider) stay
// distinct: payout execution is gated until the owner connects a provider,
// and every payout action reports that gated state instead of pretending
// money moved.
import { z } from 'zod';
import { CurrencyCodeSchema, IsoDateSchema, IsoDateTimeSchema, UuidSchema } from './common';

// ---------------------------------------------------------------- intake

/** CSV columns for vendor invoice intake. `amount` is decimal dollars as entered. */
export const VENDOR_INTAKE_COLUMNS = [
  'vendor_name',
  'invoice_number',
  'po_reference',
  'job_number',
  'cost_code',
  'amount',
  'currency',
  'due_on',
] as const;

export const VendorIntakeRequestSchema = z.object({
  /** Raw UTF-8 CSV text (header row + invoice rows). */
  csv: z.string().min(1).max(2_000_000),
  fileName: z.string().trim().max(200).nullable().optional(),
});
export type VendorIntakeRequest = z.infer<typeof VendorIntakeRequestSchema>;

export const VendorIntakeParsedRowSchema = z.object({
  vendorName: z.string(),
  invoiceNumber: z.string().nullable(),
  poReference: z.string().nullable(),
  jobNumber: z.string().nullable(),
  costCode: z.string().nullable(),
  /** Exact cents parsed from the entered decimal amount. */
  amountMinor: z.number().int(),
  currency: CurrencyCodeSchema,
  dueOn: IsoDateSchema.nullable(),
  /** Matched purchase order, when po_reference resolved to one. */
  supplierOrderId: UuidSchema.nullable(),
  /** Matched job, from job_number or from the matched PO. */
  jobId: UuidSchema.nullable(),
});
export type VendorIntakeParsedRow = z.infer<typeof VendorIntakeParsedRowSchema>;

export const VendorIntakeRowResultSchema = z.object({
  line: z.number().int(),
  /** True when the row has no blocking errors and can be created on confirm. */
  valid: z.boolean(),
  /** Blocking problems with plain reasons (invalid field, duplicate, unmatched PO/job). */
  errors: z.array(z.string()),
  /** Non-blocking flags (for example the amount differs from the PO total). */
  warnings: z.array(z.string()),
  values: z.record(z.string(), z.string()),
  parsed: VendorIntakeParsedRowSchema.nullable(),
});
export type VendorIntakeRowResult = z.infer<typeof VendorIntakeRowResultSchema>;

export const VendorIntakePreviewSchema = z.object({
  columns: z.array(z.string()),
  rows: z.array(VendorIntakeRowResultSchema),
  validCount: z.number().int(),
  exceptionCount: z.number().int(),
});
export type VendorIntakePreview = z.infer<typeof VendorIntakePreviewSchema>;

export const VendorIntakeConfirmSchema = z.object({
  intakeId: UuidSchema,
  created: z.array(z.object({ line: z.number().int(), apInvoiceId: UuidSchema })),
  skipped: z.array(
    z.object({ line: z.number().int(), errors: z.array(z.string()), warnings: z.array(z.string()) }),
  ),
});
export type VendorIntakeConfirm = z.infer<typeof VendorIntakeConfirmSchema>;

export const VendorIntakeRunSchema = z.object({
  id: UuidSchema,
  fileName: z.string().nullable(),
  rowCount: z.number().int(),
  createdCount: z.number().int(),
  skippedCount: z.number().int(),
  createdByUserId: UuidSchema.nullable(),
  confirmedAt: IsoDateTimeSchema,
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type VendorIntakeRun = z.infer<typeof VendorIntakeRunSchema>;

export const VendorIntakeStoredRowSchema = z.object({
  id: UuidSchema,
  intakeId: UuidSchema,
  lineNumber: z.number().int(),
  vendorName: z.string().nullable(),
  invoiceNumber: z.string().nullable(),
  poReference: z.string().nullable(),
  jobNumber: z.string().nullable(),
  costCode: z.string().nullable(),
  /** Null when the entered amount could not be parsed — named missing, never $0. */
  amountMinor: z.number().int().nullable(),
  currency: CurrencyCodeSchema,
  dueOn: IsoDateSchema.nullable(),
  errors: z.array(z.string()),
  warnings: z.array(z.string()),
  supplierOrderId: UuidSchema.nullable(),
  jobId: UuidSchema.nullable(),
  apInvoiceId: UuidSchema.nullable(),
  disposition: z.enum(['created', 'skipped']),
  createdAt: IsoDateTimeSchema,
});
export type VendorIntakeStoredRow = z.infer<typeof VendorIntakeStoredRowSchema>;

export const VendorIntakeDetailSchema = VendorIntakeRunSchema.extend({
  rows: z.array(VendorIntakeStoredRowSchema),
});
export type VendorIntakeDetail = z.infer<typeof VendorIntakeDetailSchema>;

// ---------------------------------------------------------------- batches

export const VENDOR_BATCH_STATUSES = ['draft', 'approved', 'recorded', 'cancelled'] as const;
export const VendorBatchStatusSchema = z.enum(VENDOR_BATCH_STATUSES);
export type VendorBatchStatus = z.infer<typeof VendorBatchStatusSchema>;

export const VendorBatchItemSchema = z.object({
  id: UuidSchema,
  batchId: UuidSchema,
  apInvoiceId: UuidSchema,
  /** Snapshot of the AP invoice amount when the item was added (stored amount only). */
  amountMinor: z.number().int(),
  vendorName: z.string(),
  invoiceNumber: z.string().nullable(),
  /** Remittance reference written when the batch payment is recorded. */
  remittanceReference: z.string().nullable(),
  remittanceNote: z.string().nullable(),
  recordedAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
});
export type VendorBatchItem = z.infer<typeof VendorBatchItemSchema>;

/** Per-vendor subtotal inside one batch, computed from stored item amounts. */
export const VendorStatementSchema = z.object({
  vendorName: z.string(),
  itemCount: z.number().int(),
  subtotalMinor: z.number().int(),
  invoiceNumbers: z.array(z.string().nullable()),
});
export type VendorStatement = z.infer<typeof VendorStatementSchema>;

export const VendorPaymentBatchSchema = z.object({
  id: UuidSchema,
  label: z.string(),
  status: VendorBatchStatusSchema,
  payOn: IsoDateSchema.nullable(),
  currency: CurrencyCodeSchema,
  /** Sum of stored item amounts. Recomputed whenever items change. */
  totalMinor: z.number().int(),
  itemCount: z.number().int(),
  note: z.string().nullable(),
  approvedByUserId: UuidSchema.nullable(),
  approvedAt: IsoDateTimeSchema.nullable(),
  recordedByUserId: UuidSchema.nullable(),
  recordedAt: IsoDateTimeSchema.nullable(),
  /**
   * How payment was settled: recorded by hand, or paid via provider.
   * 'provider' is never set until a regulated provider is connected and
   * the payout wiring is live.
   */
  recordedVia: z.enum(['recorded_by_hand', 'provider']).nullable(),
  revision: z.number().int(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type VendorPaymentBatch = z.infer<typeof VendorPaymentBatchSchema>;

export const VendorPaymentBatchDetailSchema = VendorPaymentBatchSchema.extend({
  items: z.array(VendorBatchItemSchema),
  statements: z.array(VendorStatementSchema),
});
export type VendorPaymentBatchDetail = z.infer<typeof VendorPaymentBatchDetailSchema>;

export const CreateVendorBatchRequestSchema = z.object({
  label: z.string().trim().min(1).max(200),
  payOn: IsoDateSchema.nullable().optional(),
  note: z.string().trim().max(2000).nullable().optional(),
});
export type CreateVendorBatchRequest = z.infer<typeof CreateVendorBatchRequestSchema>;

export const AddVendorBatchItemsRequestSchema = z.object({
  apInvoiceIds: z.array(UuidSchema).min(1).max(200),
});
export type AddVendorBatchItemsRequest = z.infer<typeof AddVendorBatchItemsRequestSchema>;

export const RemoveVendorBatchItemRequestSchema = z.object({
  apInvoiceId: UuidSchema,
});
export type RemoveVendorBatchItemRequest = z.infer<typeof RemoveVendorBatchItemRequestSchema>;

/** Result of asking the payments rail to pay a batch. Never fakes a payout. */
export const VendorBatchPayoutResultSchema = z.object({
  state: z.enum(['not_connected', 'blocked']),
  message: z.string(),
  provider: z.string().nullable(),
});
export type VendorBatchPayoutResult = z.infer<typeof VendorBatchPayoutResultSchema>;

// ---------------------------------------------------------------- tracking

export const VendorPaymentSummarySchema = z.object({
  vendorName: z.string(),
  /** Approved AP invoices not yet recorded as paid. */
  pendingCount: z.number().int(),
  pendingMinor: z.number().int(),
  /** AP invoices with payment recorded (by hand or, once live, via provider). */
  recordedCount: z.number().int(),
  recordedMinor: z.number().int(),
  lastRecordedAt: IsoDateTimeSchema.nullable(),
  /** Recorded payments with no received/verified lien waiver on file. */
  missingWaiverCount: z.number().int(),
  currency: CurrencyCodeSchema,
});
export type VendorPaymentSummary = z.infer<typeof VendorPaymentSummarySchema>;

export const VendorPaymentInvoiceSchema = z.object({
  apInvoiceId: UuidSchema,
  invoiceNumber: z.string().nullable(),
  jobId: UuidSchema.nullable(),
  costCode: z.string().nullable(),
  amountMinor: z.number().int(),
  currency: CurrencyCodeSchema,
  dueOn: IsoDateSchema.nullable(),
  status: z.string(),
  paymentRecordedAt: IsoDateTimeSchema.nullable(),
  /** Lien waiver tied to this payment, when one is linked. */
  lienWaiver: z
    .object({ id: UuidSchema, kind: z.string(), status: z.string() })
    .nullable(),
  /** 'on_file' = received/verified waiver; 'missing' = recorded with none; 'pending' = not recorded yet. */
  waiverFlag: z.enum(['on_file', 'missing', 'pending']),
  batchId: UuidSchema.nullable(),
  remittanceReference: z.string().nullable(),
});
export type VendorPaymentInvoice = z.infer<typeof VendorPaymentInvoiceSchema>;

export const VendorPaymentDetailSchema = z.object({
  vendorName: z.string(),
  summary: VendorPaymentSummarySchema,
  invoices: z.array(VendorPaymentInvoiceSchema),
});
export type VendorPaymentDetail = z.infer<typeof VendorPaymentDetailSchema>;

export const VendorIntakeRunListSchema = z.object({ items: z.array(VendorIntakeRunSchema) });
export const VendorPaymentBatchListSchema = z.object({ items: z.array(VendorPaymentBatchSchema) });
export const VendorPaymentSummaryListSchema = z.object({
  items: z.array(VendorPaymentSummarySchema),
});

/** Plain-language labels for batch statuses, used by the web UI. */
export const VENDOR_BATCH_STATUS_LABELS: Record<VendorBatchStatus, string> = {
  draft: 'Draft',
  approved: 'Approved',
  recorded: 'Payment recorded',
  cancelled: 'Cancelled',
};
