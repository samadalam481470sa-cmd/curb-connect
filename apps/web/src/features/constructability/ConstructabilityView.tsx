'use client';

// Schedule Quality Report (constructability check): a read-only check
// over one job's stored schedule tasks, dependency links, split-visit
// phases and RFIs. Every check applied is listed with what it tests —
// the built-in catalog plus the SOP rules your company entered. There
// are no hidden rules and no score: the summary is counts from the
// findings. Running the report changes no dates, no logic, no task
// status, and no RFI state.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CONSTRUCTABILITY_SEVERITY_LABELS,
  RFI_LOOKAHEAD_DAYS,
  type ScheduleSopRule,
  type SopRuleSide,
} from '@fieldline/contracts';
import { ErrorNotice, PageHeader } from '../../components/common';
import { RouteGate } from '../../components/RouteGate';
import { errorHint } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';
import { prettyStatus } from '../builderOps/shared';
import {
  findingsLabel,
  matcherOrNull,
  parseGapDays,
  severityLabel,
  sideHasMatcher,
  sideLabel,
} from './constructability';

export function ConstructabilityView() {
  return (
    <RouteGate routeId="constructability">
      <Content />
    </RouteGate>
  );
}

const EMPTY_SIDE: SopRuleSide = { trade: null, visitType: null, titleContains: null };

