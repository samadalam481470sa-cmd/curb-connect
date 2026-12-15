import { describe, expect, it } from 'vitest';
import { parseCsv } from '../concrete/csv';
import {
  batchTotalMinor,
  parseAmountToMinor,
  remittanceReference,
  summarizeVendors,
  validateIntakeRows,
  vendorStatements,
  waiverFlag,
  type IntakeLookups,
} from './logic';

const lookups: IntakeLookups = {
  orders: [
    { id: 'po-1', reference: 'PO-1042', supplierName: 'Acme Lumber', totalMinor: 123456, jobId: 'job-1' },
  ],
  jobs: [{ id: 'job-1', number: 'J-210' }],
  existingInvoices: [{ vendorName: 'Old Vendor', invoiceNumber: 'INV-9', amountMinor: 5000 }],
};

const HEADER = 'vendor_name,invoice_number,po_reference,job_number,cost_code,amount,currency,due_on';

describe('parseAmountToMinor', () => {
  it('parses exact decimals to cents without floats', () => {
    expect(parseAmountToMinor('1234.56')).toBe(123456);
    expect(parseAmountToMinor('1,234.56')).toBe(123456);
    expect(parseAmountToMinor('$42')).toBe(4200);
    expect(parseAmountToMinor('0.1')).toBe(10);
    expect(parseAmountToMinor('-10.00')).toBe(-1000);
  });

  it('returns null for blank or non-decimal input — never a guessed zero', () => {
    expect(parseAmountToMinor('')).toBeNull();
    expect(parseAmountToMinor('  ')).toBeNull();
    expect(parseAmountToMinor('abc')).toBeNull();
    expect(parseAmountToMinor('12.345')).toBeNull();
    expect(parseAmountToMinor('1e3')).toBeNull();
  });
});

describe('validateIntakeRows', () => {
  it('accepts a row matched to a PO and job', () => {
    const rows = validateIntakeRows(
      parseCsv(`${HEADER}\nAcme Lumber,INV-1001,PO-1042,J-210,06-100,1234.56,USD,2026-12-15`),
      lookups,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.valid).toBe(true);
    expect(rows[0]!.parsed).toMatchObject({
      vendorName: 'Acme Lumber',
      amountMinor: 123456,
      supplierOrderId: 'po-1',
      jobId: 'job-1',
    });
    expect(rows[0]!.warnings).toEqual([]);
  });

  it('flags an amount that differs from the PO total as a warning, not an error', () => {
    const rows = validateIntakeRows(
      parseCsv(`${HEADER}\nAcme Lumber,INV-1002,PO-1042,,06-100,999.99,USD,`),
      lookups,
    );
    expect(rows[0]!.valid).toBe(true);
    expect(rows[0]!.warnings[0]).toContain('differs from the purchase order total');
  });

  it('blocks unmatched PO references and unmatched job numbers', () => {
    const rows = validateIntakeRows(
      parseCsv(`${HEADER}\nAcme Lumber,INV-1003,PO-9999,J-999,,10.00,USD,`),
      lookups,
    );
    expect(rows[0]!.valid).toBe(false);
    expect(rows[0]!.errors.join(' ')).toContain('was not found');
  });

  it('blocks a vendor that does not match the PO supplier', () => {
    const rows = validateIntakeRows(
      parseCsv(`${HEADER}\nWrong Vendor,INV-1004,PO-1042,,,10.00,USD,`),
      lookups,
    );
    expect(rows[0]!.valid).toBe(false);
    expect(rows[0]!.errors.join(' ')).toContain('does not match the supplier');
  });

  it('blocks duplicates against existing AP invoices and within the file', () => {
    const rows = validateIntakeRows(
      parseCsv(
        `${HEADER}\nOld Vendor,INV-9,,,,50.00,USD,\nNew Vendor,INV-1,,,,20.00,USD,\nNew Vendor,INV-1,,,,20.00,USD,`,
      ),
      lookups,
    );
    expect(rows[0]!.valid).toBe(false);
    expect(rows[0]!.errors.join(' ')).toContain('already exists');
    expect(rows[1]!.valid).toBe(true);
    expect(rows[2]!.valid).toBe(false);
    expect(rows[2]!.errors.join(' ')).toContain('Duplicate row in this file');
  });

  it('rejects a due date that is not a real calendar date', () => {
    const rows = validateIntakeRows(
      parseCsv(`${HEADER}\nAcme Lumber,INV-1006,,,,10.00,USD,2026-02-30`),
      lookups,
    );
    expect(rows[0]!.valid).toBe(false);
    expect(rows[0]!.errors.join(' ')).toContain('due_on must be a date');
  });

  it('names a missing amount instead of treating it as zero', () => {
    const rows = validateIntakeRows(parseCsv(`${HEADER}\nAcme Lumber,INV-1005,,,,,USD,`), lookups);
    expect(rows[0]!.valid).toBe(false);
    expect(rows[0]!.errors.join(' ')).toContain('amount is missing');
    expect(rows[0]!.amountMinorOrNull).toBeNull();
  });

  it('requires vendor_name and amount columns', () => {
    const rows = validateIntakeRows(parseCsv('invoice_number\nINV-1'), lookups);
    expect(rows[0]!.valid).toBe(false);
    expect(rows[0]!.errors.join(' ')).toContain('Missing required column');
  });
});

