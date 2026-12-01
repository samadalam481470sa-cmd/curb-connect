// Unit tests for the Schedule Quality Report pure logic
// (constructability check). Every check is exercised with stored
// dates/labels only; the check annotates and never mutates inputs.
import { describe, expect, it } from 'vitest';
import {
  matchesSopSide,
  runConstructabilityCheck,
  sopSideHasMatcher,
  type QualityRfiInput,
  type QualityTaskInput,
  type SopRuleInput,
} from './constructability';

const TODAY = '2026-11-30';

let seq = 0;
function task(overrides: Partial<QualityTaskInput> = {}): QualityTaskInput {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    jobId: '30000000-0000-4000-8000-000000000001',
    title: `Task ${seq}`,
    startsOn: '2026-12-01',
    endsOn: '2026-12-03',
    status: 'not_started',
    progressPercent: 0,
    predecessorTaskId: null,
    trade: null,
    visitType: null,
    visitSequence: null,
    readinessStatus: 'ready',
    notReadyReason: null,
    ...overrides,
  };
}

function rfi(overrides: Partial<QualityRfiInput> = {}): QualityRfiInput {
  seq += 1;
  return {
    id: `10000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    number: seq,
    subject: 'General question',
    question: 'Please advise.',
    status: 'open',
    dueOn: null,
    ...overrides,
  };
}

function rule(overrides: Partial<SopRuleInput> = {}): SopRuleInput {
  seq += 1;
  return {
    id: `20000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    name: 'Rough before finish',
    before: { trade: null, visitType: 'Rough-in', titleContains: null },
    after: { trade: null, visitType: 'Finish', titleContains: null },
    minGapDays: 0,
    active: true,
    ...overrides,
  };
}

const run = (input: {
  tasks?: QualityTaskInput[];
  deps?: { predecessorTaskId: string; successorTaskId: string; lagDays: number }[];
  rfis?: QualityRfiInput[];
  sopRules?: SopRuleInput[];
}) =>
  runConstructabilityCheck({
    tasks: input.tasks ?? [],
    deps: input.deps ?? [],
    rfis: input.rfis ?? [],
    sopRules: input.sopRules ?? [],
    today: TODAY,
  });

describe('dependency overlap', () => {
  it('flags a successor starting before its predecessor ends (hard)', () => {
    const pred = task({ title: 'Foundation', startsOn: '2026-12-01', endsOn: '2026-12-05' });
    const succ = task({
      title: 'Framing',
      startsOn: '2026-12-04',
      endsOn: '2026-12-08',
      predecessorTaskId: pred.id,
    });
    const result = run({ tasks: [pred, succ] });
    const hits = result.findings.filter((f) => f.checkId === 'dependency_overlap');
    expect(hits).toHaveLength(1);
    expect(hits[0]!.severity).toBe('hard');
    expect(hits[0]!.taskId).toBe(succ.id);
    expect(hits[0]!.relatedTaskId).toBe(pred.id);
    expect(hits[0]!.reason).toContain('2026-12-06');
    expect(result.hardViolations).toBeGreaterThanOrEqual(1);
  });

  it('accepts a back-to-back successor and honors entered lag', () => {
    const pred = task({ startsOn: '2026-12-01', endsOn: '2026-12-03' });
    const okSucc = task({ startsOn: '2026-12-04', endsOn: '2026-12-05', predecessorTaskId: pred.id });
    expect(run({ tasks: [pred, okSucc] }).findings.filter((f) => f.checkId === 'dependency_overlap')).toHaveLength(0);

    const lagSucc = task({ startsOn: '2026-12-05', endsOn: '2026-12-06' });
    const lagged = run({
      tasks: [pred, lagSucc],
      deps: [{ predecessorTaskId: pred.id, successorTaskId: lagSucc.id, lagDays: 2 }],
    });
    expect(lagged.findings.filter((f) => f.checkId === 'dependency_overlap')).toHaveLength(1);
  });

  it('reports a dependency cycle instead of a critical path', () => {
    const a = task({ title: 'A' });
    const b = task({ title: 'B', predecessorTaskId: a.id });
    const result = run({
      tasks: [a, b],
      deps: [{ predecessorTaskId: b.id, successorTaskId: a.id, lagDays: 0 }],
    });
    expect(result.findings.filter((f) => f.checkId === 'schedule_cycle').length).toBeGreaterThan(0);
    expect(result.criticalPathNote).toContain('cycle');
  });
});

