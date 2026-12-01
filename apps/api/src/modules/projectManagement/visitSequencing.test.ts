// Split-visit sequencing (API side): row mapping, computed DTO fields, and
// the start refusal. Pure — fabricated rows only, no database.
import { describe, expect, it } from 'vitest';
import {
  computeVisitFields,
  sequencingRefusal,
  toVisitLike,
  type ScheduleTaskRow,
} from './visitSequencing';

function row(partial: Partial<ScheduleTaskRow> & { id: string }): ScheduleTaskRow {
  return {
    orgId: 'org-1',
    jobId: 'job-1',
    title: partial.id,
    startsOn: '2026-12-01',
    endsOn: '2026-12-05',
    progressPercent: 0,
    status: 'not_started',
    predecessorTaskId: null,
    crewId: 'crew-1',
    trade: 'hvac',
    visitType: null,
    visitSequence: null,
    readinessStatus: 'ready',
    notReadyReason: null,
    notReadyAt: null,
    notReadyByUserId: null,
    rescheduledFromStartsOn: null,
    rescheduledFromEndsOn: null,
    rescheduledAt: null,
    costCode: null,
    assigneeOrgId: null,
    assigneeDisplayName: null,
    sortOrder: 0,
    notes: null,
    revision: 1,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    ...partial,
  } as ScheduleTaskRow;
}

const roughIn = row({ id: 'rough', title: 'HVAC rough-in', visitType: 'Rough-in', visitSequence: 1 });
const startUp = row({ id: 'start', title: 'HVAC start-up', visitType: 'Start-up', visitSequence: 2 });

describe('computeVisitFields', () => {
  it('reports the blocking phase and late flag from siblings', () => {
    const fields = computeVisitFields(startUp, [roughIn, startUp], '2026-12-06');
    expect(fields.blockedByVisitId).toBe('rough');
    expect(fields.blockedByVisitLabel).toBe('Rough-in');
    expect(fields.latePhase).toBe(true);
  });

  it('clears the blocker once the earlier phase completes', () => {
    const done = { ...roughIn, status: 'complete' };
    const fields = computeVisitFields(startUp, [done, startUp], '2026-12-03');
    expect(fields.blockedByVisitId).toBeNull();
    expect(fields.latePhase).toBe(false);
  });
});

describe('sequencingRefusal', () => {
  it('refuses starting start-up while rough-in is incomplete, naming the phase', () => {
    const reason = sequencingRefusal([roughIn, startUp], toVisitLike(startUp), 'in_progress', 10);
    expect(reason).toBe('"Start-up" cannot start until "Rough-in" is marked complete.');
  });

  it('allows planning (not started, 0%) while blocked', () => {
    expect(sequencingRefusal([roughIn, startUp], toVisitLike(startUp), 'not_started', 0)).toBeNull();
  });

  it('allows starting once rough-in is complete', () => {
    const done = { ...roughIn, status: 'complete' };
    expect(sequencingRefusal([done, startUp], toVisitLike(startUp), 'in_progress', 10)).toBeNull();
  });

  it('never refuses plain tasks without a visit type', () => {
    const plain = row({ id: 'plain', visitSequence: 2 });
    expect(sequencingRefusal([roughIn, plain], toVisitLike(plain), 'in_progress', 50)).toBeNull();
  });
});
