// Plan takeoff store tests (plan takeoff build). The drizzle DB store is
// exercised by CI integration tests (no local Postgres here); the memory
// store, quantity recomputation and org isolation run anywhere.
//
// Math used below: a 72-point (1 drawing inch) reference calibrated to
// 4 real feet gives unitsPerPoint = 4/72 = 1/18 ft/pt. A 72x72 point square
// is 16 SF; a 144-point run is 8 LF.
import { describe, expect, it } from 'vitest';
import { createMemoryPlanTakeoffStore, type PlanTakeoffStore } from './takeoff';

const ORG = 'org-1';
const OTHER_ORG = 'org-2';

const SQUARE = [
  { x: 0, y: 0 },
  { x: 72, y: 0 },
  { x: 72, y: 72 },
  { x: 0, y: 72 },
];

async function setupProject(store: PlanTakeoffStore) {
  const project = await store.createProject(
    ORG,
    {
      name: 'Maple St plans',
      fileName: 'plans.pdf',
      storageKey: 'orgs/org-1/plan-takeoff/test',
      byteSize: 1024,
      sha256Hex: 'abc123',
      createdByUserId: 'user-1',
    },
    [
      { pageNumber: 1, pageLabel: 'Page 1', widthPoints: 612, heightPoints: 792, rotation: 0 },
      { pageNumber: 2, pageLabel: 'Page 2', widthPoints: 612, heightPoints: 792, rotation: 0 },
    ],
  );
  const sheets = await store.listSheets(ORG, project.id);
  return { project, sheet: sheets[0]! };
}

describe('memory plan takeoff store — projects', () => {
  it('creates, lists, gets and deletes projects with their sheets', async () => {
    const store = createMemoryPlanTakeoffStore();
    const { project, sheet } = await setupProject(store);
    expect(project.sheetCount).toBe(2);
    expect(sheet.unitsPerPoint).toBeNull();
    expect(sheet.scaleLabel).toBeNull();

    const listed = await store.listProjects(ORG);
    expect(listed.map((p) => p.id)).toEqual([project.id]);
    // Storage internals never leak into the list view.
    expect(listed[0]).not.toHaveProperty('storageKey');

    const got = await store.getProject(ORG, project.id);
    expect(got?.name).toBe('Maple St plans');

    const removed = await store.deleteProject(ORG, project.id);
    expect(removed?.id).toBe(project.id);
    expect(await store.listProjects(ORG)).toEqual([]);
    expect(await store.listSheets(ORG, project.id)).toEqual([]);
    expect(await store.deleteProject(ORG, project.id)).toBeNull();
  });

  it('keeps organizations isolated', async () => {
    const store = createMemoryPlanTakeoffStore();
    const { project, sheet } = await setupProject(store);
    expect(await store.listProjects(OTHER_ORG)).toEqual([]);
    expect(await store.getProject(OTHER_ORG, project.id)).toBeNull();
    expect(await store.listSheets(OTHER_ORG, project.id)).toEqual([]);
    expect(await store.getSheet(OTHER_ORG, project.id, sheet.id)).toBeNull();
    expect(await store.deleteProject(OTHER_ORG, project.id)).toBeNull();
    expect(
      await store.createMeasurement(OTHER_ORG, project.id, {
        sheetId: sheet.id,
        kind: 'count',
        label: 'Doors',
        trade: null,
        points: [{ x: 1, y: 1 }],
      }, null),
    ).toBeNull();
  });
});