describe('split-visit phases', () => {
  const rough = (over: Partial<QualityTaskInput> = {}) =>
    task({
      title: 'HVAC rough-in',
      trade: 'hvac',
      visitType: 'Rough-in',
      visitSequence: 1,
      startsOn: '2026-12-01',
      endsOn: '2026-12-03',
      ...over,
    });
  const startup = (over: Partial<QualityTaskInput> = {}) =>
    task({
      title: 'HVAC start-up',
      trade: 'hvac',
      visitType: 'Start-up',
      visitSequence: 2,
      startsOn: '2026-12-04',
      endsOn: '2026-12-05',
      ...over,
    });

  it('flags a later phase started while the earlier phase is incomplete (hard)', () => {
    const r = rough();
    const s = startup({ status: 'in_progress', progressPercent: 20, predecessorTaskId: r.id });
    const hits = run({ tasks: [r, s] }).findings.filter(
      (f) => f.checkId === 'phase_started_out_of_sequence',
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]!.relatedTaskId).toBe(r.id);
  });

  it('flags planned date order without double-reporting started work (soft)', () => {
    const r = rough();
    const s = startup({ startsOn: '2026-12-03', predecessorTaskId: r.id });
    const result = run({ tasks: [r, s] });
    expect(result.findings.filter((f) => f.checkId === 'phase_date_order')).toHaveLength(1);
    expect(
      result.findings.filter((f) => f.checkId === 'phase_started_out_of_sequence'),
    ).toHaveLength(0);
  });

  it('flags a sequenced phase with no predecessor link (soft)', () => {
    const r = rough();
    const s = startup();
    const hits = run({ tasks: [r, s] }).findings.filter((f) => f.checkId === 'missing_sequence_link');
    expect(hits).toHaveLength(1);
    const linked = startup({ predecessorTaskId: r.id });
    expect(
      run({ tasks: [r, linked] }).findings.filter((f) => f.checkId === 'missing_sequence_link'),
    ).toHaveLength(0);
  });

  it('stays quiet when the earlier phase is complete', () => {
    const r = rough({ status: 'complete', progressPercent: 100 });
    const s = startup({ status: 'in_progress', progressPercent: 10, predecessorTaskId: r.id });
    const result = run({ tasks: [r, s] });
    expect(
      result.findings.filter((f) => f.checkId === 'phase_started_out_of_sequence'),
    ).toHaveLength(0);
  });
});

describe('label-order checks', () => {
  it('flags finish work dated before rough work ends, same trade only', () => {
    const roughTask = task({
      title: 'Electrical rough',
      trade: 'electrical',
      startsOn: '2026-12-01',
      endsOn: '2026-12-06',
    });
    const finishTask = task({
      title: 'Electrical finish trim',
      trade: 'electrical',
      startsOn: '2026-12-05',
      endsOn: '2026-12-07',
    });
    const otherTrade = task({
      title: 'Plumbing finish',
      trade: 'plumbing',
      startsOn: '2026-12-02',
      endsOn: '2026-12-03',
    });
    const hits = run({ tasks: [roughTask, finishTask, otherTrade] }).findings.filter(
      (f) => f.checkId === 'rough_before_finish',
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]!.taskId).toBe(finishTask.id);
  });

  it('flags a pour dated before the inspection ends', () => {
    const inspection = task({
      title: 'Rebar inspection',
      startsOn: '2026-12-01',
      endsOn: '2026-12-02',
    });
    const pour = task({ title: 'Slab pour', startsOn: '2026-12-02', endsOn: '2026-12-02' });
    const hits = run({ tasks: [inspection, pour] }).findings.filter(
      (f) => f.checkId === 'pour_before_inspection',
    );
    expect(hits).toHaveLength(1);
    // No inspection task on the job: nothing is invented.
    expect(
      run({ tasks: [pour] }).findings.filter((f) => f.checkId === 'pour_before_inspection'),
    ).toHaveLength(0);
  });
});

describe('overdue and not ready', () => {
  it('flags past-end incomplete tasks and not-ready visits with the entered reason', () => {
    const late = task({ title: 'Late work', startsOn: '2026-11-20', endsOn: '2026-11-25' });
    const notReady = task({
      title: 'Start-up visit',
      visitType: 'Start-up',
      readinessStatus: 'not_ready',
      notReadyReason: 'Drywall not hung yet',
    });
    const result = run({ tasks: [late, notReady] });
    expect(result.findings.filter((f) => f.checkId === 'overdue_incomplete')).toHaveLength(1);
    const nr = result.findings.filter((f) => f.checkId === 'not_ready');
    expect(nr).toHaveLength(1);
    expect(nr[0]!.reason).toContain('Drywall not hung yet');
  });
});

