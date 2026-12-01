// Schedule Quality Report pure logic (constructability check): reads
// stored schedule tasks, dependency links, split-visit phases,
// contractor-entered SOP rules and RFIs, and returns findings. No I/O
// — the routes feed it rows and the unit tests pin the behavior.
//
// Honesty rules: every check applied is in CONSTRUCTABILITY_CHECKS
// (packages/contracts) or in the company's entered SOP rules — there
// are no hidden rules. Every finding cites the stored tasks and
// entered dates it came from. The check annotates only: it never
// changes dates, logic, task status, or RFI state. The summary is
// counts from the findings; no score is computed or shown.
import {
  CONSTRUCTABILITY_CHECKS,
  FINISH_KEYWORDS,
  INSPECTION_KEYWORDS,
  POUR_KEYWORDS,
  RFI_LOOKAHEAD_DAYS,
  ROUGH_KEYWORDS,
  isLatePhase,
  isVisitTask,
  normalizeTrade,
  type ConstructabilityCheckId,
  type ConstructabilityFinding,
  type ConstructabilitySeverity,
  type RfiAtRiskMatch,
  type SopRuleOutcome,
  type SopRuleSide,
  type UnmatchedRfi,
} from '@fieldline/contracts';
import { computeCriticalPath, type CpmDependencyInput } from './criticalPath';
import { dayDiff } from './workflow';

export interface QualityTaskInput {
  id: string;
  jobId: string;
  title: string;
  startsOn: string; // YYYY-MM-DD
  endsOn: string; // YYYY-MM-DD, inclusive
  status: string;
  progressPercent: number;
  predecessorTaskId: string | null;
  trade: string | null;
  visitType: string | null;
  visitSequence: number | null;
  readinessStatus: string;
  notReadyReason: string | null;
}

export interface QualityRfiInput {
  id: string;
  number: number;
  subject: string;
  question: string;
  status: string;
  dueOn: string | null;
}

export interface SopRuleInput {
  id: string;
  name: string;
  before: SopRuleSide;
  after: SopRuleSide;
  minGapDays: number;
  active: boolean;
}

export interface ConstructabilityResult {
  findings: ConstructabilityFinding[];
  sopOutcomes: SopRuleOutcome[];
  rfiMatches: RfiAtRiskMatch[];
  unmatchedRfis: UnmatchedRfi[];
  criticalPathNote: string;
  hardViolations: number;
  softFlags: number;
  verdict: string;
}

const DAY_MS = 86_400_000;

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

const CHECK_BY_ID = new Map(CONSTRUCTABILITY_CHECKS.map((c) => [c.id, c]));

function finding(
  checkId: ConstructabilityCheckId,
  task: QualityTaskInput,
  reason: string,
  related?: QualityTaskInput | null,
  sopRule?: { id: string; name: string } | null,
): ConstructabilityFinding {
  const info = CHECK_BY_ID.get(checkId)!;
  return {
    checkId,
    checkName: info.name,
    severity: info.severity as ConstructabilitySeverity,
    taskId: task.id,
    taskTitle: task.title,
    relatedTaskId: related?.id ?? null,
    relatedTaskTitle: related?.title ?? null,
    sopRuleId: sopRule?.id ?? null,
    sopRuleName: sopRule?.name ?? null,
    reason,
    taskStartsOn: task.startsOn,
    taskEndsOn: task.endsOn,
    relatedStartsOn: related?.startsOn ?? null,
    relatedEndsOn: related?.endsOn ?? null,
  };
}

interface Link {
  pred: string;
  succ: string;
  lag: number;
}

/** Same link collection as the CPM engine: legacy predecessor = lag 0, max lag wins. */
function collectLinks(
  tasks: readonly QualityTaskInput[],
  deps: readonly CpmDependencyInput[],
): Link[] {
  const ids = new Set(tasks.map((t) => t.id));
  const byKey = new Map<string, Link>();
  const add = (pred: string, succ: string, lag: number) => {
    if (!ids.has(pred) || !ids.has(succ) || pred === succ) return;
    const key = `${pred}->${succ}`;
    const existing = byKey.get(key);
    if (!existing || lag > existing.lag) byKey.set(key, { pred, succ, lag });
  };
  for (const t of tasks) {
    if (t.predecessorTaskId) add(t.predecessorTaskId, t.id, 0);
  }
  for (const d of deps) add(d.predecessorTaskId, d.successorTaskId, Math.max(0, d.lagDays));
  return [...byKey.values()];
}

