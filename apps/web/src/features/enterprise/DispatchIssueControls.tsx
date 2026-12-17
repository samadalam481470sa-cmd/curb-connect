'use client';

import { DispatchIssuePreview, DispatchIssueReceipt } from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { errorHint } from '../../lib/api';
import { useApi, useSession } from '../../lib/session';

const deliveryStatus = {
  queued: 'Email queued',
  processing: 'Email sending',
  confirmed: 'Email delivered to the provider',
  failed: 'Email delivery failed',
  unknown: 'Email delivery could not be confirmed',
  not_connected: 'Email provider unavailable',
};

export function DispatchIssueControls({ path }: { path: string }) {
  const { api } = useApi();
  const { orgId } = useSession();
  const [showDetails, setShowDetails] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef<{ connectionId: string; key: string } | null>(null);
  const query = useQuery({
    queryKey: ['enterprise', orgId, 'dispatch-issue', path],
    queryFn: () => api.get(path, { schema: DispatchIssuePreview }),
    enabled: showDetails,
    refetchInterval: (result) => {
      const status = result.state.data?.receipt?.delivery;
      return status === 'queued' || status === 'processing' ? 10_000 : false;
    },
  });
  const issue = useMutation({
    mutationFn: (input: { connectionId: string; templateRevision: number; key: string }) =>
      api.post(
        path,
        { connectionId: input.connectionId, templateRevision: input.templateRevision },
        {
          schema: DispatchIssueReceipt,
          idempotencyKey: input.key,
        },
      ),
    onSuccess: () => query.refetch(),
  });
  const preview = query.data;
  const resend = useMutation({
    mutationFn: (input: { reason: string; key: string }) =>
      api.post(
        path + '/delivery-attempts',
        { reason: input.reason },
        {
          schema: DispatchIssueReceipt,
          idempotencyKey: input.key,
        },
      ),
    onSuccess: () => query.refetch(),
  });
  const resent = useRef<{ reason: string; attempt: number; key: string } | null>(null);
  const receipt = preview?.receipt ?? issue.data;
  const canResend = receipt && receipt.delivery !== 'queued' && receipt.delivery !== 'processing';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || issue.isPending) return;
    const selected = new FormData(event.currentTarget).get('recipient');
    if (
      typeof selected !== 'string' ||
      !preview.recipients.some(({ connectionId }) => connectionId === selected)
    )
      return;
    if (attempt.current?.connectionId !== selected)
      attempt.current = { connectionId: selected, key: crypto.randomUUID() };
    setError('');
    try {
      await issue.mutateAsync({
        connectionId: selected,
        templateRevision: preview.templateRevision,
        key: attempt.current.key,
      });
    } catch (cause) {
      setError(errorHint(cause));
    }
  }

  async function submitResend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!receipt || resend.isPending) return;
    const reason = String(new FormData(event.currentTarget).get('reason')).trim();
    if (resent.current?.reason !== reason || resent.current.attempt !== receipt.attempt)
      resent.current = { reason, attempt: receipt.attempt, key: crypto.randomUUID() };
    setError('');
    try {
      await resend.mutateAsync({ reason, key: resent.current.key });
    } catch (cause) {
      setError(errorHint(cause));
    }
  }

  if (!showDetails)
    return (
      <button type="button" onClick={() => setShowDetails(true)}>
        Review job for sending
      </button>
    );

  return (
    <section className="enterprise-stack" aria-label="Send job confirmation">
      <h3>Send job</h3>
      {query.isPending && <p role="status">Checking the approved work order…</p>}
      {query.isError && (
        <p role="alert">
          {errorHint(query.error)}{' '}
          <button type="button" onClick={() => void query.refetch()}>
            Retry send preview
          </button>
        </p>
      )}
      {receipt && (
        <p role="status">
          Work order issued to {receipt.recipient.companyName} · {receipt.recipient.maskedEmail}
          {' · '}
          {deliveryStatus[receipt.delivery]}
        </p>
      )}
      {receipt?.contractorResponse && (
        <section aria-label="Contractor response">
          <p>
            {
              {
                accepted: 'Contractor accepted',
                declined: 'Contractor declined',
                change_requested: 'Contractor requested a change',
              }[receipt.contractorResponse.decision]
            }
          </p>
          {receipt.contractorResponse.reason && <p>{receipt.contractorResponse.reason}</p>}
        </section>
      )}
      {receipt?.contractorSchedule && (
        <section aria-label="Confirmed contractor schedule">
          <p>
            {receipt.contractorSchedule.crewName} confirmed for{' '}
            <time>{receipt.contractorSchedule.startsAt}</time> to{' '}
            <time>{receipt.contractorSchedule.endsAt}</time>
          </p>
        </section>
      )}
      {preview && !receipt && (
        <form className="enterprise-stack" aria-label="Confirm work-order send" onSubmit={submit}>
          <fieldset disabled={issue.isPending} className="enterprise-stack">
            <legend>Approved package</legend>
            <p>
              {preview.vendorName} · {preview.projectName}
            </p>
            <p>{preview.address}</p>
            <p>
              <time>{preview.requestedStartAt}</time> to <time>{preview.requestedEndAt}</time>
            </p>
            <p>
              Work order {preview.draftId} · Revision {preview.draftRevision}
            </p>
            <p>Purchase order {preview.purchaseOrderId}</p>
            <ul aria-label="Approved plan revisions">
              {preview.files.map((name, index) => (
                <li key={index}>{name}</li>
              ))}
            </ul>
            <label>
              Verified contractor recipient{' '}
              <select name="recipient" required>
                <option value="">Choose a recipient</option>
                {preview.recipients.map(({ connectionId, companyName, maskedEmail }) => (
                  <option key={connectionId} value={connectionId}>
                    {companyName} · {maskedEmail}
                  </option>
                ))}
              </select>
            </label>
            {preview.recipients.length === 0 && (
              <p>
                Connect an active contractor company with a verified owner to send this work order.
              </p>
            )}
            <button type="submit" disabled={preview.recipients.length === 0}>
              Send job
            </button>
          </fieldset>
        </form>
      )}
      {canResend && (
        <form
          aria-label="Resend work-order email"
          className="enterprise-stack"
          onSubmit={submitResend}
        >
          <label>
            Resend reason{' '}
            <input
              name="reason"
              minLength={5}
              maxLength={500}
              required
              disabled={resend.isPending}
            />
          </label>
          <button type="submit" disabled={resend.isPending}>
            Resend work-order email
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      <button
        type="button"
        disabled={issue.isPending || resend.isPending}
        onClick={() => setShowDetails(false)}
      >
        Back to work-order preview
      </button>
    </section>
  );
}
