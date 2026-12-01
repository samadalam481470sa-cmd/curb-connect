// Schedule Quality Report routes for the projectManagement module
// (constructability check): a read-only report over a job's stored
// schedule tasks, dependency links and RFIs, plus CRUD for the
// company's entered SOP sequence rules. Registered from index.ts.
//
// The report never writes: it reads stored rows, runs the pure check
// in constructability.ts, and returns findings. SOP rules are the
// only stored data here, and they apply only when entered and active.
import {
  CONSTRUCTABILITY_CHECKS,
  CreateSopRuleRequestSchema,
  ScheduleQualityJobOptionListSchema,
  ScheduleQualityReportSchema,
  ScheduleSopRuleSchema,
  SopRuleListSchema,
  UpdateSopRuleRequestSchema,
  chicagoDateString,
  type SopRuleSide,
} from '@fieldline/contracts';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  jobs,
  pmRfis,
  scheduleDependencies,
  scheduleSopRules,
  scheduleTasks,
} from '../../db/schema';
import type { Tx } from '../../db/runtime';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch } from '../../http/revision';
import { auditRequest } from '../../services/audit';
import {
  runConstructabilityCheck,
  sopSideHasMatcher,
  type QualityRfiInput,
  type QualityTaskInput,
  type SopRuleInput,
} from './constructability';

const READ = 'constructability:read';
const WRITE = 'constructability:write';

const UUID = z.uuid();
const JobParams = z.object({ jobId: UUID });
const IdParams = z.object({ id: UUID });

const ANNOTATION_ONLY_NOTE =
  'This report annotates only. Running it changed no dates, no schedule logic, no task status, and no RFI state. Fix findings by editing the schedule or the RFI itself.';

async function requireJob(tx: Tx, orgId: string, jobId: string) {
  const [job] = await tx.select().from(jobs).where(and(eq(jobs.orgId, orgId), eq(jobs.id, jobId)));
  if (!job) throw problem('not_found');
  return job;
}

type SopRow = typeof scheduleSopRules.$inferSelect;

