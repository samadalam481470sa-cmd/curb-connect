import { describe, expect, it } from 'vitest';
import {
  bucketOutput,
  buildForecastLines,
  canTransitionStage,
  forecastOrderBy,
  framesReadyToLoad,
  manifestDocumentHash,
  previewReschedule,
  summarizeJob,
  weekStart,
} from './logic';

describe('stage transitions', () => {
  it('allows forward moves and one-step corrections only', () => {
    expect(canTransitionStage('not_fabricated', 'fabricated')).toBe(true);
    expect(canTransitionStage('not_fabricated', 'installed')).toBe(true);
    expect(canTransitionStage('loaded', 'fabricated')).toBe(true);
    expect(canTransitionStage('installed', 'fabricated')).toBe(false);
    expect(canTransitionStage('delivered', 'not_fabricated')).toBe(false);
    expect(canTransitionStage('loaded', 'loaded')).toBe(true);
  });
});

describe('job summary', () => {
  it('never invents quantities: missing stays null and counted', () => {
    const summary = summarizeJob({ id: 'j1', number: 'J-1', title: 'House' }, [
      { id: 'f1', jobId: 'j1', stage: 'fabricated', plannedSteelLb: 100, producedSteelLb: 40 },
      { id: 'f2', jobId: 'j1', stage: 'not_fabricated', plannedSteelLb: null, producedSteelLb: null },
      { id: 'f3', jobId: 'other', stage: 'installed', plannedSteelLb: 999, producedSteelLb: 999 },
    ]);
    expect(summary.frameCount).toBe(2);
    expect(summary.plannedSteelLb).toBe(100);
    expect(summary.producedSteelLb).toBe(40);
    expect(summary.framesMissingPlanned).toBe(1);
    expect(summary.framesMissingProduced).toBe(1);
    expect(summary.quantityProgressPercent).toBe(40);
    expect(summary.productionStatus).toBe('in_production');
  });

  it('reports null progress when nothing is entered', () => {
    const summary = summarizeJob({ id: 'j1', number: 'J-1', title: 'House' }, [
      { id: 'f1', jobId: 'j1', stage: 'not_fabricated', plannedSteelLb: null, producedSteelLb: null },
    ]);
    expect(summary.plannedSteelLb).toBeNull();
    expect(summary.quantityProgressPercent).toBeNull();
  });

  it('marks a job complete only when every frame is installed', () => {
    const summary = summarizeJob({ id: 'j1', number: 'J-1', title: 'House' }, [
      { id: 'f1', jobId: 'j1', stage: 'installed', plannedSteelLb: 10, producedSteelLb: 10 },
    ]);
    expect(summary.productionStatus).toBe('complete');
  });
});

describe('output buckets', () => {
  it('sums entered production by day and week, counting quantity-less logs', () => {
    const logs = [
      { logDate: '2026-11-30', steelProducedLb: 100 },
      { logDate: '2026-11-30', steelProducedLb: null },
      { logDate: '2026-12-01', steelProducedLb: 50 },
    ];
    const byDay = bucketOutput(logs, 'day');
    expect(byDay).toEqual([
      { periodStart: '2026-11-30', steelProducedLb: 100, logCount: 2, logsWithoutQuantity: 1 },
      { periodStart: '2026-12-01', steelProducedLb: 50, logCount: 1, logsWithoutQuantity: 0 },
    ]);
    const byWeek = bucketOutput(logs, 'week');
    expect(byWeek).toHaveLength(1);
    expect(byWeek[0]?.steelProducedLb).toBe(150);
    expect(weekStart('2026-11-30')).toBe('2026-11-30'); // Monday
    expect(weekStart('2026-12-06')).toBe('2026-11-30'); // Sunday -> prior Monday
  });

  it('keeps a bucket null when no log carried a quantity', () => {
    const byDay = bucketOutput([{ logDate: '2026-11-30', steelProducedLb: null }], 'day');
    expect(byDay[0]?.steelProducedLb).toBeNull();
  });
});

