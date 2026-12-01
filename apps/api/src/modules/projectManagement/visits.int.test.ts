// HVAC split-visit integration tests: phased visits on schedule tasks,
// server-enforced phase sequencing, readiness flag with entered reschedule
// dates, next-ready offers, and crew-board late-phase warnings.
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

async function seedVisits() {
  const company = await createCompany(ctx);
  const job = await call(ctx, 'POST', '/v1/jobs', {
    as: company.owner,
    body: { title: 'SAMPLE split-visit job', productLine: 'commercial' },
  });
  expect(job.statusCode).toBeLessThan(300);
  const jobId = (job.json() as { id: string }).id;
  const mkVisit = async (title: string, visitType: string, visitSequence: number) => {
    const res = await call(ctx, 'POST', `/v1/pm/jobs/${jobId}/schedule/tasks`, {
      as: company.owner,
      body: {
        title,
        startsOn: '2026-12-01',
        endsOn: '2026-12-05',
        trade: 'hvac',
        visitType,
        visitSequence,
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; revision: number };
  };
  const roughIn = await mkVisit('HVAC rough-in', 'Rough-in', 1);
  const startUp = await mkVisit('HVAC start-up', 'Start-up', 2);
  return { company, jobId, roughIn, startUp };
}

describe('split visits', () => {
  it('refuses to start start-up until rough-in is complete, naming the phase', async () => {
    const { company, startUp, roughIn } = await seedVisits();
    const blocked = await call(ctx, 'PATCH', `/v1/pm/schedule/tasks/${startUp.id}`, {
      as: company.owner,
      headers: { 'if-match': `"${startUp.revision}"` },
      body: { status: 'in_progress' },
    });
    expect(blocked.statusCode).toBe(409);
    expect(JSON.stringify(blocked.json())).toContain('Rough-in');

    const blockedCompletion = await call(ctx, 'PATCH', `/v1/pm/schedule/tasks/${startUp.id}`, {
      as: company.owner,
      headers: { 'if-match': `"${startUp.revision}"` },
      body: { status: 'complete', progressPercent: 100 },
    });
    expect(blockedCompletion.statusCode).toBe(409);
    expect(blockedCompletion.json()).toMatchObject({ detail: expect.stringContaining('Rough-in') });

    const done = await call(ctx, 'PATCH', `/v1/pm/schedule/tasks/${roughIn.id}`, {
      as: company.owner,
      headers: { 'if-match': `"${roughIn.revision}"` },
      body: { status: 'complete', progressPercent: 100 },
    });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ status: 'complete', progressPercent: 100 });

    const started = await call(ctx, 'PATCH', `/v1/pm/schedule/tasks/${startUp.id}`, {
      as: company.owner,
      headers: { 'if-match': `"${startUp.revision}"` },
      body: { status: 'in_progress' },
    });
    expect(started.statusCode).toBe(200);
  });

  it('marks not ready with a reason, keeps before/after dates, and offers next ready work', async () => {
    const { company, jobId, roughIn } = await seedVisits();
    const plain = await call(ctx, 'POST', `/v1/pm/jobs/${jobId}/schedule/tasks`, {
      as: company.owner,
      body: { title: 'Other ready work', startsOn: '2026-12-02', endsOn: '2026-12-03' },
    });
    expect(plain.statusCode).toBe(201);
    const plainId = (plain.json() as { id: string }).id;

    const noReason = await call(ctx, 'POST', `/v1/pm/schedule/tasks/${roughIn.id}/not-ready`, {
      as: company.owner,
      headers: { 'if-match': `"${roughIn.revision}"` },
      body: { reason: '' },
    });
    expect(noReason.statusCode).toBe(400);

    const flagged = await call(ctx, 'POST', `/v1/pm/schedule/tasks/${roughIn.id}/not-ready`, {
      as: company.owner,
      headers: { 'if-match': `"${roughIn.revision}"` },
      body: { reason: 'Drywall not hung yet', newStartsOn: '2026-12-08', newEndsOn: '2026-12-12' },
    });
    expect(flagged.statusCode).toBe(200);
    const body = flagged.json() as {
      readinessStatus: string;
      startsOn: string;
      rescheduledFromStartsOn: string;
      suggestedNext: { id: string }[];
    };
    expect(body.readinessStatus).toBe('not_ready');
    expect(body.startsOn).toBe('2026-12-08');
    expect(body.rescheduledFromStartsOn).toBe('2026-12-01');
    expect(body.suggestedNext.map((i) => i.id)).toContain(plainId);
    expect(body.suggestedNext.map((i) => i.id)).not.toContain(roughIn.id);
  });

  it('filters the field feed by visit type and reports the blocker', async () => {
    const { company, startUp } = await seedVisits();
    const res = await call(ctx, 'GET', '/v1/pm/field-tasks?visitType=Start-up', {
      as: company.owner,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      items: { id: string; visitType: string | null; blockedByVisitLabel: string | null }[];
    };
    expect(body.items.map((i) => i.id)).toEqual([startUp.id]);
    expect(body.items[0]!.blockedByVisitLabel).toBe('Rough-in');
  });

  it('refuses a duplicate phase number for the same trade on one job', async () => {
    const { company, jobId } = await seedVisits();
    const dup = await call(ctx, 'POST', `/v1/pm/jobs/${jobId}/schedule/tasks`, {
      as: company.owner,
      body: {
        title: 'Second rough-in',
        startsOn: '2026-12-01',
        endsOn: '2026-12-05',
        trade: 'hvac',
        visitType: 'Rough-in',
        visitSequence: 1,
      },
    });
    expect(dup.statusCode).toBe(400);
  });
});