function hasStarted(task: QualityTaskInput): boolean {
  return task.status === 'in_progress' || task.status === 'complete' || task.progressPercent > 0;
}

function labelText(task: QualityTaskInput): string {
  return `${task.visitType ?? ''} ${task.title}`.toLowerCase();
}

function containsAny(text: string, words: readonly string[]): boolean {
  return words.some((w) => text.includes(w));
}

/** A task matches an SOP side when every entered matcher matches its entered labels. */
export function matchesSopSide(task: QualityTaskInput, side: SopRuleSide): boolean {
  if (side.trade !== null && normalizeTrade(task.trade) !== normalizeTrade(side.trade)) {
    return false;
  }
  if (
    side.visitType !== null &&
    (task.visitType ?? '').trim().toLowerCase() !== side.visitType.trim().toLowerCase()
  ) {
    return false;
  }
  if (
    side.titleContains !== null &&
    !task.title.toLowerCase().includes(side.titleContains.trim().toLowerCase())
  ) {
    return false;
  }
  return true;
}

/** True when at least one matcher was entered (an all-null side matches everything — refused). */
export function sopSideHasMatcher(side: SopRuleSide): boolean {
  return side.trade !== null || side.visitType !== null || side.titleContains !== null;
}

// ------------------------------------------------------------- RFI matching

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'please', 'confirm', 'question',
  'about', 'what', 'when', 'where', 'which', 'will', 'would', 'should', 'could', 'into',
  'over', 'under', 'after', 'before', 'during', 'work', 'need', 'needs', 'required',
]);

function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const word of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (word.length >= 4 && !STOPWORDS.has(word)) out.add(word);
  }
  return out;
}

function isOpenRfi(rfi: QualityRfiInput): boolean {
  return rfi.status === 'draft' || rfi.status === 'open';
}

function inLookahead(task: QualityTaskInput, today: string): boolean {
  if (task.status === 'complete') return false;
  if (task.status === 'in_progress') return true;
  const horizon = addDays(today, RFI_LOOKAHEAD_DAYS);
  return task.startsOn >= today && task.startsOn <= horizon;
}

// ------------------------------------------------------------- main check

