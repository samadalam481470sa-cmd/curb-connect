import { createHash } from 'node:crypto';
import { TakeoffTilePreparation, TakeoffTileStatus } from '@fieldline/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseDocumentVersions as versions } from '../../db/schema/enterpriseDocuments';
import { enterpriseTakeoffPlanSheets as sheets } from '../../db/schema/enterpriseTakeoff';
import { enterpriseTakeoffTilePreparations as preparations } from '../../db/schema/enterpriseTakeoffTiles';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, setEtag } from '../../http/revision';
import { checkEnabled, checkProject } from './access';
import { readVerifiedEnterpriseDocument } from './documentStorage';
import {
  preparationScope,
  queueTakeoffTiles,
  type TilePreparation,
  type TileScope,
} from './takeoffTilePreparation';
import { takeoffTileObjectKey } from './takeoffTileWorker';

const root = '/enterprise/projects/:projectId/takeoff/plan-sets/:planId/sheets/:sheetId/tiles';
const params = z.object({ projectId: z.uuid(), planId: z.uuid(), sheetId: z.uuid() });
const source = z.object({ sourceVersionId: z.uuid() });
const tileParams = params.extend({
  level: z.coerce.number().int().min(0).max(2),
  column: z.coerce.number().int().min(0).max(7),
  row: z.coerce.number().int().min(0).max(7),
});
const read = { permission: 'job:read' } as const;
const write = {
  permission: 'estimate:write',
  rateLimit: { max: 15, timeWindow: '1 minute' },
} as const;
const tags = ['enterprise'];
const cache = 'private, no-store';
type ScanStatus = (typeof versions.$inferSelect)['scanStatus'];

async function visibleSheet(tx: Tx, scope: TileScope, sourceVersionId: string, edit = false) {
  await checkEnabled(tx, scope.orgId);
  await checkProject(tx, scope.orgId, scope.projectId, edit);
  const [row] = await tx
    .select({ scanStatus: versions.scanStatus })
    .from(sheets)
    .innerJoin(
      versions,
      and(
        eq(versions.orgId, scope.orgId),
        eq(versions.projectId, scope.projectId),
        eq(versions.id, sheets.sourceVersionId),
      ),
    )
    .where(
      and(
        eq(sheets.orgId, scope.orgId),
        eq(sheets.projectId, scope.projectId),
        eq(sheets.planId, scope.planId),
        eq(sheets.id, scope.sheetId),
        eq(sheets.sourceVersionId, sourceVersionId),
      ),
    );
  if (!row) throw problem('not_found');
  return row.scanStatus;
}

function dto(
  scope: TileScope,
  sourceVersionId: string,
  sourceScanStatus: ScanStatus,
  row?: TilePreparation,
) {
  return TakeoffTileStatus.parse({
    sheetId: scope.sheetId,
    sourceVersionId,
    sourceScanStatus,
    revision: row?.revision ?? 0,
    state: row?.state ?? 'unprepared',
    errorCode: row?.errorCode ?? null,
    manifest: row?.manifest ?? null,
  });
}

const takeoffTiles: FastifyPluginAsyncZod = async (app) => {
  app.get(
    root,
    {
      config: read,
      schema: { tags, params, querystring: source, response: { 200: TakeoffTileStatus } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const { sourceVersionId } = request.query;
      const status = await tenantTx(request, async (tx) => {
        const scanStatus = await visibleSheet(tx, scope, sourceVersionId);
        const [row] = await tx.select().from(preparations).where(preparationScope(scope));
        return dto(scope, sourceVersionId, scanStatus, row);
      });
      return reply.header('cache-control', cache).send(status);
    },
  );
  app.post(
    root,
    {
      config: write,
      schema: {
        tags,
        params,
        body: TakeoffTilePreparation,
        response: { 200: TakeoffTileStatus, 202: TakeoffTileStatus },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const { sourceVersionId, clientRequestId, expectedRevision } = request.body;
      const requestHash = createHash('sha256').update(JSON.stringify(request.body)).digest('hex');
      const result = await tenantTx(request, async (tx) => {
        const scanStatus = await visibleSheet(tx, scope, sourceVersionId, true);
        if (scanStatus !== 'clean')
          throw problem('conflict', 'Prepare tiles from a scanned source revision.');
        const lock = 'enterprise-takeoff-tiles:' + scope.sheetId;
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lock}, 0))`);
        const filter = preparationScope(scope);
        const [prior] = await tx.select().from(preparations).where(filter);
        if (prior?.requestId === clientRequestId) {
          if (prior.requestHash !== requestHash || prior.requestedByUserId !== userId)
            throw problem('conflict', 'This request already started a different preparation.');
          return { started: false, status: dto(scope, sourceVersionId, scanStatus, prior) };
        }
        assertRevision(prior?.revision ?? 0, expectedRevision);
        if (prior && prior.state !== 'failed')
          return { started: false, status: dto(scope, sourceVersionId, scanStatus, prior) };
        const row = await queueTakeoffTiles(tx, scope, {
          sourceVersionId,
          clientRequestId,
          expectedRevision,
          requestHash,
          userId,
          correlationId: request.id,
        });
        return { started: true, status: dto(scope, sourceVersionId, scanStatus, row) };
      });
      setEtag(reply, result.status.revision);
      return reply
        .header('cache-control', cache)
        .code(result.started ? 202 : 200)
        .send(result.status);
    },
  );
  app.get(
    root + '/:level/:row/:column',
    {
      config: read,
      schema: { tags, params: tileParams, querystring: source },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const { projectId, planId, sheetId, level, row, column } = request.params;
      const scope = { orgId, projectId, planId, sheetId };
      const { sourceVersionId } = request.query;
      const record = await tenantTx(request, async (tx) => {
        const scanStatus = await visibleSheet(tx, scope, sourceVersionId);
        if (scanStatus !== 'clean') throw problem('not_found');
        const [item] = await tx
          .select()
          .from(preparations)
          .where(
            and(
              preparationScope(scope),
              eq(preparations.sourceVersionId, sourceVersionId),
              eq(preparations.state, 'ready'),
            ),
          );
        const tile = item?.manifest?.levels
          .find((layer) => layer.level === level)
          ?.tiles.find((chunk) => chunk.row === row && chunk.column === column);
        if (!item?.objectGeneration || !tile) throw problem('not_found');
        return {
          storageKey: takeoffTileObjectKey(item, item.objectGeneration, { level, row, column }),
          byteSize: tile.bytes,
          sha256Hex: tile.sha256,
        };
      });
      const png = await readVerifiedEnterpriseDocument(app.storage, orgId, record);
      return reply
        .header('cache-control', cache)
        .header('x-content-type-options', 'nosniff')
        .type('image/png')
        .send(png);
    },
  );
};
export default takeoffTiles;
