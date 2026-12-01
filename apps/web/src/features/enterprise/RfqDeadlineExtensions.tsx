'use client';

import { ExtendRfqDeadline, RfqDeadline, RfqDeadlineExtension } from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { errorHint } from '../../lib/api';
import { useApi } from '../../lib/session';

type ExtensionInput = z.infer<typeof ExtendRfqDeadline>;

export function RfqDeadlineExtensions({
  path,
  keyPrefix,
}: {
  path: string;
  keyPrefix: readonly unknown[];
}) {
  const { api } = useApi();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [expected, setExpected] = useState<number | null>(null);
  const [dueAt, setDueAt] = useState('');
  const [reason, setReason] = useState('');
  const [validation, setValidation] = useState('');
  const attempt = useRef<{ fields: string; id: string } | null>(null);
  const key = [...keyPrefix, 'vendor-deadline'];
  const query = useQuery({
    queryKey: key,
    queryFn: () => api.get(path, { schema: RfqDeadline }),
    enabled: open,
  });
  const save = useMutation({
    mutationFn: (data: ExtensionInput) => api.post(path, data, { schema: RfqDeadlineExtension }),
    onSuccess: async () => {
      setDueAt('');
      setReason('');
      setExpected(null);
      attempt.current = null;
      await client.invalidateQueries({ queryKey: keyPrefix });
    },
    onError: () => {
      void query.refetch();
    },
  });
  const current = query.data;
  const outdated = expected !== null && current?.revision !== expected;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (expected === null || outdated || save.isPending) return;
    const timestamp = new Date(dueAt);
    if (!Number.isFinite(timestamp.getTime())) {
      setValidation('Enter a valid date and time.');
      return;
    }
    const data = { dueAt: timestamp.toISOString(), reason, expectedRevision: expected };
    if (!attempt.current || attempt.current.fields !== JSON.stringify(data)) {
      attempt.current = { fields: JSON.stringify(data), id: crypto.randomUUID() };
    }
    const input = ExtendRfqDeadline.safeParse({ ...data, clientRequestId: attempt.current.id });
    if (!input.success) {
      setValidation('Enter a deadline and a reason of at least five characters.');
      return;
    }
    setValidation('');
    save.mutate(input.data);
  }

  return (
    <details className="enterprise-stack" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Response deadline</summary>
      {open && query.isPending && <p role="status">Loading the response deadline…</p>}
      {query.isError && (
        <div>
          <p role="alert">{errorHint(query.error)}</p>
          <button type="button" onClick={() => void query.refetch()}>
            Retry deadline
          </button>
        </div>
      )}
      {current && (
        <>
          <p>
            Current deadline ·{' '}
            <time dateTime={current.dueAt}>{new Date(current.dueAt).toLocaleString()}</time>
          </p>
          {current.extensions.length > 0 && (
            <>
              <p>
                Original issue deadline ·{' '}
                <time dateTime={current.originalDueAt}>
                  {new Date(current.originalDueAt).toLocaleString()}
                </time>
              </p>
              <ol aria-label="Recorded deadline extensions">
                {current.extensions.map((item) => (
                  <li key={item.id}>
                    <time dateTime={item.dueAt}>{new Date(item.dueAt).toLocaleString()}</time>
                    {' · ' + item.reason}
                  </li>
                ))}
              </ol>
            </>
          )}
          {current.collecting && expected === null && (
            <button
              type="button"
              onClick={() => {
                save.reset();
                setExpected(current.revision);
              }}
            >
              Extend response deadline
            </button>
          )}
          {current.collecting && expected !== null && (
            <form
              aria-label="Extend RFQ response deadline"
              className="enterprise-stack"
              onSubmit={submit}
            >
              <label>
                New response deadline
                <input
                  type="datetime-local"
                  value={dueAt}
                  onChange={(event) => setDueAt(event.target.value)}
                  required
                />
              </label>
              <label>
                Extension reason
                <textarea
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  minLength={5}
                  maxLength={700}
                  required
                />
              </label>
              {outdated && (
                <div>
                  <p role="alert">
                    The response deadline changed. Review the current deadline before continuing.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      save.reset();
                      setExpected(current.revision);
                    }}
                  >
                    Use reviewed deadline
                  </button>
                </div>
              )}
              {(validation || save.error) && (
                <p role="alert">{validation || errorHint(save.error)}</p>
              )}
              <div className="enterprise-actions">
                <button type="submit" disabled={outdated || save.isPending}>
                  Record deadline extension
                </button>
                <button
                  type="button"
                  disabled={save.isPending}
                  onClick={() => {
                    setExpected(null);
                    setDueAt('');
                    setReason('');
                    setValidation('');
                    save.reset();
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </>
      )}
    </details>
  );
}
