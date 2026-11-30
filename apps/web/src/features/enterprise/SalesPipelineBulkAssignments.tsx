'use client';

import {
  AssignSalesPipelineBatch,
  MAX_SALES_ASSIGNMENT_BATCH,
  SalesLeadAssignmentOptions,
  SalesPipelineBatchAssignment,
  type SalesPipelineLead,
} from '@fieldline/contracts';
import { useMutation, useQueries } from '@tanstack/react-query';
import { useRef, useState, type ReactNode } from 'react';
import type { z } from 'zod';
import { orgKey, useApi, useSession } from '../../lib/session';
import { SalesLeadFailure } from './EnterpriseSalesLeads';

type Lead = z.infer<typeof SalesPipelineLead>;
type SelectedLead = Pick<Lead, 'id' | 'name' | 'revision'>;
type Selection = {
  permit: boolean;
  disabled: boolean;
  canSelectMore: boolean;
  selected: ReadonlyMap<string, SelectedLead>;
  toggle: (lead: SelectedLead, checked: boolean) => void;
};
const batch = '/v1/enterprise/sales/pipeline/assignments/batch';
const leads = '/v1/enterprise/sales/leads/';

export function SalesPipelineBulkAssignments({
  visible,
  children,
  onAssigned,
}: {
  visible: Lead[];
  children: (selection: Selection) => ReactNode;
  onAssigned: () => void;
}) {
  const { api } = useApi();
  const session = useSession();
  const permit = session.can('enterprise_sales:manage') && session.can('enterprise_sales:intake');
  const [selected, select] = useState<ReadonlyMap<string, SelectedLead>>(new Map());
  const [review, setReview] = useState(false);
  const [mode, setMode] = useState<'direct' | 'round_robin'>('direct');
  const [ownerId, setOwnerId] = useState('');
  const [notice, setNotice] = useState('');
  const receipt = useRef<{ signature: string; ids: string[] } | undefined>(undefined);
  const reviewed = [...selected.values()];
  const choices = useQueries({
    queries: reviewed.map(({ id }) => ({
      queryKey: orgKey(session.orgId, 'enterprise', 'pipeline-batch-eligibility', id),
      enabled: permit && review,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.get(leads + id + '/assignments', { schema: SalesLeadAssignmentOptions, signal }),
      refetchOnMount: 'always',
    })),
  });
  const save = useMutation({
    mutationFn: (body: z.infer<typeof AssignSalesPipelineBatch>) =>
      api.post(batch, body, { schema: SalesPipelineBatchAssignment }),
    onSuccess: onAssigned,
  });
  const loading =
    review &&
    choices.some(
      (choice) => choice.isPending || (choice.isFetching && !choice.isFetchedAfterMount),
    );
  const available = new Map(
    choices.flatMap(
      ({ data }) => data?.candidates.map((owner) => [owner.id, owner] as const) ?? [],
    ),
  );
  const roundRobin = choices.some(
    ({ data }) => data && data.roundRobinEnabled && data.candidates.length,
  );
  const eligible = mode === 'round_robin' ? roundRobin : available.has(ownerId);
  const locked = save.isPending || Boolean(save.data);
  function update(next: ReadonlyMap<string, SelectedLead>) {
    select(next);
    setReview(false);
    save.reset();
    setNotice('');
  }
  const activeVisible = visible.filter(
    ({ stage }) => !['lost', 'project_created'].includes(stage.key),
  );
  const visibleSelected = activeVisible.filter(({ id }) => selected.has(id)).length;
  const canSelectMore = selected.size < MAX_SALES_ASSIGNMENT_BATCH;
  const actions = permit && (activeVisible.length > 0 || selected.size > 0);
  return (
    <>
      {actions && (
        <div className="enterprise-stack" aria-label="Bulk sales assignment">
          <div className="enterprise-media-toolbar">
            <button
              type="button"
              disabled={
                locked ||
                !activeVisible.length ||
                !canSelectMore ||
                visibleSelected === activeVisible.length
              }
              onClick={() => {
                const next = new Map(selected);
                for (const lead of activeVisible) {
                  if (next.size >= MAX_SALES_ASSIGNMENT_BATCH) break;
                  if (!next.has(lead.id)) next.set(lead.id, lead);
                }
                update(next);
              }}
            >
              Select visible leads
            </button>
            <button
              type="button"
              disabled={save.isPending || selected.size === 0}
              onClick={() => update(new Map())}
            >
              Clear selection
            </button>
            <span aria-live="polite">
              {selected.size} of {MAX_SALES_ASSIGNMENT_BATCH} selected
            </span>
            <button
              type="button"
              disabled={locked || selected.size === 0 || review}
              onClick={() => setReview(true)}
            >
              Review bulk assignment
            </button>
          </div>
          {review && (
            <form
              className="enterprise-form"
              aria-label="Review bulk sales assignment"
              onSubmit={(event) => {
                event.preventDefault();
                if (!eligible || loading || locked) return;
                const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
                const operation =
                  mode === 'direct'
                    ? { mode, ownerMembershipId: ownerId, reason }
                    : { mode, reason };
                const signature = JSON.stringify([
                  operation,
                  reviewed.map(({ id, revision }) => [id, revision]),
                ]);
                if (receipt.current?.signature !== signature)
                  receipt.current = {
                    signature,
                    ids: reviewed.map(() => crypto.randomUUID()),
                  };
                const parsed = AssignSalesPipelineBatch.safeParse({
                  ...operation,
                  rows: reviewed.map(({ id, revision }, index) => ({
                    leadId: id,
                    revision,
                    clientRequestId: receipt.current?.ids[index],
                  })),
                });
                if (!parsed.success) {
                  setNotice(parsed.error.issues[0]?.message ?? 'Review the assignment fields.');
                  return;
                }
                setNotice('');
                save.mutate(parsed.data);
              }}
            >
              <label>
                Assignment method
                <select
                  value={mode}
                  disabled={locked || loading}
                  onChange={(event) => {
                    setMode(event.currentTarget.value as typeof mode);
                    save.reset();
                  }}
                >
                  <option value="direct">Choose salesperson</option>
                  <option value="round_robin">Round robin</option>
                </select>
              </label>
              {mode === 'direct' && (
                <label>
                  Salesperson
                  <select
                    value={ownerId}
                    required
                    disabled={locked || loading}
                    onChange={(event) => {
                      setOwnerId(event.currentTarget.value);
                      save.reset();
                    }}
                  >
                    <option value="">Choose salesperson</option>
                    {[...available.values()]
                      .sort((a, b) => a.name.localeCompare(b.name))
                      .map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.name}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {loading && <p role="status">Checking territory and capacity…</p>}
              <ul className="enterprise-change-history">
                {reviewed.map((lead, index) => {
                  const result = save.data?.items.find(({ leadId }) => leadId === lead.id);
                  if (result)
                    return (
                      <li key={lead.id}>
                        <strong>{lead.name}</strong>
                        {result.status === 'assigned' ? (
                          <p>
                            Assigned to {result.assignment.owner.name} · Revision{' '}
                            {result.assignment.revision}
                          </p>
                        ) : (
                          <p>{result.message}</p>
                        )}
                      </li>
                    );
                  const choice = choices[index];
                  const data = choice?.data;
                  const canAssign =
                    mode === 'round_robin'
                      ? data?.roundRobinEnabled && Boolean(data.candidates.length)
                      : data?.candidates.some(({ id }) => id === ownerId);
                  return (
                    <li key={lead.id}>
                      <strong>{lead.name}</strong>
                      {data && (
                        <span>
                          Selected revision {lead.revision}
                          {data.revision !== lead.revision &&
                            ' · Current revision ' + data.revision}
                        </span>
                      )}
                      {choice?.isError ? (
                        <SalesLeadFailure error={choice.error} />
                      ) : (
                        data &&
                        (mode === 'round_robin' || ownerId) && (
                          <span>
                            {canAssign ? 'Eligible at review' : 'Unavailable for this selection'}
                          </span>
                        )
                      )}
                    </li>
                  );
                })}
              </ul>
              <label>
                Assignment reason
                <textarea name="reason" minLength={3} maxLength={1000} required disabled={locked} />
              </label>
              {notice && <p role="alert">{notice}</p>}
              {save.error && <SalesLeadFailure error={save.error} />}
              {save.data && (
                <p role="status">
                  {save.data.items.filter(({ status }) => status === 'assigned').length} of{' '}
                  {save.data.items.length} leads assigned.
                </p>
              )}
              <button type="submit" disabled={locked || loading || !eligible}>
                {save.isPending ? 'Assigning leads…' : 'Assign selected leads'}
              </button>
              <button
                type="button"
                disabled={save.isPending}
                onClick={() => {
                  if (save.data) update(new Map());
                  else setReview(false);
                }}
              >
                {save.data ? 'Done' : 'Cancel review'}
              </button>
            </form>
          )}
        </div>
      )}
      {children({
        permit,
        disabled: locked || review,
        canSelectMore,
        selected,
        toggle: (lead, checked) => {
          const next = new Map(selected);
          if (checked) {
            if (!canSelectMore) return;
            next.set(lead.id, lead);
          } else next.delete(lead.id);
          update(next);
        },
      })}
    </>
  );
}
