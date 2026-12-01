'use client';

import {
  ReplyToRfqClarification,
  type RfqClarificationThread as ThreadSchema,
} from '@fieldline/contracts';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { errorHint, isApiError } from '../../lib/api';

type Thread = z.infer<typeof ThreadSchema>;
type Reply = z.infer<typeof ReplyToRfqClarification>;

export function RfqClarificationThread({
  thread,
  vendorName,
  onReply,
  onReload,
}: {
  thread: Thread;
  vendorName?: string | null;
  onReply?: (input: Reply) => Promise<unknown>;
  onReload: () => Promise<unknown>;
}) {
  const [draft, setDraft] = useState('');
  const [reviewed, setReviewed] = useState(thread.revision);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const replay = useRef<{ key: string; id: string } | null>(null);
  const stale = reviewed !== thread.revision;
  const [editing, setEditing] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || !onReply || stale) return;
    busy.current = true;
    setSaving(true);
    setError('');
    const key = JSON.stringify([draft, reviewed]);
    if (replay.current?.key !== key) replay.current = { key, id: crypto.randomUUID() };
    try {
      await onReply(
        ReplyToRfqClarification.parse({
          message: draft,
          expectedRevision: reviewed,
          clientRequestId: replay.current.id,
        }),
      );
      setDraft('');
      setEditing(false);
    } catch (cause) {
      setError(
        cause instanceof z.ZodError
          ? (cause.issues[0]?.message ?? 'Review your reply.')
          : errorHint(cause),
      );
      if (isApiError(cause) && cause.status === 412) await onReload();
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return (
    <article aria-label={thread.question} className="enterprise-stack">
      <p>
        <strong>
          {thread.visibility === 'all' ? 'Shared clarification' : 'Private clarification'}
        </strong>
        {vendorName && ' · ' + vendorName}
        {thread.askedBy === 'vendor' && ' · Vendor question'} ·{' '}
        {new Date(thread.createdAt).toLocaleString()} · Revision {thread.revision}
      </p>
      <p style={{ whiteSpace: 'pre-wrap' }}>{thread.question}</p>
      {thread.replies.length > 0 && (
        <ul aria-label="Clarification replies">
          {thread.replies.map(({ id, message, author, createdAt }) => (
            <li key={id}>
              <p>
                {author === 'buyer' ? 'Buyer' : 'Vendor'} · {new Date(createdAt).toLocaleString()}
              </p>
              <p style={{ whiteSpace: 'pre-wrap' }}>{message}</p>
            </li>
          ))}
        </ul>
      )}
      {onReply && thread.visibility === 'private' && (
        <div>
          {!editing && (
            <button
              type="button"
              onClick={() => {
                setReviewed(thread.revision);
                setEditing(true);
              }}
            >
              Write a private reply
            </button>
          )}
          {editing && (
            <form
              className="enterprise-form"
              aria-label="Reply privately"
              onSubmit={(event) => void submit(event)}
            >
              <label>
                Private reply{' '}
                <textarea
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  required
                  maxLength={4000}
                />
              </label>
              {stale && (
                <div>
                  <p role="status">There is a newer message. Read it before sending your reply.</p>
                  <button type="button" onClick={() => setReviewed(thread.revision)}>
                    I reviewed the new message
                  </button>
                </div>
              )}
              {error && <p role="alert">{error}</p>}
              <button type="submit" disabled={stale || saving}>
                {saving ? 'Saving…' : 'Send private reply'}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setEditing(false);
                  setDraft('');
                  setError('');
                }}
              >
                Cancel
              </button>
            </form>
          )}
        </div>
      )}
    </article>
  );
}
