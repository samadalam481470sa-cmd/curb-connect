// Steel framing production pure logic: stage transitions, dashboard
// aggregation, production rescheduling around entered crew/machine
// capacity, and material forecasting from booked frames + takeoff
// assemblies. No I/O — routes feed it rows and unit tests pin the math.
//
// Honesty rules: quantities come only from entered values. A missing
// quantity stays null and is counted as missing; a missing capacity is
// named as a missing input and that constraint is not enforced. Nothing
// here invents steel, output, capacity, lead time or waste.
import { createHash } from 'node:crypto';
import {
  STEEL_FRAME_STAGES,
  steelQuantityProgressPercent,
  type SteelForecastLine,
  type SteelFrameStage,
  type SteelOutputBucket,
} from '@fieldline/contracts';

const DAY_MS = 86_400_000;

export function parseDay(iso: string): number {
  return Date.parse(`${iso}T00:00:00Z`);
}

export function addDays(iso: string, days: number): string {
  return new Date(parseDay(iso) + days * DAY_MS).toISOString().slice(0, 10);
}

export function dayDiff(from: string, to: string): number {
  return Math.round((parseDay(to) - parseDay(from)) / DAY_MS);
}

/** Monday-start week bucket for a YYYY-MM-DD date. */
export function weekStart(iso: string): string {
  const date = new Date(parseDay(iso));
  const dow = date.getUTCDay(); // 0 = Sunday
  const offset = dow === 0 ? 6 : dow - 1;
  return addDays(iso, -offset);
}

// ---------------------------------------------------------------- stages

export function stageIndex(stage: SteelFrameStage): number {
  return STEEL_FRAME_STAGES.indexOf(stage);
}

/**
 * A frame may move forward to any later stage. Moving backward is allowed
 * only one step (a correction of a mis-tap); anything else is refused so
 * production history cannot be silently rewritten.
 */
export function canTransitionStage(from: SteelFrameStage, to: SteelFrameStage): boolean {
  if (from === to) return true;
  const delta = stageIndex(to) - stageIndex(from);
  return delta > 0 || delta === -1;
}

export function stageTimestampField(
  stage: SteelFrameStage,
): 'fabricatedAt' | 'loadedAt' | 'deliveredAt' | 'installedAt' | null {
  switch (stage) {
    case 'fabricated':
      return 'fabricatedAt';
    case 'loaded':
      return 'loadedAt';
    case 'delivered':
      return 'deliveredAt';
    case 'installed':
      return 'installedAt';
    default:
      return null;
  }
}

// ---------------------------------------------------------------- dashboard

export interface FrameFact {
  id: string;
  jobId: string;
  stage: SteelFrameStage;
  plannedSteelLb: number | null;
  producedSteelLb: number | null;
}

export interface LogFact {
  logDate: string;
  steelProducedLb: number | null;
}

export interface JobFact {
  id: string;
  number: string;
  title: string;
}

export function summarizeJob(job: JobFact, frames: readonly FrameFact[]) {
  const mine = frames.filter((f) => f.jobId === job.id);
  const plannedValues = mine
    .map((f) => f.plannedSteelLb)
    .filter((v): v is number => v !== null);
  const producedValues = mine
    .map((f) => f.producedSteelLb)
    .filter((v): v is number => v !== null);
  const plannedSteelLb = plannedValues.length > 0 ? sum(plannedValues) : null;
  const producedSteelLb = producedValues.length > 0 ? sum(producedValues) : null;
  const installedCount = mine.filter((f) => f.stage === 'installed').length;
  return {
    jobId: job.id,
    jobNumber: job.number,
    jobTitle: job.title,
    productionStatus: (mine.length === 0
      ? 'no_frames'
      : installedCount === mine.length
        ? 'complete'
        : 'in_production') as 'no_frames' | 'in_production' | 'complete',
    frameCount: mine.length,
    installedCount,
    plannedSteelLb,
    producedSteelLb,
    framesMissingPlanned: mine.length - plannedValues.length,
    framesMissingProduced: mine.length - producedValues.length,
    quantityProgressPercent: steelQuantityProgressPercent(producedSteelLb, plannedSteelLb),
  };
}