describe('SOP rules', () => {
  it('matches entered labels only and refuses empty sides', () => {
    const t = task({ trade: 'HVAC', visitType: 'Rough-in', title: 'HVAC rough-in north' });
    expect(matchesSopSide(t, { trade: 'hvac', visitType: null, titleContains: null })).toBe(true);
    expect(matchesSopSide(t, { trade: 'plumbing', visitType: null, titleContains: null })).toBe(false);
    expect(matchesSopSide(t, { trade: null, visitType: 'rough-in', titleContains: 'north' })).toBe(true);
    expect(sopSideHasMatcher({ trade: null, visitType: null, titleContains: null })).toBe(false);
  });

  it('flags violations with the entered gap and reports match counts', () => {
    const before = task({
      title: 'Rough-in',
      visitType: 'Rough-in',
      startsOn: '2026-12-01',
      endsOn: '2026-12-03',
    });
    const after = task({
      title: 'Finish',
      visitType: 'Finish',
      startsOn: '2026-12-05',
      endsOn: '2026-12-06',
    });
    const ok = run({ tasks: [before, after], sopRules: [rule()] });
    expect(ok.findings.filter((f) => f.checkId === 'sop_rule_violation')).toHaveLength(0);
    expect(ok.sopOutcomes[0]).toMatchObject({ beforeMatches: 1, afterMatches: 1, violations: 0 });

    const gapped = run({ tasks: [before, after], sopRules: [rule({ minGapDays: 3 })] });
    const hits = gapped.findings.filter((f) => f.checkId === 'sop_rule_violation');
    expect(hits).toHaveLength(1);
    expect(hits[0]!.severity).toBe('hard');
    expect(hits[0]!.reason).toContain('2026-12-07');
    expect(gapped.sopOutcomes[0]!.violations).toBe(1);
  });

  it('lists inactive rules without applying them and names empty sides', () => {
    const before = task({ visitType: 'Rough-in', startsOn: '2026-12-01', endsOn: '2026-12-03' });
    const after = task({ visitType: 'Finish', startsOn: '2026-12-02', endsOn: '2026-12-03' });
    const inactive = run({ tasks: [before, after], sopRules: [rule({ active: false })] });
    expect(inactive.findings.filter((f) => f.checkId === 'sop_rule_violation')).toHaveLength(0);
    expect(inactive.sopOutcomes[0]!.note).toContain('inactive');

    const empty = run({
      tasks: [before],
      sopRules: [
        rule({
          before: { trade: 'roofing', visitType: null, titleContains: null },
          after: { trade: 'roofing', visitType: null, titleContains: null },
        }),
      ],
    });
    expect(empty.sopOutcomes[0]!.note).toContain('No tasks');
  });
});

describe('RFI at risk (annotation only)', () => {
  it('matches an open RFI to a critical-path task with high confidence', () => {
    const slab = task({
      title: 'Concrete slab placement',
      startsOn: '2026-12-01',
      endsOn: '2026-12-02',
    });
    const follow = task({
      title: 'Framing walls',
      startsOn: '2026-12-03',
      endsOn: '2026-12-05',
      predecessorTaskId: slab.id,
    });
    const result = run({
      tasks: [slab, follow],
      rfis: [
        rfi({
          subject: 'Concrete slab mix design',
          question: 'Confirm the concrete mix for the slab placement.',
        }),
      ],
    });
    expect(result.rfiMatches).toHaveLength(1);
    expect(result.rfiMatches[0]!.taskId).toBe(slab.id);
    expect(result.rfiMatches[0]!.confidence).toBe('high');
    expect(result.rfiMatches[0]!.onCriticalPath).toBe(true);
    expect(result.rfiMatches[0]!.matchedWords).toContain('concrete');
    expect(result.unmatchedRfis).toHaveLength(0);
  });

  it('leaves weak matches unmatched and ignores answered RFIs', () => {
    // A longer parallel task gives the paint task float, so it is
    // neither critical nor in the look-ahead window: one shared word
    // is a weak match and stays unmatched.
    const long = task({ title: 'Site grading', startsOn: '2027-03-01', endsOn: '2027-03-20' });
    const t = task({ title: 'Paint walls', startsOn: '2027-03-01', endsOn: '2027-03-02' });
    const result = run({
      tasks: [long, t],
      rfis: [
        rfi({ subject: 'Paint color selection', question: 'Which paint color?' }),
        rfi({ subject: 'Paint walls spec', question: 'Paint walls?', status: 'answered' }),
      ],
    });
    expect(result.rfiMatches).toHaveLength(0);
    expect(result.unmatchedRfis).toHaveLength(1);
    expect(result.unmatchedRfis[0]!.rfiSubject).toBe('Paint color selection');
  });

  it('never mutates its inputs', () => {
    const t = task({ title: 'Concrete slab', startsOn: '2026-11-01', endsOn: '2026-11-02' });
    const snapshot = JSON.stringify(t);
    run({ tasks: [t], rfis: [rfi({ subject: 'Concrete slab', question: 'Concrete slab?' })] });
    expect(JSON.stringify(t)).toBe(snapshot);
  });
});

describe('summary', () => {
  it('verdict comes from counts only; empty schedule is named', () => {
    expect(run({}).verdict).toContain('no schedule tasks');
    const clean = run({ tasks: [task()] });
    expect(clean.hardViolations).toBe(0);
    expect(clean.verdict).toContain('No violations or flags');
  });

  it('sorts hard violations before soft flags', () => {
    const late = task({ title: 'Late', startsOn: '2026-11-01', endsOn: '2026-11-02' });
    const pred = task({ title: 'Pred', startsOn: '2026-12-01', endsOn: '2026-12-05' });
    const succ = task({
      title: 'Succ',
      startsOn: '2026-12-02',
      endsOn: '2026-12-03',
      predecessorTaskId: pred.id,
    });
    const result = run({ tasks: [late, pred, succ] });
    expect(result.findings[0]!.severity).toBe('hard');
  });
});
