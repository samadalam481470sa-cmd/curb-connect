'use client';

import {
  ApproveRfqSiteVisitWaiver,
  RfqSiteVisitWaiver,
  RfqSiteVisitWaiverList,
  type RfqInvitation,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { errorHint } from '../../lib/api';
import { useApi } from '../../lib/session';

export function RfqSiteVisitWaivers({
  path,
  packageRevision,
  invitations,
  keyPrefix,
  onRefresh,
}: {
  path: string;
  packageRevision: number;
  invitations: z.infer<typeof RfqInvitation>[];
  keyPrefix: readonly unknown[];
  onRefresh: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const query = useQuery({
    queryKey: [...keyPrefix, 'site-visit-waivers'],
    queryFn: () => api.get(path, { schema: RfqSiteVisitWaiverList }),
    enabled: open,
  });
  const save = useMutation({
    mutationFn: (input: z.infer<typeof ApproveRfqSiteVisitWaiver>) =>
      api.post(path, input, { schema: RfqSiteVisitWaiver }),
  });
  const available = invitations.filter(({ id }) =>
    !query.data?.items.some(({ invitationId }) => invitationId === id),
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const input = { invitationId: fields.get('invitationId'), packageRevision, reason: fields.get('reason') };
    const key = JSON.stringify(input);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    setError('');
    setMessage('');
    const parsed = ApproveRfqSiteVisitWaiver.safeParse({ ...input, clientRequestId: attempt.current.id });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the waiver request.');
      return;
    }
    try {
      await save.mutateAsync(parsed.data);
      await query.refetch();
      form.reset();
      setMessage('Site visit waiver recorded.');
    } catch (cause) {
      setError(errorHint(cause));
      await onRefresh();
    }
  }

  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Site visit waivers</summary>
      {open && query.isPending && <p role="status">Loading site visit waivers…</p>}
      {query.isError && (
        <div role="alert">
          <p>{errorHint(query.error)}</p>
          <button type="button" onClick={() => void query.refetch()}>Retry waivers</button>
        </div>
      )}
      {query.data && (
        <>
          {query.data.items.length > 0 && (
            <ul aria-label="Recorded site visit waivers">
              {query.data.items.map((item) => (
                <li key={item.id}>
                  {invitations.find(({ id }) => id === item.invitationId)?.name}
                  {' · ' + item.reason}
                  {' · '}<time dateTime={item.approvedAt}>{new Date(item.approvedAt).toLocaleString()}</time>
                </li>
              ))}
            </ul>
          )}
          {available.length > 0 && (
            <form className="enterprise-form" aria-label="Approve site visit waiver" onSubmit={(event) => void submit(event)}>
              <label>
                Vendor invitation
                <select name="invitationId" defaultValue="" required disabled={save.isPending}>
                  <option value="">Choose a vendor invitation</option>
                  {available.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
              <label>
                Waiver reason
                <textarea name="reason" required minLength={3} maxLength={700} disabled={save.isPending} />
              </label>
              <button type="submit" disabled={save.isPending}>
                {save.isPending ? 'Saving waiver…' : 'Record site visit waiver'}
              </button>
              <button type="reset" disabled={save.isPending} onClick={() => setError('')}>
                Cancel
              </button>
            </form>
          )}
          {message && <p role="status">{message}</p>}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </details>
  );
}
