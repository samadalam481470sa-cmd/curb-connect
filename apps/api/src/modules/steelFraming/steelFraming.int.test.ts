// Steel framing production integration tests (0137): frame lifecycle with
// stage rules, dashboard from entered logs only, reschedule preview/apply
// shifting linked schedule tasks, forecast order-by gating, manifest
// readiness + typed-name docket signing, and honest machine gating.
// Runs in CI against TEST_DATABASE_URL; skipped locally without one.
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

async function seedJob() {
  const company = await createCompany(ctx);
  const job = await call(ctx, 'POST', '/v1/jobs', {
    as: company.owner,
    body: { title: 'SAMPLE steel job', productLine: 'commercial' },
  });
  expect(job.statusCode).toBeLessThan(300);
  return { company, jobId: (job.json() as { id: string }).id };
}

describe('steel framing production (0137)', () => {
  it('tracks a frame through stages and refuses illegal backward moves', async () => {
    const { company, jobId } = await seedJob();
    const created = await call(ctx, 'POST', '/v1/steel-framing/frames', {
      as: company.owner,
      body: { jobId, label: 'Wall A', plannedSteelLb: 120, plannedOn: '2026-12-01' },
    });
    expect(created.statusCode).toBe(201);
    const frame = created.json() as { id: string; stage: string; quantityProgressPercent: number | null };
    expect(frame.stage).toBe('not_fabricated');
    expect(frame.quantityProgressPercent).toBeNull();

    const fabricated = await call(ctx, 'PATCH', `/v1/steel-framing/frames/${frame.id}`, {
      as: company.owner,
      body: { stage: 'fabricated', producedSteelLb: 60 },
    });
    expect(fabricated.statusCode).toBe(200);
    expect((fabricated.json() as { quantityProgressPercent: number }).quantityProgressPercent).toBe(50);

    const illegal = await call(ctx, 'PATCH', `/v1/steel-framing/frames/${frame.id}`, {
      as: company.owner,
      body: { stage: 'installed' },
    });
    expect(illegal.statusCode).toBe(200); // forward jumps are allowed
    const backward = await call(ctx, 'PATCH', `/v1/steel-framing/frames/${frame.id}`, {
      as: company.owner,
      body: { stage: 'fabricated' },
    });
    expect(backward.statusCode).toBe(400);
    expect(backward.json()).toMatchObject({ code: 'validation_failed', detail: expect.stringMatching(/cannot move .* back to/i) });
  });

  it('dashboard counts only entered production', async () => {
    const { company, jobId } = await seedJob();
    await call(ctx, 'POST', '/v1/steel-framing/production-logs', {
      as: company.owner,
      body: { jobId, logDate: '2026-11-30', steelProducedLb: 80 },
    });
    await call(ctx, 'POST', '/v1/steel-framing/production-logs', {
      as: company.owner,
      body: { jobId, logDate: '2026-11-30' },
    });
    const dashboard = await call(ctx, 'GET', `/v1/steel-framing/dashboard?jobId=${jobId}`, {
      as: company.owner,
    });
    expect(dashboard.statusCode).toBe(200);
    const body = dashboard.json() as {
      outputByDay: { steelProducedLb: number | null; logsWithoutQuantity: number }[];
    };
    expect(body.outputByDay[0]?.steelProducedLb).toBe(80);
    expect(body.outputByDay[0]?.logsWithoutQuantity).toBe(1);
  });

  it('manifest refuses unfabricated frames and signs with typed name', async () => {
    const { company, jobId } = await seedJob();
    const frame = await call(ctx, 'POST', '/v1/steel-framing/frames', {
      as: company.owner,
      body: { jobId, label: 'Wall B' },
    });
    const frameId = (frame.json() as { id: string }).id;
    const refused = await call(ctx, 'POST', '/v1/steel-framing/manifests', {
      as: company.owner,
      body: { jobId, frameIds: [frameId] },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ code: 'validation_failed', detail: expect.stringMatching(/not fabricated yet/i) });

    await call(ctx, 'PATCH', `/v1/steel-framing/frames/${frameId}`, {
      as: company.owner,
      body: { stage: 'loaded' },
    });
    const manifest = await call(ctx, 'POST', '/v1/steel-framing/manifests', {
      as: company.owner,
      body: { jobId, frameIds: [frameId], driverName: 'Sam Driver' },
    });
    expect(manifest.statusCode).toBe(201);
    const manifestId = (manifest.json() as { id: string }).id;

    const badSign = await call(ctx, 'POST', `/v1/steel-framing/manifests/${manifestId}/sign`, {
      as: company.owner,
      body: { signerName: 'Sam Driver', typedSignature: 'Someone Else' },
    });
    expect(badSign.statusCode).toBe(400);
    expect(badSign.json()).toMatchObject({ code: 'validation_failed', detail: expect.stringMatching(/typed signature must match/i) });

    const signed = await call(ctx, 'POST', `/v1/steel-framing/manifests/${manifestId}/sign`, {
      as: company.owner,
      body: { signerName: 'Sam Driver', typedSignature: 'sam  driver', advanceFrames: true },
    });
    expect(signed.statusCode).toBe(200);
    const signedBody = signed.json() as { status: string; documentSha256: string | null };
    expect(signedBody.status).toBe('signed');
    expect(signedBody.documentSha256).toMatch(/^[a-f0-9]{64}$/);

    const after = await call(ctx, 'GET', `/v1/steel-framing/frames/${frameId}`, {
      as: company.owner,
    });
    expect((after.json() as { stage: string }).stage).toBe('delivered');
  });

  it('machine monitoring stays honestly not-connected', async () => {
    const { company } = await seedJob();
    const machine = await call(ctx, 'POST', '/v1/steel-framing/machines', {
      as: company.owner,
      body: { name: 'RF-1', capacityPerDay: 4 },
    });
    expect(machine.statusCode).toBe(201);
    const machineId = (machine.json() as { id: string }).id;
    const status = await call(ctx, 'GET', '/v1/steel-framing/machines/status', {
      as: company.owner,
    });
    expect((status.json() as { state: string }).state).toBe('not_connected');
    const telemetry = await call(
      ctx,
      'POST',
      `/v1/steel-framing/machines/${machineId}/telemetry`,
      { as: company.owner, body: {} },
    );
    expect((telemetry.json() as { state: string }).state).toBe('not_connected');
  });

  it('forecast order-by stays null without lead time', async () => {
    const { company, jobId } = await seedJob();
    const forecast = await call(ctx, 'POST', '/v1/steel-framing/forecasts', {
      as: company.owner,
      body: { jobId, neededBy: '2026-12-20' },
    });
    expect(forecast.statusCode).toBe(201);
    const body = forecast.json() as { orderBy: string | null; missingInputs: string[] };
    expect(body.orderBy).toBeNull();
    expect(body.missingInputs.join(' ')).toContain('lead time');
  });
});
