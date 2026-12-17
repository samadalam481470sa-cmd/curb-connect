'use client';

import {
  DispatchCompletionSubmission,
  DispatchCompletionWorkspace,
  SubmitDispatchCompletion,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { createApiClient, errorHint } from '../../lib/api';
import { useOnlineStatus } from '../../lib/offline/online';
import { useMe } from '../../lib/session';

const api = createApiClient();
type Submission = z.infer<typeof SubmitDispatchCompletion>;

const reviewLabels = {
  submitted: 'Submitted for review',
  inspection_passed: 'Inspection passed',
  inspection_failed: 'Inspection failed',
  accepted: 'Accepted by builder',
  partially_accepted: 'Partially accepted',
  rejected: 'Rejected',
  correction_requested: 'Correction requested',
  reopened: 'Reopened for correction',
};

export function DispatchCompletionControls({
  reservationId,
  journalRevision,
}: {
  reservationId: string;
  journalRevision: number;
}) {
  const path = '/v1/portal/vendor/dispatch-field/' + reservationId + '/completion';
  const { data: me } = useMe();
  const online = useOnlineStatus();
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; body: Submission } | null>(null);
  const completion = useQuery({
    queryKey: [
      'portal',
      me?.activeOrgId,
      me?.user.id,
      'dispatch-completion',
      reservationId,
      journalRevision,
    ],
    queryFn: () => api.get(path, { schema: DispatchCompletionWorkspace }),
    enabled: Boolean(me?.activeOrgId),
    retry: false,
    gcTime: 0,
  });
  const save = useMutation({
    mutationFn: ({ input, fieldRevision }: { input: Submission; fieldRevision: number }) =>
      api.post(path, input, { schema: DispatchCompletionSubmission, ifMatch: fieldRevision }),
    onSuccess: () => completion.refetch(),
  });
  const workspace = completion.data;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspace?.canSubmit || !me?.activeOrgId || save.isPending || !online) return;
    const form = new FormData(event.currentTarget);
    const input = {
      actorUserId: me.user.id,
      contractorOrgId: me.activeOrgId,
      summary: form.get('summary'),
      photoIds: form.getAll('completion-photo'),
      answers:
        workspace.checklist?.items.map(({ itemNumber }) => ({
          itemNumber,
          done: form.has('item-' + itemNumber),
        })) ?? [],
    };
    const key = JSON.stringify([workspace.fieldRevision, input]);
    if (attempt.current?.key !== key) {
      const validated = SubmitDispatchCompletion.safeParse({
        ...input,
        clientRequestId: crypto.randomUUID(),
        deviceRecordedAt: new Date().toISOString(),
      });
      if (!validated.success) {
        setError(validated.error.issues[0]?.message ?? 'Check the completion fields.');
        return;
      }
      attempt.current = { key, body: validated.data };
    }
    setError('');
    try {
      await save.mutateAsync({
        input: attempt.current.body,
        fieldRevision: workspace.fieldRevision,
      });
    } catch (cause) {
      setError(errorHint(cause));
    }
  }

  return (
    <section aria-label="Work-order completion">
      <h3>Completion</h3>
      {completion.isError && <p role="alert">{errorHint(completion.error)}</p>}
      {workspace?.submission && (
        <>
          <p role="status">{reviewLabels[workspace.reviewStatus ?? 'submitted']}</p>
          <p>{workspace.submission.summary}</p>
          {workspace.submission.photos.length > 0 && (
            <ul aria-label="Submitted photos">
              {workspace.submission.photos.map(({ id, filename }) => (
                <li key={id}>{filename}</li>
              ))}
            </ul>
          )}
          {workspace.correctionFindings && <p>{workspace.correctionFindings}</p>}
          {workspace.reviewStatus === 'reopened' && !workspace.canSubmit && (
            <p>Record the corrected field work before submitting another revision.</p>
          )}
          <p>
            <time>{workspace.submission.submittedAt}</time>
          </p>
        </>
      )}
      {workspace?.canSubmit && (
        <form aria-label="Submit work-order completion" onSubmit={submit}>
          <fieldset disabled={save.isPending || !online}>
            <legend>Completion details</legend>
            {workspace.checklist && (
              <fieldset>
                <legend>{workspace.checklist.name}</legend>
                {workspace.checklist.items.map(({ itemNumber, label, required }) => (
                  <label key={itemNumber}>
                    <input type="checkbox" name={'item-' + itemNumber} required={required} />{' '}
                    {label}
                    {required ? ' (required)' : ''}
                  </label>
                ))}
              </fieldset>
            )}
            <fieldset>
              <legend>Scanned work-order photos</legend>
              {workspace.availablePhotos.length === 0 && <p>No scanned photos available.</p>}
              {workspace.availablePhotos.map(({ id, filename, capturedAt }) => (
                <label key={id}>
                  <input type="checkbox" name="completion-photo" value={id} /> {filename}{' '}
                  <time dateTime={capturedAt}>{capturedAt}</time>
                </label>
              ))}
              <button type="button" onClick={() => void completion.refetch()}>
                Refresh scanned photos
              </button>
            </fieldset>
            <label>
              Completion summary <textarea name="summary" minLength={5} maxLength={3000} required />
            </label>
            <button type="submit">Submit completion</button>
          </fieldset>
          {!online && <p role="status">Reconnect before submitting completion.</p>}
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
