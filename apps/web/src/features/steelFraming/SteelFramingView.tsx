'use client';

// Steel Framing production: frame tracking across five stages, a
// production dashboard fed only by entered logs, capacity-aware
// rescheduling with a preview before anything moves, material forecasts
// from booked frames and takeoff assemblies, per-truck load manifests
// with typed-name signed delivery dockets, and machine monitoring that
// stays honestly not-connected until a real feed is connected. Blank
// quantities show as "Not entered" — nothing here invents steel, output,
// capacity, lead time or waste.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  STEEL_FRAME_STAGE_COLORS,
  STEEL_FRAME_STAGE_LABELS,
  STEEL_FRAME_STAGES,
  type SteelDashboard,
  type SteelFrame,
  type SteelManifest,
  type SteelReschedulePreview,
} from '@fieldline/contracts';
import { ErrorNotice, PageHeader } from '../../components/common';
import { RouteGate } from '../../components/RouteGate';
import { errorHint } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';
import { prettyStatus } from '../builderOps/shared';
import { parsePercent, parsePounds, parseWholeNumber, progressLabel, quantityLabel } from './steelFraming';

export function SteelFramingView() {
  return (
    <RouteGate routeId="steelFraming">
      <Content />
    </RouteGate>
  );
}

const KIND_OPTIONS = [
  { value: 'wall_panel', label: 'Wall panel' },
  { value: 'roof_truss', label: 'Roof truss' },
  { value: 'floor_joist', label: 'Floor joist' },
  { value: 'beam', label: 'Beam' },
  { value: 'column', label: 'Column' },
  { value: 'other', label: 'Other' },
] as const;

