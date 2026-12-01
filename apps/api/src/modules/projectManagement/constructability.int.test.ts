// Schedule Quality Report integration tests (0144): report over
// stored tasks/RFIs, SOP rule CRUD with revision checks, and the
// annotation-only guarantee (running the report changes nothing).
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
    body: { title: 'SAMPLE quality job', productLine: 'commercial' },
  });
  expect(job.statusCode).toBeLessThan(300);
  const jobId = (job.json() as { id: string }).id;
  const pred = await call(ctx, 'POST', `/v1/pm/jobs/${jobId}/schedule/tasks`, {
    as: company.owner,
    body: { title: 'Foundation', startsOn: '2026-12-01', endsOn: '2026-12-05' },
  });
  expect(pred.statusCode).toBe(201);
  const predId = (pred.json() as { id: string }).id;
  const succ = await call(ctx, 'POST', `/v1/pm/jobs/${jobId}/schedule/tasks`, {
    as: company.owner,
    body: {
      title: 'Framing',
      startsOn: '2026-12-04',
      endsOn: '2026-12-08',
      predecessorTaskId: predId,
    },
  });
  expect(succ.statusCode).toBe(201);
  return { company, jobId, predId, succId: (succ.json() as { id: string }).id };
}

describe('schedule quality report (0144)', () => {
  it('reports the dependency overlap as a hard violation and changes nothing', async () => {
    const { company, jobId, succId } = await seedJobWithTasks();
    const report = await call(ctx, 'GET', `/v1/pm/jobs/${jobId}/schedule/quality-report`, {
      as: company.owner,
    });
    expect(report.statusCode).toBe(200);
    const body = report.json() as {
      summary: { hardViolations: number; tasksChecked: number };
      findings: { checkId: string; taskId: string; severity: string }[];
      checks: { id: string; findings: number }[];
    };
    expect(body.summary.tasksChecked).toBe(2);
    expect(body.summary.hardViolations).toBeGreaterThanOrEqual(1);
    expect(
      body.findings.some((f) => f.checkId === 'dependency_overlap' && f.taskId === succId),
    ).toBe(true);
    expect(body.checks.find((c) => c.id === 'dependency_overlap')?.findings).toBe(1);

    // Annotation only: the stored task dates are untouched.
    const schedule = await call(ctx, 'GET', `/v1/pm/jobs/${jobId}/schedule`, {
      as: company.owner,
    });
    const items = (schedule.json() as { items: { id: string; startsOn: string }[] }).items;
    expect(items.find((t) => t.id === succId)?.startsOn).toBe('2026-12-04');
  });

  it('stores SOP rules, applies active ones, and enforces revisions', async () => {
    const { company, jobId } = await seedJobWithTasks();
    const created = await call(ctx, 'POST', '/v1/pm/schedule/sop-rules', {
      as: company.owner,
      body: {
        name: 'Foundation before framing',
        before: { trade: null, visitType: null, titleContains: 'Foundation' },
        after: { trade: null, visitType: null, titleContains: 'Framing' },
        minGapDays: 0,
        active: true,
      },
    });
    expect(created.statusCode).toBe(201);
    const rule = created.json() as { id: string; revision: number };

    const report = await call(ctx, 'GET', `/v1/pm/jobs/${jobId}/schedule/quality-report`, {
      as: company.owner,
    });
    const body = report.json() as {
      sopOutcomes: { ruleId: string; violations: number }[];
      findings: { checkId: string }[];
    };
    expect(body.sopOutcomes.find((o) => o.ruleId === rule.id)?.violations).toBe(1);
    expect(body.findings.some((f) => f.checkId === 'sop_rule_violation')).toBe(true);

    const stale = await call(ctx, 'PATCH', `/v1/pm/schedule/sop-rules/${rule.id}`, {
      as: company.owner,
      headers: { 'if-match': '999' },
      body: { active: false },
    });
    expect(stale.statusCode).toBe(412);

    const updated = await call(ctx, 'PATCH', `/v1/pm/schedule/sop-rules/${rule.id}`, {
      as: company.owner,
      headers: { 'if-match': String(rule.revision) },
      body: { active: false },
    });
    expect(updated.statusCode).toBe(200);

    const afterOff = await call(ctx, 'GET', `/v1/pm/jobs/${jobId}/schedule/quality-report`, {
      as: company.owner,
    });
    const offBody = afterOff.json() as { findings: { checkId: string }[] };
    expect(offBody.findings.some((f) => f.checkId === 'sop_rule_violation')).toBe(false);
  });

  it('refuses an SOP side with no entered matcher', async () => {
    const company = await createCompany(ctx);
    const refused = await call(ctx, 'POST', '/v1/pm/schedule/sop-rules', {
      as: company.owner,
      body: {
        name: 'Empty side',
        before: { trade: null, visitType: null, titleContains: null },
        after: { trade: 'hvac', visitType: null, titleContains: null },
      },
    });
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json()).toMatchObject({
      code: 'validation_failed',
      detail: expect.stringMatching(/before.*at least one entered matcher/i),
    });
  });

  it('lists quality jobs with stored counts', async () => {
    const { company, jobId } = await seedJobWithTasks();
    const jobsRes = await call(ctx, 'GET', '/v1/pm/schedule/quality-jobs', {
      as: company.owner,
    });
    expect(jobsRes.statusCode).toBe(200);
    const items = (
      jobsRes.json() as { items: { id: string; taskCount: number }[] }
    ).items;
    expect(items.find((j) => j.id === jobId)?.taskCount).toBe(2);
  });
});
