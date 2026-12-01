'use client';

import { ProjectRfqResponseList } from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { errorHint } from '../../lib/api';
import { useApi } from '../../lib/session';
import { EnterpriseBidComparison } from './EnterpriseBidComparison';
import { estimatePrice } from './estimateDisplay';

export function RfqResponseHistory({
  path,
  packageId,
  queryKey,
}: {
  path: string;
  packageId: string;
  queryKey: readonly unknown[];
}) {
  const { api } = useApi();
  const [open, setOpen] = useState(false);
  const responses = useQuery({
    queryKey: [...queryKey, 'vendor-responses'],
    queryFn: () => api.get(path, { schema: ProjectRfqResponseList }),
    enabled: open,
  });
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Vendor response history</summary>
      {open && responses.isPending && <p role="status">Loading submitted vendor quotes…</p>}
      {responses.isError && (
        <div>
          <p role="alert">{errorHint(responses.error)}</p>
          <button type="button" onClick={() => void responses.refetch()}>
            Retry loading responses
          </button>
        </div>
      )}
      {responses.data?.items.length === 0 && <p>No vendor response has been received.</p>}
      {open && responses.data && (
        <EnterpriseBidComparison
          path={path + '/compare'}
          packageId={packageId}
          quotes={responses.data.items.map(({ id, vendorName, receivedAt, revision }) => ({
            id,
            vendorName,
            createdAt: receivedAt,
            revision,
          }))}
        />
      )}
      {responses.data?.items.map((row) => (
        <details key={row.id} className="enterprise-stack">
          <summary>
            {row.vendorName} · Revision {row.revision} ·{' '}
            {estimatePrice(row.totalMinor, row.currency)}
          </summary>
          <p>
            Received {new Date(row.receivedAt).toLocaleString()} · Valid through {row.validUntil} ·{' '}
            {row.leadTimeDays} days lead time
          </p>
          <ul aria-label="Quoted lines">
            {row.lines.map((line) => (
              <li key={line.scopeCode}>
                {line.scopeCode} · {line.label} · {line.quantity} {line.unit} ×{' '}
                {estimatePrice(line.unitPriceMinor, row.currency)}
              </li>
            ))}
          </ul>
          <p>
            Subtotal {estimatePrice(row.subtotalMinor, row.currency)} · Tax{' '}
            {estimatePrice(row.taxMinor, row.currency)}
          </p>
          {row.inclusions.length > 0 && <p>Inclusions · {row.inclusions.join(' · ')}</p>}
          {row.exclusions.length > 0 && <p>Exclusions · {row.exclusions.join(' · ')}</p>}
          {row.alternates.length > 0 && (
            <ul aria-label="Quoted alternates">
              {row.alternates.map((alternate) => (
                <li key={alternate.scopeCode}>
                  {alternate.scopeCode} · {alternate.label} ·{' '}
                  {alternate.amountMinor === null
                    ? 'Price unquoted'
                    : estimatePrice(alternate.amountMinor, row.currency)}
                  {alternate.leadDays !== null && ' · ' + alternate.leadDays + ' days'}
                </li>
              ))}
            </ul>
          )}
          {row.attachments.length > 0 && (
            <ul aria-label="Verified quote attachments">
              {row.attachments.map(({ id, filename }) => (
                <li key={id}>
                  <a href={path + '/attachments/' + id}>{filename}</a>
                </li>
              ))}
            </ul>
          )}
        </details>
      ))}
    </details>
  );
}