function Content() {
  const session = useSession();
  const { endpoints } = useApi();
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const canWrite = session.check('steel:write').allowed;
  const canManage = session.check('steel:manage').allowed;

  const [jobFilter, setJobFilter] = useState('');
  const [stageFilter, setStageFilter] = useState('');
  const [preview, setPreview] = useState<SteelReschedulePreview | null>(null);
  const [previewInput, setPreviewInput] = useState<{ jobId: string; movedFrameId: string; newPlannedOn: string } | null>(null);

  const jobs = useQuery({
    queryKey: orgKey(session.orgId, 'steel', 'jobs'),
    queryFn: () => endpoints.steelJobs(),
  });
  const dashboard = useQuery({
    queryKey: orgKey(session.orgId, 'steel', 'dashboard', jobFilter),
    queryFn: () => endpoints.steelDashboard(jobFilter || undefined),
  });
  const frames = useQuery({
    queryKey: orgKey(session.orgId, 'steel', 'frames', jobFilter, stageFilter),
    queryFn: () =>
      endpoints.steelFrames({
        ...(jobFilter ? { jobId: jobFilter } : {}),
        ...(stageFilter ? { stage: stageFilter } : {}),
      }),
  });
  const logs = useQuery({
    queryKey: orgKey(session.orgId, 'steel', 'logs', jobFilter),
    queryFn: () => endpoints.steelProductionLogs(jobFilter || undefined),
  });
  const forecasts = useQuery({
    queryKey: orgKey(session.orgId, 'steel', 'forecasts', jobFilter),
    queryFn: () => endpoints.steelForecasts(jobFilter || undefined),
  });
  const manifests = useQuery({
    queryKey: orgKey(session.orgId, 'steel', 'manifests', jobFilter),
    queryFn: () => endpoints.steelManifests(jobFilter || undefined),
  });
  const machineStatus = useQuery({
    queryKey: orgKey(session.orgId, 'steel', 'machines'),
    queryFn: () => endpoints.steelMachineStatus(),
  });

  const refresh = () => void queryClient.invalidateQueries({ queryKey: orgKey(session.orgId, 'steel') });
  const onError = (cause: unknown) => setError(errorHint(cause));
  const onDone = (message: string) => {
    setError('');
    setNote(message);
    refresh();
  };

  const createFrame = useMutation({
    mutationFn: (input: unknown) => endpoints.steelCreateFrame(input),
    onSuccess: () => onDone('Frame added. It starts as Not fabricated.'),
    onError,
  });
  const updateFrame = useMutation({
    mutationFn: ({ id, input }: { id: string; input: unknown }) => endpoints.steelUpdateFrame(id, input),
    onSuccess: () => onDone('Frame updated.'),
    onError,
  });
  const deleteFrame = useMutation({
    mutationFn: (id: string) => endpoints.steelDeleteFrame(id),
    onSuccess: () => onDone('Frame deleted.'),
    onError,
  });
  const createLog = useMutation({
    mutationFn: (input: unknown) => endpoints.steelCreateProductionLog(input),
    onSuccess: () => onDone('Production log recorded. The dashboard now includes it.'),
    onError,
  });
  const deleteLog = useMutation({
    mutationFn: (id: string) => endpoints.steelDeleteProductionLog(id),
    onSuccess: () => onDone('Production log deleted.'),
    onError,
  });
  const runPreview = useMutation({
    mutationFn: (input: { jobId: string; movedFrameId: string; newPlannedOn: string }) =>
      endpoints.steelReschedulePreview(input),
    onSuccess: (result, input) => {
      setError('');
      setPreview(result);
      setPreviewInput(input);
      setNote(result.message);
    },
    onError,
  });
  const applyReschedule = useMutation({
    mutationFn: (input: { jobId: string; movedFrameId: string; newPlannedOn: string }) =>
      endpoints.steelRescheduleApply({ ...input, confirm: true }),
    onSuccess: (result) => {
      setPreview(null);
      setPreviewInput(null);
      onDone(result.message);
    },
    onError,
  });
  const createForecast = useMutation({
    mutationFn: (input: unknown) => endpoints.steelCreateForecast(input),
    onSuccess: () => onDone('Forecast run saved. Missing inputs are named on the run.'),
    onError,
  });
  const createManifest = useMutation({
    mutationFn: (input: unknown) => endpoints.steelCreateManifest(input),
    onSuccess: () => onDone('Load manifest created.'),
    onError,
  });
  const signManifest = useMutation({
    mutationFn: ({ id, input }: { id: string; input: unknown }) => endpoints.steelSignManifest(id, input),
    onSuccess: () => onDone('Delivery docket signed. The signature and document hash are recorded.'),
    onError,
  });
  const createMachine = useMutation({
    mutationFn: (input: unknown) => endpoints.steelCreateMachine(input),
    onSuccess: () => onDone('Machine registered. Monitoring stays not-connected until a real feed is connected.'),
    onError,
  });

  const loading = jobs.isPending || dashboard.isPending || frames.isPending;
  const loadError = jobs.error ?? dashboard.error ?? frames.error;

  return (
    <main>
      <PageHeader
        title="Steel Framing"
        description="Frame tracking, production, rescheduling, material forecasts, load manifests and machine status for steel framing work."
      />
      {error && <ErrorNotice error={new Error(error)} title="Steel framing" />}
      {note && (
        <p role="status" className="web-small">
          {note}
        </p>
      )}
      {loadError ? (
        <ErrorNotice error={loadError} title="Steel framing" onRetry={refresh} />
      ) : loading ? (
        <p className="web-muted">Loading steel framing…</p>
      ) : (
        <>
          <section aria-label="Job filter">
            <label>
              Job{' '}
              <select value={jobFilter} onChange={(e) => setJobFilter(e.target.value)}>
                <option value="">All jobs</option>
                {(jobs.data?.items ?? []).map((job) => (
                  <option key={job.id} value={job.id}>
                    {job.number} — {job.title} ({job.frameCount} frames)
                  </option>
                ))}
              </select>
            </label>{' '}
            <label>
              Stage{' '}
              <select value={stageFilter} onChange={(e) => setStageFilter(e.target.value)}>
                <option value="">All stages</option>
                {STEEL_FRAME_STAGES.map((stage) => (
                  <option key={stage} value={stage}>
                    {STEEL_FRAME_STAGE_LABELS[stage]}
                  </option>
                ))}
              </select>
            </label>
          </section>

          <DashboardSection data={dashboard.data} />
          <FramesSection
            frames={frames.data?.items ?? []}
            jobs={jobs.data?.items ?? []}
            canWrite={canWrite}
            onCreate={(input) => createFrame.mutate(input)}
            onUpdate={(id, input) => updateFrame.mutate({ id, input })}
            onDelete={(id) => deleteFrame.mutate(id)}
            busy={createFrame.isPending || updateFrame.isPending || deleteFrame.isPending}
          />
          <LogsSection
            logs={logs.data?.items ?? []}
            jobs={jobs.data?.items ?? []}
            frames={frames.data?.items ?? []}
            canWrite={canWrite}
            onCreate={(input) => createLog.mutate(input)}
            onDelete={(id) => deleteLog.mutate(id)}
            busy={createLog.isPending || deleteLog.isPending}
          />
          <RescheduleSection
            frames={frames.data?.items ?? []}
            canWrite={canWrite}
            preview={preview}
            busy={runPreview.isPending || applyReschedule.isPending}
            onPreview={(input) => runPreview.mutate(input)}
            onApply={() => {
              if (previewInput) applyReschedule.mutate(previewInput);
            }}
            onDiscard={() => {
              setPreview(null);
              setPreviewInput(null);
            }}
          />
          <ForecastSection
            forecasts={forecasts.data?.items ?? []}
            jobs={jobs.data?.items ?? []}
            canWrite={canWrite}
            onCreate={(input) => createForecast.mutate(input)}
            busy={createForecast.isPending}
          />
          <ManifestsSection
            manifests={manifests.data?.items ?? []}
            jobs={jobs.data?.items ?? []}
            frames={frames.data?.items ?? []}
            canWrite={canWrite}
            onCreate={(input) => createManifest.mutate(input)}
            onSign={(id, input) => signManifest.mutate({ id, input })}
            busy={createManifest.isPending || signManifest.isPending}
          />
          <MachinesSection
            status={machineStatus.data}
            canManage={canManage}
            onCreate={(input) => createMachine.mutate(input)}
            busy={createMachine.isPending}
          />
        </>
      )}
    </main>
  );
}

