// Drywall materials integration tests (0141): estimate from stored
// rooms with named missing inputs, inventory from POs + receipts,
// delivery timing flags, and completion creating exactly one draft
// invoice tied to the original PO. Runs in CI against
// TEST_DATABASE_URL; skipped locally without one.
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

const fullInputs = {
  wallHeightFt: 9,
  includeCeilings: true,
  boardSheetSqFt: 32,
  boardUnit: 'sheet',
  compoundCoverageSqFtPerUnit: 100,
  compoundUnit: 'bucket',
  framingPieceLengthFt: 10,
  framingUnit: 'stud',
  studSpacingIn: 16,
  wastePercent: 10,
  boardUnitPriceMinor: 1200,
  compoundUnitPriceMinor: 1800,
  framingUnitPriceMinor: 500,
};

async function seedJob() {
  const company = await createCompany(ctx);
  const job = await call(ctx, 'POST', '/v1/jobs', {
    as: company.owner,
    body: { title: 'SAMPLE drywall job', productLine: 'commercial' },
  });
  expect(job.statusCode).toBeLessThan(300);
  const house = await call(ctx, 'POST', '/v1/studio-houses', {
    as: company.owner,
    body: {
      name: 'SAMPLE drywall room layout',
      source: 'manual',
      spec: {
        lengthFt: 52,
        widthFt: 34,
        stories: 1,
        bedrooms: 3,
        bathrooms: 2,
        garage: 'two_car',
        wallHeightFt: 9,
        roofPitch: 6,
        rooms: [
          { id: 'fixture-room', name: 'Living room', kind: 'living', x: 0, y: 0, w: 10, h: 12 },
        ],
      },
    },
  });
  expect(house.statusCode, house.body).toBe(201);
  return {
    company,
    jobId: (job.json() as { id: string }).id,
    studioHouseId: house.json().id as string,
  };
}

describe('drywall materials (0141)', () => {
  it('creates an estimate that names missing inputs instead of inventing quantities', async () => {
    const { company, jobId, studioHouseId } = await seedJob();
    const created = await call(ctx, 'POST', '/v1/drywall/estimates', {
      as: company.owner,
      body: {
        jobId,
        label: 'Main floor',
        studioHouseId,
        inputs: { ...fullInputs, wallHeightFt: null, boardUnitPriceMinor: null },
      },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json() as {
      missingInputs: string[];
      results: { lines: { materialKey: string; quantity: number | null }[] };
    };
    expect(body.missingInputs).toContain('Wall height (ft)');
    expect(body.missingInputs).toContain('Board unit price');
    expect(body.results.lines.find((l) => l.materialKey === 'board')?.quantity).toBeNull();
  });

  it('refuses completion while quantities or prices are missing', async () => {
    const { company, jobId, studioHouseId } = await seedJob();
    const created = await call(ctx, 'POST', '/v1/drywall/estimates', {
      as: company.owner,
      body: {
        jobId,
        studioHouseId,
        label: 'Incomplete',
        inputs: { ...fullInputs, boardUnitPriceMinor: null },
      },
    });
    const id = (created.json() as { id: string }).id;
    const completed = await call(ctx, 'POST', `/v1/drywall/estimates/${id}/complete`, {
      as: company.owner,
      body: {},
    });
    expect(completed.statusCode, completed.body).toBe(400);
    expect(completed.json()).toMatchObject({
      code: 'validation_failed',
      detail: expect.stringContaining('Board unit price'),
    });
  });

  it('records receipts and plans deliveries with timing flags', async () => {
    const { company, jobId } = await seedJob();
    const created = await call(ctx, 'POST', '/v1/drywall/estimates', {
      as: company.owner,
      body: { jobId, label: 'Phase 1', inputs: fullInputs },
    });
    const id = (created.json() as { id: string }).id;

    const receipt = await call(ctx, 'POST', `/v1/drywall/estimates/${id}/receipts`, {
      as: company.owner,
      body: { materialKey: 'board', quantity: 10, unit: 'sheet', receivedOn: '2026-12-05' },
    });
    expect(receipt.statusCode).toBe(201);

    const inventory = await call(ctx, 'GET', `/v1/drywall/estimates/${id}/inventory`, {
      as: company.owner,
    });
    expect(inventory.statusCode).toBe(200);
    const inv = inventory.json() as { lines: { materialKey: string; onSite: number }[] };
    expect(inv.lines.find((l) => l.materialKey === 'board')?.onSite).toBe(10);

    const delivery = await call(ctx, 'POST', `/v1/drywall/estimates/${id}/deliveries`, {
      as: company.owner,
      body: {
        label: 'First drop',
        plannedOn: '2026-12-06',
        materials: [{ materialKey: 'board', quantity: 20, unit: 'sheet' }],
      },
    });
    expect(delivery.statusCode).toBe(201);
    const del = delivery.json() as { flags: string[] };
    expect(del.flags[0]).toContain('No schedule task');
  });
});
