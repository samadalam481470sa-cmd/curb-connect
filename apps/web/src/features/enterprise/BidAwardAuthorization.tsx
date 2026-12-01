'use client';

import {
  ApproveEnterpriseBidAward,
  EnterpriseBidAwardApproval,
  EnterpriseBidAwardOptions,
  type EnterpriseBidQuote,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatMinorUnits } from '@fieldline/ui';
import { useRef, useState } from 'react';
import type { z } from 'zod';
import { orgKey, useApi, useSession } from '../../lib/session';
import { SalesLeadFailure } from './EnterpriseSalesLeads';
import { estimatePrice } from './estimateDisplay';

export function BidAwardAuthorization({
  target,
  quote,
  packageRevision,
  selected,
  onSelect,
}: {
  target: string;
  quote: EnterpriseBidQuote;
  packageRevision: number;
  selected: string;
  onSelect: (value: string) => void;
}) {
  const { api } = useApi();
  const session = useSession();
  const cache = useQueryClient();
  const key = [...orgKey(session.orgId, 'enterprise'), 'bid-award-approvals', target, quote.id];
  const options = useQuery({
    queryKey: key,
    queryFn: () => api.get(target, { query: { quoteId: quote.id }, schema: EnterpriseBidAwardOptions }),
  });
  const [error, setError] = useState('');
  const retry = useRef<{ signature: string; id: string } | null>(null);
  const matching =
    options.data?.approvals.filter(
      ({ responseRevisionId, checkedPackageRevision }) =>
        responseRevisionId === quote.id && checkedPackageRevision === packageRevision,
    ) ?? [];
  const current = matching.find(({ id }) => id === selected);
  const approve = useMutation({
    mutationFn: (input: z.infer<typeof ApproveEnterpriseBidAward>) =>
      api.post(target, input, { ifMatch: packageRevision, schema: EnterpriseBidAwardApproval }),
    onSuccess: async (created) => {
      await cache.invalidateQueries({ queryKey: key });
      onSelect(created.id);
    },
  });
  const amount = (minor: string) => formatMinorUnits(BigInt(minor), 'USD', session.me.user.locale);
  return (
    <section className="enterprise-panel enterprise-stack" aria-label="Bid award approval">
      <h4>Budget and qualification approval</h4>
      {options.isPending && <p role="status">Loading award approvals…</p>}
      {options.error && (
        <SalesLeadFailure error={options.error} retry={() => void options.refetch()} />
      )}
      {options.data && matching.length > 0 && (
        <label>
          Recorded award approval
          <select value={selected} onChange={(event) => onSelect(event.target.value)}>
            <option value="">Choose an approval</option>
            {matching.map(({ id, budget, approvedAt }) => (
              <option key={id} value={id}>
                {budget.costCode} · {approvedAt.slice(0, 10)}
              </option>
            ))}
          </select>
        </label>
      )}
      {current && (
        <dl>
          <dt>Approved award</dt>
          <dd>{amount(current.amountMinor)}</dd>
          {current.fxConversion && (
            <>
              <dt>Original quote</dt>
              <dd>{estimatePrice(quote.amountMinor, current.fxConversion.rate.sourceCurrency)}</dd>
              {current.fxConversion.sourceAmountMinor !== String(quote.amountMinor) && (
                <>
                  <dt>Quoted total with selected alternates</dt>
                  <dd>{estimatePrice(current.fxConversion.sourceAmountMinor, current.fxConversion.rate.sourceCurrency)}</dd>
                </>
              )}
              <dt>Approved exchange rate</dt>
              <dd>{current.fxConversion.rate.sourceReference} · {current.fxConversion.rate.effectiveOn}</dd>
            </>
          )}
          <dt>Budget cost code</dt>
          <dd>{current.budget.costCode}</dd>
          <dt>Available at approval</dt>
          <dd>{amount(current.budget.availableMinor)}</dd>
          {!!current.selectedAlternates?.length && (
            <>
              <dt>Approved alternate scope</dt>
              <dd>{current.selectedAlternates.map(({ scopeCode }) => scopeCode).join(', ')}</dd>
            </>
          )}
        </dl>
      )}
      {options.data?.costCodes.length === 0 && (
        <p>Configure a project cost code with approved funds.</p>
      )}
      {!!options.data?.costCodes.length && session.can('enterprise_budget:approve') && (
        <form
          className="enterprise-form"
          aria-label="Record award approval"
          onSubmit={(event) => {
            event.preventDefault();
            if (approve.isPending) return;
            const data = new FormData(event.currentTarget);
            const fields = {
              responseRevisionId: quote.id,
              costCodeId: data.get('costCode'),
              reason: data.get('reason'),
              alternateCodes: data.getAll('alternate'),
              ...(data.get('autoDraftDeliveryAddressId') && { autoDraftDeliveryAddressId: data.get('autoDraftDeliveryAddressId') }),
            };
            const signature = JSON.stringify([packageRevision, fields]);
            if (retry.current?.signature !== signature)
              retry.current = { signature, id: crypto.randomUUID() };
            const parsed = ApproveEnterpriseBidAward.safeParse({
              ...fields,
              clientRequestId: retry.current.id,
            });
            if (!parsed.success) {
              setError(parsed.error.issues[0]?.message ?? 'Review the award approval inputs.');
              return;
            }
            setError('');
            approve.mutate(parsed.data);
          }}
        >
          <fieldset className="enterprise-form" disabled={approve.isPending}>
            <legend>Approve {quote.vendorName} for award</legend>
            <label>
              Budget cost code
              <select name="costCode" required defaultValue="">
                <option value="">Choose a cost code</option>
                {options.data.costCodes.map(({ id, code, label }) => (
                  <option key={id} value={id}>
                    {code} · {label}
                  </option>
                ))}
              </select>
            </label>
            {!!options.data.alternates?.length && (
              <fieldset>
                <legend>Alternate scope to award</legend>
                {options.data.alternates.map(({ scopeCode, label, amountMinor, inclusion }) => (
                  <label key={scopeCode}>
                    <input
                      type="checkbox"
                      name="alternate"
                      value={scopeCode}
                      disabled={amountMinor === null || (Boolean(inclusion) && inclusion !== 'optional')}
                    />
                    {scopeCode} · {label} · {amountMinor === null
                      ? 'Price unquoted'
                      : estimatePrice(amountMinor, quote.sourceCurrency ?? 'USD')}
                  </label>
                ))}
              </fieldset>
            )}
            {options.data.automaticDrafts?.enabled && !!options.data.automaticDrafts.addresses.length && (
              <label>
                Automatic purchase draft delivery address
                <select name="autoDraftDeliveryAddressId" defaultValue="">
                  <option value="">Choose a saved delivery address</option>
                  {options.data.automaticDrafts.addresses.map(({ id, label, address }) => (
                    <option key={id} value={id}>{label} · {address}</option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Approval reason <textarea name="reason" required minLength={3} maxLength={1000} />
            </label>
          </fieldset>
          {error && <p role="alert">{error}</p>}
          {approve.error && <SalesLeadFailure error={approve.error} />}
          <button type="submit" disabled={approve.isPending}>
            {approve.isPending ? 'Checking approval…' : 'Record award approval'}
          </button>
        </form>
      )}
    </section>
  );
}
