'use client';

// Things to Do Today + Late Tasks: the field home's work list. Open schedule
// tasks across every job come through the offline read cache (delta-synced when
// online, saved copy with no signal), then split into today vs late by the
// America/Chicago date. Status taps (start / complete) go through the offline
// outbox with the task revision, so a tap in a dead spot is saved on this
// device and sent on reconnect — never shown as sent before it is.
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  chicagoDateString,
  classifyFieldTasks,
  filterByVisitType,
  groupFieldTasksByJob,
  visitTypeOptions,
  type FieldTask,
} from '@fieldline/contracts';
import { z } from 'zod';
import { ErrorNotice } from '../../components/common';
import { errorHint } from '../../lib/api';
import { submitOrQueue } from '../../lib/offline/fieldWrites';
import { useOnlineStatus } from '../../lib/offline/online';
import { getOutbox } from '../../lib/offline/outbox';
import { getReadStore } from '../../lib/offline/readStore';
import { useSyncedList } from '../../lib/offline/useSyncedList';
import { orgKey, useApi, useSession } from '../../lib/session';
import { FIELD_LABELS, prettyStatus, type UiLang } from '../builderOps/shared';

const FIELD_TASKS_QUALIFIER = 'field-open';

const NotReadyResult = z.object({
  suggestedNext: z
    .array(
      z.object({
        id: z.string(),
        jobNumber: z.string(),
        jobTitle: z.string(),
        title: z.string(),
        endsOn: z.string(),
      }),
    )
    .default([]),
}).passthrough();
type NotReadyInput = { reason: string; newStartsOn?: string; newEndsOn?: string };

