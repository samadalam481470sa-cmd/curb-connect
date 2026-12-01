import { and, eq } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import { enterpriseTakeoffTilePreparations as preparations } from '../../db/schema/enterpriseTakeoffTiles';
import { problem } from '../../http/problem';
import { enqueue } from '../../jobs/outbox';
import { audit } from './access';

export type TileScope = { orgId: string; projectId: string; planId: string; sheetId: string };
export type TilePreparation = typeof preparations.$inferSelect;

export function preparationScope(scope: TileScope) {
  return and(
    eq(preparations.orgId, scope.orgId),
    eq(preparations.projectId, scope.projectId),
    eq(preparations.planId, scope.planId),
    eq(preparations.sheetId, scope.sheetId),
  );
}

export async function queueTakeoffTiles(
  tx: Tx,
  scope: TileScope,
  input: {
    sourceVersionId: string;
    expectedRevision: number;
    clientRequestId: string;
    requestHash: string;
    userId: string;
    correlationId: string;
  },
) {
  const { sourceVersionId, expectedRevision, clientRequestId, requestHash, userId, correlationId } =
    input;
  const values = {
    state: 'queued' as const,
    errorCode: null,
    revision: expectedRevision + 1,
    requestId: clientRequestId,
    requestHash,
    requestedByUserId: userId,
    updatedAt: new Date(),
  };
  const [row] = expectedRevision
    ? await tx
        .update(preparations)
        .set(values)
        .where(and(preparationScope(scope), eq(preparations.revision, expectedRevision)))
        .returning()
    : await tx
        .insert(preparations)
        .values({ ...scope, sourceVersionId, ...values })
        .returning();
  if (!row) throw problem('conflict', 'The preparation changed. Refresh and try again.');
  await audit(
    tx,
    scope.orgId,
    userId,
    'takeoff_tile_preparation',
    row.id,
    'takeoff.tiles_queued',
    null,
    { sheetId: scope.sheetId, sourceVersionId, revision: row.revision },
  );
  await enqueue(tx, {
    orgId: scope.orgId,
    task: 'takeoff.tiles_prepare',
    aggregateType: 'takeoff_tile_preparation',
    aggregateId: row.id,
    payload: {
      projectId: scope.projectId,
      planId: scope.planId,
      sheetId: scope.sheetId,
      preparationId: row.id,
      queuedRevision: row.revision,
    },
    correlationId,
    jobKey: 'takeoff.tiles_prepare:' + row.id + ':' + row.revision,
  });
  return row;
}
