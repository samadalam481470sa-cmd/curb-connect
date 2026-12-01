'use client';

import { ChangeRfqReminderPolicy, RfqReminderList, RfqReminderPolicy, RfqReminderPolicyRevision, type RfqInvitation } from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { errorHint } from '../../lib/api';
import { useApi } from '../../lib/session';
import { rfqDeliveryLabels } from './RfqDeliveryControls';

export function RfqReminderHistory({
  path,
  invitations,
  keyPrefix,
}: {
  path: string;
  invitations: z.infer<typeof RfqInvitation>[];
  keyPrefix: readonly unknown[];
}) {
  const { api } = useApi();
  const [open, setOpen] = useState(false);
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const policy = useQuery({
    queryKey: [...keyPrefix, 'reminder-policy'],
    queryFn: () => api.get(path + '/reminder-policy', { schema: RfqReminderPolicy }),
    enabled: open,
  });
  const save = useMutation({
    mutationFn: (input: z.infer<typeof ChangeRfqReminderPolicy>) =>
      api.put(path + '/reminder-policy', input, { schema: RfqReminderPolicyRevision }),
  });
  const query = useQuery({
    queryKey: [...keyPrefix, 'reminders'],
    queryFn: () => api.get(path + '/reminders', { schema: RfqReminderList }),
    enabled: open,
  });

  async function changePolicy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!policy.data || wanted === null || save.isPending) return;
    const form = event.currentTarget;
    const input = {
      enabled: wanted,
      expectedRevision: policy.data.revision,
      reason: new FormData(form).get('reason'),
    };
    const key = JSON.stringify(input);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    const parsed = ChangeRfqReminderPolicy.safeParse({ ...input, clientRequestId: attempt.current.id });
    setError('');
    setMessage('');
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the reminder policy.');
      return;
    }
    try {
      await save.mutateAsync(parsed.data);
      await Promise.all([policy.refetch(), query.refetch()]);
      form.reset();
      setMessage('Reminder policy recorded.');
    } catch (cause) {
      setError(errorHint(cause));
      await policy.refetch();
    } finally {
      setWanted(null);
    }
  }

  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Deadline reminders</summary>
      {open && policy.isPending && <p role="status">Loading reminder policy…</p>}
      {policy.isError && (
        <div role="alert">
          <p>{errorHint(policy.error)}</p>
          <button type="button" onClick={() => void policy.refetch()}>Retry policy</button>
        </div>
      )}
      {policy.data && (
        <>
          <p>{policy.data.enabled ? 'Reminders enabled' : 'Reminders disabled'}</p>
          {policy.data.collecting && (
            <form className="enterprise-form" aria-label="Change deadline reminder policy" onSubmit={(event) => void changePolicy(event)}>
              <label>
                <input
                  type="checkbox"
                  checked={wanted ?? policy.data.enabled}
                  onChange={(event) => setWanted(event.target.checked)}
                  disabled={save.isPending}
                /> Send reminders before the deadline
              </label>
              {wanted !== null && wanted !== policy.data.enabled && (
                <>
                  <p>{wanted
                    ? 'Future messages are scheduled for invitations that still have time for a reminder.'
                    : 'Scheduled messages will be skipped while this policy is disabled.'}</p>
                  <label>Reason <textarea name="reason" required minLength={3} maxLength={700} disabled={save.isPending} /></label>
                  <button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save reminder policy'}</button>
                  <button type="button" disabled={save.isPending} onClick={() => setWanted(null)}>Cancel</button>
                </>
              )}
            </form>
          )}
          {message && <p role="status">{message}</p>}
          {error && <p role="alert">{error}</p>}
          {policy.data.history.length > 0 && (
            <ul aria-label="Reminder policy history">
              {policy.data.history.map(({ id, enabled, reason, revision }) => (
                <li key={id}>Revision {revision} · {enabled ? 'Enabled' : 'Disabled'} · {reason}</li>
              ))}
            </ul>
          )}
        </>
      )}
      {open && query.isPending && <p role="status">Loading deadline reminders…</p>}
      {query.isError && (
        <div role="alert">
          <p>{errorHint(query.error)}</p>
          <button type="button" onClick={() => void query.refetch()}>Retry reminders</button>
        </div>
      )}
      {query.data?.items.length === 0 && <p>No reminders scheduled for these invitations.</p>}
      {Boolean(query.data?.items.length) && (
        <ul aria-label="Scheduled reminder receipts">
          {query.data?.items.map((row) => {
            const format = new Intl.DateTimeFormat(undefined, {
              dateStyle: 'medium', timeStyle: 'short', timeZone: row.timezone,
            });
            const status = row.status === 'queued' ? 'Scheduled' : row.status === 'skipped'
              ? 'Skipped' : rfqDeliveryLabels[row.status];
            return (
              <li key={row.id}>
                {invitations.find(({ id }) => id === row.invitationId)?.name}
                {' · ' + status + ' · '}
                <time dateTime={row.scheduledAt}>{format.format(new Date(row.scheduledAt))}</time>
                {' ' + row.timezone}
              </li>
            );
          })}
        </ul>
      )}
    </details>
  );
}
