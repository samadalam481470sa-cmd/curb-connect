import { DispatchCompletionPhoto } from '@fieldline/contracts';
import { and, desc, eq, inArray, lte } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import {
  enterpriseMediaAssets as assets,
  enterpriseMediaUploadSessions as uploads,
} from '../../db/schema/enterpriseMedia';

type Scope = { builderOrgId: string; projectId: string; reservationId: string };

export async function completionPhotos(
  tx: Tx,
  { builderOrgId, projectId, reservationId }: Scope,
  fieldRevision: number,
  ids?: string[],
) {
  if (ids?.length === 0) return [];
  const rows = await tx
    .select({
      id: assets.id,
      filename: uploads.filename,
      sha256: uploads.sha256,
      capturedAt: uploads.capturedAt,
      receivedAt: assets.createdAt,
      captureFieldRevision: uploads.dispatchFieldRevision,
    })
    .from(uploads)
    .innerJoin(
      assets,
      and(
        eq(assets.orgId, uploads.orgId),
        eq(assets.projectId, uploads.projectId),
        eq(assets.id, uploads.id),
      ),
    )
    .where(
      and(
        eq(uploads.orgId, builderOrgId),
        eq(uploads.projectId, projectId),
        eq(uploads.dispatchReservationId, reservationId),
        lte(uploads.dispatchFieldRevision, fieldRevision),
        eq(assets.scanState, 'clean'),
        ids ? inArray(assets.id, ids) : undefined,
      ),
    )
    .orderBy(desc(assets.createdAt), desc(assets.id))
    .limit(100);
  return rows.map((row) =>
    DispatchCompletionPhoto.parse({
      ...row,
      capturedAt: row.capturedAt.toISOString(),
      receivedAt: row.receivedAt.toISOString(),
    }),
  );
}
