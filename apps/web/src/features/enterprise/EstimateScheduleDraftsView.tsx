'use client';

import {
  EstimateScheduleChoices,
  EstimateScheduleDraft,
  EstimateScheduleDrafts,
  GenerateEstimateSchedule,
  PublishEstimateSchedule,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type { z } from 'zod';
import { isApiError } from '../../lib/api';
import { useApi } from '../../lib/session';
import { estimatePrice } from './estimateDisplay';
import { SalesLeadFailure } from './EnterpriseSalesLeads';

type Draft = z.infer<typeof EstimateScheduleDraft>;
type Choice = z.infer<typeof EstimateScheduleChoices>['items'][number];
type Line = { id: string; description: string };

export function EstimateScheduleDraftsView({
  path,
  keyPrefix,
  estimateVersion,
  currency,
  lines,
  canGenerate,
  canPublish,
  reload,
}: {
  path: string;
  keyPrefix: readonly unknown[];
  estimateVersion: number;
  currency: string;
  lines: Line[];
  canGenerate: boolean;
  canPublish: boolean;
  reload: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const cache = useQueryClient();
  const target = path + '/schedule-drafts';
  const key = [...keyPrefix, 'schedule-drafts'];
  const drafts = useQuery({
    queryKey: key,
    queryFn: () => api.get(target, { schema: EstimateScheduleDrafts }),
  });
  const templates = useQuery({
    queryKey: [...key, 'options'],
    enabled: canGenerate,
    queryFn: () => api.get(target + '/options', { schema: EstimateScheduleChoices }),
  });
  const [templateId, select] = useState('');
  const [error, setError] = useState('');
  const retry = useRef<{ signature: string; id: string } | null>(null);
  const selected = templates.data?.items.find((item) => item.id === templateId);
  const save = useMutation({
    mutationFn: (input: z.infer<typeof GenerateEstimateSchedule>) =>
      api.post(target, input, { ifMatch: estimateVersion, schema: EstimateScheduleDraft }),
    onSuccess: async () => {
      select('');
      retry.current = null;
      await cache.invalidateQueries({ queryKey: key });
    },
  });
  return (
    <details className="enterprise-stack">
      <summary>Schedule drafts</summary>
      {drafts.isPending && <p role="status">Loading schedule drafts…</p>}
      {drafts.error && (
        <SalesLeadFailure error={drafts.error} retry={() => void drafts.refetch()} />
      )}
      {drafts.data?.items.length === 0 && <p>No saved schedule drafts.</p>}
      {canGenerate && templates.error && (
        <SalesLeadFailure error={templates.error} retry={() => void templates.refetch()} />
      )}
      {canGenerate && templates.isPending && <p role="status">Loading schedule templates…</p>}
      {canGenerate && templates.data?.items.length === 0 && (
        <p>Save a template in Scheduling to generate a draft.</p>
      )}
      {canGenerate && lines.length === 0 && <p>Add estimate scope before generating a schedule.</p>}
      {canGenerate && !!lines.length && !!templates.data?.items.length && (
        <form
          className="enterprise-form"
          aria-label="Generate estimate schedule"
          onSubmit={(event) => {
            event.preventDefault();
            if (!selected || save.isPending) return;
            const data = new FormData(event.currentTarget);
            const input = {
              templateRevisionId: selected.id,
              plannedStart: data.get('plannedStart'),
              mappings: selected.tasks.map((task) => ({
                taskKey: task.key,
                estimateLineIds: data.getAll(task.key),
              })),
            };
            const signature = JSON.stringify([estimateVersion, input]);
            if (retry.current?.signature !== signature)
              retry.current = { signature, id: crypto.randomUUID() };
            const parsed = GenerateEstimateSchedule.safeParse({
              ...input,
              clientRequestId: retry.current.id,
            });
            if (!parsed.success) {
              setError(
                parsed.error.issues[0]?.message ?? 'Map estimate scope to each template task.',
              );
              return;
            }
            setError('');
            save.mutate(parsed.data);
          }}
        >
          <fieldset className="enterprise-form" disabled={save.isPending}>
            <legend>Build a draft schedule</legend>
            <label>
              Schedule template
              <select value={templateId} onChange={(event) => select(event.target.value)} required>
                <option value="">Choose an immutable template</option>
                {templates.data.items.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.label} · {row.createdAt.slice(0, 10)}
                  </option>
                ))}
              </select>
            </label>
            {selected && <ScheduleMappings key={selected.id} selected={selected} lines={lines} />}
          </fieldset>
          {error && <p role="alert">{error}</p>}
          {save.error && <SalesLeadFailure error={save.error} />}
          {isApiError(save.error) && save.error.status === 412 && (
            <button type="button" onClick={() => void reload()}>
              Reload estimate
            </button>
          )}
          <button type="submit" disabled={!selected || save.isPending}>
            {save.isPending ? 'Generating…' : 'Generate schedule draft'}
          </button>
        </form>
      )}
      {drafts.data?.items.map((draft) => (
        <section
          key={draft.id}
          aria-label={draft.templateName + ' schedule'}
          className="enterprise-panel enterprise-stack"
        >
          <h4>{draft.templateName}</h4>
          <p>
            {draft.status === 'draft' ? 'Awaiting schedule review' : 'Published'} · Start{' '}
            {draft.plannedStart}
          </p>
          {draft.publicationReason && <p>{draft.publicationReason}</p>}
          <div className="enterprise-scroll">
            <table>
              <caption>Schedule scope and dates</caption>
              <thead>
                <tr>
                  <th scope="col">Task</th>
                  <th scope="col">Start</th>
                  <th scope="col">Finish</th>
                  <th scope="col">Duration</th>
                  <th scope="col">Predecessor</th>
                  <th scope="col">Estimate scope</th>
                </tr>
              </thead>
              <tbody>
                {draft.tasks.map((task) => (
                  <tr key={task.key}>
                    <th scope="row">{task.title}</th>
                    <td>{task.startOn}</td>
                    <td>{task.endOn}</td>
                    <td>{task.durationDays} days</td>
                    <td>
                      {draft.tasks.find((row) => row.key === task.predecessorKey)?.title ?? '—'}
                    </td>
                    <td>
                      <ul>
                        {task.sources.map((line) => (
                          <li key={line.estimateLineId}>
                            {line.description} ·{' '}
                            {line.extendedPriceMinor === null
                              ? 'Unpriced'
                              : estimatePrice(line.extendedPriceMinor, currency)}
                          </li>
                        ))}
                      </ul>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {canPublish &&
            draft.status === 'draft' &&
            (draft.estimateVersion !== estimateVersion ? (
              <p>
                The estimate changed after this draft. Generate a new schedule before publishing.
              </p>
            ) : (
              <PublishDraft
                key={draft.id}
                target={target}
                draft={draft}
                onPublish={() => cache.invalidateQueries({ queryKey: key })}
              />
            ))}
        </section>
      ))}
    </details>
  );
}

function ScheduleMappings({ selected, lines }: { selected: Choice; lines: Line[] }) {
  return (
    <>
      <label>
        Planned start{' '}
        <input type="date" name="plannedStart" min="2000-01-01" max="2200-12-31" required />
      </label>
      {selected.tasks.map((task) => (
        <label key={task.key}>
          {task.title} estimate scope
          <select multiple required name={task.key}>
            {lines.map((line) => (
              <option key={line.id} value={line.id}>
                {line.description}
              </option>
            ))}
          </select>
        </label>
      ))}
    </>
  );
}

function PublishDraft({
  target,
  draft,
  onPublish,
}: {
  target: string;
  draft: Draft;
  onPublish: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const retry = useRef<{ reason: string; id: string } | null>(null);
  const action = useMutation({
    mutationFn: (input: z.infer<typeof PublishEstimateSchedule>) =>
      api.post(target + '/' + draft.id + '/publish', input, {
        ifMatch: draft.revision,
        schema: EstimateScheduleDraft,
      }),
    onSuccess: onPublish,
  });
  return (
    <form
      className="enterprise-form"
      aria-label="Review and publish schedule"
      onSubmit={(event) => {
        event.preventDefault();
        if (action.isPending) return;
        const fields = new FormData(event.currentTarget);
        const reason = String(fields.get('reason')).trim();
        if (retry.current?.reason !== reason) retry.current = { reason, id: crypto.randomUUID() };
        const input = PublishEstimateSchedule.safeParse({
          reason,
          clientRequestId: retry.current.id,
        });
        if (input.success) action.mutate(input.data);
      }}
    >
      <label>
        Schedule review reason <textarea name="reason" required minLength={3} maxLength={1000} />
      </label>
      {action.error && <SalesLeadFailure error={action.error} />}
      <button type="submit" disabled={action.isPending}>
        {action.isPending ? 'Publishing…' : 'Approve and publish schedule'}
      </button>
    </form>
  );
}