function TaskCard({
  task,
  lang,
  canWrite,
  onAct,
  onNotReady,
  onReady,
  busy,
}: {
  task: FieldTask;
  lang: UiLang;
  canWrite: boolean;
  onAct: (task: FieldTask, status: 'in_progress' | 'complete') => void;
  onNotReady: (task: FieldTask, input: NotReadyInput) => void;
  onReady: (task: FieldTask) => void;
  busy: boolean;
}) {
  const L = FIELD_LABELS[lang];
  const [formOpen, setFormOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [newStart, setNewStart] = useState('');
  const [newEnd, setNewEnd] = useState('');
  const blocked = Boolean(task.blockedByVisitId);
  const notReady = task.readinessStatus === 'not_ready';
  return (
    <article className="web-card" style={{ padding: 12 }}>
      <p style={{ margin: '0 0 4px' }}>
        <strong>{task.title}</strong>
      </p>
      <p className="web-muted" style={{ margin: '0 0 8px' }}>
        {task.jobNumber} · {task.jobTitle} · {prettyStatus(task.status)} · {task.progressPercent}%
        <br />
        {L.startsOn} {task.startsOn} · {L.dueOn} {task.endsOn}
        {task.visitType ? (
          <>
            <br />
            {L.visitType}: {task.visitType}
            {task.trade ? ` · ${task.trade}` : ''}
            {task.visitSequence ? ` · ${task.visitSequence}` : ''}
          </>
        ) : null}
        {task.latePhase ? (
          <>
            <br />
            {L.latePhase}
          </>
        ) : null}
        {notReady ? (
          <>
            <br />
            {L.notReady}
            {task.notReadyReason ? `: ${task.notReadyReason}` : ''}
          </>
        ) : null}
        {blocked ? (
          <>
            <br />
            {L.waitingOn}: {task.blockedByVisitLabel ?? ''}
          </>
        ) : null}
        {task.crewName ? (
          <>
            <br />
            {L.crew}: {task.crewName}
          </>
        ) : null}
        {task.assigneeDisplayName ? (
          <>
            <br />
            {task.assigneeDisplayName}
          </>
        ) : null}
      </p>
      {task.notes ? <p style={{ margin: '0 0 8px' }}>{task.notes}</p> : null}
      {canWrite ? (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {task.status === 'not_started' ? (
            <button
              type="button"
              className="cc-btn cc-btn--primary"
              style={{ minHeight: 48, flex: 1 }}
              disabled={busy || blocked || notReady}
              onClick={() => onAct(task, 'in_progress')}
            >
              {L.startWork}
            </button>
          ) : null}
          <button
            type="button"
            className="cc-btn cc-btn--primary"
            style={{ minHeight: 48, flex: 1 }}
            disabled={busy || blocked}
            onClick={() => onAct(task, 'complete')}
          >
            {L.completeWork}
          </button>
          {notReady ? (
            <button
              type="button"
              className="cc-btn"
              style={{ minHeight: 48, flex: 1 }}
              disabled={busy}
              onClick={() => onReady(task)}
            >
              {L.markReady}
            </button>
          ) : (
            <button
              type="button"
              className="cc-btn"
              style={{ minHeight: 48, flex: 1 }}
              disabled={busy}
              aria-expanded={formOpen}
              onClick={() => setFormOpen(!formOpen)}
            >
              {L.markNotReady}
            </button>
          )}
        </div>
      ) : null}
      {canWrite && formOpen && !notReady ? (
        <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
          <input
            aria-label={L.notReadyReason}
            placeholder={L.notReadyReason}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            style={{ minHeight: 48 }}
          />
          <label>
            {L.newStartDate}{' '}
            <input type="date" aria-label={L.newStartDate} value={newStart} onChange={(e) => setNewStart(e.target.value)} />
          </label>
          <label>
            {L.newEndDate}{' '}
            <input type="date" aria-label={L.newEndDate} value={newEnd} onChange={(e) => setNewEnd(e.target.value)} />
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="cc-btn cc-btn--primary"
              style={{ minHeight: 48, flex: 1 }}
              disabled={busy || reason.trim().length < 3 || Boolean(newStart) !== Boolean(newEnd)}
              onClick={() => {
                onNotReady(task, {
                  reason: reason.trim(),
                  ...(newStart && newEnd ? { newStartsOn: newStart, newEndsOn: newEnd } : {}),
                });
                setFormOpen(false);
                setReason('');
                setNewStart('');
                setNewEnd('');
              }}
            >
              {L.send}
            </button>
            <button
              type="button"
              className="cc-btn"
              style={{ minHeight: 48, flex: 1 }}
              onClick={() => setFormOpen(false)}
            >
              {L.cancel}
            </button>
          </div>
        </div>
      ) : null}
    </article>
  );
}

export function TodayTasks({ lang }: { lang: UiLang }) {
  const session = useSession();
  const { api } = useApi();
  const queryClient = useQueryClient();
  const L = FIELD_LABELS[lang];
  const online = useOnlineStatus();
  const canWrite = session.can('schedule:write');
  const scope = { userId: session.me.user.id, orgId: session.orgId };
  const [queuedNote, setQueuedNote] = useState('');

  const tasks = useSyncedList<FieldTask>('scheduleTasks', '/v1/pm/field-tasks', FIELD_TASKS_QUALIFIER);

  const syncMeta = useQuery({
    queryKey: orgKey(session.orgId, 'field', 'tasks-sync-meta', tasks.dataUpdatedAt),
    queryFn: async () => {
      const watermark = await getReadStore().watermark(
        { orgId: session.orgId },
        'scheduleTasks',
        FIELD_TASKS_QUALIFIER,
      );
      const pending = (await getOutbox().list(scope)).length;
      return { watermark, pending };
    },
  });

  const act = useMutation({
    mutationFn: (input: { task: FieldTask; status: 'in_progress' | 'complete' }) => {
      const path = `/v1/pm/schedule/tasks/${input.task.id}`;
      const body = { status: input.status };
      return submitOrQueue({
        scope,
        kind: 'field_task_status',
        label: `${input.task.title}: ${input.status}`,
        method: 'PATCH',
        path,
        body,
        ifMatch: input.task.revision,
        send: (idempotencyKey) =>
          api.patch(path, body, { idempotencyKey, ifMatch: input.task.revision }),
      });
    },
    onSuccess: (r) => {
      setQueuedNote(r.queued ? L.queuedNote : '');
      void queryClient.invalidateQueries({ queryKey: ['synced', session.orgId, 'scheduleTasks'] });
      void queryClient.invalidateQueries({ queryKey: orgKey(session.orgId, 'field') });
    },
  });

  const [visitFilter, setVisitFilter] = useState('');
  const [nextReadyNote, setNextReadyNote] = useState('');
  const refreshTasks = () => {
    void queryClient.invalidateQueries({ queryKey: ['synced', session.orgId, 'scheduleTasks'] });
    void queryClient.invalidateQueries({ queryKey: orgKey(session.orgId, 'field') });
  };
  const markNotReady = useMutation({
    mutationFn: (input: { task: FieldTask; body: NotReadyInput }) => {
      const path = `/v1/pm/schedule/tasks/${input.task.id}/not-ready`;
      return submitOrQueue({
        scope,
        kind: 'field_task_not_ready',
        label: `${input.task.title}: ${L.notReady}`,
        method: 'POST',
        path,
        body: input.body,
        ifMatch: input.task.revision,
        send: (idempotencyKey) =>
          api.post(path, input.body, { schema: NotReadyResult, idempotencyKey, ifMatch: input.task.revision }),
      });
    },
    onSuccess: (r) => {
      setQueuedNote(r.queued ? L.queuedNote : '');
      const next = r.data?.suggestedNext[0];
      setNextReadyNote(
        next ? `${L.nextReadyJob}: ${next.jobNumber} · ${next.title} · ${L.dueOn} ${next.endsOn}` : '',
      );
      refreshTasks();
    },
  });
  const markReady = useMutation({
    mutationFn: (task: FieldTask) => {
      const path = `/v1/pm/schedule/tasks/${task.id}/ready`;
      return submitOrQueue({
        scope,
        kind: 'field_task_ready',
        label: `${task.title}: ${L.markReady}`,
        method: 'POST',
        path,
        body: {},
        ifMatch: task.revision,
        send: (idempotencyKey) => api.post(path, {}, { idempotencyKey, ifMatch: task.revision }),
      });
    },
    onSuccess: (r) => {
      setQueuedNote(r.queued ? L.queuedNote : '');
      refreshTasks();
    },
  });

  const todayIso = chicagoDateString(new Date());
  const visitOptions = useMemo(() => visitTypeOptions(tasks.data ?? []), [tasks.data]);
  const visibleTasks = useMemo(
    () => filterByVisitType(tasks.data ?? [], visitFilter || null),
    [tasks.data, visitFilter],
  );
  const buckets = useMemo(
    () => classifyFieldTasks(visibleTasks, todayIso),
    [visibleTasks, todayIso],
  );
  const lateGroups = groupFieldTasksByJob(buckets.late);
  const todayGroups = groupFieldTasksByJob(buckets.today);
  const offlineNoCache = tasks.error instanceof Error && tasks.error.message === 'offline-no-cache';
  const watermark = syncMeta.data?.watermark ?? null;
  const pending = syncMeta.data?.pending ?? 0;

  const renderGroups = (groups: typeof lateGroups) =>
    groups.map((group) => (
      <div key={group.jobId} style={{ display: 'grid', gap: 12 }}>
        {group.tasks.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            lang={lang}
            canWrite={canWrite}
            busy={act.isPending || markNotReady.isPending || markReady.isPending}
            onAct={(t, status) => act.mutate({ task: t, status })}
            onNotReady={(t, body) => markNotReady.mutate({ task: t, body })}
            onReady={(t) => markReady.mutate(t)}
          />
        ))}
      </div>
    ));

  return (
    <section className="web-card" aria-label={L.thingsToDoToday}>
      <h2>{L.thingsToDoToday}</h2>
      <p className="web-muted" role="status" style={{ margin: '0 0 8px' }}>
        {watermark
          ? `${L.lastSynced}: ${new Date(watermark).toLocaleString()}`
          : L.notSyncedYet}
        {!online && watermark ? ` · ${L.showingSavedCopy}` : ''}
        {pending > 0 ? ` · ${pending} ${L.pendingOnDevice}` : ''}
      </p>
      {tasks.error && !offlineNoCache ? <ErrorNotice error={tasks.error} /> : null}
      {offlineNoCache ? <p className="web-muted">{L.notSyncedYet}</p> : null}
      {tasks.isLoading ? <p className="web-muted">…</p> : null}
      {visitOptions.length > 0 ? (
        <label style={{ display: 'block', margin: '0 0 8px' }}>
          {L.visitType}{' '}
          <select
            aria-label={L.visitType}
            value={visitFilter}
            onChange={(e) => setVisitFilter(e.target.value)}
            style={{ minHeight: 48 }}
          >
            <option value="">{L.allVisitTypes}</option>
            {visitOptions.map((v) => (
              <option key={v} value={v}>{v}</option>
            ))}
          </select>
        </label>
      ) : null}
      {nextReadyNote ? (
        <p role="status" style={{ margin: '0 0 8px' }}>{nextReadyNote}</p>
      ) : null}

      <h3>{L.lateTasks} ({buckets.late.length})</h3>
      {buckets.late.length === 0 && !tasks.isLoading ? (
        <p className="web-muted">{L.noLateTasks}</p>
      ) : (
        renderGroups(lateGroups)
      )}

      <h3>{L.thingsToDoToday} ({buckets.today.length})</h3>
      {buckets.today.length === 0 && !tasks.isLoading ? (
        <p className="web-muted">{L.noTasksToday}</p>
      ) : (
        renderGroups(todayGroups)
      )}

      {queuedNote ? (
        <p className="web-muted" role="status">
          {queuedNote}
        </p>
      ) : null}
      {act.error ? (
        <p className="web-error" role="alert">
          {errorHint(act.error)}
        </p>
      ) : null}
      {markNotReady.error ? (
        <p className="web-error" role="alert">
          {errorHint(markNotReady.error)}
        </p>
      ) : null}
      {markReady.error ? (
        <p className="web-error" role="alert">
          {errorHint(markReady.error)}
        </p>
      ) : null}
    </section>
  );
}
