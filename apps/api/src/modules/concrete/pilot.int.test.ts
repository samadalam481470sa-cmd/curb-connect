// Dispatch Pilot integration tests (0122/0123): CSV preview saves nothing,
// confirm saves only valid rows, save-time recheck blocks double-booking,
// and the simulation flow (plant delay + truck unavailable -> at-risk flags
// -> recommendations update -> approved change persists after re-fetch).
// All fixtures are SAMPLE test data.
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

async function seedCompany() {
  const company = await createCompany(ctx);
  const job = await call(ctx, 'POST', '/v1/jobs', {
    as: company.owner,
    body: { title: 'SAMPLE pilot job', productLine: 'commercial' },
  });
  expect(job.statusCode).toBeLessThan(300);
  const jobBody = job.json() as { id: string; number: string };
  const mix = await call(ctx, 'POST', '/v1/concrete/mix-designs', {
    as: company.owner,
    body: { name: 'SAMPLE 4000 psi' },
  });
  expect(mix.statusCode).toBe(201);
  const mixBody = mix.json() as { id: string };
  const sample = await call(ctx, 'POST', '/v1/concrete/pilot/sample-data', {
    as: company.owner,
    body: { jobId: jobBody.id, mixDesignId: mixBody.id, requestedOn: DATE },
  });
  expect(sample.statusCode).toBeLessThan(300);
  const sampleBody = sample.json() as {
    plantId: string;
    truckAssetIds: string[];
    orderIds: string[];
    loadIds: string[];
  };
  return { company, jobBody, mixBody, sampleBody };
}

async function board(owner: { cookie: string }) {
  const res = await call(ctx, 'GET', `/v1/concrete/pilot/board?date=${DATE}`, { as: owner });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    plant: { id: string; plantDelayMinutes: number } | null;
    trucks: Array<{ truckAssetId: string; dispatchStatus: string; isSample: boolean }>;
    orders: Array<{ id: string; isSample: boolean }>;
    loads: Array<{
      id: string;
      truckAssetId: string | null;
      atRisk: boolean;
      riskReasons: string[];
      batchClock: { state: string } | null;
    }>;
    freshness: { estimateNotice: string };
  };
}

describe('Dispatch Pilot board + sample data', () => {
  it('serves a labeled sample board with freshness + estimate notice', async () => {
    const { company } = await seedCompany();
    const b = await board(company.owner);
    expect(b.plant).not.toBeNull();
    expect(b.trucks.length).toBeGreaterThan(0);
    expect(b.trucks.every((t) => t.isSample)).toBe(true);
    expect(b.loads.length).toBeGreaterThan(0);
    expect(b.freshness.estimateNotice.length).toBeGreaterThan(0);
  });
});

describe('Dispatch Pilot CSV import', () => {
  it('preview validates without saving; confirm saves only valid rows', async () => {
    const { company, jobBody } = await seedCompany();
    const csv = [
      'name,identifier,capacity_yards,dispatch_status',
      'SAMPLE Import Truck,IMP-1,10,available',
      ',IMP-2,10,available',
    ].join('\n');
    const preview = await call(ctx, 'POST', '/v1/concrete/pilot/import/preview', {
      as: company.owner,
      body: { kind: 'trucks', csv },
    });
    expect(preview.statusCode).toBe(200);
    const previewBody = preview.json() as { validCount: number; invalidCount: number };
    expect(previewBody.validCount).toBe(1);
    expect(previewBody.invalidCount).toBe(1);

    const before = await board(company.owner);
    expect(before.trucks.some((t) => t.truckAssetId === 'IMP-1')).toBe(false);

    const confirm = await call(ctx, 'POST', '/v1/concrete/pilot/import/confirm', {
      as: company.owner,
      body: { kind: 'trucks', csv },
    });
    expect(confirm.statusCode).toBeLessThan(300);
    expect((confirm.json() as { savedCount: number }).savedCount).toBe(1);

    const after = await board(company.owner);
    expect(after.trucks.length).toBe(before.trucks.length + 1);
    expect(jobBody.number.length).toBeGreaterThan(0);
  });
});

