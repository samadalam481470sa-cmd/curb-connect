'use client';

import {
  BuyerRfqClarification,
  BuyerRfqClarificationList,
  ProjectRfqResponseList,
  RequestRfqClarification,
  RfqInvitationList,
} from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { errorHint } from '../../lib/api';
import { useApi } from '../../lib/session';
import { RfqClarificationThread } from './RfqClarificationThread';

export function RfqClarifications({
  path,
  queryKey,
}: {
  path: string;
  queryKey: readonly unknown[];
}) {
  const { api } = useApi();
  const [open, setOpen] = useState(false);
  const [visibility, setVisibility] = useState<'private' | 'all'>('private');
  const [invitationId, setInvitation] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const busy = useRef(false);
  const target = path + '/clarifications';
  const messages = useQuery({
    queryKey: [...queryKey, 'clarifications'],
    queryFn: () => api.get(target, { schema: BuyerRfqClarificationList }),
    enabled: open,
  });
  const invitations = useQuery({
    queryKey: [...queryKey, 'clarification-recipients'],
    queryFn: () => api.get(path + '/invitations', { schema: RfqInvitationList }),
    enabled: open,
  });
  const responses = useQuery({
    queryKey: [...queryKey, 'vendor-responses'],
    queryFn: () => api.get(path + '/responses', { schema: ProjectRfqResponseList }),
    enabled: open,
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setError('');
    const form = event.currentTarget;
    const fields = new FormData(form);
    const question = fields.get('question');
    const values =
      visibility === 'private'
        ? { visibility, invitationId, question, responseId: fields.get('responseId') || null }
        : {
            visibility,
            question,
            reviewReason: fields.get('reviewReason'),
            confirmedVendorNeutral: fields.get('confirmed') === 'on',
          };
    const key = JSON.stringify(values);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    try {
      const input = RequestRfqClarification.parse({
        ...values,
        clientRequestId: attempt.current.id,
      });
      await api.post(target, input, { schema: BuyerRfqClarification });
      form.reset();
      setInvitation('');
      attempt.current = null;
      await messages.refetch();
    } catch (cause) {
      setError(
        cause instanceof z.ZodError
          ? (cause.issues[0]?.message ?? 'Review the clarification.')
          : errorHint(cause),
      );
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)} className="enterprise-stack">
      <summary>RFQ clarifications</summary>
      {open && messages.isPending && <p role="status">Loading clarifications…</p>}
      {messages.isError && (
        <div>
          <p role="alert">{errorHint(messages.error)}</p>
          <button type="button" onClick={() => void messages.refetch()}>
            Retry clarifications
          </button>
        </div>
      )}
      {invitations.isError && (
        <div>
          <p role="alert">{errorHint(invitations.error)}</p>
          <button type="button" onClick={() => void invitations.refetch()}>
            Retry recipients
          </button>
        </div>
      )}
      {invitations.data?.invitations.length === 0 && (
        <p>Send the reviewed RFQ to at least one vendor to request clarification.</p>
      )}
      {!!invitations.data?.invitations.length && (
        <form
          className="enterprise-form"
          aria-label="Request RFQ clarification"
          onSubmit={(event) => void submit(event)}
        >
          <label>
            Visibility{' '}
            <select
              value={visibility}
              onChange={(event) => setVisibility(event.target.value === 'all' ? 'all' : 'private')}
            >
              <option value="private">Private to one vendor</option>
              <option value="all">Shared with eligible vendors</option>
            </select>
          </label>
          {visibility === 'private' ? (
            <>
              <label>
                Vendor{' '}
                <select
                  value={invitationId}
                  onChange={(event) => setInvitation(event.target.value)}
                  required
                >
                  <option value="">Choose a vendor</option>
                  {invitations.data.invitations.map(({ id, name }) => (
                    <option value={id} key={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Quote revision{' '}
                <select name="responseId" key={invitationId}>
                  <option value="">No quote reference</option>
                  {responses.data?.items
                    .filter((row) => row.invitationId === invitationId)
                    .map(({ id, revision }) => (
                      <option value={id} key={id}>
                        Revision {revision}
                      </option>
                    ))}
                </select>
              </label>
            </>
          ) : (
            <>
              <label>
                Publication review reason <textarea name="reviewReason" required maxLength={700} />
              </label>
              <label>
                <input name="confirmed" type="checkbox" required /> I reviewed this message for
                vendor names, contact details and quote amounts.
              </label>
            </>
          )}
          <label>
            {visibility === 'private' ? 'Private question' : 'Shared vendor-neutral guidance'}
            <textarea key={visibility} name="question" required maxLength={4000} />
          </label>
          {error && <p role="alert">{error}</p>}
          <button type="submit" disabled={saving}>
            {saving
              ? 'Saving…'
              : visibility === 'private'
                ? 'Send private question'
                : 'Publish shared clarification'}
          </button>
        </form>
      )}
      {messages.data?.items.length === 0 && <p>No clarification is recorded.</p>}
      {messages.data?.items.map((thread) => (
        <RfqClarificationThread
          key={thread.id}
          thread={thread}
          vendorName={thread.vendorName}
          onReply={async (input) => {
            await api.post(target + '/' + thread.id + '/replies', input, {
              schema: BuyerRfqClarification,
            });
            await messages.refetch();
          }}
          onReload={() => messages.refetch()}
        />
      ))}
    </details>
  );
}
