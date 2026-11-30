import { createHash } from 'node:crypto';
import {
  EstimateScheduleChoices,
  EstimateScheduleDraft,
  EstimateScheduleDrafts,
  GenerateEstimateSchedule,
  PublishEstimateSchedule,
} from '@fieldline/contracts';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { projectEstimateScheduleDrafts as drafts } from '../../db/schema/enterpriseEstimateSchedule';
import { enterpriseEstimateLines } from '../../db/schema/enterpriseEstimates';
import {
  enterpriseScheduleTasks as scheduleTasks,
  enterpriseScheduleTemplates as templates,
} from '../../db/schema/enterpriseSchedule';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { dayDiff } from '../projectManagement/workflow';
import { audit, checkEnabled, checkProject } from './access';
import { checkedRevision, lineDto, lineScope } from './estimates';
import { getTemplate, prepareTemplate, projectTasks } from './schedule';

const path = '/enterprise/projects/:projectId/estimates/:revisionId/schedule-drafts';
const params = z.object({ projectId: z.uuid(), revisionId: z.uuid() });
const write = {
  permission: 'estimate:write',
  rateLimit: { max: 25, timeWindow: '1 minute' },
} as const;
const manage = {
  permission: 'schedule:write',
  rateLimit: { max: 15, timeWindow: '1 minute' },
} as const;
const tags = ['enterprise'];
type Scope = z.infer<typeof params> & { orgId: string };
type Row = typeof drafts.$inferSelect;

function scopeDrafts(scope: Scope) {
  return and(
    eq(drafts.orgId, scope.orgId),
    eq(drafts.projectId, scope.projectId),
    eq(drafts.estimateRevisionId, scope.revisionId),
  );
}

function dto(row: Row): z.infer<typeof EstimateScheduleDraft> {
  return {
    id: row.id,
    estimateRevisionId: row.estimateRevisionId,
    estimateVersion: row.estimateVersion,
    templateRevisionId: row.templateRevisionId,
    templateName: row.templateName,
    plannedStart: row.plannedStart,
    status: row.publishedAt ? 'published' : 'draft',
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    publishedAt: row.publishedAt?.toISOString() ?? null,
    publicationReason: row.publicationReason,
    tasks: row.tasks,
  };
}

