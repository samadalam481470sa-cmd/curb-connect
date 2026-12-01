'use client';

import { TakeoffTileStatus } from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import type { z } from 'zod';
import { errorHint } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';

type Status = z.infer<typeof TakeoffTileStatus>;
type Rotation = 0 | 90 | 180 | 270;
const errors: Record<NonNullable<Status['errorCode']>, string> = {
  source_unavailable: 'The scanned source could not be accessed. Check the source and try again.',
  render_failed:
    'The sheet could not be prepared at high resolution. Try again or use the source PDF.',
  storage_unavailable: 'The private tile store is unavailable. Try again when it reconnects.',
};

export function useTakeoffTiles(sheetPath: string, sourceVersionId: string) {
  const { api } = useApi();
  const session = useSession();
  const canPrepare = session.can('estimate:write');
  const client = useQueryClient();
  const path = sheetPath + '/tiles';
  const key = orgKey(session.orgId, 'enterprise', 'sheet-tiles', path, sourceVersionId);
  const latestAttempt = useRef<{ revision: number; source: string; id: string } | null>(null);
  const query = useQuery({
    queryKey: key,
    queryFn: () =>
      api.get(path + '?sourceVersionId=' + sourceVersionId, { schema: TakeoffTileStatus }),
    refetchInterval: ({ state }) =>
      state.data?.state === 'queued' || state.data?.state === 'processing' ? 2000 : false,
  });
  const prepare = useMutation({
    mutationFn: (data: { clientRequestId: string; expectedRevision: number }) =>
      api.post(path, { ...data, sourceVersionId }, { schema: TakeoffTileStatus }),
    onSuccess: (saved) => {
      client.setQueryData(key, saved);
    },
    onError: () => {
      void query.refetch();
    },
  });

  function queue() {
    if (!query.data || prepare.isPending) return;
    const revision = query.data.revision;
    if (
      latestAttempt.current?.revision !== revision ||
      latestAttempt.current.source !== sourceVersionId
    ) {
      latestAttempt.current = { revision, source: sourceVersionId, id: crypto.randomUUID() };
    }
    prepare.mutate({ clientRequestId: latestAttempt.current.id, expectedRevision: revision });
  }
  return { path, sourceVersionId, canPrepare, query, prepare, queue };
}

export function TakeoffTileControls({ state }: { state: ReturnType<typeof useTakeoffTiles> }) {
  const { query, prepare, canPrepare, queue } = state;
  const status = query.data;
  return (
    <details className="enterprise-stack">
      <summary>High-resolution tiles</summary>
      {query.isPending && <p role="status">Loading tile status…</p>}
      {query.isError && (
        <div>
          <p role="alert">{errorHint(query.error)}</p>
          <button type="button" onClick={() => void query.refetch()}>
            Retry tile status
          </button>
        </div>
      )}
      {status?.state === 'queued' && <p role="status">High-resolution tiles are queued.</p>}
      {status?.state === 'processing' && <p role="status">Preparing high-resolution tiles…</p>}
      {status?.state === 'ready' && (
        <p role="status">High-resolution tiles ready for this sheet revision.</p>
      )}
      {status?.sourceScanStatus === 'not_scanned' && (
        <p>High-resolution tiles require a scanned PDF revision.</p>
      )}
      {status?.errorCode && <p role="alert">{errors[status.errorCode]}</p>}
      {prepare.error && <p role="alert">{errorHint(prepare.error)}</p>}
      {status &&
        canPrepare &&
        status.sourceScanStatus === 'clean' &&
        (status.state === 'unprepared' || status.state === 'failed') && (
          <button type="button" disabled={prepare.isPending} onClick={queue}>
            {status.state === 'failed' ? 'Retry tile preparation' : 'Prepare high-resolution tiles'}
          </button>
        )}
    </details>
  );
}

export type TileDrawing = {
  path: string;
  sourceVersionId: string;
  manifest: NonNullable<Status['manifest']>;
};

function placement(rotation: Rotation, width: number, height: number) {
  if (rotation === 90) return 'matrix(0,1,-1,0,' + height + ',0)';
  if (rotation === 180) return 'matrix(-1,0,0,-1,' + width + ',' + height + ')';
  if (rotation === 270) return 'matrix(0,-1,1,0,0,' + width + ')';
  return undefined;
}

export function TakeoffTileDrawing({
  tiles,
  scale,
  rotation,
  viewportWidth,
  viewportHeight,
}: {
  tiles: TileDrawing;
  scale: number;
  rotation: Rotation;
  viewportWidth: number;
  viewportHeight: number;
}) {
  const { path, sourceVersionId, manifest } = tiles;
  const density =
    scale * Math.min(2, typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1);
  const level =
    manifest.levels.find(({ pixelsPerPoint }) => pixelsPerPoint >= density) ??
    manifest.levels[manifest.levels.length - 1]!;
  const quarterTurn = rotation === 90 || rotation === 270;
  const width = quarterTurn ? viewportHeight : viewportWidth;
  const height = quarterTurn ? viewportWidth : viewportHeight;
  return (
    <div
      aria-hidden="true"
      data-takeoff-tile-level={level.level}
      style={{
        position: 'absolute',
        pointerEvents: 'none',
        left: 0,
        top: 0,
        width,
        height,
        transformOrigin: 'top left',
        transform: placement(rotation, width, height),
      }}
    >
      {level.tiles.map(({ row, column, width: tileWidth, height: tileHeight }) => {
        const src =
          path +
          '/' +
          level.level +
          '/' +
          row +
          '/' +
          column +
          '?sourceVersionId=' +
          sourceVersionId;
        return (
          // The same-origin tile endpoint checks the current project grant on every request.
          <img
            key={src}
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            style={{
              position: 'absolute',
              left: ((column * manifest.edge) / level.width) * width,
              top: ((row * manifest.edge) / level.height) * height,
              width: (tileWidth / level.width) * width,
              height: (tileHeight / level.height) * height,
            }}
          />
        );
      })}
    </div>
  );
}