function sum(values: readonly number[]): number {
  return Math.round(values.reduce((a, b) => a + b, 0) * 1000) / 1000;
}

export function bucketOutput(
  logs: readonly LogFact[],
  bucket: 'day' | 'week',
): SteelOutputBucket[] {
  const byKey = new Map<string, { total: number | null; count: number; without: number }>();
  for (const log of logs) {
    const key = bucket === 'day' ? log.logDate : weekStart(log.logDate);
    const entry = byKey.get(key) ?? { total: null, count: 0, without: 0 };
    entry.count += 1;
    if (log.steelProducedLb === null) {
      entry.without += 1;
    } else {
      entry.total = (entry.total ?? 0) + log.steelProducedLb;
    }
    byKey.set(key, entry);
  }
  return [...byKey.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([periodStart, entry]) => ({
      periodStart,
      steelProducedLb: entry.total === null ? null : Math.round(entry.total * 1000) / 1000,
      logCount: entry.count,
      logsWithoutQuantity: entry.without,
    }));
}

// ---------------------------------------------------------------- reschedule

export interface RescheduleFrame {
  id: string;
  label: string;
  plannedOn: string | null;
  crewId: string | null;
  machineName: string | null;
  scheduleTaskId: string | null;
}

export interface RescheduleTask {
  id: string;
  title: string;
  startsOn: string;
  endsOn: string;
}

export interface RescheduleChange {
  frameId: string;
  frameLabel: string;
  beforePlannedOn: string | null;
  afterPlannedOn: string;
  shiftDays: number;
  reason: string;
  scheduleTaskId: string | null;
  scheduleTaskTitle: string | null;
  taskBeforeStartsOn: string | null;
  taskAfterStartsOn: string | null;
  taskBeforeEndsOn: string | null;
  taskAfterEndsOn: string | null;
  onCriticalPath: boolean;
}

export interface RescheduleResult {
  changes: RescheduleChange[];
  unchangedCount: number;
  missingInputs: string[];
}

/**
 * Rebuild the production schedule after one frame's planned date moves.
 *
 * Frames keep their relative order. A frame is placed on the earliest day
 * on or after its (possibly moved) planned date where both its crew and
 * its machine still have entered capacity left that day. Crew capacity
 * comes from crews.capacity_per_day; machine capacity from the machine
 * registry. A crew or machine with no entered capacity is named in
 * missingInputs and that constraint is skipped — never guessed. Frames
 * with no planned date cannot be placed and are left unchanged (counted
 * in missingInputs when they share a crew/machine with placed frames is
 * overkill; they are simply untouched and reported via unchangedCount).
 */