describe('batch totals and statements', () => {
  const items = [
    { amountMinor: 10000, vendorName: 'Acme Lumber', invoiceNumber: 'INV-1' },
    { amountMinor: 2500, vendorName: 'acme lumber', invoiceNumber: 'INV-2' },
    { amountMinor: 7000, vendorName: 'Beta Supply', invoiceNumber: null },
  ];

  it('sums stored amounts only', () => {
    expect(batchTotalMinor(items)).toBe(19500);
    expect(batchTotalMinor([])).toBe(0);
  });

  it('groups statements by vendor case-insensitively', () => {
    const statements = vendorStatements(items);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toMatchObject({ itemCount: 2, subtotalMinor: 12500 });
    expect(statements[1]).toMatchObject({ vendorName: 'Beta Supply', subtotalMinor: 7000 });
  });

  it('builds a stable remittance reference', () => {
    expect(remittanceReference('Dec Pay Run', 'INV-1', 'abcdef12-0000')).toBe('DEC-PAY-RUN/INV-1');
    expect(remittanceReference('', null, 'abcdef12-0000')).toBe('BATCH/ABCDEF12');
  });
});

describe('vendor summaries and waiver flags', () => {
  it('splits pending vs recorded and counts missing waivers', () => {
    const summaries = summarizeVendors([
      { vendorName: 'Acme', status: 'approved', amountMinor: 1000, currency: 'USD', paymentRecordedAt: null, waiverOnFile: false },
      { vendorName: 'Acme', status: 'payment_recorded', amountMinor: 2000, currency: 'USD', paymentRecordedAt: new Date('2026-11-01'), waiverOnFile: true },
      { vendorName: 'Acme', status: 'payment_recorded', amountMinor: 3000, currency: 'USD', paymentRecordedAt: new Date('2026-11-15'), waiverOnFile: false },
      { vendorName: 'Beta', status: 'captured', amountMinor: 9000, currency: 'USD', paymentRecordedAt: null, waiverOnFile: false },
    ]);
    const acme = summaries.find((s) => s.vendorName === 'Acme')!;
    expect(acme).toMatchObject({ pendingCount: 1, pendingMinor: 1000, recordedCount: 2, recordedMinor: 5000, missingWaiverCount: 1 });
    expect(acme.lastRecordedAt?.toISOString()).toBe('2026-11-15T00:00:00.000Z');
  });

  it('flags waivers: on file only when received or verified', () => {
    expect(waiverFlag('payment_recorded', 'verified')).toBe('on_file');
    expect(waiverFlag('payment_recorded', 'requested')).toBe('missing');
    expect(waiverFlag('payment_recorded', null)).toBe('missing');
    expect(waiverFlag('approved', null)).toBe('pending');
  });
});