function DashboardSection({ data }: { data: SteelDashboard | undefined }) {
  if (!data) return null;
  return (
    <section aria-label="Production dashboard">
      <h2>Production dashboard</h2>
      {data.missing.length > 0 && (
        <ul>
          {data.missing.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <h3>Frames by stage</h3>
      <ul>
        {data.framesByStage.map((row) => (
          <li key={row.stage}>
            <span
              aria-hidden="true"
              style={{
                display: 'inline-block',
                width: 12,
                height: 12,
                borderRadius: 3,
                background: STEEL_FRAME_STAGE_COLORS[row.stage],
                marginRight: 6,
              }}
            />
            {row.label}: {row.count}
          </li>
        ))}
      </ul>
      <h3>Jobs</h3>
      {data.jobs.length === 0 ? (
        <p className="web-muted">No jobs yet. Steel frames attach to jobs.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Job</th>
              <th>Status</th>
              <th>Frames</th>
              <th>Installed</th>
              <th>Planned steel</th>
              <th>Produced steel</th>
              <th>Progress</th>
            </tr>
          </thead>
          <tbody>
            {data.jobs.map((job) => (
              <tr key={job.jobId}>
                <td>
                  {job.jobNumber} — {job.jobTitle}
                </td>
                <td>{prettyStatus(job.productionStatus)}</td>
                <td>{job.frameCount}</td>
                <td>{job.installedCount}</td>
                <td>{quantityLabel(job.plannedSteelLb, 'lb')}</td>
                <td>{quantityLabel(job.producedSteelLb, 'lb')}</td>
                <td>{progressLabel(job.quantityProgressPercent)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h3>Output by day (entered logs only)</h3>
      {data.outputByDay.length === 0 ? (
        <p className="web-muted">No production logs yet. Output appears only from entered logs.</p>
      ) : (
        <ul>
          {data.outputByDay.map((bucket) => (
            <li key={bucket.periodStart}>
              {bucket.periodStart}: {quantityLabel(bucket.steelProducedLb, 'lb')} across {bucket.logCount} log(s)
              {bucket.logsWithoutQuantity > 0 ? ` (${bucket.logsWithoutQuantity} without a quantity)` : ''}
            </li>
          ))}
        </ul>
      )}
      <h3>Output by week (entered logs only)</h3>
      {data.outputByWeek.length === 0 ? (
        <p className="web-muted">No weekly output yet.</p>
      ) : (
        <ul>
          {data.outputByWeek.map((bucket) => (
            <li key={bucket.periodStart}>
              Week of {bucket.periodStart}: {quantityLabel(bucket.steelProducedLb, 'lb')} across {bucket.logCount} log(s)
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function FramesSection({
  frames,
  jobs,
  canWrite,
  onCreate,
  onUpdate,
  onDelete,
  busy,
}: {
  frames: SteelFrame[];
  jobs: { id: string; number: string; title: string }[];
  canWrite: boolean;
  onCreate: (input: unknown) => void;
  onUpdate: (id: string, input: unknown) => void;
  onDelete: (id: string) => void;
  busy: boolean;
}) {
  const [jobId, setJobId] = useState('');
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState('wall_panel');
  const [plannedSteel, setPlannedSteel] = useState('');
  const [plannedOn, setPlannedOn] = useState('');
  const [positionLabel, setPositionLabel] = useState('');
  const [machineName, setMachineName] = useState('');

  return (
    <section aria-label="Frames">
      <h2>Frames &amp; panels</h2>
      {frames.length === 0 ? (
        <p className="web-muted">No frames yet for this filter. Add the first frame below.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Frame</th>
              <th>Job</th>
              <th>Stage</th>
              <th>Planned steel</th>
              <th>Produced steel</th>
              <th>Progress</th>
              <th>Planned date</th>
              <th>Position</th>
              {canWrite && <th>Actions</th>}
            </tr>
          </thead>
          <tbody>
            {frames.map((frame) => (
              <tr key={frame.id}>
                <td>{frame.label}</td>
                <td>
                  {frame.jobNumber} — {frame.jobTitle}
                </td>
                <td>
                  <span
                    aria-hidden="true"
                    style={{
                      display: 'inline-block',
                      width: 12,
                      height: 12,
                      borderRadius: 3,
                      background: STEEL_FRAME_STAGE_COLORS[frame.stage],
                      marginRight: 6,
                    }}
                  />
                  {STEEL_FRAME_STAGE_LABELS[frame.stage]}
                </td>
                <td>{quantityLabel(frame.plannedSteelLb, 'lb')}</td>
                <td>{quantityLabel(frame.producedSteelLb, 'lb')}</td>
                <td>
                  Stage {frame.stageProgressPercent}% · Qty {progressLabel(frame.quantityProgressPercent)}
                </td>
                <td>{frame.plannedOn ?? 'Not set'}</td>
                <td>{frame.positionLabel ?? '—'}</td>
                {canWrite && (
                  <td>
                    <label>
                      Move to{' '}
                      <select
                        defaultValue=""
                        disabled={busy}
                        onChange={(e) => {
                          if (e.target.value) onUpdate(frame.id, { stage: e.target.value });
                          e.target.value = '';
                        }}
                      >
                        <option value="">Choose stage…</option>
                        {STEEL_FRAME_STAGES.map((stage) => (
                          <option key={stage} value={stage}>
                            {STEEL_FRAME_STAGE_LABELS[stage]}
                          </option>
                        ))}
                      </select>
                    </label>{' '}
                    <button type="button" disabled={busy} onClick={() => onDelete(frame.id)}>
                      Delete
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canWrite && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!jobId || !label.trim()) return;
            onCreate({
              jobId,
              label: label.trim(),
              kind,
              plannedSteelLb: parsePounds(plannedSteel),
              plannedOn: plannedOn || null,
              positionLabel: positionLabel.trim() || null,
              machineName: machineName.trim() || null,
            });
            setLabel('');
          }}
        >
          <h3>Add a frame</h3>
          <label>
            Job{' '}
            <select required value={jobId} onChange={(e) => setJobId(e.target.value)}>
              <option value="">Choose a job…</option>
              {jobs.map((job) => (
                <option key={job.id} value={job.id}>
                  {job.number} — {job.title}
                </option>
              ))}
            </select>
          </label>{' '}
          <label>
            Label <input required value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Wall A — Level 1" />
          </label>{' '}
          <label>
            Kind{' '}
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              {KIND_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>{' '}
          <label>
            Planned steel (lb) <input value={plannedSteel} onChange={(e) => setPlannedSteel(e.target.value)} inputMode="decimal" placeholder="Leave blank if unknown" />
          </label>{' '}
          <label>
            Planned date <input type="date" value={plannedOn} onChange={(e) => setPlannedOn(e.target.value)} />
          </label>{' '}
          <label>
            Position <input value={positionLabel} onChange={(e) => setPositionLabel(e.target.value)} placeholder="Room / level" />
          </label>{' '}
          <label>
            Machine <input value={machineName} onChange={(e) => setMachineName(e.target.value)} placeholder="e.g. RF-1" />
          </label>{' '}
          <button type="submit" disabled={busy}>
            Add frame
          </button>
          <p className="web-small">
            Blank quantities stay blank. Progress shows as insufficient data until both planned and produced steel are entered.
            Frames with a House Studio plan show in the house-model overlay by stage color.
          </p>
        </form>
      )}
    </section>
  );
}

function LogsSection({
  logs,
  jobs,
  frames,
  canWrite,
  onCreate,
  onDelete,
  busy,
}: {
  logs: {
    id: string;
    jobNumber: string;
    frameLabel: string | null;
    logDate: string;
    steelProducedLb: number | null;
    framesCompleted: number | null;
    crewName: string | null;
    machineName: string | null;
    notes: string | null;
  }[];
  jobs: { id: string; number: string; title: string }[];
  frames: SteelFrame[];
  canWrite: boolean;
  onCreate: (input: unknown) => void;
  onDelete: (id: string) => void;
  busy: boolean;
}) {
  const [jobId, setJobId] = useState('');
  const [frameId, setFrameId] = useState('');
  const [logDate, setLogDate] = useState('');
  const [steelProduced, setSteelProduced] = useState('');
  const [framesCompleted, setFramesCompleted] = useState('');
  const [machineName, setMachineName] = useState('');

  return (
    <section aria-label="Production logs">
      <h2>Production logs</h2>
      {logs.length === 0 ? (
        <p className="web-muted">No production logs yet. Dashboard output comes only from logs you enter here.</p>
      ) : (
        <ul>
          {logs.map((log) => (
            <li key={log.id}>
              {log.logDate} · Job {log.jobNumber}
              {log.frameLabel ? ` · ${log.frameLabel}` : ''} · {quantityLabel(log.steelProducedLb, 'lb')}
              {log.framesCompleted !== null ? ` · ${log.framesCompleted} frame(s) completed` : ''}
              {log.machineName ? ` · ${log.machineName}` : ''}
              {canWrite && (
                <>
                  {' '}
                  <button type="button" disabled={busy} onClick={() => onDelete(log.id)}>
                    Delete
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {canWrite && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!jobId || !logDate) return;
            onCreate({
              jobId,
              frameId: frameId || null,
              logDate,
              steelProducedLb: parsePounds(steelProduced),
              framesCompleted: parseWholeNumber(framesCompleted),
              machineName: machineName.trim() || null,
            });
          }}
        >
          <h3>Record production</h3>
          <label>
            Job{' '}
            <select required value={jobId} onChange={(e) => setJobId(e.target.value)}>
              <option value="">Choose a job…</option>
              {jobs.map((job) => (
                <option key={job.id} value={job.id}>
                  {job.number} — {job.title}
                </option>
              ))}
            </select>
          </label>{' '}
          <label>
            Frame (optional){' '}
            <select value={frameId} onChange={(e) => setFrameId(e.target.value)}>
              <option value="">Whole job</option>
              {frames
                .filter((f) => !jobId || f.jobId === jobId)
                .map((frame) => (
                  <option key={frame.id} value={frame.id}>
                    {frame.label}
                  </option>
                ))}
            </select>
          </label>{' '}
          <label>
            Date <input required type="date" value={logDate} onChange={(e) => setLogDate(e.target.value)} />
          </label>{' '}
          <label>
            Steel produced (lb) <input value={steelProduced} onChange={(e) => setSteelProduced(e.target.value)} inputMode="decimal" />
          </label>{' '}
          <label>
            Frames completed <input value={framesCompleted} onChange={(e) => setFramesCompleted(e.target.value)} inputMode="numeric" />
          </label>{' '}
          <label>
            Machine <input value={machineName} onChange={(e) => setMachineName(e.target.value)} />
          </label>{' '}
          <button type="submit" disabled={busy}>
            Record log
          </button>
        </form>
      )}
    </section>
  );
}

function RescheduleSection({
  frames,
  canWrite,
  preview,
  busy,
  onPreview,
  onApply,
  onDiscard,
}: {
  frames: SteelFrame[];
  canWrite: boolean;
  preview: SteelReschedulePreview | null;
  busy: boolean;
  onPreview: (input: { jobId: string; movedFrameId: string; newPlannedOn: string }) => void;
  onApply: () => void;
  onDiscard: () => void;
}) {
  const [frameId, setFrameId] = useState('');
  const [newDate, setNewDate] = useState('');
  const selected = frames.find((f) => f.id === frameId);

  return (
    <section aria-label="Production reschedule">
      <h2>Reschedule production</h2>
      <p className="web-small">
        When a builder moves a date, preview the rebuilt schedule first. Frames shift around entered crew and machine
        daily capacity; linked schedule tasks move with their frames and critical-path tasks are flagged. Nothing
        changes until you apply.
      </p>
      {canWrite && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!selected || !newDate) return;
            onPreview({ jobId: selected.jobId, movedFrameId: selected.id, newPlannedOn: newDate });
          }}
        >
          <label>
            Frame{' '}
            <select required value={frameId} onChange={(e) => setFrameId(e.target.value)}>
              <option value="">Choose a frame…</option>
              {frames.map((frame) => (
                <option key={frame.id} value={frame.id}>
                  {frame.label} — {frame.jobNumber} (planned {frame.plannedOn ?? 'not set'})
                </option>
              ))}
            </select>
          </label>{' '}
          <label>
            New planned date <input required type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} />
          </label>{' '}
          <button type="submit" disabled={busy}>
            Preview reschedule
          </button>
        </form>
      )}
      {preview && (
        <div>
          <h3>Preview — nothing applied yet</h3>
          <p>{preview.message}</p>
          {preview.missingInputs.length > 0 && (
            <ul>
              {preview.missingInputs.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          <p className="web-small">
            Critical path: {prettyStatus(preview.criticalPathState)} · {preview.unchangedCount} frame(s) unchanged.
          </p>
          {preview.changes.length === 0 ? (
            <p className="web-muted">No frames need to move.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Frame</th>
                  <th>Before</th>
                  <th>After</th>
                  <th>Shift</th>
                  <th>Why</th>
                  <th>Schedule task</th>
                </tr>
              </thead>
              <tbody>
                {preview.changes.map((change) => (
                  <tr key={change.frameId}>
                    <td>{change.frameLabel}</td>
                    <td>{change.beforePlannedOn ?? 'Not set'}</td>
                    <td>{change.afterPlannedOn}</td>
                    <td>{change.shiftDays} day(s)</td>
                    <td>{change.reason}</td>
                    <td>
                      {change.scheduleTaskTitle
                        ? `${change.scheduleTaskTitle}: ${change.taskBeforeStartsOn} → ${change.taskAfterStartsOn}${change.onCriticalPath ? ' (critical path)' : ''}`
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {canWrite && (
            <p>
              <button type="button" disabled={busy} onClick={onApply}>
                Apply these changes
              </button>{' '}
              <button type="button" disabled={busy} onClick={onDiscard}>
                Discard preview
              </button>
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function ForecastSection({
  forecasts,
  jobs,
  canWrite,
  onCreate,
  busy,
}: {
  forecasts: {
    id: string;
    jobNumber: string;
    neededBy: string | null;
    leadTimeDays: number | null;
    wastePercent: number | null;
    orderBy: string | null;
    lines: { material: string; unit: string; requiredQuantity: number | null; source: string; basisCount: number; missing: string[] }[];
    missingInputs: string[];
    createdAt: string;
  }[];
  jobs: { id: string; number: string; title: string }[];
  canWrite: boolean;
  onCreate: (input: unknown) => void;
  busy: boolean;
}) {
  const [jobId, setJobId] = useState('');
  const [neededBy, setNeededBy] = useState('');
  const [leadTime, setLeadTime] = useState('');
  const [waste, setWaste] = useState('');

  return (
    <section aria-label="Material forecast">
      <h2>Material forecast</h2>
      <p className="web-small">
        Steel needed from booked frames and plan takeoff assemblies. Lead time and waste are yours to enter — the
        order-by date stays blank until both needed-by and lead time are set.
      </p>
      {forecasts.length === 0 ? (
        <p className="web-muted">No forecast runs yet.</p>
      ) : (
        forecasts.map((forecast) => (
          <article key={forecast.id}>
            <h3>
              Job {forecast.jobNumber} · run {forecast.createdAt.slice(0, 10)}
            </h3>
            <p>
              Needed by {forecast.neededBy ?? 'Not entered'} · Lead time{' '}
              {forecast.leadTimeDays === null ? 'Not entered' : `${forecast.leadTimeDays} day(s)`} · Waste{' '}
              {forecast.wastePercent === null ? 'Not entered' : `${forecast.wastePercent}%`} · Order by{' '}
              {forecast.orderBy ?? 'Insufficient data'}
            </p>
            {forecast.missingInputs.length > 0 && (
              <ul>
                {forecast.missingInputs.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            <ul>
              {forecast.lines.map((line, index) => (
                <li key={`${line.material}-${index}`}>
                  {line.material}: {quantityLabel(line.requiredQuantity, line.unit)} ({prettyStatus(line.source)},{' '}
                  {line.basisCount} basis item(s))
                  {line.missing.length > 0 ? ` — missing: ${line.missing.join(' ')}` : ''}
                </li>
              ))}
            </ul>
          </article>
        ))
      )}
      {canWrite && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!jobId) return;
            onCreate({
              jobId,
              neededBy: neededBy || null,
              leadTimeDays: parseWholeNumber(leadTime),
              wastePercent: parsePercent(waste),
            });
          }}
        >
          <h3>Run a forecast</h3>
          <label>
            Job{' '}
            <select required value={jobId} onChange={(e) => setJobId(e.target.value)}>
              <option value="">Choose a job…</option>
              {jobs.map((job) => (
                <option key={job.id} value={job.id}>
                  {job.number} — {job.title}
                </option>
              ))}
            </select>
          </label>{' '}
          <label>
            Needed by <input type="date" value={neededBy} onChange={(e) => setNeededBy(e.target.value)} />
          </label>{' '}
          <label>
            Lead time (days) <input value={leadTime} onChange={(e) => setLeadTime(e.target.value)} inputMode="numeric" />
          </label>{' '}
          <label>
            Waste (%) <input value={waste} onChange={(e) => setWaste(e.target.value)} inputMode="decimal" />
          </label>{' '}
          <button type="submit" disabled={busy}>
            Run forecast
          </button>
        </form>
      )}
    </section>
  );
}

function ManifestsSection({
  manifests,
  jobs,
  frames,
  canWrite,
  onCreate,
  onSign,
  busy,
}: {
  manifests: SteelManifest[];
  jobs: { id: string; number: string; title: string }[];
  frames: SteelFrame[];
  canWrite: boolean;
  onCreate: (input: unknown) => void;
  onSign: (id: string, input: unknown) => void;
  busy: boolean;
}) {
  const [jobId, setJobId] = useState('');
  const [driverName, setDriverName] = useState('');
  const [plannedOn, setPlannedOn] = useState('');
  const [selectedFrames, setSelectedFrames] = useState<string[]>([]);
  const [signerName, setSignerName] = useState('');
  const [typedSignature, setTypedSignature] = useState('');
  const [advanceFrames, setAdvanceFrames] = useState(false);
  const [signingId, setSigningId] = useState('');

  const readyFrames = frames.filter(
    (f) => f.stage !== 'not_fabricated' && (!jobId || f.jobId === jobId),
  );

  return (
    <section aria-label="Load manifests">
      <h2>Load manifests &amp; delivery dockets</h2>
      {manifests.length === 0 ? (
        <p className="web-muted">No manifests yet. Frames must be fabricated or later to go on a load.</p>
      ) : (
        manifests.map((manifest) => (
          <article key={manifest.id}>
            <h3>
              Job {manifest.jobNumber} — {manifest.jobTitle} · {prettyStatus(manifest.status)}
            </h3>
            <p>
              Truck {manifest.truckName ?? 'Not set'} · Driver {manifest.driverName ?? 'Not set'} · Planned{' '}
              {manifest.plannedOn ?? 'Not set'} · {manifest.frames.length} frame(s)
            </p>
            <ul>
              {manifest.frames.map((frame) => (
                <li key={frame.id}>
                  {frame.label} — {STEEL_FRAME_STAGE_LABELS[frame.stage]}
                </li>
              ))}
            </ul>
            {manifest.photoRefs.length > 0 && (
              <p className="web-small">
                Delivery photos: {manifest.photoRefs.map((p) => p.label).join(', ')}
              </p>
            )}
            {manifest.signedAt ? (
              <p>
                Signed by {manifest.signatureName} on {manifest.signedAt.slice(0, 10)}. Document hash{' '}
                {manifest.documentSha256 ?? '—'}.
              </p>
            ) : (
              canWrite && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    onSign(manifest.id, { signerName, typedSignature, advanceFrames });
                  }}
                >
                  <label>
                    Signer name{' '}
                    <input
                      required
                      value={signingId === manifest.id ? signerName : ''}
                      onFocus={() => setSigningId(manifest.id)}
                      onChange={(e) => setSignerName(e.target.value)}
                    />
                  </label>{' '}
                  <label>
                    Type your full name to sign{' '}
                    <input
                      required
                      value={signingId === manifest.id ? typedSignature : ''}
                      onFocus={() => setSigningId(manifest.id)}
                      onChange={(e) => setTypedSignature(e.target.value)}
                    />
                  </label>{' '}
                  <label>
                    <input
                      type="checkbox"
                      checked={advanceFrames}
                      onChange={(e) => setAdvanceFrames(e.target.checked)}
                    />{' '}
                    Mark loaded frames delivered
                  </label>{' '}
                  <button type="submit" disabled={busy}>
                    Sign docket
                  </button>
                </form>
              )
            )}
          </article>
        ))
      )}
      {canWrite && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!jobId) return;
            onCreate({
              jobId,
              driverName: driverName.trim() || null,
              plannedOn: plannedOn || null,
              frameIds: selectedFrames,
            });
            setSelectedFrames([]);
          }}
        >
          <h3>New load manifest</h3>
          <label>
            Job{' '}
            <select required value={jobId} onChange={(e) => setJobId(e.target.value)}>
              <option value="">Choose a job…</option>
              {jobs.map((job) => (
                <option key={job.id} value={job.id}>
                  {job.number} — {job.title}
                </option>
              ))}
            </select>
          </label>{' '}
          <label>
            Driver <input value={driverName} onChange={(e) => setDriverName(e.target.value)} />
          </label>{' '}
          <label>
            Planned date <input type="date" value={plannedOn} onChange={(e) => setPlannedOn(e.target.value)} />
          </label>
          <fieldset>
            <legend>Frames on this load (fabricated or later)</legend>
            {readyFrames.length === 0 ? (
              <p className="web-muted">No fabricated frames for this job yet.</p>
            ) : (
              readyFrames.map((frame) => (
                <label key={frame.id} style={{ display: 'block' }}>
                  <input
                    type="checkbox"
                    checked={selectedFrames.includes(frame.id)}
                    onChange={(e) =>
                      setSelectedFrames((prev) =>
                        e.target.checked ? [...prev, frame.id] : prev.filter((id) => id !== frame.id),
                      )
                    }
                  />{' '}
                  {frame.label} — {STEEL_FRAME_STAGE_LABELS[frame.stage]}
                </label>
              ))
            )}
          </fieldset>
          <button type="submit" disabled={busy}>
            Create manifest
          </button>
        </form>
      )}
    </section>
  );
}

function MachinesSection({
  status,
  canManage,
  onCreate,
  busy,
}: {
  status:
    | {
        state: string;
        message: string;
        missing: string[];
        machines: {
          id: string;
          name: string;
          kind: string;
          capacityPerDay: number | null;
          connectionState: string;
          lastSeenAt: string | null;
        }[];
      }
    | undefined;
  canManage: boolean;
  onCreate: (input: unknown) => void;
  busy: boolean;
}) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState('roll_former');
  const [capacity, setCapacity] = useState('');

  return (
    <section aria-label="Machines">
      <h2>Machines</h2>
      {status && (
        <>
          <p>
            Monitoring: <strong>{prettyStatus(status.state)}</strong>. {status.message}
          </p>
          {status.missing.length > 0 && (
            <ul>
              {status.missing.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          {status.machines.length === 0 ? (
            <p className="web-muted">No machines registered yet.</p>
          ) : (
            <ul>
              {status.machines.map((machine) => (
                <li key={machine.id}>
                  {machine.name} ({prettyStatus(machine.kind)}) · Capacity{' '}
                  {machine.capacityPerDay === null ? 'Not entered' : `${machine.capacityPerDay} frame(s)/day`} ·{' '}
                  {prettyStatus(machine.connectionState)}
                  {machine.lastSeenAt ? ` · Last seen ${machine.lastSeenAt.slice(0, 10)}` : ''}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {canManage && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            onCreate({ name: name.trim(), kind, capacityPerDay: parseWholeNumber(capacity) });
            setName('');
          }}
        >
          <h3>Register a machine</h3>
          <label>
            Name <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="RF-1" />
          </label>{' '}
          <label>
            Kind <input value={kind} onChange={(e) => setKind(e.target.value)} />
          </label>{' '}
          <label>
            Capacity (frames/day) <input value={capacity} onChange={(e) => setCapacity(e.target.value)} inputMode="numeric" placeholder="Leave blank if unknown" />
          </label>{' '}
          <button type="submit" disabled={busy}>
            Register machine
          </button>
          <p className="web-small">
            Capacity is used by rescheduling. Live readings stay off until a real machine feed is connected — no
            readings are simulated.
          </p>
        </form>
      )}
    </section>
  );
}