export function previewReschedule(input: {
  frames: readonly RescheduleFrame[];
  tasks: readonly RescheduleTask[];
  movedFrameId: string;
  newPlannedOn: string;
  crewCapacity: ReadonlyMap<string, number>;
  crewNames: ReadonlyMap<string, string>;
  machineCapacity: ReadonlyMap<string, number>;
  criticalTaskIds: ReadonlySet<string>;
}): RescheduleResult {
  const missingInputs = new Set<string>();
  const taskById = new Map(input.tasks.map((t) => [t.id, t]));

  const dated = input.frames.filter((f) => f.plannedOn !== null || f.id === input.movedFrameId);
  const undatedCount = input.frames.length - dated.length;

  // Desired date per frame: the moved frame takes the new date; others keep theirs.
  const desired = new Map<string, string>();
  for (const frame of dated) {
    desired.set(frame.id, frame.id === input.movedFrameId ? input.newPlannedOn : frame.plannedOn!);
  }

  // Order: by desired date, then label for stability.
  const ordered = [...dated].sort((a, b) => {
    const byDate = desired.get(a.id)!.localeCompare(desired.get(b.id)!);
    return byDate !== 0 ? byDate : a.label.localeCompare(b.label);
  });

  const crewUse = new Map<string, number>(); // `${crewId}|${date}` -> frames placed
  const machineUse = new Map<string, number>();
  const changes: RescheduleChange[] = [];
  let unchangedCount = undatedCount;

  for (const frame of ordered) {
    const rawCrewCap = frame.crewId ? input.crewCapacity.get(frame.crewId) : undefined;
    const rawMachineCap = frame.machineName
      ? input.machineCapacity.get(frame.machineName)
      : undefined;
    // A non-positive capacity is not a usable entered capacity: enforcing it
    // would push the frame years out and still place it over capacity.
    const crewCap = rawCrewCap !== undefined && rawCrewCap > 0 ? rawCrewCap : undefined;
    const machineCap =
      rawMachineCap !== undefined && rawMachineCap > 0 ? rawMachineCap : undefined;
    if (frame.crewId && crewCap === undefined) {
      missingInputs.add(
        `Crew capacity not entered for ${input.crewNames.get(frame.crewId) ?? 'a crew'} — crew limit not enforced.`,
      );
    }
    if (frame.machineName && machineCap === undefined) {
      missingInputs.add(
        `Machine capacity not entered for ${frame.machineName} — machine limit not enforced.`,
      );
    }

    let day = desired.get(frame.id)!;
    const blockers: string[] = [];
    // Advance day by day until both entered capacities have room.
    for (let guard = 0; guard < 3660; guard += 1) {
      const crewFull =
        frame.crewId !== null &&
        crewCap !== undefined &&
        (crewUse.get(`${frame.crewId}|${day}`) ?? 0) >= crewCap;
      const machineFull =
        frame.machineName !== null &&
        machineCap !== undefined &&
        (machineUse.get(`${frame.machineName}|${day}`) ?? 0) >= machineCap;
      if (!crewFull && !machineFull) break;
      if (crewFull && !blockers.includes('crew')) blockers.push('crew');
      if (machineFull && !blockers.includes('machine')) blockers.push('machine');
      day = addDays(day, 1);
    }

    if (frame.crewId && crewCap !== undefined) {
      const key = `${frame.crewId}|${day}`;
      crewUse.set(key, (crewUse.get(key) ?? 0) + 1);
    }
    if (frame.machineName && machineCap !== undefined) {
      const key = `${frame.machineName}|${day}`;
      machineUse.set(key, (machineUse.get(key) ?? 0) + 1);
    }

    const before = frame.plannedOn;
    const isMoved = frame.id === input.movedFrameId;
    if (!isMoved && before === day) {
      unchangedCount += 1;
      continue;
    }
    if (isMoved && before === day && blockers.length === 0) {
      unchangedCount += 1;
      continue;
    }

    const shiftDays = before === null ? 0 : dayDiff(before, day);
    const reasons: string[] = [];
    if (isMoved) reasons.push('Planned date moved by the builder.');
    if (blockers.includes('crew')) {
      reasons.push(
        `Crew ${frame.crewId ? (input.crewNames.get(frame.crewId) ?? '') : ''} at entered daily capacity on earlier days.`.trim(),
      );
    }
    if (blockers.includes('machine')) {
      reasons.push(`Machine ${frame.machineName} at entered daily capacity on earlier days.`);
    }
    if (before === null) reasons.push('Frame had no planned date; placed on the moved date.');

    const task = frame.scheduleTaskId ? taskById.get(frame.scheduleTaskId) : undefined;
    changes.push({
      frameId: frame.id,
      frameLabel: frame.label,
      beforePlannedOn: before,
      afterPlannedOn: day,
      shiftDays,
      reason: reasons.join(' '),
      scheduleTaskId: task?.id ?? null,
      scheduleTaskTitle: task?.title ?? null,
      taskBeforeStartsOn: task?.startsOn ?? null,
      taskAfterStartsOn: task ? addDays(task.startsOn, shiftDays) : null,
      taskBeforeEndsOn: task?.endsOn ?? null,
      taskAfterEndsOn: task ? addDays(task.endsOn, shiftDays) : null,
      onCriticalPath: task ? input.criticalTaskIds.has(task.id) : false,
    });
  }

  return { changes, unchangedCount, missingInputs: [...missingInputs] };
}

// ---------------------------------------------------------------- forecast

export interface ForecastFrameFact {
  plannedSteelLb: number | null;
}

export interface ForecastMeasurementFact {
  quantity: number | null;
  unit: string;
  assemblyLines: readonly {
    material: string;
    qtyPerUnit: number;
    unit: string;
    wastePercent: number | null;
  }[];
}