const estimateScheduleDrafts: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path + '/options',
    {
      config: write,
      schema: { tags, params, response: { 200: EstimateScheduleChoices } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        await checkedRevision(tx, scope, scope.revisionId, 'share');
        const rows = await tx
          .select()
          .from(templates)
          .where(eq(templates.orgId, orgId))
          .orderBy(asc(templates.label), desc(templates.createdAt));
        return {
          items: rows.map(({ id, label, tasks, createdAt }) => ({
            id,
            label,
            tasks,
            createdAt: createdAt.toISOString(),
          })),
        };
      });
      return reply.header('cache-control', 'private, no-store').send(result);
    },
  );

  app.get(
    path,
    {
      config: { permission: 'schedule:read' },
      schema: { tags, params, response: { 200: EstimateScheduleDrafts } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        await checkedRevision(tx, scope, scope.revisionId, 'share');
        const rows = await tx
          .select()
          .from(drafts)
          .where(scopeDrafts(scope))
          .orderBy(desc(drafts.createdAt), desc(drafts.id));
        return { items: rows.map(dto) };
      });
      return reply.header('cache-control', 'private, no-store').send(result);
    },
  );

  app.post(
    path,
    {
      config: write,
      schema: {
        tags,
        params,
        body: GenerateEstimateSchedule,
        response: { 200: EstimateScheduleDraft, 201: EstimateScheduleDraft },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const expected = parseIfMatch(request);
      const { templateRevisionId, plannedStart, mappings, clientRequestId } = request.body;
      const hash = createHash('sha256')
        .update(JSON.stringify([expected, request.body]))
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, true);
        const { revision } = await checkedRevision(tx, scope, scope.revisionId, 'share');
        const [prior] = await tx
          .select()
          .from(drafts)
          .where(and(scopeDrafts(scope), eq(drafts.clientRequestId, clientRequestId)));
        if (prior) {
          if (prior.requestHash !== hash || prior.createdByUserId !== userId)
            throw problem('conflict', 'This request already created a different schedule draft.');
          return { created: false, row: dto(prior) };
        }
        assertRevision(revision.revision, expected);
        if (revision.status === 'superseded')
          throw problem('conflict', 'Use a current estimate revision.');
        const template = await getTemplate(tx, orgId, templateRevisionId);
        const input = new Map(
          mappings.map((mapping) => [mapping.taskKey, mapping.estimateLineIds]),
        );
        const taskKeys = new Set(template.tasks.map(({ key }) => key));
        if (
          taskKeys.size !== template.tasks.length ||
          mappings.some(({ taskKey }) => !taskKeys.has(taskKey))
        )
          throw problem('validation_failed', 'Map tasks from the selected schedule template.');
        const currentLines = await tx
          .select()
          .from(enterpriseEstimateLines)
          .where(lineScope(scope, scope.revisionId));
        const lines = new Map(currentLines.map((line) => [line.id, lineDto(line)]));
        const forecast = prepareTemplate(template, [], plannedStart, scope.projectId, userId);
        const tasks = template.tasks.map((task, index) => {
          const lineIds = input.get(task.key);
          if (!lineIds)
            throw problem(
              'validation_failed',
              'Map at least one estimate line to ' + task.title + '.',
            );
          const dates = forecast.items[index];
          if (!dates) throw problem('internal');
          return {
            ...task,
            startOn: dates.startOn,
            endOn: dates.endOn,
            durationDays: dayDiff(dates.startOn, dates.endOn) + 1,
            sources: lineIds.map((id) => {
              const line = lines.get(id);
              if (!line)
                throw problem('validation_failed', 'Choose lines from this estimate revision.');
              const { description, unit, quantity, extendedPriceMinor } = line;
              return { estimateLineId: id, description, unit, quantity, extendedPriceMinor };
            }),
          };
        });
        const [row] = await tx
          .insert(drafts)
          .values({
            orgId,
            projectId: scope.projectId,
            estimateRevisionId: revision.id,
            estimateVersion: expected,
            templateRevisionId,
            templateName: template.label,
            plannedStart,
            tasks,
            createdByUserId: userId,
            clientRequestId,
            requestHash: hash,
          })
          .returning();
        if (!row) throw problem('internal');
        await audit(
          tx,
          orgId,
          userId,
          'project_estimate_schedule',
          row.id,
          'estimating.schedule_drafted',
          null,
          {
            estimateRevisionId: revision.id,
            estimateVersion: expected,
            templateRevisionId,
            plannedStart,
            taskCount: tasks.length,
          },
        );
        await enqueue(tx, {
          orgId,
          task: 'estimating.schedule_drafted',
          aggregateType: 'project_estimate_schedule',
          aggregateId: row.id,
          payload: { projectId: scope.projectId, estimateRevisionId: revision.id, draftId: row.id },
          correlationId: request.id,
          jobKey: 'estimating.schedule_drafted:' + row.id,
        });
        return { created: true, row: dto(row) };
      });
      setEtag(reply, result.row.revision);
      return reply.code(result.created ? 201 : 200).send(result.row);
    },
  );

  app.post(
    path + '/:draftId/publish',
    {
      config: manage,
      schema: {
        tags,
        params: params.extend({ draftId: z.uuid() }),
        body: PublishEstimateSchedule,
        response: { 200: EstimateScheduleDraft },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { projectId, revisionId, draftId } = request.params;
      const scope = { orgId, projectId, revisionId };
      const expected = parseIfMatch(request);
      const { reason, clientRequestId } = request.body;
      const hash = createHash('sha256')
        .update(JSON.stringify([expected, request.body]))
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId, true);
        const { revision } = await checkedRevision(tx, scope, revisionId, 'share');
        const match = and(scopeDrafts(scope), eq(drafts.id, draftId));
        const [draft] = await tx.select().from(drafts).where(match).for('update');
        if (!draft) throw problem('not_found');
        if (draft.publishedAt) {
          if (
            draft.publicationRequestId === clientRequestId &&
            draft.publicationRequestHash === hash &&
            draft.publishedByUserId === userId
          )
            return dto(draft);
          throw problem('conflict', 'This schedule draft is already published.');
        }
        assertRevision(draft.revision, expected);
        if (revision.revision !== draft.estimateVersion || revision.status === 'superseded')
          throw problem(
            'precondition_failed',
            'The estimate changed. Generate another schedule draft before publication.',
          );
        const template = await getTemplate(tx, orgId, draft.templateRevisionId);
        const existing = await projectTasks(tx, orgId, projectId);
        const prepared = prepareTemplate(template, existing, draft.plannedStart, projectId, userId);
        const savedByKey = new Map(draft.tasks.map((task) => [task.key, task]));
        const inserted = prepared.rows.map((row, index) => {
          const source = savedByKey.get(template.tasks[index]?.key ?? '');
          if (!source)
            throw problem('conflict', 'The approved schedule draft cannot be reconstructed.');
          return { ...row, startsOn: source.startOn, endsOn: source.endOn };
        });
        await tx.insert(scheduleTasks).values(inserted);
        const [published] = await tx
          .update(drafts)
          .set({
            revision: expected + 1,
            publishedAt: new Date(),
            publishedByUserId: userId,
            publicationReason: reason,
            publicationRequestId: clientRequestId,
            publicationRequestHash: hash,
          })
          .where(match)
          .returning();
        if (!published) throw problem('internal');
        await audit(
          tx,
          orgId,
          userId,
          'project_estimate_schedule',
          draft.id,
          'estimating.schedule_published',
          null,
          { estimateRevisionId: revisionId, reason, taskIds: inserted.map(({ id }) => id) },
        );
        await enqueue(tx, {
          orgId,
          task: 'estimating.schedule_published',
          aggregateType: 'project_estimate_schedule',
          aggregateId: draftId,
          payload: { projectId, estimateRevisionId: revisionId, draftId },
          correlationId: request.id,
          jobKey: 'estimating.schedule_published:' + draftId,
        });
        return dto(published);
      });
      setEtag(reply, result.revision);
      return reply.send(result);
    },
  );
};

export default estimateScheduleDrafts;
