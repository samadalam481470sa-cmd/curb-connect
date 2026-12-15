// Vendor payments pure logic: spreadsheet row validation/matching, exact
// decimal-amount parsing, batch totals/statements, and vendor grouping.
// No I/O — lookups are passed in so validation stays testable without a
// database (same pattern as the dispatch CSV import).
//
// Honesty rules: amounts are vendor-entered decimals parsed exactly to
// cents (never through floats, never invented). A blank or unparsable
// amount is an error naming the amount missing — never $0. Duplicates and
// unmatched PO/job references are blocking exceptions; an amount that
// differs from the matched PO total is a warning flag only, because the
// three-way match still gates AP approval on the created invoice.
import type { ParsedCsv } from '../concrete/csv';

export const INTAKE_REQUIRED_COLUMNS = ['vendor_name', 'amount'] as const;

const normalizeName = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Parses a vendor-entered decimal amount ("1234.56", "1,234.56", "$42",
 * "-10.00") into exact integer cents. Returns null when blank or not a
 * plain decimal with at most two fraction digits — never guesses.
 */
export function parseAmountToMinor(raw: string): number | null {
  const cleaned = raw.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!cleaned) return null;
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const dollars = Number(match[2]);
  const cents = Number((match[3] ?? '').padEnd(2, '0') || '0');
  if (!Number.isSafeInteger(dollars)) return null;
  const minor = dollars * 100 + cents;
  if (!Number.isSafeInteger(minor)) return null;
  return match[1] === '-' ? -minor : minor;
}

const isIsoDate = (v: string) => {
  // Date.parse rolls 2026-02-30 over to March, so verify the components.
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!match) return false;
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return (
    dt.getUTCFullYear() === Number(match[1]) &&
    dt.getUTCMonth() === Number(match[2]) - 1 &&
    dt.getUTCDate() === Number(match[3])
  );
};

export interface IntakeOrderLookup {
  id: string;
  reference: string | null;
  supplierName: string;
  totalMinor: number | null;
  jobId: string;
}

export interface IntakeJobLookup {
  id: string;
  number: string;
}

export interface IntakeExistingInvoice {
  vendorName: string;
  invoiceNumber: string | null;
  amountMinor: number;
}

export interface IntakeLookups {
  orders: readonly IntakeOrderLookup[];
  jobs: readonly IntakeJobLookup[];
  existingInvoices: readonly IntakeExistingInvoice[];
}

export interface IntakeParsedRow {
  vendorName: string;
  invoiceNumber: string | null;
  poReference: string | null;
  jobNumber: string | null;
  costCode: string | null;
  amountMinor: number;
  currency: string;
  dueOn: string | null;
  supplierOrderId: string | null;
  jobId: string | null;
}

export interface IntakeRowResult {
  line: number;
  valid: boolean;
  errors: string[];
  warnings: string[];
  values: Record<string, string>;
  parsed: IntakeParsedRow | null;
  /** Parsed amount even when other fields fail (null when unparsable). */
  amountMinorOrNull: number | null;
}

