// `vendorPayments` module: spreadsheet invoice intake, payment batches
// with vendor statements + remittance records, and per-vendor payment
// tracking with lien-waiver state. Ideas only, in Field Pro's own code.
//
// Intake preview is stateless (nothing stored, nothing created); confirm
// stores the run + every row and creates AP invoices (source
// 'vendor_intake', status 'captured') for valid rows only. Nothing is
// auto-approved — the existing AP approval flow and three-way-match gate
// still decide every invoice.
//
// Batches group APPROVED AP invoices into a pay run. Creating/approving a
// batch moves no money. Recording a batch payment marks each invoice
// payment_recorded with the same three-way-match gate and job-cost booking
// as the AP decide flow, and writes a remittance reference per item.
// Payout through a provider stays gated: until the owner connects a
// regulated provider (see integrations payments rail) the payout endpoint
// reports the honest gated state and changes nothing. 'Recorded' and
// 'paid via provider' stay distinct everywhere.
import {
  AddVendorBatchItemsRequestSchema,
  CreateVendorBatchRequestSchema,
  RemoveVendorBatchItemRequestSchema,
  VendorBatchPayoutResultSchema,
  VendorIntakeConfirmSchema,
  VendorIntakeDetailSchema,
  VendorIntakePreviewSchema,
  VendorIntakeRequestSchema,
  VendorIntakeRunSchema,
  VendorPaymentBatchDetailSchema,
  VendorPaymentBatchSchema,
  VendorPaymentDetailSchema,
  VendorPaymentSummarySchema,
} from '@fieldline/contracts';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  apInvoiceMatches,
  apInvoices,
  jobCostEntries,
  jobs,
  lienReleases,
  supplierOrders,
  vendorInvoiceIntakeRows,
  vendorInvoiceIntakes,
  vendorPaymentBatchItems,
  vendorPaymentBatches,
} from '../../db/schema';
import type { Tx } from '../../db/runtime';
import { assertCan, requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { auditRequest } from '../../services/audit';
import { parseCsv } from '../concrete/csv';
import { paymentsRailStatus } from '../integrations';
import {
  batchTotalMinor,
  remittanceReference,
  summarizeVendors,
  validateIntakeRows,
  vendorStatements,
  waiverFlag,
  type IntakeLookups,
} from './logic';

const AP_READ = 'ap:read';
const AP_WRITE = 'ap:write';
const AP_APPROVE = 'ap:approve';
const PAYOUT_MANAGE = 'payout:manage';

const IdParams = z.object({ id: z.uuid() });

type IntakeRow = typeof vendorInvoiceIntakes.$inferSelect;
type IntakeStoredRow = typeof vendorInvoiceIntakeRows.$inferSelect;
type BatchRow = typeof vendorPaymentBatches.$inferSelect;
type BatchItemRow = typeof vendorPaymentBatchItems.$inferSelect;
type ApRow = typeof apInvoices.$inferSelect;

function intakeDto(row: IntakeRow) {
  return {
    id: row.id,
    fileName: row.fileName,
    rowCount: row.rowCount,
    createdCount: row.createdCount,
    skippedCount: row.skippedCount,
    createdByUserId: row.createdByUserId,
    confirmedAt: row.confirmedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function storedRowDto(row: IntakeStoredRow) {
  return {
    id: row.id,
    intakeId: row.intakeId,
    lineNumber: row.lineNumber,
    vendorName: row.vendorName,
    invoiceNumber: row.invoiceNumber,
    poReference: row.poReference,
    jobNumber: row.jobNumber,
    costCode: row.costCode,
    amountMinor: row.amountMinor,
    currency: row.currency,
    dueOn: row.dueOn,
    errors: row.errors,
    warnings: row.warnings,
    supplierOrderId: row.supplierOrderId,
    jobId: row.jobId,
    apInvoiceId: row.apInvoiceId,
    disposition: row.disposition,
    createdAt: row.createdAt.toISOString(),
  };
}

function batchDto(row: BatchRow) {
  return {
    id: row.id,
    label: row.label,
    status: row.status,
    payOn: row.payOn,
    currency: row.currency,
    totalMinor: row.totalMinor,
    itemCount: row.itemCount,
    note: row.note,
    approvedByUserId: row.approvedByUserId,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    recordedByUserId: row.recordedByUserId,
    recordedAt: row.recordedAt?.toISOString() ?? null,
    recordedVia: row.recordedVia,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function batchItemDto(row: BatchItemRow) {
  return {
    id: row.id,
    batchId: row.batchId,
    apInvoiceId: row.apInvoiceId,
    amountMinor: row.amountMinor,
    vendorName: row.vendorName,
    invoiceNumber: row.invoiceNumber,
    remittanceReference: row.remittanceReference,
    remittanceNote: row.remittanceNote,
    recordedAt: row.recordedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function intakeLookups(tx: Tx, orgId: string): Promise<IntakeLookups> {
  const orders = await tx
    .select({
      id: supplierOrders.id,
      reference: supplierOrders.reference,
      supplierName: supplierOrders.supplierName,
      totalMinor: supplierOrders.totalMinor,
      jobId: supplierOrders.jobId,
    })
    .from(supplierOrders)
    .where(eq(supplierOrders.orgId, orgId))
    .limit(2000);
  const jobRows = await tx
    .select({ id: jobs.id, number: jobs.number })
    .from(jobs)
    .where(eq(jobs.orgId, orgId))
    .limit(2000);
  const existing = await tx
    .select({
      vendorName: apInvoices.vendorName,
      invoiceNumber: apInvoices.invoiceNumber,
      amountMinor: apInvoices.amountMinor,
    })
    .from(apInvoices)
    .where(eq(apInvoices.orgId, orgId))
    .limit(5000);
  return { orders, jobs: jobRows, existingInvoices: existing };
}

async function loadBatch(tx: Tx, orgId: string, batchId: string): Promise<BatchRow> {
  const [batch] = await tx
    .select()
    .from(vendorPaymentBatches)
    .where(and(eq(vendorPaymentBatches.orgId, orgId), eq(vendorPaymentBatches.id, batchId)))
    .for('update');
  if (!batch) throw problem('not_found');
  return batch;
}

async function batchItems(tx: Tx, orgId: string, batchId: string): Promise<BatchItemRow[]> {
  return tx
    .select()
    .from(vendorPaymentBatchItems)
    .where(
      and(
        eq(vendorPaymentBatchItems.orgId, orgId),
        eq(vendorPaymentBatchItems.batchId, batchId),
      ),
    )
    .orderBy(asc(vendorPaymentBatchItems.createdAt));
}

async function refreshBatchTotals(tx: Tx, orgId: string, batch: BatchRow): Promise<BatchRow> {
  const items = await batchItems(tx, orgId, batch.id);
  const [updated] = await tx
    .update(vendorPaymentBatches)
    .set({
      totalMinor: batchTotalMinor(items),
      itemCount: items.length,
      revision: batch.revision + 1,
      updatedAt: new Date(),
    })
    .where(and(eq(vendorPaymentBatches.orgId, orgId), eq(vendorPaymentBatches.id, batch.id)))
    .returning();
  if (!updated) throw problem('internal');
  return updated;
}

async function batchDetail(tx: Tx, orgId: string, batch: BatchRow) {
  const items = await batchItems(tx, orgId, batch.id);
  return {
    ...batchDto(batch),
    items: items.map(batchItemDto),
    statements: vendorStatements(items),
  };
}

/** Waiver on file = a received/verified lien release linked either way. */
async function waiverByInvoice(tx: Tx, orgId: string, invoices: ApRow[]) {
  const map = new Map<string, { id: string; kind: string; status: string }>();
  if (!invoices.length) return map;
  const releases = await tx
    .select()
    .from(lienReleases)
    .where(eq(lienReleases.orgId, orgId))
    .limit(5000);
  const byId = new Map(releases.map((r) => [r.id, r]));
  for (const inv of invoices) {
    const linked =
      (inv.lienReleaseId ? byId.get(inv.lienReleaseId) : undefined) ??
      releases.find((r) => r.apInvoiceId === inv.id);
    if (linked) map.set(inv.id, { id: linked.id, kind: linked.kind, status: linked.status });
  }
  return map;
}

const vendorPaymentsModule: FastifyPluginAsyncZod = async (app) => {
  // ---------------------------------------------------------- intake

  app.post(
    '/vendor-payments/intake/preview',
    {
      config: { permission: AP_WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['vendor-payments'],
        summary: 'Validate vendor invoice CSV rows without saving (preview with row-level exceptions).',
        body: VendorIntakeRequestSchema,
        response: { 200: VendorIntakePreviewSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const parsed = parseCsv(request.body.csv);
      const lookups = await tenantTx(request, (tx) => intakeLookups(tx, orgId));
      const rows = validateIntakeRows(parsed, lookups);
      return {
        columns: parsed.columns,
        rows: rows.map((r) => ({
          line: r.line,
          valid: r.valid,
          errors: r.errors,
          warnings: r.warnings,
          values: r.values,
          parsed: r.parsed,
        })),
        validCount: rows.filter((r) => r.valid).length,
        exceptionCount: rows.filter((r) => !r.valid).length,
      };
    },
  );

  app.post(
    '/vendor-payments/intake/confirm',
    {
      config: { permission: AP_WRITE, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['vendor-payments'],
        summary:
          'Confirm vendor invoice intake: store the run + rows and create captured AP invoices for valid rows only. Nothing is auto-approved.',
        body: VendorIntakeRequestSchema,
        response: { 201: VendorIntakeConfirmSchema },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const parsedCsv = parseCsv(request.body.csv);
      const result = await tenantTx(request, async (tx) => {
        const lookups = await intakeLookups(tx, orgId);
        const rows = validateIntakeRows(parsedCsv, lookups);
        const validRows = rows.filter((r) => r.valid && r.parsed);
        const [intake] = await tx
          .insert(vendorInvoiceIntakes)
          .values({
            orgId,
            fileName: request.body.fileName ?? null,
            rowCount: rows.length,
            createdCount: validRows.length,
            skippedCount: rows.length - validRows.length,
            createdByUserId: userId,
          })
          .returning();
        if (!intake) throw problem('internal');
        const created: { line: number; apInvoiceId: string }[] = [];
        const skipped: { line: number; errors: string[]; warnings: string[] }[] = [];
        for (const row of rows) {
          let apInvoiceId: string | null = null;
          if (row.valid && row.parsed) {
            const [invoice] = await tx
              .insert(apInvoices)
              .values({
                orgId,
                vendorName: row.parsed.vendorName,
                invoiceNumber: row.parsed.invoiceNumber,
                jobId: row.parsed.jobId,
                costCode: row.parsed.costCode,
                amountMinor: row.parsed.amountMinor,
                currency: row.parsed.currency,
                dueOn: row.parsed.dueOn,
                status: 'captured',
                source: 'vendor_intake',
                sourceId: intake.id,
              })
              .returning();
            if (!invoice) throw problem('internal');
            apInvoiceId = invoice.id;
            created.push({ line: row.line, apInvoiceId: invoice.id });
          } else {
            skipped.push({ line: row.line, errors: row.errors, warnings: row.warnings });
          }
          await tx.insert(vendorInvoiceIntakeRows).values({
            orgId,
            intakeId: intake.id,
            lineNumber: row.line,
            // Raw values stay verbatim in `raw`; the typed columns are capped
            // to their column lengths so an over-long cell can never fail the
            // whole confirm. dueOn stores the validated date only — an
            // invalid date stays in `raw` with its error, never in a typed
            // date column that would break response validation.
            vendorName: (row.values['vendor_name']?.trim() || null)?.slice(0, 200) ?? null,
            invoiceNumber: (row.values['invoice_number']?.trim() || null)?.slice(0, 120) ?? null,
            poReference: (row.values['po_reference']?.trim() || null)?.slice(0, 120) ?? null,
            jobNumber: (row.values['job_number']?.trim() || null)?.slice(0, 80) ?? null,
            costCode: (row.values['cost_code']?.trim() || null)?.slice(0, 60) ?? null,
            amountMinor: row.amountMinorOrNull,
            currency: row.parsed?.currency ?? 'USD',
            dueOn: row.parsed?.dueOn ?? null,
            raw: row.values,
            errors: row.errors,
            warnings: row.warnings,
            supplierOrderId: row.parsed?.supplierOrderId ?? null,
            jobId: row.parsed?.jobId ?? null,
            apInvoiceId,
            disposition: apInvoiceId ? 'created' : 'skipped',
          });
        }
        await auditRequest(request, tx, {
          orgId,
          action: 'vendor_payments.intake_confirmed',
          resourceType: 'vendor_invoice_intake',
          resourceId: intake.id,
          after: { rowCount: rows.length, createdCount: created.length, skippedCount: skipped.length },
        });
        return { intakeId: intake.id, created, skipped };
      });
      reply.code(201);
      return result;
    },
  );

  app.get(
    '/vendor-payments/intakes',
    {
      config: { permission: AP_READ },
      schema: {
        tags: ['vendor-payments'],
        summary: 'Vendor invoice intake runs, newest first.',
        response: { 200: z.object({ items: z.array(VendorIntakeRunSchema) }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const rows = await tenantTx(request, (tx) =>
        tx
          .select()
          .from(vendorInvoiceIntakes)
          .where(eq(vendorInvoiceIntakes.orgId, orgId))
          .orderBy(desc(vendorInvoiceIntakes.createdAt))
          .limit(100),
      );
      return { items: rows.map(intakeDto) };
    },
  );

  app.get(
    '/vendor-payments/intakes/:id',
    {
      config: { permission: AP_READ },
      schema: {
        tags: ['vendor-payments'],
        summary: 'One intake run with every row, its exceptions, and what was created.',
        params: IdParams,
        response: { 200: VendorIntakeDetailSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [intake] = await tx
          .select()
          .from(vendorInvoiceIntakes)
          .where(
            and(
              eq(vendorInvoiceIntakes.orgId, orgId),
              eq(vendorInvoiceIntakes.id, request.params.id),
            ),
          )
          .limit(1);
        if (!intake) throw problem('not_found');
        const rows = await tx
          .select()
          .from(vendorInvoiceIntakeRows)
          .where(
            and(
              eq(vendorInvoiceIntakeRows.orgId, orgId),
              eq(vendorInvoiceIntakeRows.intakeId, intake.id),
            ),
          )
          .orderBy(asc(vendorInvoiceIntakeRows.lineNumber));
        return { ...intakeDto(intake), rows: rows.map(storedRowDto) };
      });
    },
  );

  // ---------------------------------------------------------- batches

  app.get(
    '/vendor-payments/batches',
    {
      config: { permission: AP_READ },
      schema: {
        tags: ['vendor-payments'],
        summary: 'Payment batches (pay runs), newest first.',
        response: { 200: z.object({ items: z.array(VendorPaymentBatchSchema) }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const rows = await tenantTx(request, (tx) =>
        tx
          .select()
          .from(vendorPaymentBatches)
          .where(eq(vendorPaymentBatches.orgId, orgId))
          .orderBy(desc(vendorPaymentBatches.createdAt))
          .limit(200),
      );
      return { items: rows.map(batchDto) };
    },
  );

  app.post(
    '/vendor-payments/batches',
    {
      config: { permission: AP_WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['vendor-payments'],
        summary: 'Create a draft payment batch. Creating a batch moves no money.',
        body: CreateVendorBatchRequestSchema,
        response: { 201: VendorPaymentBatchDetailSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const detail = await tenantTx(request, async (tx) => {
        const [batch] = await tx
          .insert(vendorPaymentBatches)
          .values({
            orgId,
            label: request.body.label,
            payOn: request.body.payOn ?? null,
            note: request.body.note ?? null,
          })
          .returning();
        if (!batch) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'vendor_payments.batch_created',
          resourceType: 'vendor_payment_batch',
          resourceId: batch.id,
          after: { label: batch.label, payOn: batch.payOn },
        });
        return batchDetail(tx, orgId, batch);
      });
      reply.code(201);
      return detail;
    },
  );

  app.get(
    '/vendor-payments/batches/:id',
    {
      config: { permission: AP_READ },
      schema: {
        tags: ['vendor-payments'],
        summary: 'One payment batch with items and per-vendor statements.',
        params: IdParams,
        response: { 200: VendorPaymentBatchDetailSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [batch] = await tx
          .select()
          .from(vendorPaymentBatches)
          .where(
            and(
              eq(vendorPaymentBatches.orgId, orgId),
              eq(vendorPaymentBatches.id, request.params.id),
            ),
          )
          .limit(1);
        if (!batch) throw problem('not_found');
        return batchDetail(tx, orgId, batch);
      });
    },
  );

  app.post(
    '/vendor-payments/batches/:id/items',
    {
      config: { permission: AP_WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['vendor-payments'],
        summary:
          'Add approved AP invoices to a draft batch. Only approved invoices in the batch currency can be added; an invoice already in an open batch is refused.',
        params: IdParams,
        body: AddVendorBatchItemsRequestSchema,
        response: { 200: VendorPaymentBatchDetailSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const batch = await loadBatch(tx, orgId, request.params.id);
        if (batch.status !== 'draft') {
          throw problem('conflict', `Only a draft batch can take new invoices. This batch is ${batch.status}.`);
        }
        const invoices = await tx
          .select()
          .from(apInvoices)
          .where(
            and(
              eq(apInvoices.orgId, orgId),
              inArray(apInvoices.id, request.body.apInvoiceIds),
            ),
          );
        const byId = new Map(invoices.map((i) => [i.id, i]));
        for (const id of request.body.apInvoiceIds) {
          const inv = byId.get(id);
          if (!inv) throw problem('validation_failed', 'One of those AP invoices is not in this company.');
          if (inv.status !== 'approved') {
            throw problem(
              'conflict',
              `Invoice ${inv.invoiceNumber ?? inv.id} is ${inv.status.replaceAll('_', ' ')}; only approved invoices can join a payment batch.`,
            );
          }
          if (inv.currency !== batch.currency) {
            throw problem(
              'validation_failed',
              `Invoice ${inv.invoiceNumber ?? inv.id} is in ${inv.currency}; this batch is in ${batch.currency}.`,
            );
          }
        }
        const openItems = await tx
          .select({
            apInvoiceId: vendorPaymentBatchItems.apInvoiceId,
            batchId: vendorPaymentBatchItems.batchId,
          })
          .from(vendorPaymentBatchItems)
          .innerJoin(
            vendorPaymentBatches,
            eq(vendorPaymentBatchItems.batchId, vendorPaymentBatches.id),
          )
          .where(
            and(
              eq(vendorPaymentBatchItems.orgId, orgId),
              inArray(vendorPaymentBatchItems.apInvoiceId, request.body.apInvoiceIds),
              inArray(vendorPaymentBatches.status, ['draft', 'approved']),
            ),
          );
        const clash = openItems.find((i) => i.batchId !== batch.id);
        if (clash) {
          throw problem('conflict', 'One of those invoices is already in another open payment batch.');
        }
        const existing = new Set((await batchItems(tx, orgId, batch.id)).map((i) => i.apInvoiceId));
        for (const id of request.body.apInvoiceIds) {
          if (existing.has(id)) continue;
          const inv = byId.get(id)!;
          await tx.insert(vendorPaymentBatchItems).values({
            orgId,
            batchId: batch.id,
            apInvoiceId: inv.id,
            amountMinor: inv.amountMinor,
            vendorName: inv.vendorName,
            invoiceNumber: inv.invoiceNumber,
          });
        }
        const updated = await refreshBatchTotals(tx, orgId, batch);
        await auditRequest(request, tx, {
          orgId,
          action: 'vendor_payments.batch_items_added',
          resourceType: 'vendor_payment_batch',
          resourceId: batch.id,
          after: { totalMinor: updated.totalMinor, itemCount: updated.itemCount },
        });
        return batchDetail(tx, orgId, updated);
      });
    },
  );

  app.post(
    '/vendor-payments/batches/:id/items/remove',
    {
      config: { permission: AP_WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['vendor-payments'],
        summary: 'Remove one invoice from a draft batch.',
        params: IdParams,
        body: RemoveVendorBatchItemRequestSchema,
        response: { 200: VendorPaymentBatchDetailSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const batch = await loadBatch(tx, orgId, request.params.id);
        if (batch.status !== 'draft') {
          throw problem('conflict', `Only a draft batch can change. This batch is ${batch.status}.`);
        }
        await tx
          .delete(vendorPaymentBatchItems)
          .where(
            and(
              eq(vendorPaymentBatchItems.orgId, orgId),
              eq(vendorPaymentBatchItems.batchId, batch.id),
              eq(vendorPaymentBatchItems.apInvoiceId, request.body.apInvoiceId),
            ),
          );
        const updated = await refreshBatchTotals(tx, orgId, batch);
        return batchDetail(tx, orgId, updated);
      });
    },
  );

  app.post(
    '/vendor-payments/batches/:id/approve',
    {
      config: { permission: AP_WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['vendor-payments'],
        summary: 'Approve a draft payment batch for payment. Approving moves no money.',
        params: IdParams,
        response: { 200: VendorPaymentBatchDetailSchema },
      },
    },
    async (request) => {
      const org = requireOrg(request);
      assertCan(request, AP_APPROVE as never);
      return tenantTx(request, async (tx) => {
        const batch = await loadBatch(tx, org.orgId, request.params.id);
        if (batch.status !== 'draft') {
          throw problem('conflict', `Only a draft batch can be approved. This batch is ${batch.status}.`);
        }
        if (batch.itemCount === 0) {
          throw problem('conflict', 'Add at least one approved invoice before approving this batch.');
        }
        const [updated] = await tx
          .update(vendorPaymentBatches)
          .set({
            status: 'approved',
            approvedByUserId: org.userId,
            approvedAt: new Date(),
            revision: batch.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(vendorPaymentBatches.orgId, org.orgId), eq(vendorPaymentBatches.id, batch.id)))
          .returning();
        if (!updated) throw problem('internal');
        await auditRequest(request, tx, {
          orgId: org.orgId,
          action: 'vendor_payments.batch_approved',
          resourceType: 'vendor_payment_batch',
          resourceId: batch.id,
          before: { status: batch.status },
          after: { status: 'approved', totalMinor: updated.totalMinor },
        });
        return batchDetail(tx, org.orgId, updated);
      });
    },
  );

  app.post(
    '/vendor-payments/batches/:id/record',
    {
      config: { permission: AP_WRITE, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['vendor-payments'],
        summary:
          'Record payment for every invoice in an approved batch (recorded by hand; no money moves through a provider). Applies the same three-way-match gate and job-cost booking as recording payment on one invoice.',
        params: IdParams,
        response: { 200: VendorPaymentBatchDetailSchema },
      },
    },
    async (request) => {
      const org = requireOrg(request);
      assertCan(request, AP_APPROVE as never);
      return tenantTx(request, async (tx) => {
        const batch = await loadBatch(tx, org.orgId, request.params.id);
        if (batch.status !== 'approved') {
          throw problem('conflict', `Only an approved batch can have payment recorded. This batch is ${batch.status}.`);
        }
        const items = await batchItems(tx, org.orgId, batch.id);
        if (!items.length) throw problem('conflict', 'This batch has no invoices.');
        const invoices = await tx
          .select()
          .from(apInvoices)
          .where(
            and(
              eq(apInvoices.orgId, org.orgId),
              inArray(apInvoices.id, items.map((i) => i.apInvoiceId)),
            ),
          );
        const byId = new Map(invoices.map((i) => [i.id, i]));
        // Pre-check everything so the batch records atomically or not at all.
        for (const item of items) {
          const inv = byId.get(item.apInvoiceId);
          if (!inv) throw problem('not_found', 'An invoice in this batch is no longer available.');
          if (inv.status !== 'approved') {
            throw problem(
              'conflict',
              `Invoice ${inv.invoiceNumber ?? inv.id} is ${inv.status.replaceAll('_', ' ')}; only approved invoices can have payment recorded.`,
            );
          }
          const [match] = await tx
            .select({ status: apInvoiceMatches.status })
            .from(apInvoiceMatches)
            .where(
              and(
                eq(apInvoiceMatches.orgId, org.orgId),
                eq(apInvoiceMatches.apInvoiceId, inv.id),
              ),
            )
            .limit(1);
          if (match && !['matched', 'variance_approved'].includes(match.status)) {
            throw problem(
              'conflict',
              `Invoice ${inv.invoiceNumber ?? inv.id} has three-way match '${match.status}'. Resolve the match (or approve the variance with a reason) before recording payment.`,
            );
          }
        }
        const now = new Date();
        for (const item of items) {
          const inv = byId.get(item.apInvoiceId)!;
          await tx
            .update(apInvoices)
            .set({ status: 'payment_recorded', paymentRecordedAt: now, revision: inv.revision + 1, updatedAt: now })
            .where(and(eq(apInvoices.orgId, org.orgId), eq(apInvoices.id, inv.id)));
          if (inv.jobId && inv.costCode) {
            await tx.insert(jobCostEntries).values({
              orgId: org.orgId,
              jobId: inv.jobId,
              costCode: inv.costCode,
              description: `AP payment — ${inv.vendorName}${inv.invoiceNumber ? ` (${inv.invoiceNumber})` : ''}`,
              amountMinor: inv.amountMinor,
              source: 'ap_invoice',
              sourceId: inv.id,
              incurredOn: now.toISOString().slice(0, 10),
            });
          }
          await tx
            .update(vendorPaymentBatchItems)
            .set({
              remittanceReference: remittanceReference(batch.label, item.invoiceNumber, item.id),
              recordedAt: now,
              updatedAt: now,
            })
            .where(
              and(
                eq(vendorPaymentBatchItems.orgId, org.orgId),
                eq(vendorPaymentBatchItems.id, item.id),
              ),
            );
          await auditRequest(request, tx, {
            orgId: org.orgId,
            action: 'ap.invoice_record_payment',
            resourceType: 'ap_invoice',
            resourceId: inv.id,
            before: { status: inv.status },
            after: { status: 'payment_recorded', batchId: batch.id },
          });
        }
        const [updated] = await tx
          .update(vendorPaymentBatches)
          .set({
            status: 'recorded',
            recordedByUserId: org.userId,
            recordedAt: now,
            recordedVia: 'recorded_by_hand',
            revision: batch.revision + 1,
            updatedAt: now,
          })
          .where(and(eq(vendorPaymentBatches.orgId, org.orgId), eq(vendorPaymentBatches.id, batch.id)))
          .returning();
        if (!updated) throw problem('internal');
        await auditRequest(request, tx, {
          orgId: org.orgId,
          action: 'vendor_payments.batch_recorded',
          resourceType: 'vendor_payment_batch',
          resourceId: batch.id,
          before: { status: batch.status },
          after: { status: 'recorded', totalMinor: updated.totalMinor, recordedVia: 'recorded_by_hand' },
        });
        return batchDetail(tx, org.orgId, updated);
      });
    },
  );

  app.post(
    '/vendor-payments/batches/:id/cancel',
    {
      config: { permission: AP_WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['vendor-payments'],
        summary: 'Cancel a draft or approved batch. Recorded batches cannot be cancelled.',
        params: IdParams,
        response: { 200: VendorPaymentBatchDetailSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const batch = await loadBatch(tx, orgId, request.params.id);
        if (batch.status !== 'draft' && batch.status !== 'approved') {
          throw problem('conflict', `A ${batch.status} batch cannot be cancelled.`);
        }
        const [updated] = await tx
          .update(vendorPaymentBatches)
          .set({ status: 'cancelled', revision: batch.revision + 1, updatedAt: new Date() })
          .where(and(eq(vendorPaymentBatches.orgId, orgId), eq(vendorPaymentBatches.id, batch.id)))
          .returning();
        if (!updated) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'vendor_payments.batch_cancelled',
          resourceType: 'vendor_payment_batch',
          resourceId: batch.id,
          before: { status: batch.status },
          after: { status: 'cancelled' },
        });
        return batchDetail(tx, orgId, updated);
      });
    },
  );

  app.post(
    '/vendor-payments/batches/:id/payout',
    {
      config: { permission: PAYOUT_MANAGE, rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['vendor-payments'],
        summary:
          'Pay an approved batch through the payments rail (gated until a regulated provider is connected; never fakes a payout).',
        params: IdParams,
        response: { 200: VendorBatchPayoutResultSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const [batch] = await tenantTx(request, (tx) =>
        tx
          .select({ id: vendorPaymentBatches.id, status: vendorPaymentBatches.status })
          .from(vendorPaymentBatches)
          .where(
            and(
              eq(vendorPaymentBatches.orgId, orgId),
              eq(vendorPaymentBatches.id, request.params.id),
            ),
          )
          .limit(1),
      );
      if (!batch) throw problem('not_found');
      const status = paymentsRailStatus(process.env);
      if (status.state !== 'connected') {
        return { state: 'not_connected' as const, message: status.message, provider: status.provider };
      }
      if (batch.status !== 'approved') {
        return {
          state: 'blocked' as const,
          message: `This batch is ${batch.status}; only an approved batch can be paid.`,
          provider: status.provider,
        };
      }
      return {
        state: 'blocked' as const,
        message:
          'The payments provider credentials are set, but the payout wiring and compliance checks are not finished, so no money moved. Record the payment by hand on this batch until the rail is live.',
        provider: status.provider,
      };
    },
  );

  // ---------------------------------------------------------- tracking

  app.get(
    '/vendor-payments/vendors',
    {
      config: { permission: AP_READ },
      schema: {
        tags: ['vendor-payments'],
        summary: 'Per-vendor paid/pending summary from stored AP invoices and lien waivers.',
        response: { 200: z.object({ items: z.array(VendorPaymentSummarySchema) }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const invoices = await tx
          .select()
          .from(apInvoices)
          .where(eq(apInvoices.orgId, orgId))
          .orderBy(desc(apInvoices.createdAt))
          .limit(5000);
        const waivers = await waiverByInvoice(tx, orgId, invoices);
        const summaries = summarizeVendors(
          invoices.map((inv) => {
            const w = waivers.get(inv.id);
            return {
              vendorName: inv.vendorName,
              status: inv.status,
              amountMinor: inv.amountMinor,
              currency: inv.currency,
              paymentRecordedAt: inv.paymentRecordedAt,
              waiverOnFile: w?.status === 'received' || w?.status === 'verified',
            };
          }),
        );
        return {
          items: summaries.map((s) => ({
            ...s,
            lastRecordedAt: s.lastRecordedAt?.toISOString() ?? null,
          })),
        };
      });
    },
  );

  app.get(
    '/vendor-payments/vendor-detail',
    {
      config: { permission: AP_READ },
      schema: {
        tags: ['vendor-payments'],
        summary: 'One vendor’s payment history with lien-waiver state per invoice.',
        querystring: z.object({ vendorName: z.string().trim().min(1).max(200) }),
        response: { 200: VendorPaymentDetailSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const vendorName = request.query.vendorName;
      return tenantTx(request, async (tx) => {
        const all = await tx
          .select()
          .from(apInvoices)
          .where(eq(apInvoices.orgId, orgId))
          .orderBy(desc(apInvoices.createdAt))
          .limit(5000);
        const invoices = all.filter(
          (i) => i.vendorName.trim().toLowerCase().replace(/\s+/g, ' ') ===
            vendorName.trim().toLowerCase().replace(/\s+/g, ' '),
        );
        if (!invoices.length) throw problem('not_found', 'No AP invoices for that vendor in this company.');
        const waivers = await waiverByInvoice(tx, orgId, invoices);
        const items = await tx
          .select()
          .from(vendorPaymentBatchItems)
          .where(
            and(
              eq(vendorPaymentBatchItems.orgId, orgId),
              inArray(vendorPaymentBatchItems.apInvoiceId, invoices.map((i) => i.id)),
            ),
          );
        const itemByInvoice = new Map(items.map((i) => [i.apInvoiceId, i]));
        const summary = summarizeVendors(
          invoices.map((inv) => {
            const w = waivers.get(inv.id);
            return {
              vendorName: inv.vendorName,
              status: inv.status,
              amountMinor: inv.amountMinor,
              currency: inv.currency,
              paymentRecordedAt: inv.paymentRecordedAt,
              waiverOnFile: w?.status === 'received' || w?.status === 'verified',
            };
          }),
        )[0]!;
        return {
          vendorName: invoices[0]!.vendorName,
          summary: { ...summary, lastRecordedAt: summary.lastRecordedAt?.toISOString() ?? null },
          invoices: invoices.map((inv) => {
            const w = waivers.get(inv.id) ?? null;
            const item = itemByInvoice.get(inv.id);
            return {
              apInvoiceId: inv.id,
              invoiceNumber: inv.invoiceNumber,
              jobId: inv.jobId,
              costCode: inv.costCode,
              amountMinor: inv.amountMinor,
              currency: inv.currency,
              dueOn: inv.dueOn,
              status: inv.status,
              paymentRecordedAt: inv.paymentRecordedAt?.toISOString() ?? null,
              lienWaiver: w,
              waiverFlag: waiverFlag(inv.status, w?.status ?? null),
              batchId: item?.batchId ?? null,
              remittanceReference: item?.remittanceReference ?? null,
            };
          }),
        };
      });
    },
  );
};

export default vendorPaymentsModule;
