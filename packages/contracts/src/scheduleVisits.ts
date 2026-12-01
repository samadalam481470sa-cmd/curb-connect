// Split-visit contracts: one trade's work on a house/job split into phased
// visits (for example HVAC rough-in, then start-up) as separate schedule
// tasks. Visit types are contractor-defined labels stored on the existing
// schedule task — there is no second task system. A visit sequence number
// orders the phases of one trade on one job; a later phase cannot start
// until the earlier phase is marked complete. Readiness is entered by the
// crew ("not ready" always carries a reason); reschedule dates are always
// entered, never guessed. Nothing here invents dates, phases, or progress.
import { z } from 'zod';
import { UuidSchema } from './common';

export const VisitReadinessSchema = z.enum(['ready', 'not_ready']);
export type VisitReadiness = z.infer<typeof VisitReadinessSchema>;

/** Suggested trade labels for the visit form. The stored trade is free text
 *  the contractor entered; these are starting points only. */
export const VISIT_TRADE_SUGGESTIONS = [
  'hvac',
  'plumbing',
  'electrical',
  'framing',
  'roofing',
  'concrete',
  'general',
] as const;

export const VisitFieldsSchema = z.object({
  /** Trade this visit belongs to (contractor-entered label, e.g. "hvac"). */
  trade: z.string().nullable(),
  /** Phase label the contractor defined (e.g. "Rough-in", "Start-up"). */
  visitType: z.string().nullable(),
  /** Phase order within the trade on this job (1 = first). Null = unsequenced. */
  visitSequence: z.number().int().min(1).nullable(),
  readinessStatus: VisitReadinessSchema,
  /** Required when readinessStatus is "not_ready"; null otherwise. */
  notReadyReason: z.string().nullable(),
  /** The incomplete earlier phase blocking this visit, when one exists. */
  blockedByVisitId: UuidSchema.nullable(),
  /** Display label of the blocking phase (its visit type, else its title). */
  blockedByVisitLabel: z.string().nullable(),
  /** True when this visit's planned window has passed and it is not complete. */
  latePhase: z.boolean(),
});
export type VisitFields = z.infer<typeof VisitFieldsSchema>;

/** Minimal task shape the sequencing helpers need. Dates are YYYY-MM-DD. */
export interface VisitTaskLike {
  id: string;
  jobId: string;
  title: string;
  status: string;
  startsOn: string;
  endsOn: string;
  predecessorTaskId?: string | null;
  trade?: string | null;
  visitType?: string | null;
  visitSequence?: number | null;
  readinessStatus?: string | null;
  crewId?: string | null;
}

/** Trades group case-insensitively so "HVAC" and "hvac" sequence together. */
export function normalizeTrade(trade: string | null | undefined): string | null {
  const t = (trade ?? '').trim().toLowerCase();
  return t.length > 0 ? t : null;
}

/** A task is a split visit when the contractor gave it a visit type label. */
export function isVisitTask(task: VisitTaskLike): boolean {
  return (task.visitType ?? '').trim().length > 0;
}

/**
 * The incomplete earlier phase that blocks this visit, or null when the
 * visit may start. Only visits (tasks with a visit type) are sequenced;
 * plain tasks keep their existing behavior. A visit is blocked by:
 *  - an incomplete same-job, same-trade visit with a lower sequence number, or
 *  - its incomplete predecessor task (the finish-to-start link).
 * The nearest blocker wins (highest lower sequence; the predecessor when it
 * is the only link). Completion is read from real task status only.
 */
export function findBlockingVisit(
  tasks: readonly VisitTaskLike[],
  task: VisitTaskLike,
): VisitTaskLike | null {
  if (!isVisitTask(task) || task.status === 'complete') return null;
  const trade = normalizeTrade(task.trade);
  let blocker: VisitTaskLike | null = null;
  for (const sib of tasks) {
    if (sib.id === task.id || sib.jobId !== task.jobId || sib.status === 'complete') continue;
    const byPredecessor = task.predecessorTaskId != null && sib.id === task.predecessorTaskId;
    const bySequence =
      trade !== null &&
      normalizeTrade(sib.trade) === trade &&
      task.visitSequence != null &&
      sib.visitSequence != null &&
      sib.visitSequence < task.visitSequence;
    if (!byPredecessor && !bySequence) continue;
    if (blocker === null) {
      blocker = sib;
      continue;
    }
    // Prefer the nearest sequence below this visit; keep the predecessor
    // when sequences do not decide it.
    const curSeq = blocker.visitSequence ?? -1;
    const sibSeq = sib.visitSequence ?? -1;
    if (sibSeq > curSeq) blocker = sib;
  }
  return blocker;
}