export function validateIntakeRows(parsed: ParsedCsv, lookups: IntakeLookups): IntakeRowResult[] {
  const missingCols = INTAKE_REQUIRED_COLUMNS.filter((c) => !parsed.columns.includes(c));
  const ordersByRef = new Map<string, IntakeOrderLookup>();
  for (const o of lookups.orders) {
    if (o.reference) ordersByRef.set(normalizeName(o.reference), o);
  }
  const jobsByNumber = new Map<string, IntakeJobLookup>();
  for (const j of lookups.jobs) jobsByNumber.set(normalizeName(j.number), j);
  const existingKeys = new Set(
    lookups.existingInvoices
      .filter((i) => i.invoiceNumber)
      .map((i) => `${normalizeName(i.vendorName)}|${i.invoiceNumber!.trim().toLowerCase()}|${i.amountMinor}`),
  );
  const seenInFile = new Set<string>();

  return parsed.rows.map((row) => {
    const v = row.values;
    const errors: string[] = [];
    const warnings: string[] = [];
    if (missingCols.length > 0) {
      errors.push(`Missing required column(s): ${missingCols.join(', ')}.`);
    }
    const vendorName = (v['vendor_name'] ?? '').trim();
    if (!vendorName) errors.push('vendor_name is required.');
    else if (vendorName.length > 180) errors.push('vendor_name is longer than 180 characters.');

    const amountRaw = v['amount'] ?? '';
    const amountMinor = parseAmountToMinor(amountRaw);
    if (amountRaw.trim() === '') errors.push('amount is required — the amount is missing, so this row cannot be created.');
    else if (amountMinor === null) errors.push(`amount "${amountRaw}" is not a plain decimal amount like 1234.56.`);

    const invoiceNumber = (v['invoice_number'] ?? '').trim() || null;
    if (invoiceNumber && invoiceNumber.length > 80) errors.push('invoice_number is longer than 80 characters.');

    const currencyRaw = (v['currency'] ?? '').trim().toUpperCase();
    const currency = currencyRaw === '' ? 'USD' : currencyRaw;
    if (!/^[A-Z]{3}$/.test(currency)) errors.push(`currency "${currencyRaw}" is not a 3-letter currency code.`);

    const dueOn = (v['due_on'] ?? '').trim() || null;
    if (dueOn && !isIsoDate(dueOn)) errors.push('due_on must be a date like 2026-12-01.');

    const poReference = (v['po_reference'] ?? '').trim() || null;
    const jobNumber = (v['job_number'] ?? '').trim() || null;
    const costCode = (v['cost_code'] ?? '').trim() || null;
    if (costCode && costCode.length > 24) errors.push('cost_code is longer than 24 characters.');

    let supplierOrderId: string | null = null;
    let jobId: string | null = null;
    if (poReference) {
      const matchedOrder = ordersByRef.get(normalizeName(poReference)) ?? null;
      if (!matchedOrder) {
        errors.push(`Purchase order "${poReference}" was not found in this company.`);
      } else {
        supplierOrderId = matchedOrder.id;
        jobId = matchedOrder.jobId;
        if (vendorName && normalizeName(matchedOrder.supplierName) !== normalizeName(vendorName)) {
          errors.push(
            `Vendor "${vendorName}" does not match the supplier "${matchedOrder.supplierName}" on purchase order "${poReference}".`,
          );
        }
        if (amountMinor !== null && matchedOrder.totalMinor !== null && amountMinor !== matchedOrder.totalMinor) {
          warnings.push(
            `Amount differs from the purchase order total (${matchedOrder.totalMinor} minor units). The invoice can still be captured; three-way match will gate approval.`,
          );
        }
      }
    }
    if (jobNumber) {
      const job = jobsByNumber.get(normalizeName(jobNumber)) ?? null;
      if (!job) {
        errors.push(`Job "${jobNumber}" was not found in this company.`);
      } else if (jobId && jobId !== job.id) {
        errors.push(`Job "${jobNumber}" does not match the job on purchase order "${poReference}".`);
      } else {
        jobId = job.id;
      }
    }

    if (vendorName && invoiceNumber && amountMinor !== null) {
      const key = `${normalizeName(vendorName)}|${invoiceNumber.toLowerCase()}|${amountMinor}`;
      if (existingKeys.has(key)) {
        errors.push(`Duplicate: an AP invoice for vendor "${vendorName}" number "${invoiceNumber}" with this amount already exists.`);
      } else if (seenInFile.has(key)) {
        errors.push(`Duplicate row in this file: vendor "${vendorName}" number "${invoiceNumber}" with this amount appears more than once.`);
      } else {
        seenInFile.add(key);
      }
    }

    const valid = errors.length === 0 && amountMinor !== null;
    return {
      line: row.line,
      valid,
      errors,
      warnings,
      values: v,
      parsed: valid
        ? {
            vendorName,
            invoiceNumber,
            poReference,
            jobNumber,
            costCode,
            amountMinor: amountMinor!,
            currency,
            dueOn,
            supplierOrderId,
            jobId,
          }
        : null,
      amountMinorOrNull: amountMinor,
    };
  });
}