describe('memory plan takeoff store — calibration and quantities', () => {
  it('an uncalibrated sheet produces no area quantity, but counts still count', async () => {
    const store = createMemoryPlanTakeoffStore();
    const { project, sheet } = await setupProject(store);

    const area = await store.createMeasurement(ORG, project.id, {
      sheetId: sheet.id,
      kind: 'area',
      label: 'Kitchen floor',
      trade: 'interior_finishes',
      points: SQUARE,
    }, 'user-1');
    expect(area?.quantity).toBeNull();
    expect(area?.unit).toBe('SF');
    expect(area?.scaleUnitsPerPoint).toBeNull();

    const count = await store.createMeasurement(ORG, project.id, {
      sheetId: sheet.id,
      kind: 'count',
      label: 'Doors',
      trade: null,
      points: [
        { x: 10, y: 10 },
        { x: 20, y: 20 },
        { x: 30, y: 30 },
      ],
    }, 'user-1');
    expect(count?.quantity).toBe(3);
    expect(count?.unit).toBe('ea');
  });

  it('two-point calibration computes quantities and records provenance', async () => {
    const store = createMemoryPlanTakeoffStore();
    const { project, sheet } = await setupProject(store);
    const area = await store.createMeasurement(ORG, project.id, {
      sheetId: sheet.id,
      kind: 'area',
      label: 'Kitchen floor',
      trade: 'interior_finishes',
      points: SQUARE,
    }, 'user-1');

    const calibrated = await store.calibrateSheet(ORG, project.id, sheet.id, {
      method: 'two_point',
      pointA: { x: 0, y: 0 },
      pointB: { x: 72, y: 0 },
      realLengthFeet: 4,
      realLengthText: "4'-0\"",
    }, 'user-1');
    expect(calibrated?.unitsPerPoint).toBeCloseTo(1 / 18, 10);
    expect(calibrated?.scaleMethod).toBe('two_point');
    expect(calibrated?.scaleLabel).toContain('two-point');

    const [after] = await store.listMeasurements(ORG, project.id);
    expect(after?.id).toBe(area?.id);
    expect(after?.quantity).toBeCloseTo(16, 10);
    expect(after?.scaleUnitsPerPoint).toBeCloseTo(1 / 18, 10);
    expect(after?.scaleMethod).toBe('two_point');
    expect(after?.method).toBe('manual');
    expect(after?.status).toBe('active');
  });

  it('recalibration recomputes quantities on that sheet', async () => {
    const store = createMemoryPlanTakeoffStore();
    const { project, sheet } = await setupProject(store);
    await store.createMeasurement(ORG, project.id, {
      sheetId: sheet.id,
      kind: 'length',
      label: 'North wall',
      trade: 'framing',
      points: [
        { x: 0, y: 0 },
        { x: 144, y: 0 },
      ],
    }, 'user-1');
    await store.calibrateSheet(ORG, project.id, sheet.id, {
      method: 'two_point',
      pointA: { x: 0, y: 0 },
      pointB: { x: 72, y: 0 },
      realLengthFeet: 4,
    }, 'user-1');
    let [m] = await store.listMeasurements(ORG, project.id);
    expect(m?.quantity).toBeCloseTo(8, 10);
    expect(m?.unit).toBe('LF');

    // Same drawing distance now declared 8 ft: every quantity doubles.
    await store.calibrateSheet(ORG, project.id, sheet.id, {
      method: 'two_point',
      pointA: { x: 0, y: 0 },
      pointB: { x: 72, y: 0 },
      realLengthFeet: 8,
    }, 'user-1');
    [m] = await store.listMeasurements(ORG, project.id);
    expect(m?.quantity).toBeCloseTo(16, 10);
  });

  it('stated scale calibration stores the stated label', async () => {
    const store = createMemoryPlanTakeoffStore();
    const { project, sheet } = await setupProject(store);
    const calibrated = await store.calibrateSheet(ORG, project.id, sheet.id, {
      method: 'stated',
      drawingInches: 0.25,
      realFeet: 1,
      label: `1/4" = 1'-0"`,
    }, 'user-1');
    expect(calibrated?.unitsPerPoint).toBeCloseTo(1 / 18, 10);
    expect(calibrated?.scaleMethod).toBe('stated');
    expect(calibrated?.scaleLabel).toContain('stated scale');
  });

  it('calibrating an unknown sheet returns null', async () => {
    const store = createMemoryPlanTakeoffStore();
    const { project } = await setupProject(store);
    expect(
      await store.calibrateSheet(ORG, project.id, 'no-such-sheet', {
        method: 'stated',
        drawingInches: 0.25,
        realFeet: 1,
        label: `1/4" = 1'-0"`,
      }, null),
    ).toBeNull();
  });

  it('updating points recomputes; rename, trade and link fields persist', async () => {
    const store = createMemoryPlanTakeoffStore();
    const { project, sheet } = await setupProject(store);
    await store.calibrateSheet(ORG, project.id, sheet.id, {
      method: 'two_point',
      pointA: { x: 0, y: 0 },
      pointB: { x: 72, y: 0 },
      realLengthFeet: 4,
    }, 'user-1');
    const m = await store.createMeasurement(ORG, project.id, {
      sheetId: sheet.id,
      kind: 'area',
      label: 'Floor',
      trade: null,
      points: SQUARE,
    }, 'user-1');
    if (!m) throw new Error('setup failed');

    const updated = await store.updateMeasurement(ORG, project.id, m.id, {
      label: 'Kitchen floor',
      trade: 'interior_finishes',
      points: SQUARE.map((p) => ({ x: p.x * 2, y: p.y * 2 })),
      linkedLineKey: 'line-1',
      linkedLineLabel: 'Kitchen floor',
    });
    expect(updated?.label).toBe('Kitchen floor');
    expect(updated?.trade).toBe('interior_finishes');
    expect(updated?.quantity).toBeCloseTo(64, 10);
    expect(updated?.linkedLineKey).toBe('line-1');

    const unlinked = await store.updateMeasurement(ORG, project.id, m.id, { linkedLineKey: null, linkedLineLabel: null });
    expect(unlinked?.linkedLineKey).toBeNull();
    expect(unlinked?.quantity).toBeCloseTo(64, 10);

    expect(await store.updateMeasurement(ORG, project.id, 'no-such-id', { label: 'x' })).toBeNull();
    expect(await store.deleteMeasurement(ORG, project.id, m.id)).toBe(true);
    expect(await store.deleteMeasurement(ORG, project.id, m.id)).toBe(false);
    expect(await store.listMeasurements(ORG, project.id)).toEqual([]);
  });
});

