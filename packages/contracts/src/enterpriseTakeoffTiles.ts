import { z } from 'zod';

export const TAKEOFF_TILE_EDGE = 512;
export const TakeoffTile = z.object({
  column: z.number().int().nonnegative(),
  row: z.number().int().nonnegative(),
  width: z.number().int().positive().max(TAKEOFF_TILE_EDGE),
  height: z.number().int().positive().max(TAKEOFF_TILE_EDGE),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().positive(),
});
export const TakeoffTileLevel = z.object({
  level: z.number().int().min(0).max(2),
  width: z.number().int().positive().max(3600),
  height: z.number().int().positive().max(3600),
  pixelsPerPoint: z.number().positive(),
  tiles: z.array(TakeoffTile).min(1).max(64),
});
export const TakeoffTileManifest = z.object({
  sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  edge: z.literal(TAKEOFF_TILE_EDGE),
  levels: z.array(TakeoffTileLevel).min(1).max(3),
});
export const TakeoffTilePreparation = z.strictObject({
  sourceVersionId: z.uuid(),
  clientRequestId: z.uuid(),
  expectedRevision: z.number().int().nonnegative(),
});
export const TakeoffTileStatus = z.object({
  sourceScanStatus: z.enum(['clean', 'not_scanned']),
  sheetId: z.uuid(),
  sourceVersionId: z.uuid(),
  revision: z.number().int().nonnegative(),
  state: z.enum(['unprepared', 'queued', 'processing', 'ready', 'failed']),
  errorCode: z.enum(['source_unavailable', 'render_failed', 'storage_unavailable']).nullable(),
  manifest: TakeoffTileManifest.nullable(),
});