const sopDto = (r: SopRow) => ({
  id: r.id,
  name: r.name,
  before: r.beforeSide,
  after: r.afterSide,
  minGapDays: r.minGapDays,
  active: r.active,
  note: r.note,
  revision: r.revision,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

function assertSideMatchers(before: SopRuleSide, after: SopRuleSide) {
  if (!sopSideHasMatcher(before)) {
    throw problem(
      'validation_failed',
      'The "before" side needs at least one entered matcher (trade, visit type, or title text). An empty side would match every task.',
    );
  }
  if (!sopSideHasMatcher(after)) {
    throw problem(
      'validation_failed',
      'The "after" side needs at least one entered matcher (trade, visit type, or title text). An empty side would match every task.',
    );
  }
}

export const registerConstructabilityRoutes = (app: Parameters<FastifyPluginAsyncZod>[0]) => {
  app.get(
    '/pm/schedule/quality-jobs',
    {
      config: { permission: READ },
      schema: {
        tags: ['project-management'],
        summary: 'Jobs with schedule-task and open-RFI counts, for the Schedule Quality picker.',
        response: { 200: ScheduleQualityJobOptionListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const jobRows = await tx
          .select({ id: jobs.id, number: jobs.number, title: jobs.title })
          .from(jobs)
          .where(eq(jobs.orgId, orgId))
          .orderBy(asc(jobs.number))
          .limit(500);
        const taskCounts = await tx
          .select({ jobId: scheduleTasks.jobId, count: sql<number>`count(*)::int` })
          .from(scheduleTasks)
          .where(eq(scheduleTasks.orgId, orgId))
          .groupBy(scheduleTasks.jobId);
        const rfiCounts = await tx
          .select({ jobId: pmRfis.jobId, count: sql<number>`count(*)::int` })
          .from(pmRfis)
          .where(
            and(
              eq(pmRfis.orgId, orgId),
              sql`${pmRfis.status} IN ('draft', 'open')`,
            ),
          )
          .groupBy(pmRfis.jobId);
        const tasksByJob = new Map(taskCounts.map((r) => [r.jobId, r.count]));
        const rfisByJob = new Map(rfiCounts.map((r) => [r.jobId, r.count]));
        return {
          items: jobRows.map((j) => ({
            id: j.id,
            number: j.number,
            title: j.title,
            taskCount: tasksByJob.get(j.id) ?? 0,
            openRfiCount: rfisByJob.get(j.id) ?? 0,
          })),
        };
      });
    },
  );

  app.get(
    '/pm/jobs/:jobId/schedule/quality-report',
    {
      config: { permission: READ },
      schema: {
        tags: ['project-management'],
        params: JobParams,
        summary:
          'Schedule Quality Report for one job: hard violations and soft flags from the visible built-in checks plus entered SOP rules, with RFI-at-risk annotation. Read-only — running it changes nothing.',
        response: { 200: ScheduleQualityReportSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const job = await requireJob(tx, orgId, request.params.jobId);
        const taskRows = await tx
          .select()
          .from(scheduleTasks)
          .where(
            and(eq(scheduleTasks.orgId, orgId), eq(scheduleTasks.jobId, request.params.jobId)),
          )
          .orderBy(asc(scheduleTasks.sortOrder), asc(scheduleTasks.startsOn))
          .limit(500);
        const depRows = await tx
          .select()
          .from(scheduleDependencies)
          .where(
            and(
              eq(scheduleDependencies.orgId, orgId),
              eq(scheduleDependencies.jobId, request.params.jobId),
            ),
          )
          .limit(1000);
        const rfiRows = await tx
          .select()
          .from(pmRfis)
          .where(and(eq(pmRfis.orgId, orgId), eq(pmRfis.jobId, request.params.jobId)))
          .orderBy(asc(pmRfis.number))
          .limit(500);
        const sopRows = await tx
          .select()
          .from(scheduleSopRules)
          .where(eq(scheduleSopRules.orgId, orgId))
          .orderBy(asc(scheduleSopRules.name))
          .limit(200);

        const tasks: QualityTaskInput[] = taskRows.map((r) => ({
          id: r.id,
          jobId: r.jobId,
          title: r.title,
          startsOn: r.startsOn,
          endsOn: r.endsOn,
          status: r.status,
          progressPercent: r.progressPercent,
          predecessorTaskId: r.predecessorTaskId,
          trade: r.trade,
          visitType: r.visitType,
          visitSequence: r.visitSequence,
          readinessStatus: r.readinessStatus,
          notReadyReason: r.notReadyReason,
        }));
        const rfis: QualityRfiInput[] = rfiRows.map((r) => ({
          id: r.id,
          number: r.number,
          subject: r.subject,
          question: r.question,
          status: r.status,
          dueOn: r.dueOn,
        }));
        const sopRules: SopRuleInput[] = sopRows.map((r) => ({
          id: r.id,
          name: r.name,
          before: r.beforeSide,
          after: r.afterSide,
          minGapDays: r.minGapDays,
          active: r.active,
        }));

        const today = chicagoDateString(new Date());
        const result = runConstructabilityCheck({
          tasks,
          deps: depRows.map((d) => ({
            predecessorTaskId: d.predecessorTaskId,
            successorTaskId: d.successorTaskId,
            lagDays: d.lagDays,
          })),
          rfis,
          sopRules,
          today,
        });

        const findingsByCheck = new Map<string, number>();
        for (const f of result.findings) {
          findingsByCheck.set(f.checkId, (findingsByCheck.get(f.checkId) ?? 0) + 1);
        }
        const openRfis = rfis.filter((r) => r.status === 'draft' || r.status === 'open').length;

        return {
          jobId: job.id,
          jobNumber: job.number,
          jobTitle: job.title,
          today,
          summary: {
            tasksChecked: tasks.length,
            hardViolations: result.hardViolations,
            softFlags: result.softFlags,
            builtInChecksApplied: CONSTRUCTABILITY_CHECKS.length,
            sopRulesApplied: sopRules.filter((r) => r.active).length,
            openRfis,
            rfiMatches: result.rfiMatches.length,
            verdict: result.verdict,
          },
          checks: CONSTRUCTABILITY_CHECKS.map((c) => ({
            id: c.id,
            name: c.name,
            severity: c.severity,
            tests: c.tests,
            findings: findingsByCheck.get(c.id) ?? 0,
          })),
          findings: result.findings,
          sopOutcomes: result.sopOutcomes,
          rfiMatches: result.rfiMatches,
          unmatchedRfis: result.unmatchedRfis,
          criticalPathNote: result.criticalPathNote,
          annotationOnlyNote: ANNOTATION_ONLY_NOTE,
        };
      });
    },
  );

  // ---------------------------------------------------------- SOP rules

  app.get(
    '/pm/schedule/sop-rules',
    {
      config: { permission: READ },
      schema: {
        tags: ['project-management'],
        summary: 'Company SOP sequence rules for the Schedule Quality Report, by name.',
        response: { 200: SopRuleListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const rows = await tx
          .select()
          .from(scheduleSopRules)
          .where(eq(scheduleSopRules.orgId, orgId))
          .orderBy(asc(scheduleSopRules.name))
          .limit(200);
        return { items: rows.map(sopDto) };
      });
    },
  );

  app.post(
    '/pm/schedule/sop-rules',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['project-management'],
        summary:
          'Enter an SOP sequence rule: "before" work (matched by entered trade / visit type / title text) must finish before "after" work starts, plus any entered gap days. Only entered rules are ever applied.',
        body: CreateSopRuleRequestSchema,
        response: { 201: ScheduleSopRuleSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      assertSideMatchers(request.body.before, request.body.after);
      const row = await tenantTx(request, async (tx) => {
        const [created] = await tx
          .insert(scheduleSopRules)
          .values({
            orgId,
            name: request.body.name,
            beforeSide: request.body.before,
            afterSide: request.body.after,
            minGapDays: request.body.minGapDays,
            active: request.body.active,
            note: request.body.note ?? null,
          })
          .returning();
        if (!created) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'pm.sop_rule_created',
          resourceType: 'schedule_sop_rule',
          resourceId: created.id,
          after: { name: created.name, active: created.active },
        });
        return created;
      });
      return reply.code(201).send(sopDto(row));
    },
  );

  app.patch(
    '/pm/schedule/sop-rules/:id',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['project-management'],
        params: IdParams,
        summary: 'Update an SOP rule (name, matchers, gap, active state, note). Send If-Match with the current revision.',
        body: UpdateSopRuleRequestSchema,
        response: { 200: ScheduleSopRuleSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const revision = parseIfMatch(request);
      return tenantTx(request, async (tx) => {
        const [current] = await tx
          .select()
          .from(scheduleSopRules)
          .where(and(eq(scheduleSopRules.orgId, orgId), eq(scheduleSopRules.id, request.params.id)))
          .for('update')
          .limit(1);
        if (!current) throw problem('not_found');
        assertRevision(current.revision, revision);
        const before = request.body.before ?? current.beforeSide;
        const after = request.body.after ?? current.afterSide;
        assertSideMatchers(before, after);
        const [updated] = await tx
          .update(scheduleSopRules)
          .set({
            name: request.body.name ?? current.name,
            beforeSide: before,
            afterSide: after,
            minGapDays: request.body.minGapDays ?? current.minGapDays,
            active: request.body.active ?? current.active,
            note: request.body.note === undefined ? current.note : request.body.note,
            revision: current.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(scheduleSopRules.orgId, orgId), eq(scheduleSopRules.id, current.id)))
          .returning();
        if (!updated) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'pm.sop_rule_updated',
          resourceType: 'schedule_sop_rule',
          resourceId: current.id,
          before: { name: current.name, active: current.active },
          after: { name: updated.name, active: updated.active },
        });
        return sopDto(updated);
      });
    },
  );

  app.delete(
    '/pm/schedule/sop-rules/:id',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['project-management'],
        params: IdParams,
        summary: 'Delete an SOP rule. Past reports are computed live, so nothing stored is rewritten.',
        response: { 200: ScheduleSopRuleSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [deleted] = await tx
          .delete(scheduleSopRules)
          .where(and(eq(scheduleSopRules.orgId, orgId), eq(scheduleSopRules.id, request.params.id)))
          .returning();
        if (!deleted) throw problem('not_found');
        await auditRequest(request, tx, {
          orgId,
          action: 'pm.sop_rule_deleted',
          resourceType: 'schedule_sop_rule',
          resourceId: deleted.id,
          before: { name: deleted.name },
        });
        return sopDto(deleted);
      });
    },
  );
};