describe('memory plan takeoff store — AI proposals', () => {
  it('proposals stay proposed until accepted; accept marks agent-accepted', async () => {
    const store = createMemoryPlanTakeoffStore();
    const { project, sheet } = await setupProject(store);
    const proposal = await store.createMeasurement(
      ORG,
      project.id,
      { sheetId: sheet.id, kind: 'area', label: 'Bedroom', trade: null, points: SQUARE },
      null,
      { status: 'proposed', method: 'agent' },
    );
    expect(proposal?.status).toBe('proposed');
    expect(proposal?.method).toBe('agent');
    if (!proposal) throw new Error('setup failed');

    const accepted = await store.acceptMeasurement(ORG, project.id, proposal.id, 'user-1');
    expect(accepted?.status).toBe('active');
    expect(accepted?.method).toBe('agent-accepted');

    // Accepting an already-active measurement is refused.
    expect(await store.acceptMeasurement(ORG, project.id, proposal.id, 'user-1')).toBeNull();
  });

  it('rejecting a proposal deletes it', async () => {
    const store = createMemoryPlanTakeoffStore();
    const { project, sheet } = await setupProject(store);
    const proposal = await store.createMeasurement(
      ORG,
      project.id,
      { sheetId: sheet.id, kind: 'count', label: 'Windows', trade: null, points: [{ x: 5, y: 5 }] },
      null,
      { status: 'proposed', method: 'agent' },
    );
    if (!proposal) throw new Error('setup failed');
    expect(await store.deleteMeasurement(ORG, project.id, proposal.id)).toBe(true);
    expect(await store.listMeasurements(ORG, project.id)).toEqual([]);
  });
});

