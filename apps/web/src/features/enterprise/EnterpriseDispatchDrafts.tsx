'use client';

import {
  DispatchDraft,
  DispatchDraftList,
  DispatchDraftOptions,
  DispatchWorkOrderPreview,
  SaveDispatchDraft,
} from '@fieldline/contracts';
import { formatMinorUnits } from '@fieldline/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { errorHint } from '../../lib/api';
import { useApi, useSession } from '../../lib/session';
import {
  DispatchApprovalControls,
  DispatchApprovalPolicyControls,
} from './DispatchApprovalControls';

type Draft = z.infer<typeof DispatchDraft>;
type Options = z.infer<typeof DispatchDraftOptions>;

function localInput(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function EnterpriseDispatchDrafts({ projectId }: { projectId: string }) {
  const session = useSession();
  const { api } = useApi();
  const scope = ['enterprise', session.orgId, 'dispatch-drafts', projectId];
  const allowed = Boolean(session.orgId && session.can('vendor_assignment:manage'));
  const path = `/v1/enterprise/projects/${projectId}/dispatch-drafts`;
  const [editing, setEditing] = useState<string | null>(null);
  const drafts = useQuery({
    queryKey: scope,
    queryFn: () => api.get(path, { schema: DispatchDraftList }),
    enabled: allowed,
  });
  const options = useQuery({
    queryKey: [...scope, 'options'],
    queryFn: () => api.get(path + '/options', { schema: DispatchDraftOptions }),
    enabled: allowed && editing !== null,
  });
  const current = drafts.data?.items.find(({ draftId }) => draftId === editing);
  return (
    <main className="enterprise-suite">
      <header className="enterprise-hero">
        <h1>Dispatch drafts</h1>
      </header>
      <nav className="enterprise-projectbar" aria-label="Dispatch navigation">
        <Link href="/enterprise/bids">Project bidding</Link>
        <Link href={'/enterprise/projects/' + projectId + '/dispatch/completions'}>
          Review completions
        </Link>
      </nav>
      {session.orgId && session.can('org:settings_update') && (
        <DispatchApprovalPolicyControls orgId={session.orgId} />
      )}
      {!allowed ? (
        <p className="enterprise-panel" role="alert">
          Dispatch drafts are unavailable for this account.
        </p>
      ) : (
        <section className="enterprise-panel enterprise-stack">
          {drafts.isPending && <p role="status">Loading dispatch drafts…</p>}
          {drafts.isError && (
            <p role="alert">
              {errorHint(drafts.error)}{' '}
              <button type="button" onClick={() => void drafts.refetch()}>
                Retry drafts
              </button>
            </p>
          )}
          {drafts.isSuccess && (
            <>
              {!drafts.data.items.length && <p>No dispatch drafts for this project.</p>}
              {drafts.data.items.length > 0 && (
                <ul aria-label="Work-order drafts" className="enterprise-stack">
                  {drafts.data.items.map((draft) => (
                    <li key={draft.draftId}>
                      <button type="button" onClick={() => setEditing(draft.draftId)}>
                        Open {draft.snapshot.assignment.vendorName} ·{' '}
                        {draft.snapshot.assignment.tradeName} · Revision {draft.revision}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {editing === null && (
                <button type="button" onClick={() => setEditing('new')}>
                  Create dispatch draft
                </button>
              )}
            </>
          )}
          {editing !== null && options.isPending && (
            <p role="status">Loading approved dispatch sources…</p>
          )}
          {editing !== null && options.isError && (
            <p role="alert">
              {errorHint(options.error)}{' '}
              <button type="button" onClick={() => void options.refetch()}>
                Retry dispatch sources
              </button>
            </p>
          )}
          {current && (
            <WorkOrderPreviews
              key={current.draftId + current.revision}
              path={path}
              draft={current}
            />
          )}
          {editing !== null && options.isSuccess && (
            <DispatchDraftForm
              key={editing + ':' + (current?.revision ?? 0)}
              path={path}
              scope={scope}
              options={options.data}
              draft={current}
              onDone={() => setEditing(null)}
            />
          )}
        </section>
      )}
    </main>
  );
}

function WorkOrderPreviews({ path, draft }: { path: string; draft: Draft }) {
  const { api } = useApi();
  const [includeCompensation, setIncludeCompensation] = useState(true);
  const [emailOpen, setEmailOpen] = useState(false);
  const revisionPath = `${path}/${draft.draftId}/revisions/${draft.revision}`;
  const previewPath = revisionPath + '/preview';
  const option = includeCompensation ? 'true' : 'false';
  const preview = useQuery({
    queryKey: ['enterprise', 'work-order-preview', previewPath, option],
    queryFn: () =>
      api.get(previewPath, {
        schema: DispatchWorkOrderPreview,
        query: { includeCompensation: option },
      }),
    enabled: emailOpen,
  });
  return (
    <div className="enterprise-stack" aria-label="Work-order previews">
      <label>
        <input
          type="checkbox"
          checked={includeCompensation}
          onChange={(event) => setIncludeCompensation(event.target.checked)}
        />{' '}
        Include contractor compensation
      </label>
      <a
        href={previewPath + '.pdf?includeCompensation=' + option}
        target="_blank"
        rel="noopener noreferrer"
      >
        Preview PDF
      </a>
      <button
        type="button"
        aria-expanded={emailOpen}
        onClick={() => setEmailOpen((value) => !value)}
      >
        Preview email
      </button>
      <DispatchApprovalControls
        path={revisionPath + '/approval'}
        draft={draft}
        includeCompensation={includeCompensation}
      />
      {emailOpen && preview.isPending && <p role="status">Loading email preview…</p>}
      {emailOpen && preview.isError && (
        <p role="alert">
          {errorHint(preview.error)}{' '}
          <button type="button" onClick={() => void preview.refetch()}>
            Retry email preview
          </button>
        </p>
      )}
      {emailOpen && preview.data && (
        <section aria-label="Work-order email preview">
          <p>Recipient {preview.data.recipientEmail}</p>
          <p>Subject {preview.data.subject}</p>
          <div style={{ whiteSpace: 'pre-wrap' }}>{preview.data.body}</div>
        </section>
      )}
    </div>
  );
}

function DispatchDraftForm({
  path,
  scope,
  options,
  draft,
  onDone,
}: {
  path: string;
  scope: unknown[];
  options: Options;
  draft?: Draft;
  onDone: () => void;
}) {
  const { api } = useApi();
  const queries = useQueryClient();
  const { me } = useSession();
  const money = (value: string | number) =>
    formatMinorUnits(BigInt(value), options.currency, me.user.locale);
  const snapshot = draft?.snapshot;
  const [assignmentId, setAssignment] = useState(snapshot?.assignment.id ?? '');
  const [orderId, setOrder] = useState(snapshot?.purchaseOrder.id ?? '');
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const assignment = options.assignments.find(({ id }) => id === assignmentId);
  const orders = options.purchaseOrders.filter(({ vendorId }) => vendorId === assignment?.vendorId);
  const order = orders.find(({ id }) => id === orderId);
  const matchingLots = options.lots.filter(
    ({ address }) => order && address.trim().toLowerCase() === order.address.trim().toLowerCase(),
  );
  const save = useMutation({
    mutationFn: (data: z.infer<typeof SaveDispatchDraft>) =>
      api.post(draft ? path + '/' + draft.draftId : path, data, {
        schema: DispatchDraft,
        ifMatch: draft?.revision,
      }),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: scope });
      onDone();
    },
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!order || save.isPending) return;
    const raw = new FormData(event.currentTarget);
    const start = Date.parse(String(raw.get('start')));
    const end = Date.parse(String(raw.get('end')));
    const input = {
      assignmentId,
      purchaseOrderId: order.id,
      purchaseOrderRevision: order.revision,
      lotId: raw.get('lot'),
      planRevisionIds: raw.getAll('plans'),
      requestedStartAt: Number.isFinite(start) ? new Date(start).toISOString() : '',
      requestedEndAt: Number.isFinite(end) ? new Date(end).toISOString() : '',
      siteContact: { name: raw.get('siteName'), phone: raw.get('sitePhone') },
      safetyInstructions: raw.get('safety'),
    };
    const key = JSON.stringify([draft?.revision, input]);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    const parsed = SaveDispatchDraft.safeParse({ ...input, clientRequestId: attempt.current.id });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the dispatch selections.');
      return;
    }
    setError('');
    try {
      await save.mutateAsync(parsed.data);
    } catch (cause) {
      setError(errorHint(cause));
    }
  }
  return (
    <form aria-label="Dispatch draft" className="enterprise-stack" onSubmit={submit}>
      <fieldset disabled={save.isPending} className="enterprise-stack">
        <legend>{draft ? 'Edit dispatch draft' : 'New dispatch draft'}</legend>
        <label>
          Vendor and trade assignment
          <select
            value={assignmentId}
            onChange={(event) => {
              setAssignment(event.target.value);
              setOrder('');
            }}
            required
          >
            <option value="">Choose a qualified assignment</option>
            {options.assignments.map(({ id, vendorName, tradeName }) => (
              <option key={id} value={id}>
                {vendorName} · {tradeName}
              </option>
            ))}
          </select>
        </label>
        {assignment && (
          <p>
            Approved trade scope revision {assignment.scopeRevision} · {assignment.scope}
          </p>
        )}
        <label>
          Issued purchase order
          <select value={orderId} onChange={(event) => setOrder(event.target.value)} required>
            <option value="">Choose an issued purchase order</option>
            {orders.map(({ id, title, revision }) => (
              <option key={id} value={id}>
                {title} · Revision {revision}
              </option>
            ))}
          </select>
        </label>
        {order && <p>Issued purchase order · {money(order.amountMinor)}</p>}
        {options.budget ? (
          <p>
            Approved budget revision {options.budget.version} · Committed{' '}
            {money(options.budget.committedMinor)} · Remaining{' '}
            {money(options.budget.remainingMinor)}
          </p>
        ) : (
          <p>No approved purchase budget is available for this project.</p>
        )}
        <label>
          Lot and property address
          <select
            key={orderId}
            name="lot"
            defaultValue={snapshot?.purchaseOrder.id === orderId ? snapshot.lot.id : ''}
            required
          >
            <option value="">Choose a matching property address</option>
            {matchingLots.map(({ id, address, lotNumber }) => (
              <option key={id} value={id}>
                Lot {lotNumber} · {address}
              </option>
            ))}
          </select>
        </label>
        {order && !matchingLots.length && (
          <p>
            No lot matches this purchase order.{' '}
            <Link href="/land-management">Open Land Management</Link>
          </p>
        )}
        <label>
          Requested start{' '}
          <input
            name="start"
            type="datetime-local"
            defaultValue={localInput(snapshot?.requestedStartAt)}
            required
          />
        </label>
        <label>
          Requested end{' '}
          <input
            name="end"
            type="datetime-local"
            defaultValue={localInput(snapshot?.requestedEndAt)}
            required
          />
        </label>
        <label>
          Site contact{' '}
          <input
            name="siteName"
            defaultValue={snapshot?.siteContact.name}
            required
            maxLength={120}
          />
        </label>
        <label>
          Site contact phone{' '}
          <input
            name="sitePhone"
            type="tel"
            defaultValue={snapshot?.siteContact.phone}
            required
            maxLength={40}
          />
        </label>
        <label>
          Safety instructions{' '}
          <textarea
            name="safety"
            defaultValue={snapshot?.safetyInstructions}
            required
            maxLength={3000}
          />
        </label>
        <fieldset>
          <legend>Approved plan revisions</legend>
          {options.plans.map(({ id, filename, revision }) => (
            <label key={id}>
              <input
                type="checkbox"
                name="plans"
                value={id}
                defaultChecked={snapshot?.plans.some((plan) => plan.id === id)}
              />
              {filename} · Revision {revision}
            </label>
          ))}
        </fieldset>
        <button type="submit" disabled={!order || !matchingLots.length || !options.plans.length}>
          Save dispatch draft
        </button>
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        {error && <p role="alert">{error}</p>}
      </fieldset>
    </form>
  );
}
