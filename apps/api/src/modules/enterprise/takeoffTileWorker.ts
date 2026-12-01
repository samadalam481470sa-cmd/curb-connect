import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseSettings } from '../../db/schema/enterprise';
import { enterpriseDocumentVersions as documents } from '../../db/schema/enterpriseDocuments';
import { enterpriseTakeoffPlanSheets as sheets } from '../../db/schema/enterpriseTakeoff';
import { enterpriseTakeoffTilePreparations as preparations } from '../../db/schema/enterpriseTakeoffTiles';
import { renderTakeoffTiles } from '../../services/takeoff-tiles';
import type { StorageAdapter } from '../../storage';
import { audit } from './access';
import { readVerifiedEnterpriseDocument } from './documentStorage';

export const TakeoffTileEvent = z.object({
  projectId: z.uuid(),
  planId: z.uuid(),
  sheetId: z.uuid(),
  preparationId: z.uuid(),
  queuedRevision: z.number().int().positive(),
});
type Event = z.infer<typeof TakeoffTileEvent>;
type Preparation = typeof preparations.$inferSelect;
type ErrorCode = NonNullable<Preparation['errorCode']>;
type WithScope = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

export function takeoffTileObjectKey(
  { orgId, id }: Pick<Preparation, 'orgId' | 'id'>,
  generation: string,
  { level, row, column }: { level: number; row: number; column: number },
) {
  return [
    'orgs',
    orgId,
    'enterprise',
    'takeoff-tiles',
    id,
    generation,
    level,
    row,
    column + '.png',
  ].join('/');
}

export async function processTakeoffTiles(
  inScope: WithScope,
  orgId: string,
  event: Event,
  { storage, lastAttempt }: { storage: StorageAdapter; lastAttempt: boolean },
) {
  const target = and(
    eq(preparations.orgId, orgId),
    eq(preparations.projectId, event.projectId),
    eq(preparations.planId, event.planId),
    eq(preparations.sheetId, event.sheetId),
    eq(preparations.id, event.preparationId),
  );
  const workingRevision = event.queuedRevision + 1;
  const claim = await inScope(async (tx) => {
    const [row] = await tx.select().from(preparations).where(target).for('update');
    if (!row) return null;
    if (row.state === 'processing' && row.revision === workingRevision) return row;
    if (row.state !== 'queued' || row.revision !== event.queuedRevision) return null;
    const [saved] = await tx
      .update(preparations)
      .set({
        state: 'processing',
        revision: workingRevision,
        updatedAt: new Date(),
      })
      .where(target)
      .returning();
    return saved ?? null;
  });
  if (!claim) return;
  const working = and(
    target,
    eq(preparations.state, 'processing'),
    eq(preparations.revision, workingRevision),
  );
  async function fail(errorCode: ErrorCode) {
    await inScope(async (tx) => {
      const [saved] = await tx
        .update(preparations)
        .set({
          state: 'failed',
          errorCode,
          revision: workingRevision + 1,
          updatedAt: new Date(),
        })
        .where(working)
        .returning();
      if (saved)
        await audit(
          tx,
          orgId,
          saved.requestedByUserId,
          'takeoff_tile_preparation',
          saved.id,
          'takeoff.tiles_failed',
          null,
          { sheetId: saved.sheetId, errorCode },
        );
    });
  }

  const [source] = await inScope((tx) =>
    tx
      .select({ pageNumber: sheets.pageNumber, document: documents })
      .from(sheets)
      .innerJoin(
        enterpriseSettings,
        and(eq(enterpriseSettings.orgId, orgId), eq(enterpriseSettings.enabled, true)),
      )
      .innerJoin(
        documents,
        and(
          eq(documents.orgId, orgId),
          eq(documents.projectId, claim.projectId),
          eq(documents.id, claim.sourceVersionId),
          eq(documents.scanStatus, 'clean'),
        ),
      )
      .where(
        and(
          eq(sheets.orgId, orgId),
          eq(sheets.projectId, claim.projectId),
          eq(sheets.planId, claim.planId),
          eq(sheets.id, claim.sheetId),
          eq(sheets.sourceVersionId, claim.sourceVersionId),
        ),
      ),
  );
  if (!source) return fail('source_unavailable');
  let bytes: Buffer;
  try {
    bytes = await readVerifiedEnterpriseDocument(storage, orgId, source.document);
  } catch (cause) {
    if (!lastAttempt) throw cause;
    return fail('source_unavailable');
  }
  let finished: Awaited<ReturnType<typeof renderTakeoffTiles>>;
  try {
    finished = await renderTakeoffTiles({
      bytes,
      pageNumber: source.pageNumber,
      sourceSha256: source.document.sha256Hex,
    });
  } catch {
    return fail('render_failed');
  }

  const generation = randomUUID();
  const uploaded: string[] = [];
  let publishing = false;
  try {
    for (const tile of finished.output) {
      const key = takeoffTileObjectKey(claim, generation, tile);
      uploaded.push(key);
      await storage.put(key, tile.png, 'image/png');
    }
    publishing = true;
    const published = await inScope(async (tx) => {
      const [active] = await tx
        .select({ enabled: enterpriseSettings.enabled })
        .from(enterpriseSettings)
        .where(eq(enterpriseSettings.orgId, orgId));
      if (!active?.enabled) return false;
      const [saved] = await tx
        .update(preparations)
        .set({
          state: 'ready',
          manifest: finished.manifest,
          objectGeneration: generation,
          revision: workingRevision + 1,
          updatedAt: new Date(),
        })
        .where(working)
        .returning();
      if (!saved) return false;
      await audit(
        tx,
        orgId,
        claim.requestedByUserId,
        'takeoff_tile_preparation',
        claim.id,
        'takeoff.tiles_ready',
        null,
        {
          sheetId: claim.sheetId,
          sourceVersionId: claim.sourceVersionId,
          levels: finished.manifest.levels.length,
        },
      );
      return true;
    });
    if (published) return;
    await Promise.allSettled(uploaded.map((key) => storage.delete(key)));
    await fail('source_unavailable');
  } catch (cause) {
    if (publishing) {
      // A lost commit reply can hide success. Keep a published generation until its state can be checked.
      const [current] = await inScope((tx) =>
        tx.select({ generation: preparations.objectGeneration }).from(preparations).where(target),
      );
      if (current?.generation === generation) return;
    }
    await Promise.allSettled(uploaded.map((key) => storage.delete(key)));
    if (!lastAttempt) throw cause;
    return fail('storage_unavailable');
  }
}
