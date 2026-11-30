import { createHash, randomUUID } from 'node:crypto';
import {
  ApplyEstimateAssembly,
  EnterpriseEstimateDetail,
  EstimateAssemblyPreview,
  PreviewEstimateAssembly,
  ProjectEstimateAssemblies,
  PublishEstimateAssembly,
  PublishedEstimateAssembly,
} from '@fieldline/contracts';
import { and, asc, desc, eq, max, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  estimateAssemblyRevisions as assemblies,
  projectEstimateAssemblyApplications as applications,
} from '../../db/schema/enterpriseEstimateAssemblies';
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
import { assemblyPreview } from './estimateAssemblyCalculation';
import { checkedRevision, detail, lineScope, revisionScope } from './estimates';

const library = '/enterprise/estimating/assemblies';
const path = '/enterprise/projects/:projectId/estimates/:revisionId/assemblies';
const params = z.object({ projectId: z.uuid(), revisionId: z.uuid() });
const write = {
  permission: 'estimate:write',
  rateLimit: { max: 30, timeWindow: '1 minute' },
} as const;
const publish = {
  permission: 'estimate:approve',
  rateLimit: { max: 20, timeWindow: '1 minute' },
} as const;
const response = { 200: EnterpriseEstimateDetail, 201: EnterpriseEstimateDetail };
const tags = ['enterprise'];

function dto(row: typeof assemblies.$inferSelect): z.infer<typeof PublishedEstimateAssembly> {
  return {
    id: row.id,
    assemblyId: row.assemblyId,
    previousRevisionId: row.previousRevisionId,
    revisionNumber: row.revisionNumber,
    name: row.name,
    currency: row.currency,
    driverUnit: row.driverUnit,
    components: row.components,
    reason: row.reason,
    publishedAt: row.publishedAt.toISOString(),
  };
}

async function assemblyRevision(tx: Tx, orgId: string, id: string) {
  const [row] = await tx
    .select()
    .from(assemblies)
    .where(and(eq(assemblies.orgId, orgId), eq(assemblies.id, id)));
  if (!row) throw problem('not_found', 'Choose a published assembly revision.');
  return row;
}

async function choices(tx: Tx, orgId: string, currency?: string) {
  const rows = await tx
    .select()
    .from(assemblies)
    .where(
      and(eq(assemblies.orgId, orgId), currency ? eq(assemblies.currency, currency) : undefined),
    )
    .orderBy(asc(assemblies.name), asc(assemblies.assemblyId), desc(assemblies.revisionNumber));
  return { items: rows.map(dto) };
}

function requireDraft(revision: { status: string; revision: number }, expected: number) {
  assertRevision(revision.revision, expected);
  if (revision.status !== 'draft') throw problem('conflict', 'Choose an active draft estimate.');
}

