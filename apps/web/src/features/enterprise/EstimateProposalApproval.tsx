'use client';

import {
  ApproveProjectEstimateProposal,
  ProjectProposalApproval,
  ProjectProposalApprovalStatus,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { isApiError } from '../../lib/api';
import { useApi, useSession } from '../../lib/session';
import { estimatePrice } from './estimateDisplay';
import { SalesLeadFailure } from './EnterpriseSalesLeads';

type ApprovalInput = z.infer<typeof ApproveProjectEstimateProposal>;

export function EstimateProposalApproval({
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
  const session = useSession();
  const cache = useQueryClient();
  const mayApprove = session.can('estimate:approve');
  const visible = mayApprove || session.can('enterprise_sales:intake');
  const target = path + '/proposal-approval';
  const key = [...selectionKey, path, 'proposal-approval'];
  const state = useQuery({
    queryKey: key,
    queryFn: () => api.get(target, { schema: ProjectProposalApprovalStatus }),
    enabled: visible,
  });
  const [allowanceIds, setAllowanceIds] = useState<string[]>([]);
  const [formError, setFormError] = useState('');
  const [attempt, setAttempt] = useState<{ hash: string; requestId: string } | null>(null);
  const save = useMutation({
    mutationFn: (input: ApprovalInput) =>
      api.post(target, input, { ifMatch: revision, schema: ProjectProposalApproval }),
    onSuccess: async (approved) => {
      cache.setQueryData(
        key,
        (previous: z.infer<typeof ProjectProposalApprovalStatus> | undefined) =>
          previous && { ...previous, approved },
      );
      await cache.invalidateQueries({ queryKey: key });
    },
  });
  if (!visible) return null;

  const status = state.data;
  const approved = status?.approved;
  const approvedScope = approved?.scope;
  const pricing = status?.pricing;
  const outdated = Boolean(status && status.estimateVersion !== revision);
  const canSubmit =
    mayApprove && status && !outdated && pricing && status.templates.length > 0 && !approved;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || save.isPending) return;
    const fields = new FormData(event.currentTarget);
    const paragraphs = (name: string) =>
      String(fields.get(name) ?? '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
    const input = {
      pricingCalculationId: pricing.id,
      title: fields.get('title'),
      templateRevisionId: fields.get('templateRevisionId'),
      inclusions: paragraphs('inclusions'),
      exclusions: paragraphs('exclusions'),
      allowances: allowanceIds.map((id) => ({
        label: fields.get('allowance-' + id),
        amountMinor: Number(fields.get('amount-' + id)),
      })),
      approvalReason: fields.get('reason'),
    };
    const hash = JSON.stringify([revision, input]);
    const requestId = attempt?.hash === hash ? attempt.requestId : crypto.randomUUID();
    const parsed = ApproveProjectEstimateProposal.safeParse({
      ...input,
      clientRequestId: requestId,
    });
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0];
      setFormError(
        field
          ? `Check ${String(field)} and enter the required values.`
          : 'Check the proposal fields.',
      );
      return;
    }
    setFormError('');
    setAttempt({ hash, requestId });
    save.mutate(parsed.data);
  }

  async function refreshProposal() {
    await refresh();
    await state.refetch();
  }

  return (
    <details className="enterprise-stack">
      <summary>Project proposal approval</summary>
      {state.isPending && <p role="status">Loading proposal approval…</p>}
      {state.error && <SalesLeadFailure error={state.error} retry={() => void refreshProposal()} />}
      {outdated && (
        <p role="status">
          The estimate has changed.{' '}
          <button type="button" onClick={() => void refreshProposal()}>
            Reload estimate and proposal
          </button>
        </p>
      )}
      {!outdated && approvedScope && (
        <section aria-label="Approved project proposal scope">
          <h4>{approvedScope.title}</h4>
          <p>Approved total {estimatePrice(approvedScope.totalMinor, approvedScope.currency)}</p>
          <h5>Included scope</h5>
          <ul>
            {approvedScope.inclusions.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
          {approvedScope.exclusions.length > 0 && (
            <>
              <h5>Exclusions</h5>
              <ul>
                {approvedScope.exclusions.map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
            </>
          )}
          {approvedScope.allowances.length > 0 && (
            <>
              <h5>Included allowances</h5>
              <ul>
                {approvedScope.allowances.map(({ label, amountMinor }, index) => (
                  <li key={index}>
                    {label} · {estimatePrice(amountMinor, approvedScope.currency)}
                  </li>
                ))}
              </ul>
            </>
          )}
          <p>Tax {estimatePrice(approvedScope.taxMinor, approvedScope.currency)}</p>
          <p>{approvedScope.taxTreatment}</p>
        </section>
      )}
      {status && !outdated && !approved && !pricing && (
        <p>Save reviewed pricing and approve the quantities on the latest estimate revision.</p>
      )}
      {status &&
        !outdated &&
        !approved &&
        pricing &&
        mayApprove &&
        status.templates.length === 0 && <p>Approve customer terms in Sales proposal templates.</p>}
      {status && !outdated && !approved && pricing && !mayApprove && (
        <p>Proposal scope is awaiting internal approval.</p>
      )}
      {mayApprove && status && pricing && status.templates.length > 0 && !approved && (
        <form
          className="enterprise-form"
          aria-label="Approve project proposal scope"
          onSubmit={submit}
        >
          <p>Reviewed total {estimatePrice(pricing.totalMinor, pricing.currency)}</p>
          <label>
            Proposal title <input name="title" required maxLength={180} />
          </label>
          <label>
            Approved customer terms{' '}
            <select name="templateRevisionId" required defaultValue="">
              <option value="" disabled>
                Select terms
              </option>
              {status.templates.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name} · Revision {template.revision}
                </option>
              ))}
            </select>
          </label>
          <label>
            Included scope, one item per line <textarea name="inclusions" required />
          </label>
          <label>
            Exclusions, one item per line <textarea name="exclusions" />
          </label>
          {allowanceIds.map((id, index) => (
            <fieldset key={id}>
              <legend>Included allowance {index + 1}</legend>
              <label>
                Allowance description <input name={'allowance-' + id} maxLength={700} required />
              </label>
              <label>
                Allowance in {pricing.currency} minor units{' '}
                <input
                  name={'amount-' + id}
                  type="number"
                  min="0"
                  max={Number.MAX_SAFE_INTEGER}
                  step="1"
                  required
                />
              </label>
              <button
                type="button"
                onClick={() => setAllowanceIds(allowanceIds.filter((entry) => entry !== id))}
              >
                Remove allowance {index + 1}
              </button>
            </fieldset>
          ))}
          {allowanceIds.length < 20 && (
            <button
              type="button"
              onClick={() => setAllowanceIds([...allowanceIds, crypto.randomUUID()])}
            >
              Add included allowance
            </button>
          )}
          <label>
            Internal approval reason{' '}
            <textarea name="reason" required minLength={3} maxLength={700} />
          </label>
          {formError && <p role="alert">{formError}</p>}
          {save.error && (
            <SalesLeadFailure
              error={save.error}
              retry={
                isApiError(save.error) && (save.error.status === 409 || save.error.status === 412)
                  ? () => void refreshProposal()
                  : () => save.variables && save.mutate(save.variables)
              }
            />
          )}
          <button type="submit" disabled={!canSubmit || save.isPending}>
            {save.isPending ? 'Approving…' : 'Approve proposal scope'}
          </button>
        </form>
      )}
    </details>
  );
}
