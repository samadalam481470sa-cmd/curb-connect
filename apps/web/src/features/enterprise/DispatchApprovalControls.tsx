'use client';

import {
  DecideDispatchApproval,
  DispatchApproval,
  DispatchApprovalPolicies,
  DispatchApprovalPolicy,
  DispatchApprovalPolicyChange,
  DispatchChecklistOption,
  type RequestDispatchApproval,
  type DispatchDraft,
} from '@fieldline/contracts';
import { formatMinorUnits } from '@fieldline/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { errorHint } from '../../lib/api';
import { useApi, useSession } from '../../lib/session';
import { DispatchIssueControls } from './DispatchIssueControls';

const policyPath = '/v1/enterprise/dispatch-approval-policy';
const approvalResponse = z.object({
  approval: DispatchApproval.nullable(),
  checklists: z.array(DispatchChecklistOption),
});
type Decision = z.infer<typeof DecideDispatchApproval>;
type Draft = z.infer<typeof DispatchDraft>;
type PolicyChange = z.infer<typeof DispatchApprovalPolicyChange>;

const statuses = {
  pending_work_order: 'Awaiting purchasing review',
  pending_spend: 'Awaiting separate spending approval',
  approved: 'Approved',
  returned: 'Returned for correction',
};

export function DispatchApprovalControls({
  path,
  draft,
  includeCompensation,
}: {
  path: string;
  draft: Draft;
  includeCompensation: boolean;
}) {
  const { api } = useApi();
  const { me, orgId } = useSession();
  const [error, setError] = useState('');
  const [checklistTemplateId, setChecklistTemplateId] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const query = useQuery({
    queryKey: ['enterprise', orgId, 'dispatch-approval', path],
    queryFn: () => api.get(path, { schema: approvalResponse }),
  });
  const review = query.data?.approval;
  const request = useMutation({
    mutationFn: (input: z.infer<typeof RequestDispatchApproval>) =>
      api.post(path, input, { schema: DispatchApproval }),
    onSuccess: () => query.refetch(),
  });
  const decide = useMutation({
    mutationFn: (input: Decision) =>
      api.post(path + '/decisions', input, { schema: DispatchApproval }),
    onSuccess: () => query.refetch(),
  });
  const snapshot = draft.snapshot;
  const amount = formatMinorUnits(
    BigInt(review?.amountMinor ?? snapshot.purchaseOrder.amountMinor),
    review?.currency ?? snapshot.currency,
    me.user.locale,
  );

  function requestIdentifier(payload: object) {
    const key = JSON.stringify(payload);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    return attempt.current.id;
  }

  async function requestReview() {
    if (request.isPending) return;
    setError('');
    const chosen = query.data?.checklists.find(
      ({ templateId }) => templateId === checklistTemplateId,
    );
    const input = {
      includeCompensation,
      completionChecklist: chosen
        ? { templateId: chosen.templateId, revision: chosen.revision }
        : null,
    };
    try {
      await request.mutateAsync({ ...input, clientRequestId: requestIdentifier(input) });
    } catch (cause) {
      setError(errorHint(cause));
    }
  }

  async function submitDecision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!review?.canDecide || decide.isPending) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(event.currentTarget);
    const input = {
      step: review.status === 'pending_spend' ? 'spend' : 'work_order',
      outcome: submitter?.getAttribute('value'),
      reason: data.get('reason'),
    };
    setError('');
    try {
      await decide.mutateAsync(
        DecideDispatchApproval.parse({ ...input, clientRequestId: requestIdentifier(input) }),
      );
    } catch (cause) {
      setError(
        cause instanceof z.ZodError
          ? (cause.issues[0]?.message ?? 'Check the decision.')
          : errorHint(cause),
      );
    }
  }

  return (
    <section className="enterprise-stack" aria-label="Work-order approval">
      <h2>Work-order approval</h2>
      {query.isPending && <p role="status">Loading approval…</p>}
      {query.isError && (
        <p role="alert">
          {errorHint(query.error)}{' '}
          <button type="button" onClick={() => void query.refetch()}>
            Retry approval
          </button>
        </p>
      )}
      {query.isSuccess && (
        <>
          <dl>
            <dt>Revision</dt>
            <dd>{draft.revision}</dd>
            <dt>Purchase amount</dt>
            <dd>
              {amount} · {review?.currency ?? snapshot.currency}
            </dd>
            <dt>Scope</dt>
            <dd>{review?.scope ?? snapshot.assignment.scope}</dd>
            <dt>Requested window</dt>
            <dd>
              <time>{review?.requestedStartAt ?? snapshot.requestedStartAt}</time>
              {' to '}
              <time>{review?.requestedEndAt ?? snapshot.requestedEndAt}</time>
            </dd>
          </dl>
          {!review && (
            <>
              {query.data.checklists.length > 0 && (
                <label>
                  Completion checklist{' '}
                  <select
                    value={checklistTemplateId}
                    onChange={(event) => setChecklistTemplateId(event.target.value)}
                  >
                    <option value="">No checklist</option>
                    {query.data.checklists.map(({ templateId, name, revision }) => (
                      <option key={templateId} value={templateId}>
                        {name} · Revision {revision}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button
                type="button"
                disabled={request.isPending}
                onClick={() => void requestReview()}
              >
                {request.isPending ? 'Requesting approval…' : 'Request approval'}
              </button>
            </>
          )}
          {review && (
            <>
              <p role="status">{statuses[review.status]}</p>
              <p>
                Approval policy revision {review.policyRevision} ·{' '}
                {review.includeCompensation
                  ? 'Contractor compensation included'
                  : 'Contractor compensation omitted'}
              </p>
              {review.completionChecklist && (
                <p>
                  Completion checklist {review.completionChecklist.name} · Revision{' '}
                  {review.completionChecklist.revision}
                </p>
              )}
              <a href={path + '/artifact.pdf'} target="_blank" rel="noopener noreferrer">
                Open the PDF saved for approval
              </a>
              {review.status === 'approved' && (
                <DispatchIssueControls path={path.replace(/\/approval$/, '/issue')} />
              )}
              {review.decisions.length > 0 && (
                <ul aria-label="Approval history">
                  {review.decisions.map(({ step, outcome, reason }) => (
                    <li key={step}>
                      {step === 'spend' ? 'Spending approval' : 'Work-order review'} · {outcome} ·{' '}
                      {reason}
                    </li>
                  ))}
                </ul>
              )}
              {review.canDecide && (
                <form aria-label="Record a work-order decision" onSubmit={submitDecision}>
                  <fieldset disabled={decide.isPending} className="enterprise-stack">
                    <legend>Record decision</legend>
                    <label>
                      Decision reason{' '}
                      <textarea name="reason" minLength={5} maxLength={500} required />
                    </label>
                    <button type="submit" value="approved">
                      Approve
                    </button>
                    <button type="submit" value="returned">
                      Return for correction
                    </button>
                  </fieldset>
                </form>
              )}
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function DispatchApprovalPolicyControls({ orgId }: { orgId: string }) {
  const { api } = useApi();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const policy = useQuery({
    queryKey: ['enterprise', orgId, 'dispatch-approval-policy'],
    queryFn: () => api.get(policyPath, { schema: DispatchApprovalPolicies }),
    enabled: open,
  });
  const current = policy.data?.revisions[0];
  const save = useMutation({
    mutationFn: (input: PolicyChange) =>
      api.put(policyPath, input, {
        schema: DispatchApprovalPolicy,
        ifMatch: current?.revision ?? 0,
      }),
    onSuccess: async () => {
      setNotice('Approval policy updated.');
      await policy.refetch();
    },
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!policy.isSuccess || save.isPending) return;
    const fields = new FormData(event.currentTarget);
    setError('');
    setNotice('');
    try {
      await save.mutateAsync(
        DispatchApprovalPolicyChange.parse({
          separateSpendAboveMinor: Number(fields.get('amount')),
          reason: fields.get('reason'),
        }),
      );
    } catch (cause) {
      setError(
        cause instanceof z.ZodError
          ? (cause.issues[0]?.message ?? 'Check the policy.')
          : errorHint(cause),
      );
      await policy.refetch();
    }
  }

  return (
    <details
      className="enterprise-panel enterprise-stack"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Work-order approval policy</summary>
      {open && policy.isPending && <p role="status">Loading approval policy…</p>}
      {policy.isError && (
        <p role="alert">
          {errorHint(policy.error)}{' '}
          <button type="button" onClick={() => void policy.refetch()}>
            Retry policy
          </button>
        </p>
      )}
      {open && policy.isSuccess && (
        <>
          <p>A policy change requires pending approvals to be returned for a new review.</p>
          <form
            key={current?.revision ?? 0}
            aria-label="Work-order approval policy"
            onSubmit={submit}
          >
            <fieldset disabled={save.isPending} className="enterprise-stack">
              <legend>Separate spending approval</legend>
              <label>
                Require a separate approval above this amount in USD cents{' '}
                <input
                  name="amount"
                  type="number"
                  min="0"
                  step="1"
                  defaultValue={current?.separateSpendAboveMinor}
                  required
                />
              </label>
              <label>
                Reason <textarea name="reason" minLength={5} maxLength={500} required />
              </label>
              <button type="submit">Save approval policy</button>
            </fieldset>
          </form>
          {policy.data.revisions.length > 0 && (
            <ul aria-label="Work-order approval policy history">
              {policy.data.revisions.map(({ revision, separateSpendAboveMinor, reason }) => (
                <li key={revision}>
                  Revision {revision} ·{' '}
                  {formatMinorUnits(BigInt(separateSpendAboveMinor), 'USD', 'en-US')} · {reason}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
