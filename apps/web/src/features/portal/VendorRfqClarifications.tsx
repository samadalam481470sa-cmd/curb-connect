'use client';

import {
  AskPrivateRfqQuestion,
  RfqClarificationList,
  RfqClarificationThread as ThreadSchema,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { errorHint } from '../../lib/api';
import { RfqClarificationThread } from '../enterprise/RfqClarificationThread';
import { useApi } from '../../lib/session';

export function VendorRfqClarifications({ path, token }: { path: string; token: string }) {
  const { api } = useApi();
  const target = path + '/clarifications';
  const [editing, setEditing] = useState(false);
  const [question, setQuestion] = useState('');
  const attempt = useRef<{ question: string; id: string } | null>(null);
  const query = useQuery({
    queryKey: ['portal', 'vendor-rfq-clarifications', path, token],
    queryFn: () => api.post(target, { token }, { schema: RfqClarificationList }),
    retry: false,
    gcTime: 0,
  });
  const ask = useMutation({
    mutationFn: (request: { question: string; clientRequestId: string }) =>
      api.post(target + '/questions', AskPrivateRfqQuestion.parse({ ...request, token }), {
        schema: ThreadSchema,
      }),
    onSuccess: async () => {
      setQuestion('');
      setEditing(false);
      attempt.current = null;
      await query.refetch();
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (ask.isPending) return;
    const content = question.trim();
    if (!attempt.current || attempt.current.question !== content)
      attempt.current = { question: content, id: crypto.randomUUID() };
    ask.mutate({ question: content, clientRequestId: attempt.current.id });
  }
  return (
    <section aria-label="RFQ clarifications" className="enterprise-stack">
      <h3>RFQ clarifications</h3>
      {query.isPending && <p role="status">Loading clarifications…</p>}
      {query.isError && (
        <div role="alert">
          <p>Clarifications are unavailable.</p>
          <button type="button" onClick={() => void query.refetch()}>
            Retry clarifications
          </button>
        </div>
      )}
      {query.isSuccess && !editing && (
        <button
          type="button"
          onClick={() => {
            ask.reset();
            setEditing(true);
          }}
        >
          Request private clarification
        </button>
      )}
      {query.isSuccess && editing && (
        <form aria-label="Ask the buyer privately" className="enterprise-stack" onSubmit={submit}>
          <label>
            Question for the buyer
            <textarea
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              minLength={3}
              maxLength={4000}
              required
            />
          </label>
          {ask.error && <p role="alert">{errorHint(ask.error)}</p>}
          <div className="enterprise-actions">
            <button type="submit" disabled={ask.isPending || question.trim().length < 3}>
              Send private question
            </button>
            <button
              type="button"
              disabled={ask.isPending}
              onClick={() => {
                setQuestion('');
                setEditing(false);
                attempt.current = null;
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {query.data?.items.length === 0 && <p>No clarification has been published.</p>}
      {query.data?.items.map((thread) => (
        <RfqClarificationThread
          key={thread.id}
          thread={thread}
          onReply={async (input) => {
            await api.post(
              target + '/' + thread.id + '/replies',
              { ...input, token },
              { schema: ThreadSchema },
            );
            await query.refetch();
          }}
          onReload={() => query.refetch()}
        />
      ))}
    </section>
  );
}
