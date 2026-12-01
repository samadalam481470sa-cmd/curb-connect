// Split-visit sequencing: pure helper tests. No database, no network —
// fabricated tasks pin the blocking, late-phase, and next-ready rules.
import { describe, expect, it } from 'vitest';
import {
  blockingReason,
  filterByVisitType,
  findBlockingVisit,
  isLatePhase,
  selectNextReady,
  visitTypeOptions,
  type VisitTaskLike,
} from './scheduleVisits';

const JOB = 'job-1';
const OTHER_JOB = 'job-2';

function task(partial: Partial<VisitTaskLike> & { id: string }): VisitTaskLike {
  return {
    jobId: JOB,
    title: partial.id,
    status: 'not_started',
    startsOn: '2026-12-01',
    endsOn: '2026-12-05',
    predecessorTaskId: null,
    trade: 'hvac',
    visitType: null,
    visitSequence: null,
    readinessStatus: 'ready',
    crewId: 'crew-1',
    ...partial,
  };
}

const roughIn = task({ id: 'rough', title: 'HVAC rough-in', visitType: 'Rough-in', visitSequence: 1 });
const startUp = task({ id: 'start', title: 'HVAC start-up', visitType: 'Start-up', visitSequence: 2 });

describe('findBlockingVisit', () => {
  it('blocks start-up while rough-in is incomplete', () => {
    expect(findBlockingVisit([roughIn, startUp], startUp)?.id).toBe('rough');
  });

  it('allows start-up once rough-in is complete', () => {
    const done = { ...roughIn, status: 'complete' };
    expect(findBlockingVisit([done, startUp], startUp)).toBeNull();
  });

  it('never blocks the first phase', () => {
    expect(findBlockingVisit([roughIn, startUp], roughIn)).toBeNull();
  });

  it('never blocks plain tasks without a visit type', () => {
    const plain = task({ id: 'plain', visitType: null, visitSequence: 2 });
    expect(findBlockingVisit([roughIn, plain], plain)).toBeNull();
  });

  it('does not block across jobs or trades', () => {
    const otherJob = { ...roughIn, id: 'rough2', jobId: OTHER_JOB };
    const otherTrade = { ...roughIn, id: 'rough3', trade: 'plumbing' };
    expect(findBlockingVisit([otherJob, startUp], startUp)).toBeNull();
    expect(findBlockingVisit([otherTrade, startUp], startUp)).toBeNull();
  });

  it('groups trades case-insensitively', () => {
    const upper = { ...roughIn, trade: 'HVAC' };
    expect(findBlockingVisit([upper, startUp], startUp)?.id).toBe('rough');
  });

  it('blocks via the predecessor link even without sequence numbers', () => {
    const linked = task({ id: 'linked', visitType: 'Start-up', visitSequence: null, predecessorTaskId: 'rough' });
    const pred = task({ id: 'rough', title: 'Rough work', visitType: 'Rough-in', visitSequence: null });
    expect(findBlockingVisit([pred, linked], linked)?.id).toBe('rough');
  });

  it('names the nearest incomplete phase in a three-phase chain', () => {
    const trim = task({ id: 'trim', title: 'HVAC trim', visitType: 'Trim', visitSequence: 3 });
    const doneRough = { ...roughIn, status: 'complete' };
    expect(findBlockingVisit([doneRough, startUp, trim], trim)?.id).toBe('start');
  });

  it('does not block a visit that is already complete', () => {
    const doneStart = { ...startUp, status: 'complete' };
    expect(findBlockingVisit([roughIn, doneStart], doneStart)).toBeNull();
  });
});

describe('blockingReason', () => {
  it('names both phases in plain words', () => {
    expect(blockingReason(startUp, roughIn)).toBe(
      '"Start-up" cannot start until "Rough-in" is marked complete.',
    );
  });
});

describe('isLatePhase', () => {
  it('flags an incomplete visit past its end date', () => {
    expect(isLatePhase(roughIn, '2026-12-06')).toBe(true);
    expect(isLatePhase(roughIn, '2026-12-05')).toBe(false);
  });

  it('never flags complete visits or plain tasks', () => {
    expect(isLatePhase({ ...roughIn, status: 'complete' }, '2026-12-06')).toBe(false);
    expect(isLatePhase(task({ id: 'p' }), '2026-12-06')).toBe(false);
  });
});

describe('selectNextReady', () => {
  const ready1 = task({ id: 'r1', title: 'Ready one', endsOn: '2026-12-03' });
  const ready2 = task({ id: 'r2', title: 'Ready two', endsOn: '2026-12-02' });
  const notReady = task({ id: 'nr', title: 'Not ready', endsOn: '2026-12-01', readinessStatus: 'not_ready' });
  const done = task({ id: 'd', title: 'Done', status: 'complete', endsOn: '2026-12-01' });
  const otherCrew = task({ id: 'oc', title: 'Other crew', endsOn: '2026-12-01', crewId: 'crew-2' });
  const all = [ready1, ready2, notReady, done, otherCrew, roughIn, startUp];

  it('offers ready, unblocked work soonest first', () => {
    const ids = selectNextReady(all, { crewId: 'crew-1' }).map((t) => t.id);
    expect(ids).toEqual(['r2', 'r1', 'rough']);
  });

  it('excludes the not-ready visit itself and blocked phases', () => {
    const ids = selectNextReady(all, { excludeTaskId: 'nr' }).map((t) => t.id);
    expect(ids).not.toContain('nr');
    expect(ids).not.toContain('start');
    expect(ids).not.toContain('d');
  });
});

describe('visit type filtering', () => {
  it('lists distinct visit types in first-seen order', () => {
    expect(visitTypeOptions([roughIn, startUp, task({ id: 'x' }), { ...roughIn, id: 'r2' }])).toEqual([
      'Rough-in',
      'Start-up',
    ]);
  });

  it('filters to one visit type, and returns everything when unset', () => {
    expect(filterByVisitType([roughIn, startUp], 'Start-up').map((t) => t.id)).toEqual(['start']);
    expect(filterByVisitType([roughIn, startUp], null)).toHaveLength(2);
  });
});
