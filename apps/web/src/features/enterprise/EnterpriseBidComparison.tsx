'use client';

import {
  CompareEnterpriseBidResponses,
  EnterpriseBidComparison as Comparison,
} from '@fieldline/contracts';
import { useMutation } from '@tanstack/react-query';
import { formatMinorUnits } from '@fieldline/ui';
import { useId, useRef, useState, type ReactNode } from 'react';
import type { z } from 'zod';
import { useApi, useSession } from '../../lib/session';
import { SalesLeadFailure } from './EnterpriseSalesLeads';
import { bidAlternateInclusion } from './estimateDisplay';

type Snapshot = z.infer<typeof Comparison>;
type Response = Snapshot['responses'][number];
const riskLabels: Record<Response['risks'][number]['code'], string> = {
  breakdown_missing: 'Source breakdown unavailable',
  currency_unavailable: 'No approved conversion for this currency',
  currency_out_of_range: 'Converted amount exceeds the comparison limit',
  quantity_missing: 'Quantity unquoted',
  unit_price_missing: 'Unit price unquoted',
  scope_missing: 'Scope not quoted',
  quantity_differs: 'Normalized quantities differ',
  scope_unit_mismatch: 'Scope units differ',
  base_mismatch: 'Line prices do not reconcile to the quoted base',
  tax_missing: 'Tax unquoted',
  expired: 'Quote expired',
  nonresponsive: 'Marked nonresponsive',
  alternate_price_missing: 'Alternate price unquoted',
};
function value(amount: number | string | null, currency: string | null, locale: string) {
  if (amount === null) return 'Unavailable';
  return currency
    ? formatMinorUnits(BigInt(amount), currency, locale)
    : amount + ' minor units, currency unavailable';
}

export function EnterpriseBidComparison({
  path,
  packageId,
  quotes,
}: {
  path: string;
  packageId: string;
  quotes: { id: string; vendorName: string; createdAt: string; revision?: number }[];
}) {
  const { api } = useApi();
  const session = useSession();
  const locale = session.me.user.locale;
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [selected, setSelected] = useState<string[]>([]);
  const opening = useRef<HTMLButtonElement>(null);
  const comparisonId = useId();
  const query = useMutation({
    mutationFn: (body: z.infer<typeof CompareEnterpriseBidResponses>) =>
      api.post(path, body, { schema: Comparison }),
  });
  if (!quotes.length) return null;
  function close() {
    setOpen(false);
    requestAnimationFrame(() => opening.current?.focus());
  }
  return (
    <>
      <button
        type="button"
        ref={opening}
        aria-expanded={open}
        aria-controls={comparisonId}
        onClick={() => (open ? close() : setOpen(true))}
      >
        Compare submitted bids
      </button>
      {open && (
        <section
          id={comparisonId}
          className="enterprise-panel"
          aria-label="Normalized bid comparison"
        >
          <h4>Compare submitted bids</h4>
          <form
            className="enterprise-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (query.isPending) return;
              const request = CompareEnterpriseBidResponses.safeParse({
                bidPackageId: packageId,
                responseRevisionIds: selected,
                normalizeCurrency: currency.trim().toUpperCase(),
              });
              if (!request.success) {
                setMessage(request.error.issues[0]?.message ?? 'Review the comparison inputs.');
                return;
              }
              setMessage('');
              query.mutate(request.data);
            }}
            onChange={() => {
              setMessage('');
              query.reset();
            }}
          >
            <label>
              Comparison currency
              <input
                name="currency"
                required
                maxLength={3}
                value={currency}
                onChange={(event) => setCurrency(event.currentTarget.value)}
                pattern="[A-Za-z]{3}"
                disabled={query.isPending}
              />
            </label>
            <fieldset disabled={query.isPending}>
              <legend>Select up to eight submitted bids</legend>
              {quotes.map((quote) => (
                <label key={quote.id}>
                  <input
                    type="checkbox"
                    name="responseRevisionIds"
                    value={quote.id}
                    checked={selected.includes(quote.id)}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setSelected((current) =>
                        checked ? [...current, quote.id] : current.filter((id) => id !== quote.id),
                      );
                    }}
                  />
                  {quote.vendorName}
                  {quote.revision ? ' · Revision ' + quote.revision : ''} · Received{' '}
                  {new Date(quote.createdAt).toLocaleDateString(locale)}
                </label>
              ))}
            </fieldset>
            <button type="submit" disabled={query.isPending}>
              {query.isPending ? 'Comparing…' : 'Build comparison'}
            </button>
            <button type="button" onClick={close}>
              Close comparison
            </button>
          </form>
          {message && <p role="alert">{message}</p>}
          {query.error && <SalesLeadFailure error={query.error} />}
          {query.data && <Matrix snapshot={query.data} locale={locale} />}
        </section>
      )}
    </>
  );
}

