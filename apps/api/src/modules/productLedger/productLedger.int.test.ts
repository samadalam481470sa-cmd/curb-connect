// Product Ledger integration tests (0148): dual-party baseline lock,
// locked-line refusal, change-order application creating a new
// version, supersede on re-approval, exports, and the audit trail.
// Runs in CI against TEST_DATABASE_URL; skipped locally without one.
// Plan-quantity diffing is covered by logic.test.ts (a takeoff project
// needs a plan upload, which this suite does not set up).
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

async function seedLedger() {
  const company = await createCompany(ctx);
  const job = await call(ctx, 'POST', '/v1/jobs', {
    as: company.owner,
    body: { title: 'SAMPLE ledger job', productLine: 'commercial' },
  });
  expect(job.statusCode, job.body).toBeLessThan(300);
  const jobId = (job.json() as { id: string }).id;
  const ledger = await call(ctx, 'POST', '/v1/ledger/ledgers', {
    as: company.owner,
    body: { jobId, label: 'Main budget', seedFrom: 'none' },
  });
  expect(ledger.statusCode, ledger.body).toBe(201);
  const ledgerId = (ledger.json() as { id: string }).id;

  const slab = await call(ctx, 'POST', `/v1/ledger/ledgers/${ledgerId}/lines`, {
    as: company.owner,
    body: {
      costCode: '03-300',
      division: '03 Concrete',
      label: 'Slab pour',
      quantity: 42,
      unit: 'yd3',
      unitPriceMinor: 18_500,
    },
  });
  expect(slab.statusCode, slab.body).toBe(201);
  const paint = await call(ctx, 'POST', `/v1/ledger/ledgers/${ledgerId}/lines`, {
    as: company.owner,
    body: { costCode: '09-900', label: 'Paint allowance', kind: 'allowance' },
  });
  expect(paint.statusCode, paint.body).toBe(201);
  return { company, jobId, ledgerId, slabLineId: (slab.json() as { id: string }).id };
}

async function submitAndApprove(
  company: Awaited<ReturnType<typeof createCompany>>,
  ledgerId: string,
) {
  const submitted = await call(ctx, 'POST', `/v1/ledger/ledgers/${ledgerId}/submit`, {
    as: company.owner,
    body: {},
  });
  expect(submitted.statusCode, submitted.body).toBe(200);
  const builder = await call(ctx, 'POST', `/v1/ledger/ledgers/${ledgerId}/approve`, {
    as: company.owner,
    body: { party: 'builder', signerName: 'Sam Builder', typedSignature: 'Sam Builder', consent: true },
  });
  expect(builder.statusCode, builder.body).toBe(200);
  expect((builder.json() as { locked: boolean }).locked).toBe(false);
  const customer = await call(ctx, 'POST', `/v1/ledger/ledgers/${ledgerId}/approve`, {
    as: company.owner,
    body: {
      party: 'customer',
      signerName: 'Pat Homeowner',
      typedSignature: 'Pat Homeowner',
      consent: true,
    },
  });
  expect(customer.statusCode, customer.body).toBe(200);
  return customer.json() as {
    locked: boolean;
    ledger: { status: string; baselineVersionNumber: number | null };
    version: { status: string; totalMinor: number | null; unpricedLineCount: number };
  };
}