export function runConstructabilityCheck(input: {
  tasks: readonly QualityTaskInput[];
  deps: readonly CpmDependencyInput[];
  rfis: readonly QualityRfiInput[];
  sopRules: readonly SopRuleInput[];
  today: string; // YYYY-MM-DD
}): ConstructabilityResult {
  const { tasks, deps, rfis, sopRules, today } = input;
  const findings: ConstructabilityFinding[] = [];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const links = collectLinks(tasks, deps);

  // Critical path (also detects cycles). Computed dates are estimates
  // from entered dates; only the critical set is used, for RFI risk.
  const cpm = computeCriticalPath(
    tasks.map((t) => ({
      id: t.id,
      title: t.title,
      startsOn: t.startsOn,
      endsOn: t.endsOn,
      predecessorTaskId: t.predecessorTaskId,
    })),
    deps,
  );
  const criticalIds = new Set<string>(cpm.ok ? cpm.criticalPath : []);
  let criticalPathNote: string;
  if (tasks.length === 0) {
    criticalPathNote = 'This job has no schedule tasks, so there is no critical path to check against.';
  } else if (!cpm.ok && cpm.reason === 'cycle') {
    criticalPathNote =
      'The schedule contains a dependency cycle, so no critical path could be computed. RFI matching used the look-ahead window only.';
    for (const id of cpm.cycleTaskIds) {
      const task = byId.get(id);
      if (!task) continue;
      findings.push(
        finding(
          'schedule_cycle',
          task,
          `"${task.title}" is part of a dependency cycle (${cpm.cycleTaskIds.length} tasks loop back on each other). Remove one link in the loop so the schedule can be ordered.`,
        ),
      );
    }
  } else if (cpm.ok) {
    criticalPathNote = `Critical path computed from entered dates: ${cpm.criticalPath.length} of ${tasks.length} tasks have zero float. Computed dates are planning estimates, not promises.`;
  } else {
    criticalPathNote = 'No critical path could be computed for this schedule.';
  }

  // 1. Dependency overlap (hard).
  for (const link of links) {
    const pred = byId.get(link.pred)!;
    const succ = byId.get(link.succ)!;
    const requiredStart = addDays(pred.endsOn, 1 + link.lag);
    if (succ.startsOn < requiredStart) {
      const earlyBy = dayDiff(succ.startsOn, requiredStart);
      findings.push(
        finding(
          'dependency_overlap',
          succ,
          `"${succ.title}" starts ${succ.startsOn}, but "${pred.title}" ends ${pred.endsOn}${link.lag > 0 ? ` with a ${link.lag}-day lag` : ''}, so the earliest finish-to-start date is ${requiredStart}. It is scheduled ${earlyBy} day${earlyBy === 1 ? '' : 's'} too early.`,
          pred,
        ),
      );
    }
  }

  // Split-visit phase checks.
  const visits = tasks.filter((t) => isVisitTask(t));
  const earlierPhases = (task: QualityTaskInput): QualityTaskInput[] => {
    const trade = normalizeTrade(task.trade);
    if (trade === null || task.visitSequence === null) return [];
    return visits.filter(
      (v) =>
        v.id !== task.id &&
        normalizeTrade(v.trade) === trade &&
        v.visitSequence !== null &&
        v.visitSequence < task.visitSequence!,
    );
  };
  const linkedPredecessors = (task: QualityTaskInput): QualityTaskInput[] =>
    links
      .filter((l) => l.succ === task.id)
      .map((l) => byId.get(l.pred))
      .filter((t): t is QualityTaskInput => Boolean(t));

  for (const task of visits) {
    const earlier = earlierPhases(task);
    const incompleteEarlier = earlier.filter((v) => v.status !== 'complete');
    const incompletePreds = linkedPredecessors(task).filter((v) => v.status !== 'complete');

    // 2. Started out of sequence (hard).
    if (hasStarted(task)) {
      const blocker =
        incompleteEarlier.sort((a, b) => (b.visitSequence ?? 0) - (a.visitSequence ?? 0))[0] ??
        incompletePreds[0];
      if (blocker) {
        findings.push(
          finding(
            'phase_started_out_of_sequence',
            task,
            `"${task.title}" is ${task.status === 'complete' ? 'complete' : 'already started'} (${task.progressPercent}% entered), but "${blocker.title}" is still ${blocker.status.replace('_', ' ')} (${blocker.progressPercent}% entered, ${blocker.startsOn} to ${blocker.endsOn}). The earlier work must be marked complete first.`,
            blocker,
          ),
        );
      }
    } else if (earlier.length > 0) {
      // 3. Planned date order (soft) — only when not already started.
      const latestEarlier = [...earlier].sort((a, b) => b.endsOn.localeCompare(a.endsOn))[0]!;
      if (task.startsOn <= latestEarlier.endsOn) {
        findings.push(
          finding(
            'phase_date_order',
            task,
            `"${task.title}" is planned to start ${task.startsOn}, on or before "${latestEarlier.title}" ends (${latestEarlier.endsOn}). Later phases should start after earlier phases end.`,
            latestEarlier,
          ),
        );
      }
    }

    // 4. Missing sequence link (soft).
    if (task.visitSequence !== null && task.visitSequence >= 2) {
      const linkedIds = new Set(linkedPredecessors(task).map((t) => t.id));
      const linkedToEarlier = earlier.some((v) => linkedIds.has(v.id));
      if (!linkedToEarlier) {
        findings.push(
          finding(
            'missing_sequence_link',
            task,
            earlier.length === 0
              ? `"${task.title}" is phase ${task.visitSequence} for trade "${task.trade ?? ''}", but no earlier phase exists on this job to link to. Add the earlier phase or renumber.`
              : `"${task.title}" is phase ${task.visitSequence} for trade "${task.trade ?? ''}" with no predecessor link to an earlier phase. Link it so date moves carry the sequence.`,
            earlier[0] ?? null,
          ),
        );
      }
    }
  }

  // 5. Rough before finish (soft, entered labels only, same trade).
  const roughTasks = tasks.filter((t) => containsAny(labelText(t), ROUGH_KEYWORDS));
  const finishTasks = tasks.filter(
    (t) => containsAny(labelText(t), FINISH_KEYWORDS) && !containsAny(labelText(t), ROUGH_KEYWORDS),
  );
  for (const finish of finishTasks) {
    const sameTradeRough = roughTasks.filter(
      (r) => r.id !== finish.id && normalizeTrade(r.trade) === normalizeTrade(finish.trade),
    );
    if (sameTradeRough.length === 0) continue;
    const latestRough = [...sameTradeRough].sort((a, b) => b.endsOn.localeCompare(a.endsOn))[0]!;
    if (finish.startsOn <= latestRough.endsOn) {
      findings.push(
        finding(
          'rough_before_finish',
          finish,
          `"${finish.title}" (finish work by its entered label) starts ${finish.startsOn}, on or before "${latestRough.title}" (rough work by its entered label) ends (${latestRough.endsOn}). Finish work should follow rough work.`,
          latestRough,
        ),
      );
    }
  }

  // 6. Pour before inspection (soft, entered labels only).
  const pourTasks = tasks.filter((t) => containsAny(labelText(t), POUR_KEYWORDS));
  const inspectionTasks = tasks.filter((t) => containsAny(labelText(t), INSPECTION_KEYWORDS));
  if (inspectionTasks.length > 0) {
    const latestInspection = [...inspectionTasks].sort((a, b) =>
      b.endsOn.localeCompare(a.endsOn),
    )[0]!;
    for (const pour of pourTasks) {
      if (pour.id === latestInspection.id) continue;
      if (pour.startsOn <= latestInspection.endsOn) {
        findings.push(
          finding(
            'pour_before_inspection',
            pour,
            `"${pour.title}" (pour by its entered label) starts ${pour.startsOn}, on or before "${latestInspection.title}" (inspection by its entered label) ends (${latestInspection.endsOn}). The pour should follow the inspection.`,
            latestInspection,
          ),
        );
      }
    }
  }

  // 7. Overdue incomplete (soft) + 8. Not ready (soft).
  for (const task of tasks) {
    if (task.status !== 'complete' && task.endsOn < today) {
      const late = isLatePhase(task, today);
      findings.push(
        finding(
          'overdue_incomplete',
          task,
          `"${task.title}" was due to end ${task.endsOn} and is still ${task.status.replace('_', ' ')} (${task.progressPercent}% entered) as of ${today}.${late ? ' This is a late split-visit phase.' : ''}`,
        ),
      );
    }
    if (task.readinessStatus === 'not_ready') {
      findings.push(
        finding(
          'not_ready',
          task,
          `"${task.title}" is marked not ready${task.notReadyReason ? `: ${task.notReadyReason}` : ' (no reason recorded)'}. It is scheduled ${task.startsOn} to ${task.endsOn}.`,
        ),
      );
    }
  }

  // 9. SOP rules (hard when violated). Inactive rules are listed, not applied.
  const sopOutcomes: SopRuleOutcome[] = [];
  for (const rule of sopRules) {
    const beforeMatches = tasks.filter((t) => matchesSopSide(t, rule.before));
    const afterMatches = tasks.filter((t) => matchesSopSide(t, rule.after));
    let violations = 0;
    if (rule.active) {
      for (const after of afterMatches) {
        const violating = beforeMatches.filter((before) => {
          if (before.id === after.id) return false;
          const requiredStart = addDays(before.endsOn, 1 + rule.minGapDays);
          return after.startsOn < requiredStart;
        });
        if (violating.length === 0) continue;
        violations += 1;
        const latest = [...violating].sort((a, b) => b.endsOn.localeCompare(a.endsOn))[0]!;
        const requiredStart = addDays(latest.endsOn, 1 + rule.minGapDays);
        findings.push(
          finding(
            'sop_rule_violation',
            after,
            `SOP rule "${rule.name}": "${after.title}" starts ${after.startsOn}, but "${latest.title}" ends ${latest.endsOn}${rule.minGapDays > 0 ? ` with a ${rule.minGapDays}-day entered gap` : ''}, so the earliest allowed start is ${requiredStart}.`,
            latest,
            { id: rule.id, name: rule.name },
          ),
        );
      }
    }
    let note: string | null = null;
    if (!rule.active) {
      note = 'Rule is inactive — listed for reference, not applied.';
    } else if (beforeMatches.length === 0 && afterMatches.length === 0) {
      note = 'No tasks on this job match either side of this rule.';
    } else if (beforeMatches.length === 0) {
      note = 'No tasks on this job match the "before" side, so nothing could violate this rule here.';
    } else if (afterMatches.length === 0) {
      note = 'No tasks on this job match the "after" side, so nothing could violate this rule here.';
    }
    sopOutcomes.push({
      ruleId: rule.id,
      ruleName: rule.name,
      active: rule.active,
      beforeMatches: beforeMatches.length,
      afterMatches: afterMatches.length,
      violations,
      note,
    });
  }

  // Sort: hard first, then earliest task start, then check id.
  findings.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'hard' ? -1 : 1;
    return (
      a.taskStartsOn.localeCompare(b.taskStartsOn) ||
      a.checkId.localeCompare(b.checkId) ||
      a.taskTitle.localeCompare(b.taskTitle)
    );
  });

  // RFI-at-risk annotation (never changes anything).
  const rfiMatches: RfiAtRiskMatch[] = [];
  const unmatchedRfis: UnmatchedRfi[] = [];
  const taskTokens = tasks.map((t) => ({
    task: t,
    words: tokens(`${t.title} ${t.trade ?? ''} ${t.visitType ?? ''}`),
  }));
  for (const rfi of rfis.filter(isOpenRfi)) {
    const rfiWords = tokens(`${rfi.subject} ${rfi.question}`);
    let best: {
      task: QualityTaskInput;
      shared: string[];
      critical: boolean;
      lookahead: boolean;
    } | null = null;
    for (const { task, words } of taskTokens) {
      const shared = [...rfiWords].filter((w) => words.has(w)).sort();
      if (shared.length === 0) continue;
      const critical = criticalIds.has(task.id);
      const lookahead = inLookahead(task, today);
      const candidate = { task, shared, critical, lookahead };
      if (
        best === null ||
        Number(candidate.critical) > Number(best.critical) ||
        (candidate.critical === best.critical &&
          Number(candidate.lookahead) > Number(best.lookahead)) ||
        (candidate.critical === best.critical &&
          candidate.lookahead === best.lookahead &&
          candidate.shared.length > best.shared.length) ||
        (candidate.critical === best.critical &&
          candidate.lookahead === best.lookahead &&
          candidate.shared.length === best.shared.length &&
          candidate.task.startsOn < best.task.startsOn)
      ) {
        best = candidate;
      }
    }
    if (best === null || (best.shared.length === 1 && !best.critical && !best.lookahead)) {
      unmatchedRfis.push({
        rfiId: rfi.id,
        rfiNumber: rfi.number,
        rfiSubject: rfi.subject,
        rfiStatus: rfi.status,
        rfiDueOn: rfi.dueOn,
      });
      continue;
    }
    rfiMatches.push({
      rfiId: rfi.id,
      rfiNumber: rfi.number,
      rfiSubject: rfi.subject,
      rfiStatus: rfi.status,
      rfiDueOn: rfi.dueOn,
      taskId: best.task.id,
      taskTitle: best.task.title,
      taskStartsOn: best.task.startsOn,
      taskEndsOn: best.task.endsOn,
      taskStatus: best.task.status,
      onCriticalPath: best.critical,
      inLookahead: best.lookahead,
      confidence: best.critical || best.lookahead ? 'high' : 'medium',
      matchedWords: best.shared,
    });
  }
  rfiMatches.sort(
    (a, b) =>
      Number(b.onCriticalPath) - Number(a.onCriticalPath) ||
      Number(b.inLookahead) - Number(a.inLookahead) ||
      a.rfiNumber - b.rfiNumber,
  );
  unmatchedRfis.sort((a, b) => a.rfiNumber - b.rfiNumber);

  const hardViolations = findings.filter((f) => f.severity === 'hard').length;
  const softFlags = findings.length - hardViolations;
  const verdict =
    tasks.length === 0
      ? 'This job has no schedule tasks to check.'
      : hardViolations > 0
        ? `${hardViolations} hard violation${hardViolations === 1 ? '' : 's'} — this schedule cannot be built as entered until ${hardViolations === 1 ? 'it is' : 'they are'} fixed.`
        : softFlags > 0
          ? `No hard violations. ${softFlags} soft flag${softFlags === 1 ? '' : 's'} to review before work proceeds.`
          : 'No violations or flags found in the stored schedule.';

  return {
    findings,
    sopOutcomes,
    rfiMatches,
    unmatchedRfis,
    criticalPathNote,
    hardViolations,
    softFlags,
    verdict,
  };
}
