// Field today/late + field extra PO integration tests: the cross-job open-task
// feed (full + delta), Chicago day boundaries in the response, and the
// one-call field extra purchase order landing as submitted for approval.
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

async function seedJobWithTasks() {
  const company = await createCompany(ctx);
  const job = await call(ctx, 'POST', '/v1/jobs', {
    as: company.owner,
    body: { title: 'SAMPLE field job', productLine: 'commercial' },
  });
  expect(job.statusCode).toBeLessThan(300);
  const jobId = (job.json() as { id: string }).id;
  const mkTask = async (title: string, startsOn: string, endsOn: string) => {
    const res = await call(ctx, 'POST', `/v1/pm/jobs/${jobId}/schedule/tasks`, {
      as: company.owner,
      body: { title, startsOn, endsOn },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; revision: number };
  };
  const late = await mkTask('Late rough-in', '2026-11-20', '2026-11-25');
  const open = await mkTask('Open trim', '2026-11-28', '2026-12-02');
  const completed = await mkTask('Done punch', '2026-11-20', '2026-11-24');
  const done = await call(ctx, 'PATCH', `/v1/pm/schedule/tasks/${completed.id}`, {
    as: company.owner,
    headers: { 'if-match': `"${completed.revision}"` },
    body: { status: 'complete', progressPercent: 100 },
  });
  expect(done.statusCode).toBe(200);
  return { company, jobId, lateId: late.id, openId: open.id, openRevision: open.revision, doneId: completed.id };
}

describe('field tasks feed', () => {
  it('full sync returns open tasks across jobs with job labels and Chicago today', async () => {
    const { company, lateId, openId, doneId } = await seedJobWithTasks();
    const res = await call(ctx, 'GET', '/v1/pm/field-tasks', { as: company.owner });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      items: { id: string; jobTitle: string; status: string }[];
      todayDate: string;
      timezone: string;
      serverTime: string;
    };
    const ids = body.items.map((i) => i.id);
    expect(ids).toContain(lateId);
    expect(ids).toContain(openId);
    expect(ids).not.toContain(doneId);
    expect(body.items[0]?.jobTitle).toBe('SAMPLE field job');
    expect(body.timezone).toBe('America/Chicago');
    expect(body.todayDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body.serverTime).toBeTruthy();
  });

  it('delta sync returns newly completed tasks so the offline cache can drop them', async () => {
    const { company, openId, openRevision } = await seedJobWithTasks();
    const first = await call(ctx, 'GET', '/v1/pm/field-tasks', { as: company.owner });
    const watermark = (first.json() as { serverTime: string }).serverTime;
    const complete = await call(ctx, 'PATCH', `/v1/pm/schedule/tasks/${openId}`, {
      as: company.owner,
      headers: { 'if-match': `"${openRevision}"` },
      body: { status: 'complete', progressPercent: 100 },
    });
    expect(complete.statusCode).toBe(200);
    const delta = await call(
      ctx,
      'GET',
      `/v1/pm/field-tasks?updatedSince=${encodeURIComponent(watermark)}`,
      { as: company.owner },
    );
    expect(delta.statusCode, delta.body).toBe(200);
    const items = (delta.json() as { items: { id: string; status: string }[] }).items;
    const changed = items.find((i) => i.id === openId);
    expect(changed?.status).toBe('complete');
  });

  it('field extra PO lands submitted for approval with entered items only', async () => {
    const { company, jobId } = await seedJobWithTasks();
    const res = await call(ctx, 'POST', '/v1/requisitions/field-extra', {
      as: company.owner,
      body: {
        jobId,
        items: [
          { label: '2x4 studs', quantity: 40, unit: 'each', unitPriceMinor: null },
          { label: 'Screws', quantity: 2, unit: 'box', unitPriceMinor: 1299 },
        ],
        neededBy: '2026-12-03',
        note: 'Running low on site',
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      status: string;
      totalMinor: number | null;
      items: { unitPriceMinor: number | null }[];
    };
    expect(body.status).toBe('submitted');
    // The unpriced line stays unpriced; the total covers priced lines only.
    expect(body.totalMinor).toBe(2598);
    expect(body.items[0]?.unitPriceMinor).toBeNull();

    const unpriced = await call(ctx, 'POST', '/v1/requisitions/field-extra', {
      as: company.owner,
      body: { jobId, items: [{ label: 'Tape', quantity: 3, unit: 'roll' }] },
    });
    expect(unpriced.statusCode).toBe(201);
    // No priced lines at all → total unknown, never invented as $0.
    expect((unpriced.json() as { totalMinor: number | null }).totalMinor).toBeNull();
  });

  it('field extra PO for another company job is not found', async () => {
    const { jobId } = await seedJobWithTasks();
    const other = await createCompany(ctx);
    const res = await call(ctx, 'POST', '/v1/requisitions/field-extra', {
      as: other.owner,
      body: { jobId, items: [{ label: 'Nails', quantity: 1, unit: 'box' }] },
    });
    expect(res.statusCode).toBe(404);
  });
});