function Content() {
  const session = useSession();
  const { endpoints } = useApi();
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const canWrite = session.check('constructability:write').allowed;

  const [jobId, setJobId] = useState('');

  // SOP rule form (entered matchers only; blanks stay not entered).
  const [ruleName, setRuleName] = useState('');
  const [beforeTrade, setBeforeTrade] = useState('');
  const [beforeVisit, setBeforeVisit] = useState('');
  const [beforeTitle, setBeforeTitle] = useState('');
  const [afterTrade, setAfterTrade] = useState('');
  const [afterVisit, setAfterVisit] = useState('');
  const [afterTitle, setAfterTitle] = useState('');
  const [gapDays, setGapDays] = useState('0');
  const [ruleNote, setRuleNote] = useState('');

  const jobs = useQuery({
    queryKey: orgKey(session.orgId, 'constructability', 'jobs'),
    queryFn: () => endpoints.scheduleQualityJobs(),
  });
  const report = useQuery({
    queryKey: orgKey(session.orgId, 'constructability', 'report', jobId),
    queryFn: () => endpoints.scheduleQualityReport(jobId),
    enabled: Boolean(jobId),
  });
  const rules = useQuery({
    queryKey: orgKey(session.orgId, 'constructability', 'sop-rules'),
    queryFn: () => endpoints.sopRules(),
  });

  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: orgKey(session.orgId, 'constructability') });
  const onError = (cause: unknown) => setError(errorHint(cause));
  const onDone = (message: string) => {
    setError('');
    setNote(message);
    refresh();
  };

  const createRule = useMutation({
    mutationFn: (input: unknown) => endpoints.sopRuleCreate(input),
    onSuccess: () => onDone('SOP rule saved. Active rules apply to every Schedule Quality Report.'),
    onError,
  });
  const updateRule = useMutation({
    mutationFn: ({ rule, input }: { rule: ScheduleSopRule; input: unknown }) =>
      endpoints.sopRuleUpdate(rule.id, rule.revision, input),
    onSuccess: () => onDone('SOP rule updated.'),
    onError,
  });
  const deleteRule = useMutation({
    mutationFn: (id: string) => endpoints.sopRuleDelete(id),
    onSuccess: () => onDone('SOP rule deleted.'),
    onError,
  });

  const submitRule = () => {
    const before: SopRuleSide = {
      trade: matcherOrNull(beforeTrade),
      visitType: matcherOrNull(beforeVisit),
      titleContains: matcherOrNull(beforeTitle),
    };
    const after: SopRuleSide = {
      trade: matcherOrNull(afterTrade),
      visitType: matcherOrNull(afterVisit),
      titleContains: matcherOrNull(afterTitle),
    };
    if (!ruleName.trim()) {
      setError('Give the rule a name, for example "Rough-in before finish".');
      return;
    }
    if (!sideHasMatcher(before) || !sideHasMatcher(after)) {
      setError('Each side needs at least one matcher (trade, visit type, or title text).');
      return;
    }
    const gap = parseGapDays(gapDays);
    if (gap === null) {
      setError('Gap days must be a whole number of days (0 means the next day).');
      return;
    }
    createRule.mutate({
      name: ruleName.trim(),
      before,
      after,
      minGapDays: gap,
      active: true,
      note: ruleNote.trim() || null,
    });
  };

  const data = report.data;
  const loading = jobs.isPending;
  const loadError = jobs.error;

  return (
    <main>
      <PageHeader
        title="Schedule Quality"
        description="A read-only constructability check over a job's stored schedule: hard violations and soft flags from visible checks plus your entered SOP rules, with RFIs matched to the work they could hold up. Running it changes nothing."
      />
      {error && <ErrorNotice error={new Error(error)} title="Schedule Quality" />}
      {note && (
        <p role="status" className="web-small">
          {note}
        </p>
      )}
      {loadError ? (
        <ErrorNotice error={loadError} title="Schedule Quality" onRetry={refresh} />
      ) : loading ? (
        <p className="web-muted">Loading Schedule Quality…</p>
      ) : (
        <>
          <section aria-label="Job picker">
            <label>
              Job{' '}
              <select value={jobId} onChange={(e) => setJobId(e.target.value)}>
                <option value="">Pick a job</option>
                {(jobs.data?.items ?? []).map((job) => (
                  <option key={job.id} value={job.id}>
                    {job.number} — {job.title} ({job.taskCount} tasks, {job.openRfiCount} open RFIs)
                  </option>
                ))}
              </select>
            </label>
            {!jobId && (
              <p className="web-muted">
                Pick a job to run its Schedule Quality Report. The report reads stored tasks,
                dependency links, phases and RFIs — it never changes them.
              </p>
            )}
          </section>

          {jobId && report.isPending && <p className="web-muted">Running the check…</p>}
          {jobId && report.error && (
            <ErrorNotice error={report.error} title="Schedule Quality Report" onRetry={refresh} />
          )}

          {data && (
            <>
              <section aria-label="Executive summary">
                <h2>
                  {data.jobNumber} — {data.jobTitle}
                </h2>
                <p role="status">
                  <strong>{data.summary.verdict}</strong>
                </p>
                <p>
                  Checked {data.summary.tasksChecked} tasks as of {data.today}:{' '}
                  {data.summary.hardViolations} hard violations, {data.summary.softFlags} soft
                  flags. Applied {data.summary.builtInChecksApplied} built-in checks and{' '}
                  {data.summary.sopRulesApplied} active SOP rules. {data.summary.openRfis} open
                  RFIs, {data.summary.rfiMatches} matched to activities. No score is shown — these
                  counts come straight from the findings below.
                </p>
                <p className="web-muted">{data.criticalPathNote}</p>
                <p className="web-muted">{data.annotationOnlyNote}</p>
              </section>

              <section aria-label="Findings">
                <h2>Findings</h2>
                {data.findings.length === 0 ? (
                  <p className="web-muted">
                    No findings. Every applied check passed on the stored schedule.
                  </p>
                ) : (
                  <ul>
                    {data.findings.map((f, i) => (
                      <li key={`${f.checkId}-${f.taskId}-${f.relatedTaskId ?? ''}-${i}`}>
                        <strong>{severityLabel(f.severity)}</strong> — {f.checkName}: {f.reason}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section aria-label="Checks applied">
                <h2>Checks applied (no hidden rules)</h2>
                <ul>
                  {data.checks.map((c) => (
                    <li key={c.id}>
                      <strong>{c.name}</strong> ({CONSTRUCTABILITY_SEVERITY_LABELS[c.severity]}) —{' '}
                      {c.tests} <em>{findingsLabel(c.findings)}.</em>
                    </li>
                  ))}
                </ul>
              </section>

              <section aria-label="SOP rule outcomes">
                <h2>SOP rules on this job</h2>
                {data.sopOutcomes.length === 0 ? (
                  <p className="web-muted">
                    No SOP rules entered yet. Add your company&apos;s sequence rules below — only
                    rules you enter are ever applied.
                  </p>
                ) : (
                  <ul>
                    {data.sopOutcomes.map((o) => (
                      <li key={o.ruleId}>
                        <strong>{o.ruleName}</strong> ({o.active ? 'active' : 'inactive'}): matched{' '}
                        {o.beforeMatches} before / {o.afterMatches} after tasks, {o.violations}{' '}
                        violations.{o.note ? ` ${o.note}` : ''}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section aria-label="RFIs at risk">
                <h2>RFIs at risk</h2>
                <p className="web-muted">
                  Open RFIs matched to activities by shared entered words. High confidence means
                  the activity is on the critical path or starts within {RFI_LOOKAHEAD_DAYS} days
                  (or is in progress). Weak matches stay unmatched. Matching is annotation only.
                </p>
                {data.rfiMatches.length === 0 ? (
                  <p className="web-muted">No open RFIs matched an activity on this job.</p>
                ) : (
                  <ul>
                    {data.rfiMatches.map((m) => (
                      <li key={`${m.rfiId}-${m.taskId}`}>
                        <strong>
                          RFI #{m.rfiNumber} — {m.rfiSubject}
                        </strong>{' '}
                        ({prettyStatus(m.rfiStatus)}
                        {m.rfiDueOn ? `, due ${m.rfiDueOn}` : ''}) → {m.taskTitle} ({m.taskStartsOn}{' '}
                        to {m.taskEndsOn}, {prettyStatus(m.taskStatus)})
                        {m.onCriticalPath ? ' · on critical path' : ''}
                        {m.inLookahead ? ' · in look-ahead' : ''} · {m.confidence} confidence ·
                        shared words: {m.matchedWords.join(', ')}
                      </li>
                    ))}
                  </ul>
                )}
                {data.unmatchedRfis.length > 0 && (
                  <>
                    <h3>Unmatched open RFIs</h3>
                    <ul>
                      {data.unmatchedRfis.map((r) => (
                        <li key={r.rfiId}>
                          RFI #{r.rfiNumber} — {r.rfiSubject} ({prettyStatus(r.rfiStatus)}
                          {r.rfiDueOn ? `, due ${r.rfiDueOn}` : ''})
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </section>
            </>
          )}

          <section aria-label="Company SOP rules">
            <h2>Company SOP rules</h2>
            <p className="web-muted">
              Your sequence standards, entered by you. A rule reads: work matching the
              &ldquo;before&rdquo; labels must finish before work matching the
              &ldquo;after&rdquo; labels starts. Inactive rules are listed but not applied.
            </p>
            {rules.isPending ? (
              <p className="web-muted">Loading SOP rules…</p>
            ) : rules.error ? (
              <ErrorNotice error={rules.error} title="SOP rules" onRetry={refresh} />
            ) : (rules.data?.items ?? []).length === 0 ? (
              <p className="web-muted">No SOP rules yet.</p>
            ) : (
              <ul>
                {(rules.data?.items ?? []).map((r) => (
                  <li key={r.id}>
                    <strong>{r.name}</strong> ({r.active ? 'active' : 'inactive'}): before ={' '}
                    {sideLabel(r.before)}; after = {sideLabel(r.after)}; gap {r.minGapDays} days
                    {r.note ? ` — ${r.note}` : ''}
                    {canWrite && (
                      <>
                        {' '}
                        <button
                          type="button"
                          onClick={() => updateRule.mutate({ rule: r, input: { active: !r.active } })}
                          disabled={updateRule.isPending}
                        >
                          {r.active ? 'Deactivate' : 'Activate'}
                        </button>{' '}
                        <button
                          type="button"
                          onClick={() => deleteRule.mutate(r.id)}
                          disabled={deleteRule.isPending}
                        >
                          Delete
                        </button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canWrite && (
              <div>
                <h3>New SOP rule</h3>
                <label>
                  Name{' '}
                  <input
                    value={ruleName}
                    onChange={(e) => setRuleName(e.target.value)}
                    placeholder="Rough-in before finish"
                  />
                </label>
                <fieldset>
                  <legend>Before (must finish first)</legend>
                  <label>
                    Trade <input value={beforeTrade} onChange={(e) => setBeforeTrade(e.target.value)} placeholder="e.g. hvac" />
                  </label>{' '}
                  <label>
                    Visit type <input value={beforeVisit} onChange={(e) => setBeforeVisit(e.target.value)} placeholder="e.g. Rough-in" />
                  </label>{' '}
                  <label>
                    Title contains <input value={beforeTitle} onChange={(e) => setBeforeTitle(e.target.value)} />
                  </label>
                </fieldset>
                <fieldset>
                  <legend>After (must wait)</legend>
                  <label>
                    Trade <input value={afterTrade} onChange={(e) => setAfterTrade(e.target.value)} placeholder="e.g. hvac" />
                  </label>{' '}
                  <label>
                    Visit type <input value={afterVisit} onChange={(e) => setAfterVisit(e.target.value)} placeholder="e.g. Start-up" />
                  </label>{' '}
                  <label>
                    Title contains <input value={afterTitle} onChange={(e) => setAfterTitle(e.target.value)} />
                  </label>
                </fieldset>
                <label>
                  Gap days <input value={gapDays} onChange={(e) => setGapDays(e.target.value)} inputMode="numeric" />
                </label>{' '}
                <label>
                  Note <input value={ruleNote} onChange={(e) => setRuleNote(e.target.value)} />
                </label>{' '}
                <button type="button" onClick={submitRule} disabled={createRule.isPending}>
                  Save SOP rule
                </button>
                <p className="web-muted">
                  Leave a matcher blank to not use it. Each side needs at least one matcher. Gap 0
                  means the after work may start the day after the before work ends. Rules you did
                  not enter are never invented — {EMPTY_SIDE.trade === null ? 'blank stays blank' : ''}.
                </p>
              </div>
            )}
          </section>
        </>
      )}
    </main>
  );
}
