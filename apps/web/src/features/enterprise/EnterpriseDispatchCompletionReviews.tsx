'use client';

import {
  DispatchCompletionReviewItem,
  DispatchCompletionReviewQueue,
  RecordDispatchCompletionReview,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { errorHint } from '../../lib/api';
import { useApi, useSession } from '../../lib/session';

type Item = z.infer<typeof DispatchCompletionReviewItem>;
type Review = z.infer<typeof RecordDispatchCompletionReview>;

const statusLabels = {
  submitted: 'Submitted',
  inspection_passed: 'Inspection passed',
  inspection_failed: 'Inspection failed',
  accepted: 'Accepted by builder',
  partially_accepted: 'Partially accepted',
  rejected: 'Rejected',
  correction_requested: 'Correction requested',
  reopened: 'Reopened for correction',
};

export function EnterpriseDispatchCompletionReviews({ projectId }: { projectId: string }) {
  const { api } = useApi();
  const session = useSession();
  const project = '/enterprise/projects/' + projectId;
  const path = '/v1' + project + '/dispatch-completions';
  const allowed = session.can('vendor_assignment:manage');
  const review = useQuery({
    queryKey: ['enterprise', session.orgId, 'dispatch-completion-reviews', projectId],
    queryFn: () => api.get(path, { schema: DispatchCompletionReviewQueue }),
    enabled: allowed,
  });
  return (
    <main className="enterprise-suite">
      <header className="enterprise-hero">
        <h1>Work-order completions</h1>
      </header>
      <nav className="enterprise-projectbar" aria-label="Dispatch navigation">
        <Link href={project + '/dispatch'}>Dispatch work orders</Link>
      </nav>
      {!allowed && <p role="alert">Completion reviews are unavailable for this account.</p>}
      {allowed && review.isPending && <p role="status">Loading completion submissions…</p>}
      {review.isError && (
        <p role="alert">
          {errorHint(review.error)}{' '}
          <button type="button" onClick={() => void review.refetch()}>
            Retry completions
          </button>
        </p>
      )}
      {review.data?.items.length === 0 && <p>No work-order completions submitted.</p>}
      {review.data?.items.map((item) => (
        <section
          key={item.submission.id}
          className="enterprise-panel enterprise-stack"
          aria-label={item.vendorName + ' completion'}
        >
          <h2>{item.vendorName}</h2>
          <p role="status">{statusLabels[item.status]}</p>
          <p>
            Work order {item.draftId} · Revision {item.draftRevision}
          </p>
          <p>Completion revision {item.submission.revision}</p>
          <p>
            Submitted <time>{item.submission.submittedAt}</time>
          </p>
          <p>{item.submission.summary}</p>
          {item.submission.answers.length > 0 && (
            <ul aria-label="Submitted checklist">
              {item.submission.answers.map(({ itemNumber, label, done }) => (
                <li key={itemNumber}>
                  {label} · {done ? 'Complete' : 'Open'}
                </li>
              ))}
            </ul>
          )}
          {item.submission.photos.length > 0 && (
            <ul aria-label="Submitted photos">
              {item.submission.photos.map(({ id, filename, capturedAt }) => (
                <li key={id}>
                  <a href={'/v1' + project + '/media/' + id + '/original'}>{filename}</a>{' '}
                  <time dateTime={capturedAt}>{capturedAt}</time>
                </li>
              ))}
            </ul>
          )}
          <ul aria-label="Work-order plan revisions">
            {item.plans.map(({ id, filename, revision }) => (
              <li key={id}>
                {filename} · Revision {revision}
              </li>
            ))}
          </ul>
          {item.history.some(({ findings }) => findings) && (
            <ul aria-label="Review findings">
              {item.history
                .filter(({ findings }) => findings)
                .map(({ step, findings }) => (
                  <li key={step}>{findings}</li>
                ))}
            </ul>
          )}
          {item.acceptedQuantities.length > 0 && (
            <ul aria-label="Accepted quantities">
              {item.acceptedQuantities.map(({ scopeCode, quantity }) => {
                const line = item.quantityLines.find(
                  (candidate) => candidate.scopeCode === scopeCode,
                );
                return (
                  <li key={scopeCode}>
                    {line?.label ?? scopeCode} · {quantity} {line?.unit}
                  </li>
                );
              })}
            </ul>
          )}
          {item.correction && <p>Open correction · {item.correction.findings}</p>}
          <CompletionReviewForm
            item={item}
            path={path + '/' + item.submission.id + '/reviews'}
            refresh={() => review.refetch()}
          />
        </section>
      ))}
    </main>
  );
}

function CompletionReviewForm({
  item,
  path,
  refresh,
}: {
  item: Item;
  path: string;
  refresh: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const save = useMutation({
    mutationFn: (body: Review) => api.post(path, body, { schema: DispatchCompletionReviewItem }),
    onSuccess: refresh,
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    const form = new FormData(event.currentTarget);
    const details = String(form.get('findings')).trim();
    const outcome = form.get('outcome');
    const command = {
      step: form.get('step'),
      outcome,
      findings: details || null,
      ...(outcome === 'partially_accepted'
        ? {
            quantities: item.quantityLines.map(({ scopeCode }) => ({
              scopeCode,
              quantity: String(form.get('quantity-' + scopeCode) ?? '').trim() || '0',
            })),
          }
        : {}),
    };
    const key = JSON.stringify(command);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    const body = RecordDispatchCompletionReview.safeParse({
      ...command,
      clientRequestId: attempt.current.id,
    });
    if (!body.success) {
      setError(body.error.issues[0]?.message ?? 'Check the completion review.');
      return;
    }
    setError('');
    try {
      await save.mutateAsync(body.data);
    } catch (cause) {
      setError(errorHint(cause));
    }
  }

  return (
    <>
      {item.canInspect && (
        <form aria-label="Record completion inspection" onSubmit={submit}>
          <fieldset disabled={save.isPending} className="enterprise-stack">
            <legend>Record inspection</legend>
            <input type="hidden" name="step" value="inspection" />
            <label>
              Inspection result{' '}
              <select name="outcome" defaultValue="" required>
                <option value="">Choose a result</option>
                <option value="passed">Passed</option>
                <option value="failed">Failed</option>
              </select>
            </label>
            <label>
              Inspection findings <textarea name="findings" maxLength={3000} />
            </label>
            <button type="submit">Save inspection</button>
          </fieldset>
        </form>
      )}
      {item.canReview && (
        <form aria-label="Decide work-order completion" onSubmit={submit}>
          <fieldset disabled={save.isPending} className="enterprise-stack">
            <legend>Record builder decision</legend>
            <input type="hidden" name="step" value="decision" />
            <label>
              Decision{' '}
              <select name="outcome" defaultValue="" required>
                <option value="">Choose a decision</option>
                {item.status === 'inspection_passed' && (
                  <option value="accepted">Accept completion</option>
                )}
                <option value="correction_requested">Request correction</option>
                <option value="rejected">Reject completion</option>
              </select>
            </label>
            <label>
              Review findings <textarea name="findings" maxLength={3000} />
            </label>
            <button type="submit">Save builder decision</button>
          </fieldset>
        </form>
      )}
      {item.canReview &&
        item.status === 'inspection_passed' &&
        item.quantityLines.some(({ remainingQuantity }) => /[1-9]/.test(remainingQuantity)) && (
          <form aria-label="Record partial work-order acceptance" onSubmit={submit}>
            <fieldset disabled={save.isPending} className="enterprise-stack">
              <legend>Partial acceptance</legend>
              <input type="hidden" name="step" value="decision" />
              <input type="hidden" name="outcome" value="partially_accepted" />
              {item.quantityLines
                .filter(({ remainingQuantity }) => /[1-9]/.test(remainingQuantity))
                .map(({ scopeCode, label, unit, remainingQuantity }) => (
                  <label key={scopeCode}>
                    {label} · {remainingQuantity} {unit} remaining
                    <input name={'quantity-' + scopeCode} inputMode="decimal" maxLength={15} />
                  </label>
                ))}
              <label>
                Remaining work <textarea name="findings" minLength={5} maxLength={3000} required />
              </label>
              <button type="submit">Accept measured work</button>
            </fieldset>
          </form>
        )}
      {item.canReopen && (
        <form aria-label="Reopen work-order completion" onSubmit={submit}>
          <fieldset disabled={save.isPending} className="enterprise-stack">
            <legend>Reopen for correction</legend>
            <input type="hidden" name="step" value="reopen" />
            <input type="hidden" name="outcome" value="reopened" />
            <label>
              Reopening instructions{' '}
              <textarea name="findings" minLength={5} maxLength={3000} required />
            </label>
            <button type="submit">Reopen completion</button>
          </fieldset>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
