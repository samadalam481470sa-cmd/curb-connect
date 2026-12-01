// Split-visit routes for the projectManagement module: crew readiness
// ("not ready" with a required reason, optional entered reschedule dates),
// explicit reschedule with before/after kept on the row, and the next-ready
// offer so a crew that hits a not-ready house gets other ready work instead
// of a wasted trip. Registered from index.ts. Dates are only ever changed
// to values a person entered — nothing here guesses a date.
import {
  MarkNotReadyRequestSchema,
  NextReadyResponseSchema,
  RescheduleVisitRequestSchema,
  chicagoDateString,
  selectNextReady,
} from '@fieldline/contracts';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { crews, jobs, scheduleTasks } from '../../db/schema';
import type { Tx } from '../../db/runtime';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch } from '../../http/revision';
import { auditRequest } from '../../services/audit';
import { computeVisitFields, toVisitLike, type ScheduleTaskRow } from './visitSequencing';
import { validateTaskDates } from './workflow';

const UUID = z.uuid();
const IdParams = z.object({ id: UUID });

async function loadTask(tx: Tx, orgId: string, id: string): Promise<ScheduleTaskRow> {
  const [row] = await tx
    .select()
    .from(scheduleTasks)
    .where(and(eq(scheduleTasks.orgId, orgId), eq(scheduleTasks.id, id)))
    .for('update');
  if (!row) throw problem('not_found');
  return row;
}

async function loadSiblings(tx: Tx, orgId: string, jobId: string): Promise<ScheduleTaskRow[]> {
  return tx
    .select()
    .from(scheduleTasks)
    .where(and(eq(scheduleTasks.orgId, orgId), eq(scheduleTasks.jobId, jobId)))
    .limit(500);
}

function visitDto(row: ScheduleTaskRow, siblings: readonly ScheduleTaskRow[]) {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    notReadyAt: row.notReadyAt?.toISOString() ?? null,
    rescheduledAt: row.rescheduledAt?.toISOString() ?? null,
    ...computeVisitFields(row, siblings, chicagoDateString(new Date())),
  };
}

/** Ready, unblocked open work for the crew (soonest end first), job labels joined. */
async function nextReadyItems(
  tx: Tx,
  orgId: string,
  options: { crewId?: string | null; excludeTaskId?: string | null; limit?: number },
) {
  const rows = await tx
    .select({ task: scheduleTasks, jobNumber: jobs.number, jobTitle: jobs.title, crewName: crews.name })
    .from(scheduleTasks)
    .innerJoin(jobs, and(eq(jobs.orgId, orgId), eq(jobs.id, scheduleTasks.jobId)))
    .leftJoin(crews, and(eq(crews.orgId, orgId), eq(crews.id, scheduleTasks.crewId)))
    .where(and(eq(scheduleTasks.orgId, orgId), sql`${scheduleTasks.status} <> 'complete'`))
    .orderBy(asc(scheduleTasks.endsOn), asc(scheduleTasks.startsOn))
    .limit(500);
  const likes = rows.map((r) => toVisitLike(r.task));
  const picked = selectNextReady(likes, options);
  const byId = new Map(rows.map((r) => [r.task.id, r]));
  return picked.map((p) => {
    const r = byId.get(p.id)!;
    return {
      id: r.task.id,
      jobId: r.task.jobId,
      jobNumber: r.jobNumber,
      jobTitle: r.jobTitle,
      title: r.task.title,
      startsOn: r.task.startsOn,
      endsOn: r.task.endsOn,
      status: r.task.status,
      trade: r.task.trade,
      visitType: r.task.visitType,
      crewId: r.task.crewId,
      crewName: r.crewName,
    };
  });
}