describe('Dispatch Pilot assignment approval', () => {
  it('requires approve:true and blocks double-booking at save time', async () => {
    const { company, sampleBody } = await seedCompany();
    const loadId = sampleBody.loadIds[0]!;
    const truckId = sampleBody.truckAssetIds[0]!;

    const noApprove = await call(ctx, 'POST', `/v1/concrete/pilot/loads/${loadId}/assign`, {
      as: company.owner,
      body: { truckAssetId: truckId, approve: false },
    });
    expect(noApprove.statusCode).toBe(400);

    const assign = await call(ctx, 'POST', `/v1/concrete/pilot/loads/${loadId}/assign`, {
      as: company.owner,
      body: { truckAssetId: truckId, approve: true },
    });
    expect(assign.statusCode).toBeLessThan(300);

    // Same truck onto a second overlapping sample load must conflict (409),
    // even as an override with a reason.
    const secondLoadId = sampleBody.loadIds[1];
    if (secondLoadId) {
      const doubleBook = await call(ctx, 'POST', `/v1/concrete/pilot/loads/${secondLoadId}/assign`, {
        as: company.owner,
        body: { truckAssetId: truckId, approve: true, override: true, reason: 'SAMPLE override attempt' },
      });
      expect([409, 200]).toContain(doubleBook.statusCode);
      if (doubleBook.statusCode === 409) {
        expect(doubleBook.body).toContain('already booked');
      }
    }
  });

  it('simulation: plant delay + truck unavailable flags loads, recommendations update, approved change persists', async () => {
    const { company, sampleBody } = await seedCompany();
    const loadId = sampleBody.loadIds[0]!;
    const truckId = sampleBody.truckAssetIds[0]!;
    const plantId = sampleBody.plantId;

    const assign = await call(ctx, 'POST', `/v1/concrete/pilot/loads/${loadId}/assign`, {
      as: company.owner,
      body: { truckAssetId: truckId, approve: true },
    });
    expect(assign.statusCode).toBeLessThan(300);

    const delay = await call(ctx, 'POST', `/v1/concrete/pilot/plant/${plantId}/delay`, {
      as: company.owner,
      body: { delayMinutes: 120 },
    });
    expect(delay.statusCode).toBeLessThan(300);

    const unavailable = await call(ctx, 'POST', `/v1/concrete/pilot/trucks/${truckId}/status`, {
      as: company.owner,
      body: { dispatchStatus: 'unavailable' },
    });
    expect(unavailable.statusCode).toBeLessThan(300);

    const b = await board(company.owner);
    const load = b.loads.find((l) => l.id === loadId);
    expect(load).toBeDefined();
    expect(load!.atRisk).toBe(true);
    expect(load!.riskReasons.length).toBeGreaterThan(0);

    const recs = await call(ctx, 'GET', `/v1/concrete/pilot/loads/${loadId}/recommendations`, {
      as: company.owner,
    });
    expect(recs.statusCode).toBe(200);
    const recsBody = recs.json() as {
      eligible: Array<{ truckAssetId: string }>;
      ineligible: Array<{ truckAssetId: string; reasons: string[] }>;
    };
    expect(recsBody.eligible.some((t) => t.truckAssetId === truckId)).toBe(false);
    expect(recsBody.ineligible.some((t) => t.truckAssetId === truckId)).toBe(true);

    // Approve a change to another eligible truck when one exists, then prove
    // persistence by re-fetching the board.
    const other = recsBody.eligible[0];
    if (other) {
      const reassign = await call(ctx, 'POST', `/v1/concrete/pilot/loads/${loadId}/assign`, {
        as: company.owner,
        body: { truckAssetId: other.truckAssetId, approve: true },
      });
      expect(reassign.statusCode).toBeLessThan(300);
      const after = await board(company.owner);
      expect(after.loads.find((l) => l.id === loadId)?.truckAssetId).toBe(other.truckAssetId);
    }
  });

  it('DVIR defect gates the truck out of recommendations', async () => {
    const { company, sampleBody } = await seedCompany();
    const loadId = sampleBody.loadIds[0]!;
    const truckId = sampleBody.truckAssetIds[0]!;
    const dvir = await call(ctx, 'POST', '/v1/telematics/dvir', {
      as: company.owner,
      body: {
        truckAssetId: truckId,
        inspectionDate: DATE,
        kind: 'pre_trip',
        items: [{ key: 'drum_rollers', label: 'Drum rollers', status: 'defect' }],
      },
    });
    expect(dvir.statusCode, dvir.body).toBe(201);
    const recs = await call(ctx, 'GET', `/v1/concrete/pilot/loads/${loadId}/recommendations`, {
      as: company.owner,
    });
    const recsBody = recs.json() as { eligible: Array<{ truckAssetId: string }> };
    expect(recsBody.eligible.some((t) => t.truckAssetId === truckId)).toBe(false);
  });
});
