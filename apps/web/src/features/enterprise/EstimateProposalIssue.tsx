'use client';

import {
  IssueProjectEstimateProposal,
  ProjectProposalIssueOptions,
  ProjectProposalPacket,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { isApiError } from '../../lib/api';
import { useApi, useSession } from '../../lib/session';
import { estimatePrice } from './estimateDisplay';
import { SalesLeadFailure } from './EnterpriseSalesLeads';

type Packet = z.infer<typeof ProjectProposalPacket>;
type Options = z.infer<typeof ProjectProposalIssueOptions>;
type IssueInput = z.infer<typeof IssueProjectEstimateProposal>;

const deliveryMessages: Record<Packet['delivery'], string> = {
  not_connected:
    'Email is unavailable. You can copy the private proposal link for the selected contact.',
  queued: 'Queued for email delivery.',
  processing: 'The worker is sending the email.',
  confirmed: 'The email provider confirmed the send.',
  failed: 'The email could not be sent. Check the recipient and email connection.',
  unknown: 'The email provider outcome is unknown. Confirm delivery with the recipient.',
};

export function EstimateProposalIssue({
  path,
  selectionKey,
  revision,
  refresh,
}: {
  path: string;
  selectionKey: readonly unknown[];
  revision: number;
  refresh: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const visible = useSession().can('proposal:send');
  const cache = useQueryClient();
  const target = path + '/proposal';
  const key = [...selectionKey, path, 'issue-proposal'];
  const state = useQuery({
    queryKey: key,
    queryFn: () => api.get(target, { schema: ProjectProposalIssueOptions }),
    enabled: visible,
    refetchInterval: (query) =>
      ['queued', 'processing'].includes(query.state.data?.packet?.delivery ?? '') ? 3000 : false,
  });
  const attempt = useRef<{ fingerprint: string; id: string } | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const issue = useMutation({
    mutationFn: (input: IssueInput) =>
      api.post(target, input, { ifMatch: revision, schema: ProjectProposalPacket }),
    onSuccess: async (packet) => {
      cache.setQueryData(
        key,
        (previous: Options | undefined) => previous && { ...previous, packet },
      );
      await cache.invalidateQueries({ queryKey: key });
    },
  });
  if (!visible) return null;
  const current = state.data;
  const stale = Boolean(current && current.estimateVersion !== revision);
  const packet = current?.packet;
  const mayIssue = Boolean(current?.approvalId && current.recipients.length && !stale && !packet);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!mayIssue || issue.isPending) return;
    const form = new FormData(event.currentTarget);
    const draft = {
      approvalId: current?.approvalId,
      recipientId: form.get('recipient'),
      validUntil: form.get('validUntil'),
    };
    const fingerprint = JSON.stringify([revision, draft]);
    if (attempt.current?.fingerprint !== fingerprint)
      attempt.current = { fingerprint, id: crypto.randomUUID() };
    const parsed = IssueProjectEstimateProposal.safeParse({
      ...draft,
      clientRequestId: attempt.current.id,
    });
    if (!parsed.success) {
      setError('Choose a current recipient and a valid expiration date.');
      return;
    }
    setError('');
    issue.mutate(parsed.data);
  }

  async function reload() {
    await refresh();
    await state.refetch();
  }

  return (
    <details
      className="enterprise-stack"
      onToggle={(event) => {
        if (event.currentTarget.open) void state.refetch();
      }}
    >
      <summary>Send project proposal</summary>
      {state.isPending && <p role="status">Loading project proposal…</p>}
      {state.error && <SalesLeadFailure error={state.error} retry={() => void reload()} />}
      {stale && (
        <p role="status">
          The estimate version changed.{' '}
          <button type="button" onClick={() => void reload()}>
            Reload estimate and proposal
          </button>
        </p>
      )}
      {packet && (
        <section aria-label="Issued project proposal">
          <h4>{packet.number}</h4>
          <p>
            {packet.recipientName} · {estimatePrice(packet.totalMinor, packet.currency)} · Valid
            through {packet.validUntil}
          </p>
          <p role="status">{deliveryMessages[packet.delivery]}</p>
          {packet.acceptedAt && (
            <p>Accepted on {new Date(packet.acceptedAt).toLocaleDateString()}</p>
          )}
          <a href={target + '/pdf'} download>
            Download issued proposal PDF
          </a>
          {packet.accessUrl && (
            <div className="enterprise-form">
              <label>
                Private homeowner proposal link <input value={packet.accessUrl} readOnly />
              </label>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(packet.accessUrl!);
                    setCopied('Private link copied.');
                  } catch {
                    setCopied('Select and copy the private link from the field.');
                  }
                }}
              >
                Copy private link
              </button>
              {copied && <p role="status">{copied}</p>}
            </div>
          )}
        </section>
      )}
      {current && !packet && !current.approvalId && !stale && (
        <p>Approve customer-facing scope from current reviewed estimate pricing first.</p>
      )}
      {current?.approvalId && !packet && current.recipients.length === 0 && !stale && (
        <p>Grant the intended homeowner access to this project before sending.</p>
      )}
      {current?.approvalId && !packet && current.recipients.length > 0 && (
        <form className="enterprise-form" aria-label="Issue project proposal" onSubmit={submit}>
          <label>
            Authorized homeowner{' '}
            <select name="recipient" required defaultValue="">
              <option value="" disabled>
                Select a homeowner
              </option>
              {current.recipients.map(({ id, name }) => (
                <option value={id} key={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Valid through <input name="validUntil" type="date" min={current.companyDate} required />
          </label>
          {error && <p role="alert">{error}</p>}
          {issue.error && (
            <SalesLeadFailure
              error={issue.error}
              retry={
                isApiError(issue.error) && [409, 412].includes(issue.error.status)
                  ? () => void reload()
                  : () => issue.variables && issue.mutate(issue.variables)
              }
            />
          )}
          <button type="submit" disabled={!mayIssue || issue.isPending}>
            {issue.isPending ? 'Issuing…' : 'Issue and queue proposal delivery'}
          </button>
        </form>
      )}
    </details>
  );
}
