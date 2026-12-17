'use client';

import {
  DispatchFieldAction,
  DispatchFieldJournal,
  RecordDispatchFieldAction,
} from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { createApiClient, errorHint } from '../../lib/api';
import { fieldSender, submitOrQueue } from '../../lib/offline/fieldWrites';
import { useOnlineStatus } from '../../lib/offline/online';
import { getOutbox } from '../../lib/offline/outbox';
import { useMe } from '../../lib/session';
import { DispatchCompletionControls } from './DispatchCompletionControls';
import { DispatchFieldPhotos } from './DispatchFieldPhotos';

const api = createApiClient();
type FieldAction = z.infer<typeof RecordDispatchFieldAction>['action'];
const titles = {
  start: 'Start task',
  add_note: 'Add note',
  block: 'Mark blocked',
  resolve_blocker: 'Resolve blocker',
};
const detailLabels = {
  add_note: 'Note',
  block: 'Blocker details',
  resolve_blocker: 'Resolution details',
};
const statuses = { not_started: 'Ready to start', in_progress: 'In progress', blocked: 'Blocked' };

export function DispatchFieldJournalControls({ reservationId }: { reservationId: string }) {
  const path = '/v1/portal/vendor/dispatch-field/' + reservationId + '/actions';
  const me = useMe();
  const userId = me.data?.user.id;
  const orgId = me.data?.activeOrgId;
  const online = useOnlineStatus();
  const outbox = getOutbox();
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<FieldAction | null>(null);
  const [pending, setPending] = useState(false);
  const [waiting, setWaiting] = useState(0);
  const [failed, setFailed] = useState(0);
  const [error, setError] = useState('');
  const query = useQuery({
    queryKey: ['portal', orgId, userId, 'dispatch-field-journal', reservationId],
    queryFn: () => api.get(path, { schema: DispatchFieldJournal }),
    enabled: Boolean(open && userId && orgId),
    gcTime: 0,
    retry: false,
  });
  const refetch = query.refetch;

  useEffect(() => {
    if (!userId || !orgId || !open) return;
    const scope = { userId, orgId };
    let cancelled = false;
    const refresh = async () => {
      const entries = (await outbox.list(scope)).filter((item) => item.path === path);
      if (cancelled) return;
      setFailed(entries.filter((item) => item.status === 'failed').length);
      setWaiting(entries.filter((item) => item.status !== 'failed').length);
    };
    void refresh();
    const unsubscribe = outbox.subscribe(() => void refresh());
    if (online) {
      void outbox.flush(scope, fieldSender(api)).then((result) => {
        if (!cancelled && result.sent.length > 0) void refetch();
      });
    }
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [online, open, orgId, outbox, path, refetch, userId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const revision = query.data?.revision;
    if (!action || revision === undefined || !orgId || !userId || pending || waiting > 0) return;
    const note = new FormData(event.currentTarget).get('note');
    const parsed = RecordDispatchFieldAction.safeParse({
      action,
      ...(action !== 'start' ? { note } : {}),
      actorUserId: userId,
      contractorOrgId: orgId,
      clientRequestId: crypto.randomUUID(),
      deviceRecordedAt: new Date().toISOString(),
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the action details.');
      return;
    }
    setPending(true);
    setError('');
    try {
      const result = await submitOrQueue({
        scope: { userId, orgId },
        kind: 'dispatch_field_action',
        label: 'Work-order update',
        method: 'POST',
        path,
        body: parsed.data,
        ifMatch: revision,
        send: (idempotencyKey) =>
          api.post(path, parsed.data, {
            schema: DispatchFieldAction,
            idempotencyKey,
            ifMatch: revision,
          }),
      });
      setAction(null);
      if (!result.queued) await query.refetch();
    } catch (cause) {
      setError(errorHint(cause));
      if (online) await query.refetch();
    } finally {
      setPending(false);
    }
  }

  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Task updates</summary>
      {open && query.isPending && <p role="status">Loading task status…</p>}
      {open && query.isError && <p role="alert">{errorHint(query.error)}</p>}
      {waiting > 0 && <p role="status">{waiting} queued on this device.</p>}
      {failed > 0 && <p role="alert">{failed} queued updates need review in the sync queue.</p>}
      {query.data && (
        <>
          <p role="status">{statuses[query.data.status]}</p>
          {query.data.items.some((item) => item.note) && (
            <ul aria-label="Recorded field updates">
              {query.data.items
                .filter((item) => item.note)
                .map((item) => (
                  <li key={item.id}>
                    {item.note} · <time>{item.recordedAt}</time>
                  </li>
                ))}
            </ul>
          )}
          {action ? (
            <form aria-label={titles[action]} onSubmit={submit}>
              <fieldset disabled={pending}>
                {action !== 'start' && (
                  <label>
                    {detailLabels[action]}{' '}
                    <textarea
                      name="note"
                      required
                      minLength={action === 'add_note' ? 1 : 5}
                      maxLength={2000}
                    />
                  </label>
                )}
                <button type="submit">{titles[action]}</button>
                <button type="button" onClick={() => setAction(null)}>
                  Cancel
                </button>
              </fieldset>
            </form>
          ) : (
            <fieldset disabled={waiting > 0 || pending}>
              <legend>Record work</legend>
              {query.data.status === 'not_started' && (
                <button type="button" onClick={() => setAction('start')}>
                  Start task
                </button>
              )}
              {query.data.status !== 'not_started' && (
                <button type="button" onClick={() => setAction('add_note')}>
                  Add note
                </button>
              )}
              {query.data.status === 'in_progress' && (
                <button type="button" onClick={() => setAction('block')}>
                  Mark blocked
                </button>
              )}
              {query.data.status === 'blocked' && (
                <button type="button" onClick={() => setAction('resolve_blocker')}>
                  Resolve blocker
                </button>
              )}
            </fieldset>
          )}
        </>
      )}
      {query.data && query.data.status !== 'not_started' && (
        <>
          <DispatchFieldPhotos
            reservationId={reservationId}
            journalRevision={query.data.revision}
          />
          <DispatchCompletionControls
            reservationId={reservationId}
            journalRevision={query.data.revision}
          />
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
