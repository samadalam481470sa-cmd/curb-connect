// Split-visit helpers for schedule tasks: map rows to the shared sequencing
// shape (packages/contracts scheduleVisits), compute the visit fields every
// DTO carries (blocking phase + late-phase flag), and build the plain
// refusal reason when a crew tries to start a blocked phase. Pure — the
// routes load rows and call these; unit tests pin the behavior.
import {
  blockingReason,
  findBlockingVisit,
  isLatePhase,
  type VisitTaskLike,
} from '@fieldline/contracts';
import type { scheduleTasks } from '../../db/schema';

export type ScheduleTaskRow = typeof scheduleTasks.$inferSelect;

export function toVisitLike(row: ScheduleTaskRow): VisitTaskLike {
  return {
    id: row.id,
    jobId: row.jobId,
    title: row.title,
    status: row.status,
    startsOn: row.startsOn,
    endsOn: row.endsOn,
    predecessorTaskId: row.predecessorTaskId,
    trade: row.trade,
    visitType: row.visitType,
    visitSequence: row.visitSequence,
    readinessStatus: row.readinessStatus,
    crewId: row.crewId,
  };
}

export interface ComputedVisitFields {
  blockedByVisitId: string | null;
  blockedByVisitLabel: string | null;
  latePhase: boolean;
}

/** Blocking phase + late flag for one task, read from its job siblings. */
export function computeVisitFields(
  row: ScheduleTaskRow,
  siblings: readonly ScheduleTaskRow[],
  todayIso: string,
): ComputedVisitFields {
  const like = toVisitLike(row);
  const blocker = findBlockingVisit(siblings.map(toVisitLike), like);
  return {
    blockedByVisitId: blocker?.id ?? null,
    blockedByVisitLabel: blocker
      ? (blocker.visitType ?? '').trim() || blocker.title
      : null,
    latePhase: isLatePhase(like, todayIso),
  };
}

/**
 * Refusal reason when a visit would move to started work (in progress or
 * complete) while an earlier phase is incomplete; null when it may proceed.
 * Planning a future phase (not started, 0%) is always allowed — only
 * starting the work is sequenced.
 */
export function sequencingRefusal(
  siblings: readonly ScheduleTaskRow[],
  candidate: VisitTaskLike,
  nextStatus: string,
  nextProgressPercent: number,
): string | null {
  const startingWork = nextStatus === 'in_progress' || nextStatus === 'complete' || nextProgressPercent > 0;
  if (!startingWork) return null;
  const blocker = findBlockingVisit(siblings.map(toVisitLike), candidate);
  return blocker ? blockingReason(candidate, blocker) : null;
}
