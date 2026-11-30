'use client';

import {
  ApproveEstimateQuestionnaireScope,
  EstimateQuestionnaireList,
  EstimateQuestionnaireOptions,
  EstimateQuestionnaireRecord,
  PrepareEstimateQuestionnaire,
  PreparedEstimateQuestionnaire,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type { z } from 'zod';
import { isApiError } from '../../lib/api';
import { useApi, useSession } from '../../lib/session';
import { SalesLeadFailure } from './EnterpriseSalesLeads';

type Record = z.infer<typeof EstimateQuestionnaireRecord>;
type Line = { id: string; description: string };

export function EstimateQuestionnaires({
  path,
  keyPrefix,
  estimateVersion,
  estimateClosed,
  lines,
  reloadEstimate,
}: {
  path: string;
  keyPrefix: readonly unknown[];
  estimateVersion: number;
  estimateClosed: boolean;
  lines: Line[];
  reloadEstimate: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const session = useSession();
  const client = useQueryClient();
  const canCreate = !estimateClosed && session.can('enterprise_sales:intake');
  const canReview = !estimateClosed && session.can('estimate:approve');
  const visible = session.can('enterprise_sales:intake') || session.can('estimate:approve');
  const target = path + '/questionnaires';
  const key = [...keyPrefix, 'scope-questionnaires'];
  const records = useQuery({
    queryKey: key,
    queryFn: () => api.get(target, { schema: EstimateQuestionnaireList }),
    enabled: visible,
  });
  const options = useQuery({
    queryKey: [...key, 'options'],
    queryFn: () => api.get(target + '/options', { schema: EstimateQuestionnaireOptions }),
    enabled: canCreate,
  });
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const retry = useRef<{ signature: string; id: string } | null>(null);
  const prepare = useMutation({
    mutationFn: (input: z.infer<typeof PrepareEstimateQuestionnaire>) =>
      api.post(target, input, { ifMatch: estimateVersion, schema: PreparedEstimateQuestionnaire }),
    onSuccess: async (record) => {
      setLink(record.shareUrl ?? '');
      await client.invalidateQueries({ queryKey: key });
    },
  });
  if (!visible) return null;

  return (
    <details className="enterprise-stack">
      <summary>Homeowner scope questionnaires</summary>
      {records.isPending && <p role="status">Loading questionnaires…</p>}
      {records.error && (
        <SalesLeadFailure error={records.error} retry={() => void records.refetch()} />
      )}
      {canCreate && options.isPending && (
        <p role="status">Loading approved questionnaires and recipients…</p>
      )}
      {options.error && (
        <SalesLeadFailure error={options.error} retry={() => void options.refetch()} />
      )}
      {canCreate && options.data?.recipients.length === 0 && (
        <p>Grant a homeowner project contact access before preparing a questionnaire.</p>
      )}
      {canCreate && options.data?.approvedTemplates.length === 0 && (
        <p>Approve an estimate template with questionnaire prompts before preparing a link.</p>
      )}
      {canCreate &&
        !!options.data?.recipients.length &&
        !!options.data?.approvedTemplates.length && (
          <form
            className="enterprise-form"
            aria-label="Prepare homeowner questionnaire"
            onSubmit={(event) => {
              event.preventDefault();
              if (prepare.isPending) return;
              const form = new FormData(event.currentTarget);
              const input = {
                questionnaireRevisionId: form.get('template'),
                recipientId: form.get('recipient'),
              };
              const signature = JSON.stringify([estimateVersion, input]);
              if (retry.current?.signature !== signature)
                retry.current = { signature, id: crypto.randomUUID() };
              const checked = PrepareEstimateQuestionnaire.safeParse({
                ...input,
                clientRequestId: retry.current.id,
              });
              if (!checked.success) {
                setError(
                  checked.error.issues[0]?.message ?? 'Choose a template and authorized recipient.',
                );
                return;
              }
              setError('');
              setLink('');
              prepare.mutate(checked.data);
            }}
          >
            <fieldset className="enterprise-form" disabled={prepare.isPending}>
              <legend>Questionnaire link</legend>
              <label>
                Approved questionnaire revision
                <select name="template" required defaultValue="">
                  <option value="">Choose a revision</option>
                  {options.data.approvedTemplates.map(({ id, name, revision, questionCount }) => (
                    <option key={id} value={id}>
                      {name} · revision {revision} · {questionCount} questions
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Homeowner contact
                <select name="recipient" required defaultValue="">
                  <option value="">Choose a contact with a project grant</option>
                  {options.data.recipients.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            </fieldset>
            {error && <p role="alert">{error}</p>}
            {prepare.error && <SalesLeadFailure error={prepare.error} />}
            {isApiError(prepare.error) && prepare.error.status === 412 && (
              <button type="button" onClick={() => void reloadEstimate()}>
                Reload current estimate revision
              </button>
            )}
            <button type="submit" disabled={prepare.isPending}>
              {prepare.isPending ? 'Preparing…' : 'Prepare questionnaire link'}
            </button>
          </form>
        )}
      {link && (
        <div className="enterprise-panel">
          <label>
            Homeowner questionnaire link
            <input type="url" readOnly value={link} onFocus={(event) => event.target.select()} />
          </label>
          <a href={link} target="_blank" rel="noreferrer">
            Open homeowner questionnaire
          </a>
        </div>
      )}
      {records.data?.items.map((record) => (
        <QuestionnaireReview
          key={record.id}
          record={record}
          lines={lines}
          target={target + '/' + record.id + '/complete'}
          canReview={canReview}
          refresh={() => client.invalidateQueries({ queryKey: key })}
        />
      ))}
    </details>
  );
}

function QuestionnaireReview({
  record,
  target,
  lines,
  canReview,
  refresh,
}: {
  record: Record;
  target: string;
  lines: Line[];
  canReview: boolean;
  refresh: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const retry = useRef<{ signature: string; id: string } | null>(null);
  const current = record.currentResponse;
  const answered = new Map(current?.answers.map(({ key, value }) => [key, value]));
  const status =
    record.state === 'released'
      ? 'Scope reviewed and released'
      : record.state === 'review_required'
        ? 'Answers available for review'
        : 'Awaiting homeowner answers';
  const missing = current?.missingRequiredKeys.length ?? record.questions.length;
  const labels = new Map(record.questions.map(({ key, prompt }) => [key, prompt]));
  const [error, setError] = useState('');
  const release = useMutation({
    mutationFn: (value: z.infer<typeof ApproveEstimateQuestionnaireScope>) =>
      api.post(target, value, { ifMatch: record.revision, schema: EstimateQuestionnaireRecord }),
    onSuccess: refresh,
  });
  return (
    <section
      className="enterprise-panel enterprise-stack"
      aria-label={record.name + ' questionnaire'}
    >
      <h4>{record.name}</h4>
      <p>
        {record.recipientName} · {status}
      </p>
      <dl>
        {record.questions.map(({ key, prompt }) => (
          <div key={key}>
            <dt>{prompt}</dt>
            <dd>{answered.get(key) ?? 'Required answer outstanding'}</dd>
          </div>
        ))}
      </dl>
      {record.completionReason && <p>{record.completionReason}</p>}
      {record.missingRequiredException && <p>{record.missingRequiredException}</p>}
      {record.scopeSuggestions.length > 0 && (
        <ul aria-label="Reviewed estimate scope suggestions">
          {record.scopeSuggestions.map((suggestion) => (
            <li key={suggestion.questionKey}>
              {labels.get(suggestion.questionKey)} · {suggestion.answer} ·{' '}
              {suggestion.estimateLineLabel}
            </li>
          ))}
        </ul>
      )}
      {canReview && record.state !== 'released' && (
        <form
          className="enterprise-form"
          aria-label="Review questionnaire scope"
          onSubmit={(event) => {
            event.preventDefault();
            if (release.isPending) return;
            const form = new FormData(event.currentTarget);
            const fields = {
              responseRevisionId: current?.id ?? null,
              reason: form.get('reason'),
              missingRequiredException: form.get('exception') || undefined,
              suggestions: [...answered.keys()].flatMap((questionKey) => {
                const estimateLineId = form.get('line-' + questionKey);
                return estimateLineId ? [{ questionKey, estimateLineId }] : [];
              }),
            };
            const signature = JSON.stringify([record.revision, fields]);
            if (retry.current?.signature !== signature)
              retry.current = { signature, id: crypto.randomUUID() };
            const input = ApproveEstimateQuestionnaireScope.safeParse({
              ...fields,
              clientRequestId: retry.current.id,
            });
            if (!input.success) {
              setError(input.error.issues[0]?.message ?? 'Confirm the scope review fields.');
              return;
            }
            setError('');
            release.mutate(input.data);
          }}
        >
          <fieldset className="enterprise-form" disabled={release.isPending}>
            <legend>Scope review</legend>
            {[...answered.keys()].map((key) => (
              <label key={key}>
                Suggested estimate line for {labels.get(key)}
                <select name={'line-' + key} defaultValue="">
                  <option value="">Choose an estimate line (optional)</option>
                  {lines.map((line) => (
                    <option key={line.id} value={line.id}>
                      {line.description}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            {missing > 0 && (
              <label>
                Reason for releasing with required answers outstanding
                <textarea name="exception" required minLength={3} maxLength={1000} />
              </label>
            )}
            <label>
              Scope review reason <textarea name="reason" required minLength={3} maxLength={1000} />
            </label>
          </fieldset>
          {error && <p role="alert">{error}</p>}
          {release.error && <SalesLeadFailure error={release.error} />}
          {isApiError(release.error) && release.error.status === 412 && (
            <button type="button" onClick={() => void refresh()}>
              Reload the latest response
            </button>
          )}
          <button type="submit" disabled={release.isPending}>
            {release.isPending ? 'Releasing…' : 'Approve questionnaire scope'}
          </button>
        </form>
      )}
    </section>
  );
}