export const registerVisitRoutes = (app: Parameters<FastifyPluginAsyncZod>[0]) => {
  // Crew marks the visit not ready. The reason is required; new dates are
  // optional and entered — when given, the old dates stay on the row so the
  // before/after is visible. The response offers the crew's next ready work.
  app.post('/pm/schedule/tasks/:id/not-ready', {
    config: { permission: 'schedule:write', rateLimit: { max: 40, timeWindow: '1 minute' } },
    schema: {
      tags: ['project-management'],
      params: IdParams,
      body: MarkNotReadyRequestSchema,
      summary: 'Mark a visit not ready (reason required; optional entered reschedule dates)',
    },
  }, async (request) => {
    const { orgId, userId } = requireOrg(request);
    const revision = parseIfMatch(request);
    const hasNewDates = request.body.newStartsOn !== undefined || request.body.newEndsOn !== undefined;
    if (hasNewDates && (!request.body.newStartsOn || !request.body.newEndsOn)) {
      throw problem('validation_failed', 'Enter both the new start and end dates, or leave both blank.');
    }
    if (hasNewDates) {
      const dateError = validateTaskDates(request.body.newStartsOn!, request.body.newEndsOn!);
      if (dateError) throw problem('validation_failed', dateError);
    }
    return tenantTx(request, async (tx) => {
      const current = await loadTask(tx, orgId, request.params.id);
      assertRevision(current.revision, revision);
      if (current.status === 'complete') {
        throw problem('conflict', 'A completed visit cannot be marked not ready.');
      }
      const [updated] = await tx
        .update(scheduleTasks)
        .set({
          readinessStatus: 'not_ready',
          notReadyReason: request.body.reason,
          notReadyAt: new Date(),
          notReadyByUserId: userId,
          startsOn: hasNewDates ? request.body.newStartsOn! : current.startsOn,
          endsOn: hasNewDates ? request.body.newEndsOn! : current.endsOn,
          rescheduledFromStartsOn: hasNewDates ? current.startsOn : current.rescheduledFromStartsOn,
          rescheduledFromEndsOn: hasNewDates ? current.endsOn : current.rescheduledFromEndsOn,
          rescheduledAt: hasNewDates ? new Date() : current.rescheduledAt,
          revision: current.revision + 1,
          updatedAt: new Date(),
        })
        .where(eq(scheduleTasks.id, current.id))
        .returning();
      if (!updated) throw problem('internal');
      await auditRequest(request, tx, {
        orgId,
        action: 'pm.task_not_ready',
        resourceType: 'schedule_task',
        resourceId: current.id,
        before: { readinessStatus: current.readinessStatus, startsOn: current.startsOn, endsOn: current.endsOn },
        after: { readinessStatus: 'not_ready', reason: request.body.reason, startsOn: updated.startsOn, endsOn: updated.endsOn },
      });
      const siblings = await loadSiblings(tx, orgId, updated.jobId);
      const suggestedNext = await nextReadyItems(tx, orgId, {
        crewId: updated.crewId,
        excludeTaskId: updated.id,
        limit: 5,
      });
      return { ...visitDto(updated, siblings), suggestedNext };
    });
  });

  app.post('/pm/schedule/tasks/:id/ready', {
    config: { permission: 'schedule:write', rateLimit: { max: 40, timeWindow: '1 minute' } },
    schema: {
      tags: ['project-management'],
      params: IdParams,
      body: z.object({}).default({}),
      summary: 'Clear the not-ready flag on a visit',
    },
  }, async (request) => {
    const { orgId } = requireOrg(request);
    const revision = parseIfMatch(request);
    return tenantTx(request, async (tx) => {
      const current = await loadTask(tx, orgId, request.params.id);
      assertRevision(current.revision, revision);
      const [updated] = await tx
        .update(scheduleTasks)
        .set({
          readinessStatus: 'ready',
          notReadyReason: null,
          notReadyAt: null,
          notReadyByUserId: null,
          revision: current.revision + 1,
          updatedAt: new Date(),
        })
        .where(eq(scheduleTasks.id, current.id))
        .returning();
      if (!updated) throw problem('internal');
      await auditRequest(request, tx, {
        orgId,
        action: 'pm.task_ready',
        resourceType: 'schedule_task',
        resourceId: current.id,
        before: { readinessStatus: current.readinessStatus, notReadyReason: current.notReadyReason },
        after: { readinessStatus: 'ready' },
      });
      const siblings = await loadSiblings(tx, orgId, updated.jobId);
      return visitDto(updated, siblings);
    });
  });

  // Explicit reschedule: entered dates only, previous dates kept on the row
  // and returned so the change is never silent.
  app.post('/pm/schedule/tasks/:id/reschedule', {
    config: { permission: 'schedule:write', rateLimit: { max: 40, timeWindow: '1 minute' } },
    schema: {
      tags: ['project-management'],
      params: IdParams,
      body: RescheduleVisitRequestSchema,
      summary: 'Reschedule a visit to entered dates (before/after returned)',
    },
  }, async (request) => {
    const { orgId } = requireOrg(request);
    const revision = parseIfMatch(request);
    const dateError = validateTaskDates(request.body.startsOn, request.body.endsOn);
    if (dateError) throw problem('validation_failed', dateError);
    return tenantTx(request, async (tx) => {
      const current = await loadTask(tx, orgId, request.params.id);
      assertRevision(current.revision, revision);
      if (current.status === 'complete') {
        throw problem('conflict', 'A completed visit cannot be rescheduled.');
      }
      const [updated] = await tx
        .update(scheduleTasks)
        .set({
          startsOn: request.body.startsOn,
          endsOn: request.body.endsOn,
          rescheduledFromStartsOn: current.startsOn,
          rescheduledFromEndsOn: current.endsOn,
          rescheduledAt: new Date(),
          revision: current.revision + 1,
          updatedAt: new Date(),
        })
        .where(eq(scheduleTasks.id, current.id))
        .returning();
      if (!updated) throw problem('internal');
      await auditRequest(request, tx, {
        orgId,
        action: 'pm.task_rescheduled',
        resourceType: 'schedule_task',
        resourceId: current.id,
        before: { startsOn: current.startsOn, endsOn: current.endsOn },
        after: { startsOn: updated.startsOn, endsOn: updated.endsOn, reason: request.body.reason ?? null },
      });
      const siblings = await loadSiblings(tx, orgId, updated.jobId);
      return {
        ...visitDto(updated, siblings),
        previousStartsOn: current.startsOn,
        previousEndsOn: current.endsOn,
      };
    });
  });

  app.get('/pm/schedule/next-ready', {
    config: { permission: 'schedule:read' },
    schema: {
      tags: ['project-management'],
      summary: 'Next ready, unblocked work (optionally for one crew)',
      querystring: z.object({
        crewId: UUID.optional(),
        excludeTaskId: UUID.optional(),
        limit: z.coerce.number().int().min(1).max(20).default(5),
      }),
      response: { 200: NextReadyResponseSchema },
    },
  }, async (request) => {
    const { orgId } = requireOrg(request);
    const items = await tenantTx(request, (tx) =>
      nextReadyItems(tx, orgId, {
        crewId: request.query.crewId ?? null,
        excludeTaskId: request.query.excludeTaskId ?? null,
        limit: request.query.limit,
      }),
    );
    return { items };
  });
};
