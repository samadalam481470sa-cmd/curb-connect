// Plan import conversion tests: trace → room math at the calibrated scale,
// footprint building, kind guessing, and the no-overwrite sync rules.
import { describe, expect, it } from 'vitest';
import {
  applyTracedRoomUpdates,
  diffTracedRooms,
  guessRoomKind,
  roomRectFromPolygon,
  tracedRoomId,
  tracedRoomsToSpec,
  type TracedRoom,
} from './planImport';
import type { StudioRoom } from './homeStudio';

const M1 = '11111111-1111-4111-8111-111111111111';
const M2 = '22222222-2222-4222-8222-222222222222';
const M3 = '33333333-3333-4333-8333-333333333333';

const traced = (over: Partial<TracedRoom> & { measurementId: string }): TracedRoom => ({
  name: 'Room',
  kind: 'flex',
  level: 1,
  method: 'manual',
  rect: { x: 0, y: 0, w: 10, h: 10 },
  ...over,
});

describe('roomRectFromPolygon', () => {
  it('converts sheet points to feet at the calibrated scale', () => {
    // 100 × 50 points at 0.1 ft/point → 10 × 5 ft, origin at (10, 5) ft.
    const rect = roomRectFromPolygon(
      [
        { x: 100, y: 50 },
        { x: 200, y: 50 },
        { x: 200, y: 100 },
        { x: 100, y: 100 },
      ],
      0.1,
    );
    expect(rect).toEqual({ x: 10, y: 5, w: 10, h: 5 });
  });

  it('returns null without calibration — never an assumed scale', () => {
    expect(
      roomRectFromPolygon(
        [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 10, y: 10 },
        ],
        null,
      ),
    ).toBeNull();
  });

  it('returns null for degenerate outlines', () => {
    expect(roomRectFromPolygon([{ x: 0, y: 0 }, { x: 10, y: 0 }], 0.1)).toBeNull();
    expect(
      roomRectFromPolygon(
        [
          { x: 5, y: 5 },
          { x: 5, y: 5 },
          { x: 5, y: 5 },
        ],
        0.1,
      ),
    ).toBeNull();
  });
});

describe('tracedRoomsToSpec', () => {
  it('builds the footprint from the union of traced rooms and re-bases to its origin', () => {
    const spec = tracedRoomsToSpec([
      traced({ measurementId: M1, name: 'Living', kind: 'living', rect: { x: 100, y: 200, w: 20, h: 15 } }),
      traced({ measurementId: M2, name: 'Kitchen', kind: 'kitchen', rect: { x: 120, y: 200, w: 15, h: 15 } }),
      traced({ measurementId: M3, name: 'Bed 1', kind: 'bedroom', rect: { x: 100, y: 215, w: 20, h: 15 } }),
    ]);
    expect(spec.lengthFt).toBe(35);
    expect(spec.widthFt).toBe(30);
    expect(spec.rotated).toBe(false);
    expect(spec.origin).toEqual({ x: 100, y: 200 });
    const living = spec.rooms.find((r) => r.name === 'Living')!;
    expect(living).toMatchObject({ x: 0, y: 0, w: 20, h: 15, sourceMeasurementId: M1, method: 'manual' });
    expect(living.id).toBe(tracedRoomId(M1));
    expect(spec.bedrooms).toBe(1);
    expect(spec.bathrooms).toBe(1); // no bath traced → floor of 1, never 0
    expect(spec.stories).toBe(1);
  });

  it('rotates a taller-than-wide trace so the long side is the length', () => {
    const spec = tracedRoomsToSpec([
      traced({ measurementId: M1, name: 'Living', kind: 'living', rect: { x: 0, y: 0, w: 20, h: 40 } }),
      traced({ measurementId: M2, name: 'Bed', kind: 'bedroom', rect: { x: 0, y: 40, w: 20, h: 20 } }),
    ]);
    expect(spec.rotated).toBe(true);
    expect(spec.lengthFt).toBe(60);
    expect(spec.widthFt).toBe(20);
    const living = spec.rooms[0]!;
    expect(living).toMatchObject({ x: 0, y: 0, w: 40, h: 20 });
  });

  it('counts bedrooms and baths from room kinds and stories from levels', () => {
    const spec = tracedRoomsToSpec([
      traced({ measurementId: M1, name: 'Primary', kind: 'primary', rect: { x: 0, y: 0, w: 15, h: 12 } }),
      traced({ measurementId: M2, name: 'Bath', kind: 'bath', rect: { x: 15, y: 0, w: 8, h: 12 } }),
      traced({ measurementId: M3, name: 'Bed 2', kind: 'bedroom', level: 2, rect: { x: 0, y: 12, w: 15, h: 12 } }),
    ]);
    expect(spec.bedrooms).toBe(2);
    expect(spec.bathrooms).toBe(1);
    expect(spec.stories).toBe(2);
  });

  it('refuses footprints outside the studio limits instead of clamping', () => {
    expect(() =>
      tracedRoomsToSpec([traced({ measurementId: M1, rect: { x: 0, y: 0, w: 10, h: 10 } })]),
    ).toThrow(RangeError);
    expect(() => tracedRoomsToSpec([])).toThrow(RangeError);
  });
});

