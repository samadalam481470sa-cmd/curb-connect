'use client';

import { BidFxRate, BidFxRateList, RecordBidFxRate } from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { errorHint } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';

const path = '/v1/enterprise/bidding/exchange-rates';
type Input = z.infer<typeof RecordBidFxRate>;

export function BidExchangeRates() {
  const { api } = useApi();
  const session = useSession();
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState('USD');
  const [target, setTarget] = useState('');
  const [effectiveOn, setEffectiveOn] = useState('');
  const [validation, setValidation] = useState('');
  const attempt = useRef<{ fields: string; id: string } | null>(null);
  const sourceCurrency = source.trim().toUpperCase();
  const targetCurrency = target.trim().toUpperCase();
  const validPair =
    /^[A-Z]{3}$/.test(sourceCurrency) &&
    /^[A-Z]{3}$/.test(targetCurrency) &&
    sourceCurrency !== targetCurrency &&
    Boolean(effectiveOn);
  const parameters = { sourceCurrency, targetCurrency, effectiveOn };
  const dates = useQuery({
    queryKey: orgKey(session.orgId, 'enterprise', 'bid-fx-rates', parameters),
    queryFn: () => api.get(path, { query: parameters, schema: BidFxRateList }),
    enabled: open && validPair,
    refetchOnWindowFocus: false,
  });
  const record = useMutation({
    mutationFn: (body: Input) => api.post(path, body, { schema: BidFxRate }),
    onSuccess: async () => {
      attempt.current = null;
      await dates.refetch();
    },
    onError: () => {
      void dates.refetch();
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (record.isPending || !dates.isSuccess || !validPair) return;
    const fields = new FormData(event.currentTarget);
    const candidate = {
      ...parameters,
      rate: fields.get('rate')?.toString().trim(),
      sourceReference: fields.get('sourceReference'),
      approvalReason: fields.get('approvalReason'),
      expectedRevision: dates.data.items[0]?.revision ?? 0,
    };
    const key = JSON.stringify(candidate);
    if (attempt.current?.fields !== key) attempt.current = { fields: key, id: crypto.randomUUID() };
    const input = RecordBidFxRate.safeParse({ ...candidate, clientRequestId: attempt.current.id });
    if (!input.success) {
      setValidation('Enter a positive exchange rate, a source reference and an approval reason.');
      return;
    }
    setValidation('');
    record.mutate(input.data);
  }

  return (
    <details className="enterprise-stack" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Approved bid exchange rates</summary>
      <form
        className="enterprise-form"
        aria-label="Record approved bid exchange rate"
        onSubmit={submit}
        onChange={() => {
          if (record.isPending) return;
          setValidation('');
          record.reset();
        }}
      >
        <label>
          Source currency
          <input
            value={source}
            disabled={record.isPending}
            onChange={(event) => setSource(event.target.value)}
            pattern="[A-Za-z]{3}"
            maxLength={3}
            required
          />
        </label>
        <label>
          Target currency
          <input
            value={target}
            disabled={record.isPending}
            onChange={(event) => setTarget(event.target.value)}
            pattern="[A-Za-z]{3}"
            maxLength={3}
            required
          />
        </label>
        <label>
          Effective date
          <input
            type="date"
            value={effectiveOn}
            disabled={record.isPending}
            onChange={(event) => setEffectiveOn(event.target.value)}
            required
          />
        </label>
        {validPair && dates.isPending && <p role="status">Loading rate history…</p>}
        {dates.isError && (
          <div>
            <p role="alert">{errorHint(dates.error)}</p>
            <button type="button" onClick={() => void dates.refetch()}>
              Retry rate history
            </button>
          </div>
        )}
        {dates.data && dates.data.items.length === 0 && (
          <p>No approved rate for this pair and date.</p>
        )}
        {Boolean(dates.data?.items.length) && (
          <ol aria-label="Approved rate revisions">
            {dates.data?.items.map((item) => (
              <li key={item.id}>
                Revision {item.revision} · {item.rate} · {item.sourceReference} ·{' '}
                {item.approvalReason}
              </li>
            ))}
          </ol>
        )}
        <label>
          Target units per source unit
          <input name="rate" disabled={record.isPending} inputMode="decimal" required />
        </label>
        <label>
          Checked source reference
          <input
            name="sourceReference"
            disabled={record.isPending}
            minLength={4}
            maxLength={300}
            required
          />
        </label>
        <label>
          Approval reason
          <textarea
            name="approvalReason"
            disabled={record.isPending}
            minLength={5}
            maxLength={700}
            required
          />
        </label>
        {(validation || record.error) && (
          <p role="alert">{validation || errorHint(record.error)}</p>
        )}
        {record.isSuccess && (
          <p role="status">Exchange rate revision {record.data.revision} recorded.</p>
        )}
        <button type="submit" disabled={!validPair || !dates.isSuccess || record.isPending}>
          {record.isPending ? 'Recording exchange rate…' : 'Record approved exchange rate'}
        </button>
      </form>
    </details>
  );
}