const estimateAssemblies: FastifyPluginAsyncZod = async (app) => {
  app.get(
    library,
    {
      config: publish,
      schema: { tags, response: { 200: ProjectEstimateAssemblies } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      return reply.header('cache-control', 'private, no-store').send(
        await tenantTx(request, async (tx) => {
          await checkEnabled(tx, orgId);
          return choices(tx, orgId);
        }),
      );
    },
  );

  app.post(
    library,
    {
      config: publish,
      schema: {
        tags,
        body: PublishEstimateAssembly,
        response: { 200: PublishedEstimateAssembly, 201: PublishedEstimateAssembly },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const expected = parseIfMatch(request);
      const { clientRequestId, previousRevisionId, ...input } = request.body;
      const hash = createHash('sha256')
        .update(JSON.stringify([expected, request.body]))
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${'estimate-assembly:' + orgId}, 0))`,
        );
        const [prior] = await tx
          .select()
          .from(assemblies)
          .where(and(eq(assemblies.orgId, orgId), eq(assemblies.clientRequestId, clientRequestId)));
        if (prior) {
          if (prior.requestHash !== hash || prior.publishedByUserId !== userId) {
            throw problem(
              'conflict',
              'This request already published a different assembly revision.',
            );
          }
          return { created: false, row: dto(prior) };
        }
        const source = previousRevisionId
          ? await assemblyRevision(tx, orgId, previousRevisionId)
          : undefined;
        assertRevision(source?.revisionNumber ?? 0, expected);
        if (source) {
          const [latest] = await tx
            .select({ number: max(assemblies.revisionNumber) })
            .from(assemblies)
            .where(and(eq(assemblies.orgId, orgId), eq(assemblies.assemblyId, source.assemblyId)));
          assertRevision(latest?.number ?? 0, expected);
        }
        const [saved] = await tx
          .insert(assemblies)
          .values({
            ...input,
            orgId,
            assemblyId: source?.assemblyId ?? randomUUID(),
            previousRevisionId: source?.id,
            revisionNumber: expected + 1,
            publishedByUserId: userId,
            clientRequestId,
            requestHash: hash,
          })
          .returning();
        if (!saved) throw problem('internal');
        const row = dto(saved);
        await audit(
          tx,
          orgId,
          userId,
          'estimate_assembly',
          row.assemblyId,
          'estimating.assembly_published',
          source ? dto(source) : null,
          row,
        );
        await enqueue(tx, {
          orgId,
          task: 'estimating.assembly_published',
          aggregateType: 'estimate_assembly',
          aggregateId: row.assemblyId,
          payload: { kind: 'published', assemblyRevisionId: row.id },
          correlationId: request.id,
          jobKey: 'estimating.assembly_published:' + row.id,
        });
        return { created: true, row };
      });
      setEtag(reply, result.row.revisionNumber);
      return reply.code(result.created ? 201 : 200).send(result.row);
    },
  );

  app.get(
    path,
    {
      config: write,
      schema: { tags, params, response: { 200: ProjectEstimateAssemblies } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const { projectId, revisionId } = request.params;
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId, 'share');
        const { revision } = await checkedRevision(tx, { orgId, projectId }, revisionId, 'share');
        return choices(tx, orgId, revision.currency);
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
        body: PreviewEstimateAssembly,
        response: { 200: EstimateAssemblyPreview },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const { projectId, revisionId } = request.params;
      const expected = parseIfMatch(request);
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId, 'share');
        const { revision } = await checkedRevision(tx, { orgId, projectId }, revisionId, 'share');
        requireDraft(revision, expected);
        const source = await assemblyRevision(tx, orgId, request.body.assemblyRevisionId);
        return assemblyPreview(dto(source), revision, request.body);
      });
      return reply.header('cache-control', 'private, no-store').send(result);
    },
  );

  app.post(
    path,
    { config: write, schema: { tags, params, body: ApplyEstimateAssembly, response } },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { projectId, revisionId } = request.params;
      const scope = { orgId, projectId };
      const expected = parseIfMatch(request);
      const { clientRequestId, fingerprint, ...input } = request.body;
      const hash = createHash('sha256')
        .update(JSON.stringify([expected, request.body]))
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId, true);
        const base = await checkedRevision(tx, scope, revisionId, 'update');
        const [prior] = await tx
          .select()
          .from(applications)
          .where(
            and(
              eq(applications.orgId, orgId),
              eq(applications.projectId, projectId),
              eq(applications.estimateRevisionId, revisionId),
              eq(applications.clientRequestId, clientRequestId),
            ),
          );
        if (prior) {
          if (prior.requestHash !== hash || prior.createdByUserId !== userId) {
            throw problem('conflict', 'This request already applied a different assembly.');
          }
          return { created: false, row: await detail(tx, scope, base) };
        }
        requireDraft(base.revision, expected);
        const source = await assemblyRevision(tx, orgId, input.assemblyRevisionId);
        const preview = assemblyPreview(dto(source), base.revision, input);
        if (preview.fingerprint !== fingerprint) {
          throw problem(
            'precondition_failed',
            'Review the assembly preview again before inserting its lines.',
          );
        }
        const [receipt] = await tx
          .insert(applications)
          .values({
            ...scope,
            estimateRevisionId: revisionId,
            assemblyRevisionId: source.id,
            clientRequestId,
            requestHash: hash,
            createdByUserId: userId,
          })
          .returning();
        if (!receipt) throw problem('internal');

        const [last] = await tx
          .select({ ordinal: max(lines.ordinal) })
          .from(lines)
          .where(lineScope(scope, revisionId));
        await tx.insert(lines).values(
          preview.lines.map(
            ({ component, calculatedQuantity, quantity, overrideReason }, index) => ({
              ...scope,
              estimateRevisionId: revisionId,
              ordinal: (last?.ordinal ?? 0) + index + 1,
              description: component.code + ' · ' + component.label,
              unit: component.unit,
              quantity,
              unitPriceMinor: component.unitPriceMinor,
              lastChangeReason: overrideReason,
              assemblySource: {
                applicationId: receipt.id,
                assemblyRevisionId: source.id,
                assemblyName: source.name,
                assemblyRevisionNumber: source.revisionNumber,
                componentCode: component.code,
                componentKind: component.kind,
                driverQuantity: preview.driverQuantity,
                driverUnit: preview.unit,
                calculatedQuantity,
                savedQuantity: quantity,
                wastePercent: component.wastePercent,
                ...(component.packageQuantity
                  ? { packageQuantity: component.packageQuantity }
                  : {}),
                overrideReason,
              },
              requestHash: hash,
              clientRequestId: randomUUID(),
              createdByUserId: userId,
            }),
          ),
        );
        const [revision] = await tx
          .update(revisions)
          .set({ revision: expected + 1 })
          .where(revisionScope(scope, revisionId))
          .returning();
        if (!revision) throw problem('internal');
        await audit(
          tx,
          orgId,
          userId,
          'project_estimate_revision',
          revisionId,
          'estimating.assembly_applied',
          null,
          {
            applicationId: receipt.id,
            assemblyRevisionId: source.id,
            preview,
          },
        );
        await enqueue(tx, {
          orgId,
          task: 'estimating.assembly_applied',
          aggregateType: 'project_estimate_revision',
          aggregateId: revisionId,
          payload: {
            kind: 'applied',
            applicationId: receipt.id,
            projectId,
            estimateRevisionId: revisionId,
          },
          correlationId: request.id,
          jobKey: 'estimating.assembly_applied:' + receipt.id,
        });
        return { created: true, row: await detail(tx, scope, { ...base, revision }) };
      });
      setEtag(reply, result.row.revision);
      return reply.code(result.created ? 201 : 200).send(result.row);
    },
  );
};

export default estimateAssemblies;