describe('memory plan takeoff store — assemblies', () => {
  const tileAssembly = {
    name: 'Tile floor',
    trade: 'interior_finishes' as const,
    unit: 'SF',
    lines: [
      { material: 'Floor tile', qtyPerUnit: 1, unit: 'SF', wastePercent: 10, unitPriceCents: 450 },
      { material: 'Thinset', qtyPerUnit: 0.02, unit: 'bag', wastePercent: 0, unitPriceCents: null },
    ],
  };

  it('creates assemblies, rejects duplicate names per org, updates and deletes', async () => {
    const store = createMemoryPlanTakeoffStore();
    const created = await store.createAssembly(ORG, tileAssembly);
    expect(created.ok).toBe(true);

    const dup = await store.createAssembly(ORG, tileAssembly);
    expect(dup).toEqual({ ok: false, reason: 'duplicate' });

    // Same name in another org is fine.
    const other = await store.createAssembly(OTHER_ORG, tileAssembly);
    expect(other.ok).toBe(true);
    expect(await store.listAssemblies(ORG)).toHaveLength(1);

    if (!created.ok) throw new Error('setup failed');
    const updated = await store.updateAssembly(ORG, created.assembly.id, { unit: 'sf' });
    expect(updated.ok && updated.assembly.unit).toBe('sf');

    expect(await store.updateAssembly(ORG, 'no-such-id', { unit: 'sf' })).toEqual({
      ok: false,
      reason: 'not_found',
    });
    expect(await store.deleteAssembly(OTHER_ORG, created.assembly.id)).toBe(false);
    expect(await store.deleteAssembly(ORG, created.assembly.id)).toBe(true);
    expect(await store.listAssemblies(ORG)).toEqual([]);
  });

  it('applying an assembly yields material lines with waste; blank price stays missing', async () => {
    const store = createMemoryPlanTakeoffStore();
    const { project, sheet } = await setupProject(store);
    await store.calibrateSheet(ORG, project.id, sheet.id, {
      method: 'two_point',
      pointA: { x: 0, y: 0 },
      pointB: { x: 72, y: 0 },
      realLengthFeet: 4,
    }, 'user-1');
    const assembly = await store.createAssembly(ORG, tileAssembly);
    if (!assembly.ok) throw new Error('setup failed');
    const m = await store.createMeasurement(ORG, project.id, {
      sheetId: sheet.id,
      kind: 'area',
      label: 'Kitchen floor',
      trade: 'interior_finishes',
      points: SQUARE,
    }, 'user-1');
    if (!m) throw new Error('setup failed');

    const applied = await store.updateMeasurement(ORG, project.id, m.id, { assemblyId: assembly.assembly.id });
    expect(applied?.materialLines).toHaveLength(2);
    // 16 SF x 1 x 1.10 waste = 17.6 SF of tile at 450c = 7920c.
    expect(applied?.materialLines?.[0]?.quantity).toBeCloseTo(17.6, 10);
    expect(applied?.materialLines?.[0]?.amountCents).toBe(7920);
    // Thinset: 16 x 0.02 = 0.32 bags, price missing so amount stays null.
    expect(applied?.materialLines?.[1]?.quantity).toBeCloseTo(0.32, 10);
    expect(applied?.materialLines?.[1]?.unitPriceCents).toBeNull();
    expect(applied?.materialLines?.[1]?.amountCents).toBeNull();

    // Deleting the assembly clears the measurement's link.
    await store.deleteAssembly(ORG, assembly.assembly.id);
    const [after] = await store.listMeasurements(ORG, project.id);
    expect(after?.assemblyId).toBeNull();
    expect(after?.materialLines).toBeNull();
  });

  it('an unmeasured quantity produces null material quantities, never invented ones', async () => {
    const store = createMemoryPlanTakeoffStore();
    const { project, sheet } = await setupProject(store);
    const assembly = await store.createAssembly(ORG, tileAssembly);
    if (!assembly.ok) throw new Error('setup failed');
    const m = await store.createMeasurement(ORG, project.id, {
      sheetId: sheet.id,
      kind: 'area',
      label: 'Uncalibrated floor',
      trade: null,
      points: SQUARE,
    }, 'user-1');
    if (!m) throw new Error('setup failed');
    const applied = await store.updateMeasurement(ORG, project.id, m.id, { assemblyId: assembly.assembly.id });
    expect(applied?.quantity).toBeNull();
    expect(applied?.materialLines?.[0]?.quantity).toBeNull();
    expect(applied?.materialLines?.[0]?.amountCents).toBeNull();
  });
});