// ---------------------------------------------------------------- batches

export interface BatchItemForTotals {
  amountMinor: number;
  vendorName: string;
  invoiceNumber: string | null;
}

/** Batch total from stored item amounts only. */
export function batchTotalMinor(items: readonly BatchItemForTotals[]): number {
  return items.reduce((s, i) => s + i.amountMinor, 0);
}

/** Per-vendor statements inside a batch, in first-seen vendor order. */
export function vendorStatements(items: readonly BatchItemForTotals[]) {
  const byVendor = new Map<string, { vendorName: string; itemCount: number; subtotalMinor: number; invoiceNumbers: (string | null)[] }>();
  for (const item of items) {
    const key = normalizeName(item.vendorName);
    const entry = byVendor.get(key) ?? {
      vendorName: item.vendorName,
      itemCount: 0,
      subtotalMinor: 0,
      invoiceNumbers: [],
    };
    entry.itemCount += 1;
    entry.subtotalMinor += item.amountMinor;
    entry.invoiceNumbers.push(item.invoiceNumber);
    byVendor.set(key, entry);
  }
  return [...byVendor.values()];
}

/** Remittance reference for one batch item: batch label slug + invoice number (or item tail). */
export function remittanceReference(batchLabel: string, invoiceNumber: string | null, itemId: string): string {
  const slug = batchLabel.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'BATCH';
  const tail = (invoiceNumber?.trim() || itemId.slice(0, 8)).toUpperCase().replace(/[^A-Z0-9-]+/g, '-');
  return `${slug}/${tail}`.slice(0, 120);
}

// ---------------------------------------------------------------- tracking

export interface VendorInvoiceForSummary {
  vendorName: string;
  status: string;
  amountMinor: number;
  currency: string;
  paymentRecordedAt: Date | null;
  waiverOnFile: boolean;
}

export function summarizeVendors(invoices: readonly VendorInvoiceForSummary[]) {
  const byVendor = new Map<
    string,
    {
      vendorName: string;
      pendingCount: number;
      pendingMinor: number;
      recordedCount: number;
      recordedMinor: number;
      lastRecordedAt: Date | null;
      missingWaiverCount: number;
      currency: string;
    }
  >();
  for (const inv of invoices) {
    const key = normalizeName(inv.vendorName);
    const entry = byVendor.get(key) ?? {
      vendorName: inv.vendorName,
      pendingCount: 0,
      pendingMinor: 0,
      recordedCount: 0,
      recordedMinor: 0,
      lastRecordedAt: null,
      missingWaiverCount: 0,
      currency: inv.currency,
    };
    if (inv.status === 'approved') {
      entry.pendingCount += 1;
      entry.pendingMinor += inv.amountMinor;
    }
    if (inv.status === 'payment_recorded') {
      entry.recordedCount += 1;
      entry.recordedMinor += inv.amountMinor;
      if (inv.paymentRecordedAt && (!entry.lastRecordedAt || inv.paymentRecordedAt > entry.lastRecordedAt)) {
        entry.lastRecordedAt = inv.paymentRecordedAt;
      }
      if (!inv.waiverOnFile) entry.missingWaiverCount += 1;
    }
    byVendor.set(key, entry);
  }
  return [...byVendor.values()].sort((a, b) => a.vendorName.localeCompare(b.vendorName));
}

/** Waiver flag for one invoice: on file only when received/verified. */
export function waiverFlag(
  status: string,
  waiverStatus: string | null,
): 'on_file' | 'missing' | 'pending' {
  if (waiverStatus === 'received' || waiverStatus === 'verified') return 'on_file';
  return status === 'payment_recorded' ? 'missing' : 'pending';
}