/**
 * Build forecast lines from booked frames (planned steel) and takeoff
 * assemblies (measurement quantity x per-unit quantity, with the
 * assembly line's own waste when entered, else the forecast waste when
 * entered, else no waste factor and the gap named). Lines with a missing
 * quantity stay null.
 */
export function buildForecastLines(input: {
  frames: readonly ForecastFrameFact[];
  measurements: readonly ForecastMeasurementFact[];
  wastePercent: number | null;
}): { lines: SteelForecastLine[]; missingInputs: string[] } {
  const missingInputs = new Set<string>();
  const lines: SteelForecastLine[] = [];

  // Booked work: planned steel across the job's frames.
  const planned = input.frames
    .map((f) => f.plannedSteelLb)
    .filter((v): v is number => v !== null);
  const missingPlanned = input.frames.length - planned.length;
  if (input.frames.length > 0) {
    const lineMissing: string[] = [];
    if (missingPlanned > 0) {
      lineMissing.push(`${missingPlanned} frame(s) have no planned steel entered.`);
    }
    lines.push({
      material: 'Steel (booked frames)',
      unit: 'lb',
      requiredQuantity: planned.length > 0 ? sum(planned) : null,
      source: 'frame_plan',
      basisCount: input.frames.length,
      missing: lineMissing,
    });
    if (planned.length === 0) {
      missingInputs.add('No planned steel entered on any frame for this job.');
    }
  } else {
    missingInputs.add('No frames booked for this job yet.');
  }

  // Takeoff assemblies: group by material + unit.
  const grouped = new Map<
    string,
    { material: string; unit: string; total: number | null; count: number; missing: Set<string> }
  >();
  for (const measurement of input.measurements) {
    for (const line of measurement.assemblyLines) {
      const key = `${line.material}|${line.unit}`;
      const entry =
        grouped.get(key) ??
        { material: line.material, unit: line.unit, total: null, count: 0, missing: new Set() };
      entry.count += 1;
      if (measurement.quantity === null) {
        entry.missing.add('A takeoff measurement has no quantity (sheet not calibrated).');
        grouped.set(key, entry);
        continue;
      }
      const waste = line.wastePercent ?? input.wastePercent;
      if (waste === null) {
        entry.missing.add('No waste allowance entered (assembly line or forecast).');
      }
      const qty = measurement.quantity * line.qtyPerUnit * (1 + (waste ?? 0) / 100);
      entry.total = (entry.total ?? 0) + qty;
      grouped.set(key, entry);
    }
  }
  for (const entry of grouped.values()) {
    lines.push({
      material: entry.material,
      unit: entry.unit,
      requiredQuantity: entry.total === null ? null : Math.round(entry.total * 1000) / 1000,
      source: 'takeoff_assembly',
      basisCount: entry.count,
      missing: [...entry.missing],
    });
  }

  return { lines, missingInputs: [...missingInputs] };
}

export function forecastOrderBy(
  neededBy: string | null,
  leadTimeDays: number | null,
): string | null {
  if (neededBy === null || leadTimeDays === null) return null;
  return addDays(neededBy, -leadTimeDays);
}

// ---------------------------------------------------------------- manifests

export interface ManifestDocument {
  manifestId: string;
  jobNumber: string;
  frameLabels: readonly string[];
  driverName: string | null;
  plannedOn: string | null;
}

/** Stable hash of the delivery docket terms being signed. */
export function manifestDocumentHash(doc: ManifestDocument): string {
  const canonical = JSON.stringify({
    manifestId: doc.manifestId,
    jobNumber: doc.jobNumber,
    frameLabels: [...doc.frameLabels].sort(),
    driverName: doc.driverName,
    plannedOn: doc.plannedOn,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/** Frames must be fabricated or later before they can go on a load. */
export function framesReadyToLoad(
  frames: readonly { id: string; label: string; stage: SteelFrameStage }[],
): { ready: boolean; notReadyLabels: string[] } {
  const notReadyLabels = frames
    .filter((f) => stageIndex(f.stage) < stageIndex('fabricated'))
    .map((f) => f.label);
  return { ready: notReadyLabels.length === 0, notReadyLabels };
}
