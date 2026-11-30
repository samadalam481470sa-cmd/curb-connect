// Plan import API helper tests: pick validation, spec building, sync conversion.
// Pure functions over measurement/sheet fixtures — route wiring is covered by
// typecheck; DB paths run in CI integration tests.
import { describe, expect, it } from 'vitest';
import type {
  PlanImportProvenance,
  PlanTakeoffMeasurement,
  PlanTakeoffSheet,
} from '@fieldline/contracts';
import { buildImportedSpec, tracedRoomsForSync, tracedRoomsFromPicks } from './planImport';

const SHEET_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROJECT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const M1 = '11111111-1111-4111-8111-111111111111';
const M2 = '22222222-2222-4222-8222-222222222222';

const sheet = (over: Partial<PlanTakeoffSheet> = {}): PlanTakeoffSheet => ({
  id: SHEET_ID,
  projectId: PROJECT_ID,
  pageNumber: 1,
  pageLabel: 'A-101',
  widthPoints: 612,
  heightPoints: 792,
  rotation: 0,
  unitsPerPoint: 0.1,
  scaleMethod: 'two_point',
  scaleLabel: 'two-point calibration',
  calibration: null,
  calibratedAt: '2026-11-29T00:00:00.000Z',
  ...over,
});

const measurement = (over: Partial<PlanTakeoffMeasurement> = {}): PlanTakeoffMeasurement => ({
  id: M1,
  projectId: PROJECT_ID,
  sheetId: SHEET_ID,
  kind: 'area',
  status: 'active',
  method: 'manual',
  label: 'Kitchen',
  trade: null,
  points: [
    { x: 100, y: 100 },
    { x: 300, y: 100 },
    { x: 300, y: 250 },
    { x: 100, y: 250 },
  ],
  quantity: 300,
  unit: 'SF',
  scaleUnitsPerPoint: 0.1,
  scaleMethod: 'two_point',
  assemblyId: null,
  materialLines: null,
  linkedLineKey: null,
  linkedLineLabel: null,
  createdAt: '2026-11-29T00:00:00.000Z',
  updatedAt: '2026-11-29T00:00:00.000Z',
  ...over,
});

describe('tracedRoomsFromPicks', () => {
  it('converts an accepted area measurement at the sheet scale', () => {
    const out = tracedRoomsFromPicks([measurement()], sheet(), [
      { measurementId: M1, kind: 'kitchen', level: 1 },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      name: 'Kitchen',
      kind: 'kitchen',
      method: 'manual',
      rect: { x: 10, y: 10, w: 20, h: 15 },
    });
  });

  it('records agent-accepted provenance from the measurement', () => {
    const out = tracedRoomsFromPicks([measurement({ method: 'agent-accepted' })], sheet(), [
      { measurementId: M1, kind: 'kitchen', level: 1 },
    ]);
    expect(out[0]?.method).toBe('agent-accepted');
  });

  it('refuses an uncalibrated sheet', () => {
    expect(() =>
      tracedRoomsFromPicks([measurement()], sheet({ unitsPerPoint: null }), [
        { measurementId: M1, kind: 'kitchen', level: 1 },
      ]),
    ).toThrow(/Calibrate/);
  });

  it('refuses proposals, non-areas and other-sheet measurements', () => {
    expect(() =>
      tracedRoomsFromPicks([measurement({ status: 'proposed', method: 'agent' })], sheet(), [
        { measurementId: M1, kind: 'kitchen', level: 1 },
      ]),
    ).toThrow(/proposal/);
    expect(() =>
      tracedRoomsFromPicks([measurement({ kind: 'length' })], sheet(), [
        { measurementId: M1, kind: 'kitchen', level: 1 },
      ]),
    ).toThrow(/only traced areas/);
    expect(() =>
      tracedRoomsFromPicks([measurement({ sheetId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' })], sheet(), [
        { measurementId: M1, kind: 'kitchen', level: 1 },
      ]),
    ).toThrow(/different sheet/);
    expect(() =>
      tracedRoomsFromPicks([], sheet(), [{ measurementId: M2, kind: 'kitchen', level: 1 }]),
    ).toThrow(/no longer exists/);
  });
});

describe('buildImportedSpec', () => {
  it('produces a valid studio spec with traced rooms and studio defaults', () => {
    const traced = tracedRoomsFromPicks(
      [
        measurement({
          points: [
            { x: 100, y: 100 },
            { x: 300, y: 100 },
            { x: 300, y: 350 },
            { x: 100, y: 350 },
          ],
        }),
        measurement({
          id: M2,
          label: 'Bedroom',
          points: [
            { x: 300, y: 100 },
            { x: 500, y: 100 },
            { x: 500, y: 350 },
            { x: 300, y: 350 },
          ],
        }),
      ],
      sheet(),
      [
        { measurementId: M1, kind: 'kitchen', level: 1 },
        { measurementId: M2, kind: 'bedroom', level: 1 },
      ],
    );
    const { spec, origin, rotated } = buildImportedSpec(traced);
    expect(spec.lengthFt).toBe(40);
    expect(spec.widthFt).toBe(25);
    expect(spec.garage).toBe('none');
    expect(spec.wallHeightFt).toBe(9);
    expect(spec.rooms).toHaveLength(2);
    expect(spec.rooms?.[0]).toMatchObject({ x: 0, y: 0, w: 20, h: 25 });
    expect(origin).toEqual({ x: 10, y: 10 });
    expect(rotated).toBe(false);
  });
});

describe('tracedRoomsForSync', () => {
  const provenance: PlanImportProvenance = {
    projectId: PROJECT_ID,
    sheetId: SHEET_ID,
    fileName: 'plan.pdf',
    sheetLabel: 'A-101',
    importedAt: '2026-11-29T00:00:00.000Z',
    measurementIds: [M1],
    originPointsX: 100,
    originPointsY: 100,
    rotated: false,
  };

  it('converts sheet rects into house coordinates with the stored origin', () => {
    const out = tracedRoomsForSync([measurement()], sheet(), [M1], provenance);
    expect(out[0]?.rect).toEqual({ x: 0, y: 0, w: 20, h: 15 });
    expect(out[0]?.kind).toBe('kitchen'); // guessed from the label for new rooms
  });

  it('still converts correctly after the sheet is recalibrated (origin is in points)', () => {
    const out = tracedRoomsForSync([measurement()], sheet({ unitsPerPoint: 0.2 }), [M1], provenance);
    expect(out[0]?.rect).toEqual({ x: 0, y: 0, w: 40, h: 30 });
  });

  it('refuses when the source sheet lost its calibration', () => {
    expect(() =>
      tracedRoomsForSync([measurement()], sheet({ unitsPerPoint: null }), [M1], provenance),
    ).toThrow(/no longer calibrated/);
  });
});
