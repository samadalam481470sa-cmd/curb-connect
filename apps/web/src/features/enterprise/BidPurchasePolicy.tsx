'use client';

import { BidPurchasePolicy as Policy, BidPurchasePolicyRevision, ChangeBidPurchasePolicy } from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { errorHint } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';

const path = '/v1/enterprise/bidding/automatic-purchase-drafts';

export function BidPurchasePolicy() {
  const { api } = useApi();
  const { orgId } = useSession();
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const query = useQuery({
    queryKey: [...orgKey(orgId, 'enterprise'), 'automatic-purchase-drafts'],
    queryFn: () => api.get(path, { schema: Policy }),
    enabled: open,
  });
  const save = useMutation({
    mutationFn: (input: z.infer<typeof ChangeBidPurchasePolicy>) =>
      api.put(path, input, { schema: BidPurchasePolicyRevision }),
  });

  async function change(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending || !query.data || enabled === null) return;
    const form = event.currentTarget;
    const input = { enabled, expectedRevision: query.data.revision, reason: new FormData(form).get('reason') };
    const key = JSON.stringify(input);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    setError('');
    setMessage('');
    const parsed = ChangeBidPurchasePolicy.safeParse({ ...input, clientRequestId: attempt.current.id });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the draft setting.');
      return;
    }
    try {
      await save.mutateAsync(parsed.data);
      await Promise.all([
        query.refetch(),
        cache.invalidateQueries({ queryKey: [...orgKey(orgId, 'enterprise'), 'bid-award-approvals'] }),
      ]);
      form.reset();
      setMessage('Automatic purchase draft policy recorded.');
    } catch (cause) {
      setError(errorHint(cause));
      await query.refetch();
    } finally {
      setEnabled(null);
    }
  }

  return (
    <details className="enterprise-stack" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Automatic purchase drafts</summary>
      {open && query.isPending && <p role="status">Loading the purchasing policy…</p>}
      {query.isError && (
        <div role="alert">
          <p>{errorHint(query.error)}</p>
          <button type="button" onClick={() => void query.refetch()}>Retry policy</button>
        </div>
      )}
      {query.data && (
        <>
          <form className="enterprise-form" aria-label="Change automatic purchase draft policy" onSubmit={(event) => void change(event)}>
            <label>
              <input
                type="checkbox"
                checked={enabled ?? query.data.enabled}
                onChange={(event) => setEnabled(event.target.checked)}
                disabled={save.isPending}
              /> Prepare a purchase draft when an award is confirmed
            </label>
            {enabled !== null && enabled !== query.data.enabled && (
              <>
                <p>{enabled
                  ? 'Future awards with an approved delivery address will create a draft for separate issue review.'
                  : 'Future awards will use manual purchase draft preparation.'}</p>
                <label>Reason <textarea name="reason" maxLength={700} minLength={3} required disabled={save.isPending} /></label>
                <button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save automatic draft policy'}</button>
                <button type="button" disabled={save.isPending} onClick={() => setEnabled(null)}>Cancel</button>
              </>
            )}
          </form>
          {message && <p role="status">{message}</p>}
          {error && <p role="alert">{error}</p>}
          {query.data.history.length > 0 && (
            <ul aria-label="Automatic purchase draft policy history">
              {query.data.history.map((row) => (
                <li key={row.id}>Revision {row.revision} · {row.enabled ? 'Enabled' : 'Disabled'} · {row.reason}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </details>
  );
}
