// Concrete Quality integration tests (0124): measurement CRUD + org
// scoping, spec checks from entered mix ranges, source labeling, cylinder
// results, and out-of-spec propagation to the dispatch board. SAMPLE data.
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

const DATE = '2026-12-01';

async function seed() {
  const company = await createCompany(ctx);
  const job = await call(ctx, 'POST', '/v1/jobs', {
    as: company.owner,
    body: { title: 'SAMPLE quality job', productLine: 'commercial' },
  });
  const jobId = (job.json() as { id: string }).id;
  const mix = await call(ctx, 'POST', '/v1/concrete/mix-designs', {
    as: company.owner,
    body: { name: 'SAMPLE quality mix' },
  });
  const mixId = (mix.json() as { id: string }).id;
  const sample = await call(ctx, 'POST', '/v1/concrete/pilot/sample-data', {
    as: company.owner,
    body: { jobId, mixDesignId: mixId, requestedOn: DATE },
  });
  const sampleBody = sample.json() as { loadIds: string[] };
  return { company, mixId, loadId: sampleBody.loadIds[0]! };
}

describe('Concrete Quality measurements', () => {
  it('records an entered test, checks it against entered spec ranges, and flags the board', async () => {
    const { company, mixId, loadId } = await seed();
    const spec = await call(ctx, 'PATCH', `/v1/concrete/mix-designs/${mixId}/spec-ranges`, {
      as: company.owner,
      body: { targetSlumpIn: 4, slumpToleranceIn: 1, airMinPct: 4, airMaxPct: 7, tempMinF: 50, tempMaxF: 90 },
    });
    expect(spec.statusCode).toBe(200);

    const inSpec = await call(ctx, 'POST', `/v1/concrete/pilot/loads/${loadId}/quality`, {
      as: company.owner,
      body: { source: 'entered_test', testMethod: 'ASTM C143', slumpIn: 4.25, concreteTempF: 72, airContentPct: 5.5, testerName: 'SAMPLE tester' },
    });
    expect(inSpec.statusCode).toBe(201);
    expect((inSpec.json() as { outOfSpec: boolean }).outOfSpec).toBe(false);

    const outSpec = await call(ctx, 'POST', `/v1/concrete/pilot/loads/${loadId}/quality`, {
      as: company.owner,
      body: { source: 'entered_test', testMethod: 'ASTM C143', slumpIn: 8, concreteTempF: 72 },
    });
    expect(outSpec.statusCode).toBe(201);
    const outBody = outSpec.json() as { outOfSpec: boolean; specChecks: Array<{ property: string; status: string }> };
    expect(outBody.outOfSpec).toBe(true);
    expect(outBody.specChecks.find((c) => c.property === 'slump')?.status).toBe('out_of_spec');

    const board = await call(ctx, 'GET', `/v1/concrete/pilot/board?date=${DATE}`, { as: company.owner });
    const loads = (board.json() as { loads: Array<{ id: string; qualityOutOfSpec: boolean | null }> }).loads;
    expect(loads.find((l) => l.id === loadId)?.qualityOutOfSpec).toBe(true);
  });

  it('no spec entered means no-spec checks, and estimates stay labeled', async () => {
    const { company, loadId } = await seed();
    const est = await call(ctx, 'POST', `/v1/concrete/pilot/loads/${loadId}/quality`, {
      as: company.owner,
      body: { source: 'estimate', slumpIn: 5 },
    });
    expect(est.statusCode).toBe(201);
    const body = est.json() as { source: string; specChecks: Array<{ status: string }> };
    expect(body.source).toBe('estimate');
    expect(body.specChecks.every((c) => c.status === 'no_spec_entered' || c.status === 'not_measured')).toBe(true);

    const list = await call(ctx, 'GET', `/v1/concrete/pilot/loads/${loadId}/quality`, { as: company.owner });
    const items = (list.json() as { items: Array<{ source: string }> }).items;
    expect(items[0]?.source).toBe('estimate');
  });

  it('cylinder results attach to the load and appear in the report', async () => {
    const { company, loadId } = await seed();
    const cyl = await call(ctx, 'POST', `/v1/concrete/pilot/loads/${loadId}/cylinders`, {
      as: company.owner,
      body: { ageDays: 28, strengthPsi: 4650, labName: 'SAMPLE lab' },
    });
    expect(cyl.statusCode).toBe(201);

    const report = await call(ctx, 'GET', `/v1/concrete/pilot/quality-report?from=${DATE}&to=${DATE}`, { as: company.owner });
    expect(report.statusCode).toBe(200);
    const rows = (report.json() as { items: Array<{ loadId: string; cylinders: Array<{ strengthPsi: number }> }> }).items;
    expect(rows.find((r) => r.loadId === loadId)?.cylinders[0]?.strengthPsi).toBe(4650);
  });

  it('org scoping: another company cannot read or write this load\'s measurements', async () => {
    const { loadId } = await seed();
    const other = await createCompany(ctx);
    const read = await call(ctx, 'GET', `/v1/concrete/pilot/loads/${loadId}/quality`, { as: other.owner });
    expect(read.statusCode).toBe(404);
    const write = await call(ctx, 'POST', `/v1/concrete/pilot/loads/${loadId}/quality`, {
      as: other.owner,
      body: { slumpIn: 4 },
    });
    expect(write.statusCode).toBe(404);
  });
});