describe('reschedule preview', () => {
  const frames = [
    { id: 'f1', label: 'Wall A', plannedOn: '2026-12-01', crewId: 'c1', machineName: 'RF-1', scheduleTaskId: 't1' },
    { id: 'f2', label: 'Wall B', plannedOn: '2026-12-01', crewId: 'c1', machineName: 'RF-1', scheduleTaskId: null },
    { id: 'f3', label: 'Wall C', plannedOn: '2026-12-02', crewId: 'c1', machineName: 'RF-1', scheduleTaskId: null },
  ];
  const tasks = [{ id: 't1', title: 'Frame walls', startsOn: '2026-12-01', endsOn: '2026-12-03' }];

  it('shifts frames past entered crew capacity and says why', () => {
    const result = previewReschedule({
      frames,
      tasks,
      movedFrameId: 'f1',
      newPlannedOn: '2026-12-01',
      crewCapacity: new Map([['c1', 1]]),
      crewNames: new Map([['c1', 'Crew One']]),
      machineCapacity: new Map([['RF-1', 5]]),
      criticalTaskIds: new Set(['t1']),
    });
    // f1 stays 12-01 (moved onto its own date, capacity free), f2 shifts to 12-02, f3 to 12-03.
    const byId = new Map(result.changes.map((c) => [c.frameId, c]));
    expect(byId.get('f2')?.afterPlannedOn).toBe('2026-12-02');
    expect(byId.get('f2')?.reason).toContain('capacity');
    expect(byId.get('f3')?.afterPlannedOn).toBe('2026-12-03');
    expect(result.unchangedCount).toBe(1);
  });

  it('moves the linked schedule task by the same shift and flags critical path', () => {
    const result = previewReschedule({
      frames,
      tasks,
      movedFrameId: 'f1',
      newPlannedOn: '2026-12-05',
      crewCapacity: new Map([['c1', 10]]),
      crewNames: new Map([['c1', 'Crew One']]),
      machineCapacity: new Map([['RF-1', 10]]),
      criticalTaskIds: new Set(['t1']),
    });
    const change = result.changes.find((c) => c.frameId === 'f1');
    expect(change?.afterPlannedOn).toBe('2026-12-05');
    expect(change?.shiftDays).toBe(4);
    expect(change?.taskAfterStartsOn).toBe('2026-12-05');
    expect(change?.taskAfterEndsOn).toBe('2026-12-07');
    expect(change?.onCriticalPath).toBe(true);
    expect(change?.reason).toContain('moved by the builder');
  });

  it('names missing capacity instead of guessing it', () => {
    const result = previewReschedule({
      frames,
      tasks,
      movedFrameId: 'f1',
      newPlannedOn: '2026-12-01',
      crewCapacity: new Map(),
      crewNames: new Map([['c1', 'Crew One']]),
      machineCapacity: new Map(),
      criticalTaskIds: new Set(),
    });
    expect(result.missingInputs.join(' ')).toContain('Crew capacity not entered');
    expect(result.missingInputs.join(' ')).toContain('Machine capacity not entered');
    // Without entered capacity nothing shifts for capacity reasons.
    expect(result.changes).toHaveLength(0);
  });

  it('treats non-positive capacity as not entered, not as a years-long block', () => {
    const result = previewReschedule({
      frames,
      tasks,
      movedFrameId: 'f1',
      newPlannedOn: '2026-12-01',
      crewCapacity: new Map([['c1', 0]]),
      crewNames: new Map([['c1', 'Crew One']]),
      machineCapacity: new Map([['RF-1', 0]]),
      criticalTaskIds: new Set(),
    });
    expect(result.changes).toHaveLength(0);
    expect(result.missingInputs.join(' ')).toContain('Crew capacity not entered');
    expect(result.missingInputs.join(' ')).toContain('Machine capacity not entered');
  });
});

describe('forecast', () => {
  it('sums booked frame steel and flags missing quantities', () => {
    const { lines, missingInputs } = buildForecastLines({
      frames: [{ plannedSteelLb: 200 }, { plannedSteelLb: null }],
      measurements: [],
      wastePercent: null,
    });
    expect(lines[0]?.requiredQuantity).toBe(200);
    expect(lines[0]?.missing.join(' ')).toContain('no planned steel');
    expect(missingInputs).toHaveLength(0);
  });

  it('computes takeoff assembly quantities with entered waste only', () => {
    const { lines } = buildForecastLines({
      frames: [],
      measurements: [
        {
          quantity: 100,
          unit: 'SF',
          assemblyLines: [
            { material: 'Steel stud', qtyPerUnit: 0.5, unit: 'LF', wastePercent: 10 },
            { material: 'Track', qtyPerUnit: 0.2, unit: 'LF', wastePercent: null },
          ],
        },
        { quantity: null, unit: 'SF', assemblyLines: [{ material: 'Steel stud', qtyPerUnit: 0.5, unit: 'LF', wastePercent: 10 }] },
      ],
      wastePercent: null,
    });
    const stud = lines.find((l) => l.material === 'Steel stud');
    expect(stud?.requiredQuantity).toBe(55);
    expect(stud?.missing.join(' ')).toContain('no quantity');
    const track = lines.find((l) => l.material === 'Track');
    expect(track?.requiredQuantity).toBe(20);
    expect(track?.missing.join(' ')).toContain('waste');
  });

  it('keeps a null-quantity assembly line instead of dropping it', () => {
    const { lines } = buildForecastLines({
      frames: [],
      measurements: [
        { quantity: null, unit: 'SF', assemblyLines: [{ material: 'Steel stud', qtyPerUnit: 0.5, unit: 'LF', wastePercent: 10 }] },
      ],
      wastePercent: null,
    });
    const stud = lines.find((l) => l.material === 'Steel stud');
    expect(stud?.requiredQuantity).toBeNull();
    expect(stud?.missing.join(' ')).toContain('no quantity');
  });

  it('order-by needs both needed-by and lead time', () => {
    expect(forecastOrderBy('2026-12-15', 7)).toBe('2026-12-08');
    expect(forecastOrderBy('2026-12-15', null)).toBeNull();
    expect(forecastOrderBy(null, 7)).toBeNull();
  });
});

describe('manifests', () => {
  it('refuses frames that are not fabricated yet', () => {
    const result = framesReadyToLoad([
      { id: 'a', label: 'Wall A', stage: 'fabricated' },
      { id: 'b', label: 'Wall B', stage: 'not_fabricated' },
    ]);
    expect(result.ready).toBe(false);
    expect(result.notReadyLabels).toEqual(['Wall B']);
  });

  it('hashes docket terms stably regardless of frame order', () => {
    const base = { manifestId: 'm1', jobNumber: 'J-1', driverName: 'Sam', plannedOn: '2026-12-01' };
    expect(manifestDocumentHash({ ...base, frameLabels: ['B', 'A'] })).toBe(
      manifestDocumentHash({ ...base, frameLabels: ['A', 'B'] }),
    );
    expect(manifestDocumentHash({ ...base, frameLabels: ['A'] })).not.toBe(
      manifestDocumentHash({ ...base, frameLabels: ['A', 'B'] }),
    );
  });
});