function Matrix({ snapshot, locale }: { snapshot: Snapshot; locale: string }) {
  const columns: { label: string; render: (response: Response) => ReactNode }[] = [
    {
      label: 'Quoted source base',
      render: (row) => value(row.sourceAmountMinor, row.sourceCurrency, locale),
    },
    {
      label: 'Comparable base',
      render: (row) => (
        <>
          {value(row.comparableBaseMinor, snapshot.normalizeCurrency, locale)}
          {row.conversion && (
            <small className="enterprise-stack">
              {row.conversion.sourceCurrency} → {row.conversion.targetCurrency} ·{' '}
              {row.conversion.rate} · {row.conversion.effectiveOn} ·{' '}
              {row.conversion.sourceReference}
            </small>
          )}
        </>
      ),
    },
    { label: 'Quoted tax', render: (row) => value(row.taxMinor, row.sourceCurrency, locale) },
    {
      label: 'Base plus tax',
      render: (row) => value(row.quoteTotalWithTaxMinor, snapshot.normalizeCurrency, locale),
    },
    {
      label: 'Lead time and validity',
      render: (row) => row.leadDays + ' days · Valid through ' + row.validThrough,
    },
    {
      label: 'Scope',
      render: (row) =>
        row.lines.length ? (
          <ul>
            {row.lines.map((line) => (
              <li key={line.scopeCode}>
                <strong>
                  {line.scopeCode} · {line.label}
                </strong>{' '}
                {line.normalizedQuantity === null
                  ? 'Unquoted quantity'
                  : line.normalizedQuantity + ' ' + line.normalizedUnit}
                {' · '}
                {value(line.lineMinor, row.sourceCurrency, locale)}
              </li>
            ))}
          </ul>
        ) : (
          'Unavailable'
        ),
    },
    {
      label: 'Alternates',
      render: (row) =>
        row.alternates.length ? (
          <ul>
            {row.alternates.map((line) => (
              <li key={line.scopeCode}>
                {line.label} · {value(line.amountMinor, row.sourceCurrency, locale)}
                {' · ' + bidAlternateInclusion[line.inclusion ?? 'optional']}
                {line.leadDays !== null && ' · ' + line.leadDays + ' days'}
              </li>
            ))}
          </ul>
        ) : (
          'None recorded'
        ),
    },
    {
      label: 'Exclusions and qualifications',
      render: (row) =>
        row.exclusions.length || row.qualifications ? (
          <ul>
            {[...row.exclusions, row.qualifications].filter(Boolean).map((note, index) => (
              <li key={index}>{note}</li>
            ))}
          </ul>
        ) : (
          'None recorded'
        ),
    },
    {
      label: 'Comparability warnings',
      render: (row) =>
        row.risks.length ? (
          <ul>
            {row.risks.map((risk) => (
              <li key={risk.code + ':' + (risk.scopeCode ?? '')}>
                {risk.scopeCode && risk.scopeCode + ' · '}
                {riskLabels[risk.code]}
              </li>
            ))}
          </ul>
        ) : (
          'No warnings'
        ),
    },
  ];
  return (
    <div className="web-table-scroll">
      <table className="web-table">
        <caption>
          Package revision {snapshot.packageRevision} · Read{' '}
          {new Date(snapshot.readAt).toLocaleString(locale)}
        </caption>
        <thead>
          <tr>
            <th scope="col">Terms</th>
            {snapshot.responses.map((row) => (
              <th key={row.responseRevisionId} scope="col">
                {row.vendorName}
                <br />
                <time dateTime={row.receivedAt}>
                  {new Date(row.receivedAt).toLocaleString(locale)}
                </time>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {columns.map(({ label, render }) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              {snapshot.responses.map((row) => (
                <td key={row.responseRevisionId}>{render(row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
