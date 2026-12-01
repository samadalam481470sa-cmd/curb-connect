// Vendor payments integration tests (0138): intake preview/confirm with
// exceptions, batch lifecycle (add approved only, approve, record with
// remittance references), gated payout, and vendor tracking with waiver
// flags. Runs in CI against TEST_DATABASE_URL; skipped locally without one.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { call, createCompany, createTestContext, type TestContext } from '../../../test/helpers';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterEach(async () => {
  await ctx.cleanup();
});
afterAll(async () => {
  await ctx.close();
});

const HEADER = 'vendor_name,invoice_number,po_reference,job_number,cost_code,amount,currency,due_on';

async function seedApprovedInvoice(
  owner: { cookie: string },
  vendorName: string,
  amountMinor: number,
  invoiceNumber: string,
) {
  const created = await call(ctx, 'POST', '/v1/job-cost/ap-invoices', {
    as: owner,
    body: { vendorName, invoiceNumber, amountMinor, source: 'manual' },
  });
  expect(created.statusCode).toBe(201);
  const id = (created.json() as { id: string }).id;
  const approved = await call(ctx, 'POST', `/v1/job-cost/ap-invoices/${id}/decide`, {
    as: owner,
    body: { decision: 'approve' },
  });
  expect(approved.statusCode).toBe(200);
  return id;
}

describe('vendor payments (0138)', () => {
  it('previews intake with exceptions and creates only valid rows on confirm', async () => {
    const company = await createCompany(ctx);
    const csv = [
      HEADER,
      'Acme Lumber,INV-1001,,,,1234.56,USD,2026-12-15',
      'Acme Lumber,INV-1002,PO-MISSING,,,10.00,USD,',
      ',INV-1003,,,,10.00,USD,',
    ].join('\n');

    const preview = await call(ctx, 'POST', '/v1/vendor-payments/intake/preview', {
      as: company.owner,
      body: { csv },
    });
    expect(preview.statusCode).toBe(200);
    const previewJson = preview.json() as { validCount: number; exceptionCount: number };
    expect(previewJson.validCount).toBe(1);
    expect(previewJson.exceptionCount).toBe(2);

    const confirm = await call(ctx, 'POST', '/v1/vendor-payments/intake/confirm', {
      as: company.owner,
      body: { csv, fileName: 'vendor-invoices.csv' },
    });
    expect(confirm.statusCode).toBe(201);
    const confirmJson = confirm.json() as {
      intakeId: string;
      created: { line: number; apInvoiceId: string }[];
      skipped: { line: number }[];
    };
    expect(confirmJson.created).toHaveLength(1);
    expect(confirmJson.skipped).toHaveLength(2);

    const detail = await call(ctx, 'GET', `/v1/vendor-payments/intakes/${confirmJson.intakeId}`, {
      as: company.owner,
    });
    expect(detail.statusCode).toBe(200);
    const rows = (detail.json() as { rows: { disposition: string }[] }).rows;
    expect(rows.filter((r) => r.disposition === 'created')).toHaveLength(1);
    expect(rows.filter((r) => r.disposition === 'skipped')).toHaveLength(2);
  });

  it('runs a batch from draft to recorded with remittance references', async () => {
    const company = await createCompany(ctx);
    const invoiceId = await seedApprovedInvoice(company.owner, 'Acme Lumber', 123456, 'INV-2001');

    const batchRes = await call(ctx, 'POST', '/v1/vendor-payments/batches', {
      as: company.owner,
      body: { label: 'December pay run' },
    });
    expect(batchRes.statusCode).toBe(201);
    const batchId = (batchRes.json() as { id: string }).id;

    const added = await call(ctx, 'POST', `/v1/vendor-payments/batches/${batchId}/items`, {
      as: company.owner,
      body: { apInvoiceIds: [invoiceId] },
    });
    expect(added.statusCode).toBe(200);
    expect((added.json() as { totalMinor: number }).totalMinor).toBe(123456);

    const approved = await call(ctx, 'POST', `/v1/vendor-payments/batches/${batchId}/approve`, {
      as: company.owner,
      body: {},
    });
    expect(approved.statusCode).toBe(200);

    const payout = await call(ctx, 'POST', `/v1/vendor-payments/batches/${batchId}/payout`, {
      as: company.owner,
      body: {},
    });
    expect(payout.statusCode).toBe(200);
    expect(['not_connected', 'blocked']).toContain((payout.json() as { state: string }).state);

    const recorded = await call(ctx, 'POST', `/v1/vendor-payments/batches/${batchId}/record`, {
      as: company.owner,
      body: {},
    });
    expect(recorded.statusCode).toBe(200);
    const recordedJson = recorded.json() as {
      status: string;
      recordedVia: string;
      items: { remittanceReference: string | null }[];
    };
    expect(recordedJson.status).toBe('recorded');
    expect(recordedJson.recordedVia).toBe('recorded_by_hand');
    expect(recordedJson.items[0]!.remittanceReference).toContain('INV-2001');

    const vendors = await call(ctx, 'GET', '/v1/vendor-payments/vendors', { as: company.owner });
    expect(vendors.statusCode).toBe(200);
    const items = (vendors.json() as { items: { vendorName: string; recordedMinor: number; missingWaiverCount: number }[] }).items;
    const acme = items.find((i) => i.vendorName === 'Acme Lumber')!;
    expect(acme.recordedMinor).toBe(123456);
    expect(acme.missingWaiverCount).toBe(1);
  });

  it('refuses non-approved invoices in a batch', async () => {
    const company = await createCompany(ctx);
    const created = await call(ctx, 'POST', '/v1/job-cost/ap-invoices', {
      as: company.owner,
      body: { vendorName: 'Beta Supply', amountMinor: 5000, source: 'manual' },
    });
    const invoiceId = (created.json() as { id: string }).id;
    const batchRes = await call(ctx, 'POST', '/v1/vendor-payments/batches', {
      as: company.owner,
      body: { label: 'Guarded batch' },
    });
    const batchId = (batchRes.json() as { id: string }).id;
    const added = await call(ctx, 'POST', `/v1/vendor-payments/batches/${batchId}/items`, {
      as: company.owner,
      body: { apInvoiceIds: [invoiceId] },
    });
    expect(added.statusCode).toBe(409);
  });
});
