'use client';

import {
  DecideVendorQualification,
  VendorQualificationDecision,
  VendorQualificationDirectory,
  VendorQualificationReceipt,
  VendorQualificationWorkspace,
  VendorRiskDisposition,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { errorHint, isApiError } from '../../lib/api';
import { useApi } from '../../lib/session';
import { VendorCredentialReview } from './VendorCredentialReview';
import { VendorSuspensionForm } from './VendorSuspensionForm';

const root = '/v1/enterprise/vendors/onboarding';
const labels = {
  insurance: 'Insurance certificate',
  license: 'License',
  w9: 'W-9',
  safety: 'Safety credential',
};
const states = {
  pending: 'Pending qualification',
  approved: 'Approved',
  rejected: 'Rejected',
  review_due: 'Review due',
  suspended: 'Suspended',
  archived: 'Archived',
};
type Workspace = z.infer<typeof VendorQualificationWorkspace>;

export function VendorQualificationDesk({ orgId }: { orgId: string }) {
  const { api } = useApi();
  const [open, setOpen] = useState(false);
  const [vendorId, setVendorId] = useState('');
  const directory = useQuery({
    queryKey: ['enterprise', orgId, 'vendor-qualification-directory'],
    queryFn: () => api.get(root + '/qualifications', { schema: VendorQualificationDirectory }),
    enabled: open,
  });
  return (
    <details
      className="enterprise-panel enterprise-stack"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Vendor qualification review</summary>
      {open && directory.isPending && <p role="status">Loading vendor qualifications…</p>}
      {directory.isError && (
        <>
          <p role="alert">{errorHint(directory.error)}</p>
          <button type="button" onClick={() => void directory.refetch()}>
            Retry vendor list
          </button>
        </>
      )}
      {directory.data?.items.length === 0 && <p>No vendors have been invited for onboarding.</p>}
      {Boolean(directory.data?.items.length) && (
        <label>
          Vendor to review
          <select value={vendorId} onChange={(event) => setVendorId(event.target.value)}>
            <option value="">Choose a vendor</option>
            {directory.data?.items.map(({ id, legalName }) => (
              <option value={id} key={id}>
                {legalName}
              </option>
            ))}
          </select>
        </label>
      )}
      {open && vendorId && <VendorDecision key={vendorId} orgId={orgId} vendorId={vendorId} />}
    </details>
  );
}

export function VendorDecision({ orgId, vendorId }: { orgId: string; vendorId: string }) {
  const { api } = useApi();
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState('');
  const path = root + '/' + vendorId + '/qualification';
  const workspace = useQuery({
    queryKey: ['enterprise', orgId, vendorId, 'vendor-qualification'],
    queryFn: () => api.get(path, { schema: VendorQualificationWorkspace }),
  });

  if (workspace.isPending) return <p role="status">Loading vendor record…</p>;
  if (workspace.isError)
    return (
      <>
        <p role="alert">{errorHint(workspace.error)}</p>
        <button type="button" onClick={() => void workspace.refetch()}>
          Retry vendor record
        </button>
      </>
    );
  const record = workspace.data;
  return (
    <section className="enterprise-stack" aria-label={record.legalName + ' qualification'}>
      <h3>{record.legalName}</h3>
      <p>{states[record.status]}</p>
      {record.suspension && (
        <div aria-label="Suspension receipt">
          <p>{record.suspension.note}</p>
          {record.suspension.remediationPlan && <p>{record.suspension.remediationPlan}</p>}
          {record.suspension.reviewAt && (
            <p>Review {new Date(record.suspension.reviewAt).toLocaleString()}</p>
          )}
        </div>
      )}
      {(record.status === 'approved' || record.status === 'review_due') && (
        <VendorSuspensionForm
          vendorId={vendorId}
          revision={record.revision}
          onSaved={() => workspace.refetch()}
        />
      )}

      {notice && <p role="status">{notice}</p>}
      {record.profile ? (
        <>
          <p>
            Profile revision {record.profile.revision} ·{' '}
            {record.profile.trades.map(({ name }) => name).join(', ')}
          </p>
          <p>Service regions {record.profile.regions.map(({ name }) => name).join(', ')}</p>
        </>
      ) : (
        <p>The vendor needs to submit a profile.</p>
      )}
      <VendorCredentialReview orgId={orgId} vendorId={vendorId} />
      {record.profile && record.status !== 'archived' &&
        (editing ? (
          <DecisionForm
            vendorId={vendorId}
            path={path}
            record={record}
            onCancel={() => setEditing(false)}
            onSaved={async ({ decision }) => {
              setEditing(false);
              setNotice(
                decision === 'approved'
                  ? 'Vendor qualification approved. The vendor is now available for reviewed RFQ invitations.'
                  : 'Vendor qualification rejected. RFQ invitations are paused for this vendor.',
              );
              await workspace.refetch();
            }}
            onRefresh={() => workspace.refetch()}
          />
        ) : (
          <button
            type="button"
            onClick={() => {
              setEditing(true);
              setNotice('');
            }}
          >
            Record qualification decision
          </button>
        ))}
      {record.history.length > 0 && (
        <ul aria-label="Qualification decisions">
          {record.history.map((decision) => (
            <li key={decision.id}>
              <strong>
                {states[decision.decision]} · Revision {decision.revision}
              </strong>
              <p>{decision.note}</p>
              <p>
                {decision.reviewedCredentials
                  .map((item) => labels[item.type] + ' revision ' + item.revision)
                  .join(', ')}
              </p>
              {decision.nextReviewOn && <p>Next review {decision.nextReviewOn}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DecisionForm({
  vendorId,
  path,
  record,
  onCancel,
  onSaved,
  onRefresh,
}: {
  vendorId: string;
  path: string;
  record: Workspace;
  onCancel: () => void;
  onSaved: (receipt: z.infer<typeof VendorQualificationReceipt>) => Promise<void>;
  onRefresh: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const [decision, setDecision] = useState<z.infer<typeof VendorQualificationDecision>>('approved');
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const mutation = useMutation({
    mutationFn: (input: z.infer<typeof DecideVendorQualification>) =>
      api.post(path, input, { schema: VendorQualificationReceipt, ifMatch: record.revision }),
    onSuccess: onSaved,
  });
  const isCurrent = (item: Workspace['credentials'][number]) =>
    item.expiresOn === null || item.expiresOn >= record.effectiveOn;
  const missing = record.requiredCredentials.filter(
    (type) => !record.credentials.some((row) => row.type === type && isCurrent(row)),
  );
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutation.isPending || !record.profile) return;
    const fields = new FormData(event.currentTarget);
    const input = {
      vendorId,
      qualificationRevisionId: record.profile.id,
      decision,
      note: fields.get('note'),
      riskDisposition: fields.get('risk'),
      riskReviewReference: fields.get('riskReviewReference'),
      credentialIds: fields.getAll('credentials'),
    };
    const key = JSON.stringify([record.revision, input]);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    setError('');
    try {
      await mutation.mutateAsync(
        DecideVendorQualification.parse({ ...input, clientRequestId: attempt.current.id }),
      );
    } catch (cause) {
      setError(
        cause instanceof z.ZodError
          ? (cause.issues[0]?.message ?? 'Check the form.')
          : errorHint(cause),
      );
    }
  }
  return (
    <form className="enterprise-stack" onSubmit={submit}>
      <label>
        Qualification decision
        <select
          value={decision}
          onChange={(event) => setDecision(VendorQualificationDecision.parse(event.target.value))}
        >
          <option value="approved">Approve</option>
          <option value="rejected">Reject</option>
        </select>
      </label>
      <label>
        Risk review outcome
        <select name="risk" required defaultValue="">
          <option value="">Choose an outcome</option>
          {VendorRiskDisposition.options.map((value) => (
            <option key={value} value={value}>
              {value.replaceAll('_', ' ')}
            </option>
          ))}
        </select>
      </label>
      <label>
        Risk review reference
        <input name="riskReviewReference" minLength={5} maxLength={500} required />
      </label>
      <fieldset>
        <legend>Reviewed credential versions</legend>
        {record.credentials.map((item) => (
          <label key={item.credentialId}>
            <input
              type="checkbox"
              name="credentials"
              value={item.credentialId}
              disabled={decision === 'approved' && !isCurrent(item)}
            />
            {labels[item.type]} · Revision {item.revision}{' '}
            {item.expiresOn && '· Expires ' + item.expiresOn}
          </label>
        ))}
        {record.credentials.length === 0 && <p>No credential documents have been submitted.</p>}
      </fieldset>
      {decision === 'approved' && missing.length > 0 && (
        <p>
          Approval requires current{' '}
          {missing.map((type) => labels[type].toLowerCase()).join(' and ')}.
        </p>
      )}
      <label>
        Decision note
        <textarea name="note" minLength={5} maxLength={1000} required />
      </label>
      {error && <p role="alert">{error}</p>}
      {isApiError(mutation.error) && mutation.error.status === 412 && (
        <button type="button" onClick={() => void onRefresh()}>
          Load current qualification evidence
        </button>
      )}
      <button
        type="submit"
        disabled={mutation.isPending || (decision === 'approved' && missing.length > 0)}
      >
        {mutation.isPending ? 'Recording…' : 'Save qualification decision'}
      </button>
      <button type="button" disabled={mutation.isPending} onClick={onCancel}>
        Cancel decision
      </button>
    </form>
  );
}
