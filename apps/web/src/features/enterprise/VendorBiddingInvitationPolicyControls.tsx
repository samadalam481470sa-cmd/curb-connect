'use client';

import {
  SetVendorBiddingInvitationPolicy,
  VendorBiddingInvitationPolicy,
  VendorBiddingInvitationPolicyRevision,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { errorHint, isApiError } from '../../lib/api';
import { useApi } from '../../lib/session';

const path = '/v1/enterprise/vendors/bidding-invitation-policy';

export function VendorBiddingInvitationPolicyControls({ orgId }: { orgId: string }) {
  const { api } = useApi();
  const [open, setOpen] = useState(false);
  const [requested, setRequested] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const query = useQuery({
    queryKey: ['enterprise', orgId, 'vendor-bidding-invitation-policy'],
    queryFn: () => api.get(path, { schema: VendorBiddingInvitationPolicy }),
    enabled: open,
  });
  const policy = query.data;
  const change = useMutation({
    mutationFn: (input: z.infer<typeof SetVendorBiddingInvitationPolicy>) =>
      api.put(path, input, {
        schema: VendorBiddingInvitationPolicyRevision,
        ifMatch: policy?.revision ?? 0,
      }),
    onSuccess: async () => {
      setRequested(null);
      setNotice('Bidding invitation policy recorded.');
      await query.refetch();
    },
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!policy || requested === null || change.isPending) return;
    const form = new FormData(event.currentTarget);
    const reason = form.get('reason');
    const key = JSON.stringify([policy.revision, requested, reason]);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    setError('');
    setNotice('');
    try {
      await change.mutateAsync(
        SetVendorBiddingInvitationPolicy.parse({
          enabled: requested,
          reason,
          clientRequestId: attempt.current.id,
        }),
      );
    } catch (cause) {
      setRequested(null);
      setError(
        cause instanceof z.ZodError
          ? (cause.issues[0]?.message ?? 'Check the invitation policy.')
          : errorHint(cause),
      );
      if (isApiError(cause) && cause.status === 412) await query.refetch();
    }
  }

  return (
    <details
      className="enterprise-panel enterprise-stack"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Bidding invitation policy</summary>
      {open && query.isPending && <p role="status">Loading bidding invitation policy…</p>}
      {query.isError && (
        <>
          <p role="alert">{errorHint(query.error)}</p>
          <button type="button" onClick={() => void query.refetch()}>
            Retry bidding invitation policy
          </button>
        </>
      )}
      {policy && (
        <>
          <p>
            Invitations {policy.enabled ? 'enabled' : 'disabled'} ·{' '}
            {policy.inherited ? 'Default policy' : 'Company policy'}
          </p>
          <p>
            {policy.queuedInvitations} invitations queued · {policy.processingInvitations} in
            progress
          </p>
          <form
            aria-label="Bidding invitation policy"
            className="enterprise-stack"
            onSubmit={submit}
          >
            <label>
              <input
                type="checkbox"
                checked={requested ?? policy.enabled}
                disabled={change.isPending}
                onChange={(event) => setRequested(event.target.checked)}
              />
              Allow bidding invitations
            </label>
            {requested !== null && requested !== policy.enabled && (
              <>
                <p>
                  {requested
                    ? 'Qualified active vendors can receive new invitations.'
                    : 'Queued invitations cannot start while the policy is disabled. Invitations already in progress may finish.'}
                </p>
                <label>
                  Policy change reason
                  <textarea name="reason" minLength={5} maxLength={500} required />
                </label>
                <button type="submit" disabled={change.isPending}>
                  Save bidding invitation policy
                </button>
                <button
                  type="button"
                  disabled={change.isPending}
                  onClick={() => {
                    setRequested(null);
                    setError('');
                  }}
                >
                  Cancel invitation policy changes
                </button>
              </>
            )}
          </form>
          {notice && <p role="status">{notice}</p>}
          {error && <p role="alert">{error}</p>}
          {policy.revisions.length > 0 && (
            <ul aria-label="Bidding invitation policy history">
              {policy.revisions.map(({ id, revision, enabled, reason }) => (
                <li key={id}>
                  Revision {revision} · {enabled ? 'Enabled' : 'Disabled'} · {reason}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </details>
  );
}
