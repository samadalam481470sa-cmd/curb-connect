import { createHash } from 'node:crypto';
import {
  ConfirmProjectEstimatePricing,
  ProjectEstimatePricingCalculation,
  ProjectEstimatePricingInput,
  ProjectEstimatePricingPreview,
  ProjectEstimatePricingStatus,
  SavedProjectEstimatePricing,
} from '@fieldline/contracts';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { projectEstimatePricingCalculations as calculations } from '../../db/schema/enterpriseEstimatePricing';
import {
  enterpriseEstimateLines as lines,
  enterpriseEstimateRevisions as revisions,
} from '../../db/schema/enterpriseEstimates';
import type { Tx } from '../../db/runtime';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { audit, checkEnabled, checkProject } from './access';
import {
  projectEstimatePricingChanges,
  projectEstimateRecalculation,
} from './estimateRecalculation';
import { checkedRevision, lineScope, revisionScope } from './estimates';

const path = '/enterprise/projects/:projectId/estimates/:revisionId/recalculation';
const params = z.object({ projectId: z.uuid(), revisionId: z.uuid() });
const write = {
  permission: 'estimate:write',
  rateLimit: { max: 35, timeWindow: '1 minute' },
} as const;
const tags = ['enterprise'];
type Scope = z.infer<typeof params> & { orgId: string };

function calculationScope(scope: Scope) {
  return and(
    eq(calculations.orgId, scope.orgId),
    eq(calculations.projectId, scope.projectId),
    eq(calculations.estimateRevisionId, scope.revisionId),
  );
}

function requireDraft(current: { status: string; revision: number }, expected: number) {
  assertRevision(current.revision, expected);
  if (current.status !== 'draft')
    throw problem('conflict', 'Choose an active draft estimate to recalculate.');
}

async function latest(tx: Tx, scope: Scope) {
  const [row] = await tx
    .select()
    .from(calculations)
    .where(calculationScope(scope))
    .orderBy(desc(calculations.savedEstimateVersion))
    .limit(1);
  return row ? dto(row) : null;
}

function dto(row: typeof calculations.$inferSelect) {
  return {
    id: row.id,
    usedEstimateVersion: row.usedEstimateVersion,
    savedEstimateVersion: row.savedEstimateVersion,
    savedAt: row.createdAt.toISOString(),
    calculation: ProjectEstimatePricingCalculation.parse(row.calculation),
  };
}

async function recalculate(
  tx: Tx,
  scope: Scope,
  revision: typeof revisions.$inferSelect,
  input: z.infer<typeof ProjectEstimatePricingInput>,
) {
  const currentLines = await tx.select().from(lines).where(lineScope(scope, scope.revisionId));
  return projectEstimateRecalculation(revision, input, currentLines);
}

const projectEstimatePricing: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    {
      config: { permission: 'estimate:read' },
      schema: { tags, params, response: { 200: ProjectEstimatePricingStatus } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        const { revision } = await checkedRevision(tx, scope, scope.revisionId, 'share');
        return { estimateVersion: revision.revision, current: await latest(tx, scope) };
      });
      return reply.header('cache-control', 'private, no-store').send(result);
    },
  );

  app.post(
    path + '/preview',
    {
      config: write,
      schema: {
        tags,
        params,
        body: ProjectEstimatePricingInput,
        response: { 200: ProjectEstimatePricingPreview },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const expected = parseIfMatch(request);
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        const { revision } = await checkedRevision(tx, scope, scope.revisionId, 'share');
        requireDraft(revision, expected);
        const [calculation, last] = await Promise.all([
          recalculate(tx, scope, revision, request.body),
          latest(tx, scope),
        ]);
        return {
          estimateVersion: revision.revision,
          calculation,
          changes: projectEstimatePricingChanges(last?.calculation.lines ?? [], calculation.lines),
        };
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
        body: ConfirmProjectEstimatePricing,
        response: { 200: SavedProjectEstimatePricing, 201: SavedProjectEstimatePricing },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const expected = parseIfMatch(request);
      const { clientRequestId, fingerprint, ...pricing } = request.body;
      const hash = createHash('sha256')
        .update(JSON.stringify([expected, request.body]))
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, true);
        const { revision } = await checkedRevision(tx, scope, scope.revisionId, 'update');
        const [prior] = await tx
          .select()
          .from(calculations)
          .where(and(calculationScope(scope), eq(calculations.clientRequestId, clientRequestId)));
        if (prior) {
          if (prior.createdByUserId !== userId || prior.requestHash !== hash)
            throw problem(
              'conflict',
              'This request already saved a different pricing calculation.',
            );
          return { created: false, row: dto(prior) };
        }
        requireDraft(revision, expected);
        const calculation = await recalculate(tx, scope, revision, pricing);
        if (calculation.fingerprint !== fingerprint) {
          throw problem('precondition_failed', 'Review the current pricing before saving.');
        }
        const previous = await latest(tx, scope);
        const [row] = await tx
          .insert(calculations)
          .values({
            orgId,
            projectId: scope.projectId,
            estimateRevisionId: scope.revisionId,
            usedEstimateVersion: expected,
            savedEstimateVersion: expected + 1,
            calculation,
            createdByUserId: userId,
            clientRequestId,
            requestHash: hash,
          })
          .returning();
        if (!row) throw problem('internal');
        await tx
          .update(revisions)
          .set({ revision: row.savedEstimateVersion })
          .where(revisionScope(scope, scope.revisionId));
        await audit(
          tx,
          orgId,
          userId,
          'project_estimate_revision',
          scope.revisionId,
          'estimating.price_calculated',
          previous && { calculationId: previous.id },
          {
            calculationId: row.id,
            estimateVersion: row.savedEstimateVersion,
            fingerprint,
            totals: calculation.totals,
          },
        );
        await enqueue(tx, {
          orgId,
          task: 'estimating.price_calculated',
          aggregateType: 'project_estimate_revision',
          aggregateId: scope.revisionId,
          payload: {
            calculationId: row.id,
            estimateRevisionId: scope.revisionId,
            projectId: scope.projectId,
          },
          correlationId: request.id,
          jobKey: 'estimating.price_calculated:' + row.id,
        });
        return { created: true, row: dto(row) };
      });
      setEtag(reply, result.row.savedEstimateVersion);
      return reply.code(result.created ? 201 : 200).send(result.row);
    },
  );
};

export default projectEstimatePricing;