/** Plain refusal reason naming the blocking phase. */
export function blockingReason(task: VisitTaskLike, blocker: VisitTaskLike): string {
  const phase = (task.visitType ?? '').trim() || task.title;
  const blockingPhase = (blocker.visitType ?? '').trim() || blocker.title;
  return `"${phase}" cannot start until "${blockingPhase}" is marked complete.`;
}

/** Late phase = a visit whose planned end date is before today and is not complete. */
export function isLatePhase(task: VisitTaskLike, todayIso: string): boolean {
  return isVisitTask(task) && task.status !== 'complete' && task.endsOn < todayIso;
}

/** A task the crew can go to next: open, ready, and not blocked by sequencing. */
export function isReadyToWork(tasks: readonly VisitTaskLike[], task: VisitTaskLike): boolean {
  if (task.status === 'complete') return false;
  if ((task.readinessStatus ?? 'ready') === 'not_ready') return false;
  return findBlockingVisit(tasks, task) === null;
}

/**
 * Next ready work for a crew that just hit a not-ready visit: open, ready,
 * unblocked tasks (same crew when a crew is given), soonest end date first.
 * The excluded task (the not-ready one) never appears.
 */
export function selectNextReady<T extends VisitTaskLike>(
  tasks: readonly T[],
  options: { crewId?: string | null; excludeTaskId?: string | null; limit?: number } = {},
): T[] {
  const limit = options.limit ?? 5;
  return tasks
    .filter((t) => t.id !== options.excludeTaskId)
    .filter((t) => !options.crewId || t.crewId === options.crewId)
    .filter((t) => isReadyToWork(tasks, t))
    .sort(
      (a, b) =>
        a.endsOn.localeCompare(b.endsOn) ||
        a.startsOn.localeCompare(b.startsOn) ||
        a.title.localeCompare(b.title),
    )
    .slice(0, limit);
}

/** Distinct visit type labels present, in first-seen order (for filter menus). */
export function visitTypeOptions(tasks: readonly VisitTaskLike[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tasks) {
    const v = (t.visitType ?? '').trim();
    if (v && !seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

/** Filter tasks to one visit type (null/empty = every task, visits and plain). */
export function filterByVisitType<T extends VisitTaskLike>(
  tasks: readonly T[],
  visitType: string | null | undefined,
): T[] {
  const wanted = (visitType ?? '').trim();
  if (!wanted) return [...tasks];
  return tasks.filter((t) => (t.visitType ?? '').trim() === wanted);
}

// ------------------------------------------------------------- API payloads

export const MarkNotReadyRequestSchema = z.object({
  /** Why the house/job is not ready for this visit. Always required. */
  reason: z.string().trim().min(3).max(1000),
  /** Optional entered reschedule dates — both or neither, never guessed. */
  newStartsOn: z.iso.date().optional(),
  newEndsOn: z.iso.date().optional(),
});
export type MarkNotReadyRequest = z.infer<typeof MarkNotReadyRequestSchema>;

export const RescheduleVisitRequestSchema = z.object({
  startsOn: z.iso.date(),
  endsOn: z.iso.date(),
  reason: z.string().trim().max(1000).nullable().optional(),
});
export type RescheduleVisitRequest = z.infer<typeof RescheduleVisitRequestSchema>;

export const NextReadyItemSchema = z.object({
  id: UuidSchema,
  jobId: UuidSchema,
  jobNumber: z.string(),
  jobTitle: z.string(),
  title: z.string(),
  startsOn: z.string(),
  endsOn: z.string(),
  status: z.string(),
  trade: z.string().nullable(),
  visitType: z.string().nullable(),
  crewId: UuidSchema.nullable(),
  crewName: z.string().nullable(),
});
export type NextReadyItem = z.infer<typeof NextReadyItemSchema>;

export const NextReadyResponseSchema = z.object({
  items: z.array(NextReadyItemSchema),
});
export type NextReadyResponse = z.infer<typeof NextReadyResponseSchema>;
