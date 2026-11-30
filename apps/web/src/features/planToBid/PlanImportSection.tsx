'use client';

// Plan import section (Plan-to-Bid → House Studio): rooms traced on a
// calibrated sheet become an editable studio house. The contractor supplies
// the plan PDF (their own designs, purchased plan sets, client plans — Field
// Pro never fetches plans from third-party websites). AI room suggestions are
// guesses that must be accepted before they can be imported; re-trace sync
// previews differences and applies only on confirm.
import {
  ROOM_KINDS,
  ROOM_KIND_LABELS,
  StudioHouseListSchema,
  guessRoomKind,
  roomRectFromPolygon,
  type PlanImportSyncChange,
  type PlanTakeoffMeasurement,
  type PlanTakeoffSheet,
  type RoomKind,
  type StudioHouse,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { errorHint } from '../../lib/api';
import { useApi } from '../../lib/session';
import { STUDIO_HOUSES_KEY } from '../build/StudioHouses';

interface Pick {
  included: boolean;
  kind: RoomKind;
  level: 1 | 2;
}

const sizeText = (m: PlanTakeoffMeasurement, sheet: PlanTakeoffSheet) => {
  const rect = roomRectFromPolygon(m.points, sheet.unitsPerPoint);
  return rect ? `${rect.w} × ${rect.h} ft (measured from plan)` : 'not measurable yet';
};

const rectText = (r: { w: number; h: number } | null) => (r ? `${r.w} × ${r.h} ft` : '—');

export function PlanImportSection({
  projectId,
  sheet,
  measurements,
  onProjectChanged,
}: {
  projectId: string;
  sheet: PlanTakeoffSheet;
  /** Measurements on the current sheet. */
  measurements: PlanTakeoffMeasurement[];
  onProjectChanged: () => void;
}) {
  const { api, endpoints } = useApi();
  const queryClient = useQueryClient();
  const [overrides, setOverrides] = useState<Record<string, Partial<Pick>>>({});
  const [houseName, setHouseName] = useState('');
  const [importNote, setImportNote] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [roomsNote, setRoomsNote] = useState<string | null>(null);
  const [syncState, setSyncState] = useState<{
    houseId: string;
    revision: number;
    changes: PlanImportSyncChange[];
    note: string;
    applied: boolean;
  } | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const roomCandidates = useMemo(
    () => measurements.filter((m) => m.kind === 'area' && m.status === 'active'),
    [measurements],
  );
  const pickFor = (m: PlanTakeoffMeasurement): Pick => ({
    included: true,
    kind: guessRoomKind(m.label),
    level: 1,
    ...overrides[m.id],
  });
  const setPick = (id: string, patch: Partial<Pick>) =>
    setOverrides((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  const selected = roomCandidates.filter((m) => pickFor(m).included);

  const houses = useQuery({
    queryKey: [...STUDIO_HOUSES_KEY, 'active'],
    queryFn: () =>
      api.get('/v1/studio-houses', { schema: StudioHouseListSchema, query: { trash: 'false' } }),
    staleTime: 15_000,
  });
  const importedHouses = (houses.data?.items ?? []).filter(
    (h) => h.settings.planImport?.projectId === projectId,
  );

  const askRooms = useMutation({
    mutationFn: () => endpoints.planRoomProposals(projectId, sheet.id),
    onSuccess: (data) => {
      setRoomsNote(data.note);
      onProjectChanged();
    },
    onError: (err) => setRoomsNote(errorHint(err)),
  });

  const importHouse = useMutation({
    mutationFn: () =>
      endpoints.planImportHouse(projectId, {
        name: houseName.trim(),
        sheetId: sheet.id,
        rooms: selected.map((m) => {
          const pick = pickFor(m);
          return { measurementId: m.id, kind: pick.kind, level: pick.level };
        }),
      }),
    onSuccess: (data) => {
      setImportError(null);
      setImportNote(
        `Created "${data.house.name}" in House Studio with ${data.roomsImported} room${data.roomsImported === 1 ? '' : 's'} measured from this plan. ${data.note}`,
      );
      void queryClient.invalidateQueries({ queryKey: STUDIO_HOUSES_KEY });
    },
    onError: (err) => setImportError(errorHint(err)),
  });

  const syncRooms = useMutation({
    mutationFn: (input: { house: StudioHouse; apply: boolean }) =>
      endpoints.planImportSyncRooms(input.house.id, {
        revision: input.house.revision,
        measurementIds: selected.map((m) => m.id),
        apply: input.apply,
      }),
    onSuccess: (data, input) => {
      setSyncError(null);
      setSyncState({
        houseId: input.house.id,
        revision: data.house?.revision ?? input.house.revision,
        changes: data.changes,
        note: data.note,
        applied: data.applied,
      });
      if (data.applied) void queryClient.invalidateQueries({ queryKey: STUDIO_HOUSES_KEY });
    },
    onError: (err) => setSyncError(errorHint(err)),
  });

  return (
    <div className="web-section" style={{ marginTop: '0.75rem' }}>
      <h3>Rooms → House Studio</h3>
      <p className="web-muted web-small">
        Turn the rooms you traced on this sheet into an editable house in House Studio. Only import plans you have
        the right to use — your own designs, purchased plan sets, or client plans. Field Pro never fetches plans
        from other websites.
      </p>

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        <button
          type="button"
          className="cc-btn"
          disabled={askRooms.isPending}
          onClick={() => askRooms.mutate()}
        >
          {askRooms.isPending ? 'Asking AI…' : 'Analyze plan for rooms (AI)'}
        </button>
      </div>
      <p className="web-muted web-small">
        AI room suggestions appear above as dashed proposals — guesses from the sheet image, not detections. Accept
        each one you agree with; accepted suggestions become traced rooms you can import below.
      </p>
      {roomsNote ? <p className="web-small">{roomsNote}</p> : null}

      {sheet.unitsPerPoint === null ? (
        <p className="web-small">
          Calibrate this sheet first — room dimensions come from the calibrated scale, never a guess. Then trace
          each room with the Area tool.
        </p>
      ) : roomCandidates.length === 0 ? (
        <p className="web-small">
          No traced rooms on this sheet yet. Trace each room with the Area tool (or accept AI room suggestions),
          then import them here.
        </p>
      ) : (
        <>
          <ul style={{ display: 'grid', gap: 8, listStyle: 'none', margin: 0, padding: 0 }}>
            {roomCandidates.map((m) => {
              const pick = pickFor(m);
              return (
                <li key={m.id} className="web-section" style={{ padding: '8px 10px' }}>
                  <label className="web-small">
                    <input
                      type="checkbox"
                      checked={pick.included}
                      onChange={(e) => setPick(m.id, { included: e.target.checked })}
                    />{' '}
                    <strong>{m.label}</strong> · {sizeText(m, sheet)}
                    {m.method === 'agent-accepted' ? ' · AI suggestion, accepted' : ''}
                  </label>
                  <div className="cc-stack" style={{ gap: '0.5rem', marginTop: '0.5rem' }}>
                    <label className="cc-field">
                      Room kind
                      <select
                        className="cc-input"
                        value={pick.kind}
                        disabled={!pick.included}
                        onChange={(e) => setPick(m.id, { kind: e.target.value as RoomKind })}
                      >
                        {ROOM_KINDS.map((k) => (
                          <option key={k} value={k}>
                            {ROOM_KIND_LABELS[k]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="cc-field">
                      Floor
                      <select
                        className="cc-input"
                        value={pick.level}
                        disabled={!pick.included}
                        onChange={(e) => setPick(m.id, { level: e.target.value === '2' ? 2 : 1 })}
                      >
                        <option value={1}>Floor 1</option>
                        <option value={2}>Floor 2</option>
                      </select>
                    </label>
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="cc-stack" style={{ gap: '0.5rem', marginTop: '0.75rem' }}>
            <label className="cc-field">
              House name
              <input
                className="cc-input"
                value={houseName}
                maxLength={160}
                placeholder="e.g. Smith plan — imported"
                onChange={(e) => setHouseName(e.target.value)}
              />
            </label>
            <div>
              <button
                type="button"
                className="cc-btn"
                disabled={!houseName.trim() || selected.length === 0 || importHouse.isPending}
                onClick={() => importHouse.mutate()}
              >
                {importHouse.isPending
                  ? 'Creating…'
                  : `Create editable house in House Studio (${selected.length} room${selected.length === 1 ? '' : 's'})`}
              </button>
            </div>
            {importError ? (
              <p className="web-error" role="alert">
                {importError}
              </p>
            ) : null}
            {importNote ? (
              <p className="web-small" role="status">
                {importNote}{' '}
                <a href="/build">Open House Studio</a> to edit rooms and snapshot an estimate, or place the house on
                a lot and Start build from <a href="/land-management">Land Management</a>.
              </p>
            ) : null}
          </div>
        </>
      )}

      {importedHouses.length > 0 ? (
        <div style={{ marginTop: '1rem' }}>
          <h4>Houses imported from this plan</h4>
          <p className="web-muted web-small">
            Re-traced a room, or recalibrated the sheet? Check the traced rooms against the house — you see every
            difference before anything changes, and your studio edits are never overwritten silently.
          </p>
          <ul style={{ display: 'grid', gap: 8, listStyle: 'none', margin: 0, padding: 0 }}>
            {importedHouses.map((h) => (
              <li key={h.id} className="web-section" style={{ padding: '8px 10px' }}>
                <strong className="web-small">{h.name}</strong>{' '}
                <span className="web-muted web-small">
                  {h.spec.rooms?.length ?? 0} rooms · {h.spec.lengthFt} × {h.spec.widthFt} ft
                </span>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.5rem' }}>
                  <button
                    type="button"
                    className="cc-btn"
                    disabled={selected.length === 0 || syncRooms.isPending}
                    onClick={() => syncRooms.mutate({ house: h, apply: false })}
                  >
                    Check traced rooms
                  </button>
                  {syncState?.houseId === h.id && !syncState.applied && syncState.changes.length > 0 ? (
                    <button
                      type="button"
                      className="cc-btn"
                      disabled={syncRooms.isPending}
                      onClick={() =>
                        syncRooms.mutate({
                          house: { ...h, revision: syncState.revision },
                          apply: true,
                        })
                      }
                    >
                      Apply updates
                    </button>
                  ) : null}
                </div>
                {syncState?.houseId === h.id ? (
                  <div className="web-small" role="status" style={{ marginTop: '0.5rem' }}>
                    {syncState.changes.length === 0 ? (
                      <p>The house already matches the traced rooms. Nothing to update.</p>
                    ) : (
                      <ul>
                        {syncState.changes.map((c) => (
                          <li key={c.roomId}>
                            {c.name}: {c.change === 'added' ? `new room, ${rectText(c.traced)}` : `${rectText(c.current)} → ${rectText(c.traced)}`}
                            {c.hasHandEdit ? ' (you also hand-edited this room in the studio — that edit stays on top)' : ''}
                          </li>
                        ))}
                      </ul>
                    )}
                    <p>{syncState.note}</p>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
          {syncError ? (
            <p className="web-error" role="alert">
              {syncError}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