describe('guessRoomKind', () => {
  it('guesses from common plan labels and falls back to flex', () => {
    expect(guessRoomKind('Kitchen floor')).toBe('kitchen');
    expect(guessRoomKind('MASTER BEDROOM')).toBe('primary');
    expect(guessRoomKind('Bed 2')).toBe('bedroom');
    expect(guessRoomKind('Powder')).toBe('bath');
    expect(guessRoomKind('Great Room')).toBe('living');
    expect(guessRoomKind('Mud room')).toBe('laundry');
    expect(guessRoomKind('North wall')).toBe('flex');
  });
});

describe('sync diff + apply (no silent overwrite)', () => {
  const current: StudioRoom[] = [
    {
      id: tracedRoomId(M1),
      name: 'Living (renamed by hand)',
      kind: 'living',
      level: 1,
      x: 0,
      y: 0,
      w: 20,
      h: 15,
      sourceMeasurementId: M1,
      method: 'manual',
    },
    {
      id: 'hand-added',
      name: 'Office',
      kind: 'flex',
      level: 1,
      x: 20,
      y: 0,
      w: 10,
      h: 10,
      sourceMeasurementId: null,
    },
  ];

  it('reports only real differences and flags hand edits', () => {
    const changes = diffTracedRooms(
      current,
      [
        traced({ measurementId: M1, name: 'Living', kind: 'living', rect: { x: 0, y: 0, w: 22, h: 15 } }),
        traced({ measurementId: M2, name: 'Kitchen', kind: 'kitchen', rect: { x: 0, y: 15, w: 12, h: 10 } }),
      ],
      [{ roomId: tracedRoomId(M1), x: 0, y: 0, w: 21, h: 15 }],
    );
    expect(changes).toHaveLength(2);
    expect(changes[0]).toMatchObject({ change: 'updated', name: 'Living (renamed by hand)', hasHandEdit: true });
    expect(changes[1]).toMatchObject({ change: 'added', name: 'Kitchen', current: null });
  });

  it('apply updates geometry only — names, kinds and hand-added rooms survive', () => {
    const next = applyTracedRoomUpdates(current, [
      traced({ measurementId: M1, name: 'Living', kind: 'kitchen', rect: { x: 0, y: 0, w: 22, h: 15 } }),
      traced({ measurementId: M2, name: 'Kitchen', kind: 'kitchen', rect: { x: 0, y: 15, w: 12, h: 10 } }),
    ]);
    const living = next.find((r) => r.id === tracedRoomId(M1))!;
    expect(living.w).toBe(22);
    expect(living.name).toBe('Living (renamed by hand)');
    expect(living.kind).toBe('living'); // traced kind does not overwrite the studio kind
    expect(next.find((r) => r.id === 'hand-added')).toBeDefined();
    expect(next.find((r) => r.sourceMeasurementId === M2)).toBeDefined();
  });

  it('identical traces produce no changes', () => {
    const changes = diffTracedRooms(current, [
      traced({ measurementId: M1, rect: { x: 0, y: 0, w: 20, h: 15 } }),
    ]);
    expect(changes).toEqual([]);
  });
});