describe('product ledger (0148)', () => {
  it('locks the baseline only after both parties approve, and refuses direct edits after', async () => {
    const { company, ledgerId, slabLineId } = await seedLedger();

    const view = await call(ctx, 'GET', `/v1/ledger/ledgers/${ledgerId}/view`, { as: company.owner });
    expect(view.statusCode, view.body).toBe(200);
    const viewBody = view.json() as {
      totalBudgetMinor: number | null;
      unpricedLineCount: number;
      groups: { division: string }[];
    };
    expect(viewBody.totalBudgetMinor).toBe(777_000);
    expect(viewBody.unpricedLineCount).toBe(1);
    expect(viewBody.groups.map((g) => g.division)).toContain('03 Concrete');

    const approved = await submitAndApprove(company, ledgerId);
    expect(approved.locked).toBe(true);
    expect(approved.ledger.status).toBe('locked');
    expect(approved.ledger.baselineVersionNumber).toBe(1);
    expect(approved.version.status).toBe('approved');
    expect(approved.version.totalMinor).toBe(777_000);
    expect(approved.version.unpricedLineCount).toBe(1);

    const detail = await call(ctx, 'GET', `/v1/ledger/ledgers/${ledgerId}`, { as: company.owner });
    const line = (detail.json() as { lines: { id: string; revision: number }[] }).lines.find(
      (l) => l.id === slabLineId,
    );
    const edit = await call(ctx, 'PATCH', `/v1/ledger/lines/${slabLineId}`, {
      as: company.owner,
      headers: { 'if-match': `"${line?.revision ?? 1}"` },
      body: { unitPriceMinor: 20_000 },
    });
    expect(edit.statusCode, edit.body).toBe(409);
    expect(edit.json()).toMatchObject({ detail: expect.stringContaining('change order') });
  });

  it('applies a signed change order as a new version and supersedes on re-approval', async () => {
    const { company, ledgerId } = await seedLedger();
    await submitAndApprove(company, ledgerId);

    const co = await call(ctx, 'POST', `/v1/ledger/ledgers/${ledgerId}/change-orders`, {
      as: company.owner,
      body: {
        title: 'Thicker slab',
        reason: 'Engineer revised the slab thickness',
        adjustments: [
          { costCode: '03-300', quantity: 50, unit: 'yd3', unitPriceMinor: 18_500 },
          { costCode: '09-900', setAmountMinor: 25_000 },
        ],
      },
    });
    expect(co.statusCode, co.body).toBe(201);
    const coBody = co.json() as { id: string; amountDeltaMinor: number };
    expect(coBody.amountDeltaMinor).toBe(925_000 - 777_000 + 25_000);

    // Not signed yet: apply must refuse.
    const early = await call(ctx, 'POST', `/v1/ledger/ledgers/${ledgerId}/change-orders/${coBody.id}/apply`, {
      as: company.owner,
      body: {},
    });
    expect(early.statusCode, early.body).toBe(409);

    // Send and sign through the existing change-order machinery.
    let revision = 1;
    const patchStatus = async (body: Record<string, unknown>) => {
      const res = await call(ctx, 'PATCH', `/v1/change-orders/${coBody.id}/status`, {
        as: company.owner,
        headers: { 'if-match': `"${revision}"` },
        body,
      });
      expect(res.statusCode, res.body).toBe(200);
      revision = (res.json() as { revision: number }).revision;
      return res;
    };
    await patchStatus({ status: 'pending_internal_approval' });
    await patchStatus({ status: 'sent_to_customer', signerName: 'Pat Homeowner' });
    const signed = await call(ctx, 'POST', `/v1/change-orders/${coBody.id}/sign`, {
      as: company.owner,
      headers: { 'if-match': `"${revision}"` },
      body: { signerName: 'Pat Homeowner', typedSignature: 'Pat Homeowner', consent: true },
    });
    expect(signed.statusCode, signed.body).toBe(200);
    expect((signed.json() as { status: string }).status).toBe('accepted');

    const applied = await call(ctx, 'POST', `/v1/ledger/ledgers/${ledgerId}/change-orders/${coBody.id}/apply`, {
      as: company.owner,
      body: {},
    });
    expect(applied.statusCode, applied.body).toBe(200);
    const appliedBody = applied.json() as {
      created: boolean;
      version: { versionNumber: number; totalMinor: number | null };
    };
    expect(appliedBody.created).toBe(true);
    expect(appliedBody.version.versionNumber).toBe(2);
    expect(appliedBody.version.totalMinor).toBe(950_000);

    const again = await call(ctx, 'POST', `/v1/ledger/ledgers/${ledgerId}/change-orders/${coBody.id}/apply`, {
      as: company.owner,
      body: {},
    });
    expect((again.json() as { created: boolean }).created).toBe(false);

    const reapproved = await submitAndApprove(company, ledgerId);
    expect(reapproved.version.status).toBe('approved');

    const detail = await call(ctx, 'GET', `/v1/ledger/ledgers/${ledgerId}`, { as: company.owner });
    const detailBody = detail.json() as {
      ledger: { baselineVersionNumber: number | null; currentApprovedVersionNumber: number | null };
      versions: { versionNumber: number; status: string }[];
    };
    expect(detailBody.ledger.baselineVersionNumber).toBe(1);
    expect(detailBody.ledger.currentApprovedVersionNumber).toBe(2);
    expect(detailBody.versions.find((v) => v.versionNumber === 1)?.status).toBe('superseded');
  });

  it('exports a version as CSV and PDF and keeps an audit trail', async () => {
    const { company, ledgerId } = await seedLedger();
    await submitAndApprove(company, ledgerId);

    const detail = await call(ctx, 'GET', `/v1/ledger/ledgers/${ledgerId}`, { as: company.owner });
    const versionId = (detail.json() as { versions: { id: string }[] }).versions[0]!.id;

    const csv = await call(
      ctx,
      'GET',
      `/v1/ledger/ledgers/${ledgerId}/versions/${versionId}/export?format=csv`,
      { as: company.owner },
    );
    expect(csv.statusCode, csv.body).toBe(200);
    const csvBody = csv.json() as { format: string; filename: string; csv: string };
    expect(csvBody.format).toBe('csv');
    expect(csvBody.csv).toContain('Budget version,1');
    expect(csvBody.csv).toContain('Approved (customer),Pat Homeowner');
    expect(csvBody.csv).toContain('Slab pour');

    const pdf = await call(
      ctx,
      'GET',
      `/v1/ledger/ledgers/${ledgerId}/versions/${versionId}/export?format=pdf`,
      { as: company.owner },
    );
    expect(pdf.statusCode, pdf.body).toBe(200);
    const pdfBody = pdf.json() as { format: string; contentBase64: string; pages: number };
    expect(pdfBody.format).toBe('pdf');
    expect(pdfBody.contentBase64.length).toBeGreaterThan(1000);
    expect(pdfBody.pages).toBeGreaterThanOrEqual(1);

    const trail = await call(ctx, 'GET', `/v1/ledger/ledgers/${ledgerId}/trail`, { as: company.owner });
    const actions = (trail.json() as { items: { action: string }[] }).items.map((i) => i.action);
    expect(actions).toContain('ledger.created');
    expect(actions).toContain('ledger.version_approved');
  });

  it('previews recompute on a locked ledger without applying', async () => {
    const { company, ledgerId } = await seedLedger();
    await submitAndApprove(company, ledgerId);
    const preview = await call(ctx, 'POST', `/v1/ledger/ledgers/${ledgerId}/recompute`, {
      as: company.owner,
      body: { overrides: [{ costCode: '03-300', unitPriceMinor: 20_000 }], apply: false },
    });
    expect(preview.statusCode, preview.body).toBe(200);
    const body = preview.json() as { applied: boolean; afterTotalMinor: number | null; notes: string[] };
    expect(body.applied).toBe(false);
    expect(body.afterTotalMinor).toBe(840_000);
    expect(body.notes.join(' ')).toContain('locked');
  });
});
