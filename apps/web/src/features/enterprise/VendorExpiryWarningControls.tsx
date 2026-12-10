'use client';

import {
  SetVendorExpiryWarningPolicy,
  VendorExpiryWarningPolicy,
  VendorExpiryWarningPolicyRevision,
  VendorExpiryWarningLeadDays,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { errorHint, isApiError } from '../../lib/api';
import { useApi } from '../../lib/session';

const path = '/v1/enterprise/vendors/expiry-warning-policy';

export function VendorExpiryWarningControls({ orgId }: { orgId: string }) {
  const { api } = useApi();
  const [open, setOpen] = useState(false);
  const [requested, setRequested] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const query = useQuery({
    queryKey: ['enterprise', orgId, 'vendor-expiry-warning-policy'],
    queryFn: () => api.get(path, { schema: VendorExpiryWarningPolicy }),
    enabled: open,
  });
  const policy = query.data;
  const change = useMutation({
    mutationFn: (input: z.infer<typeof SetVendorExpiryWarningPolicy>) =>
      api.put(path, input, {
        schema: VendorExpiryWarningPolicyRevision,
        ifMatch: policy?.revision ?? 0,
      }),
    onSuccess: async () => {
      setRequested(null);
      setNotice('Expiry warning policy recorded.');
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
        SetVendorExpiryWarningPolicy.parse({
          enabled: requested,
          reason,
          clientRequestId: attempt.current.id,
        }),
      );
    } catch (cause) {
      setRequested(null);
      setError(
        cause instanceof z.ZodError
          ? (cause.issues[0]?.message ?? 'Check the warning policy.')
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
      <summary>Credential expiry warnings</summary>
      {open && query.isPending && <p role="status">Loading expiry warning policy…</p>}
      {query.isError && (
        <>
          <p role="alert">{errorHint(query.error)}</p>
          <button type="button" onClick={() => void query.refetch()}>
            Retry warning policy
          </button>
        </>
      )}
      {policy && (
        <>
          <p>
            Warnings {policy.enabled ? 'enabled' : 'disabled'} ·{' '}
            {policy.inherited ? 'Default policy' : 'Company policy'}
          </p>
          <p>
            {policy.scheduledCount} queued · {VendorExpiryWarningLeadDays.join(', ')} days before
            expiry
          </p>
          <form
            aria-label="Credential expiry warning policy"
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
              Send credential expiry alerts
            </label>
            {requested !== null && requested !== policy.enabled && (
              <>
                <p>
                  {requested
                    ? 'Upcoming dates will be queued for authorized reviewers.'
                    : 'Queued alerts will be skipped while the policy is disabled.'}
                </p>
                <label>
                  Policy change reason
                  <textarea name="reason" minLength={5} maxLength={500} required />
                </label>
                <button type="submit" disabled={change.isPending}>
                  Save expiry warning policy
                </button>
                <button
                  type="button"
                  disabled={change.isPending}
                  onClick={() => {
                    setRequested(null);
                    setError('');
                  }}
                >
                  Cancel warning policy changes
                </button>
              </>
            )}
          </form>
          {notice && <p role="status">{notice}</p>}
          {error && <p role="alert">{error}</p>}
          {policy.revisions.length > 0 && (
            <ul aria-label="Expiry warning policy history">
              {policy.revisions.map(({ id, revision, enabled, reason }) => (
                <li key={id}>
                  Revision {revision} · {enabled ? 'Enabled' : 'Disabled'} · {reason}
                </li>
              ))}
            </ul>
          )}
          {policy.warnings.length > 0 && (
            <ul aria-label="Credential warning receipts">
              {policy.warnings.map((warning) => (
                <li key={warning.id}>
                  {warning.leadDays}-day warning · Expiry {warning.expiresOn} · {warning.status} ·{' '}
                  {new Date(warning.scheduledAt).toLocaleString()}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </details>
  );
}
