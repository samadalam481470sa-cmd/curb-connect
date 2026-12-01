'use client';

import { ProjectRfqResponseList, VendorResponseReviewReceipt } from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { errorHint } from '../../lib/api';
import { useApi } from '../../lib/session';
import { EnterpriseBidComparison } from './EnterpriseBidComparison';
import { rfqDeliveryLabels } from './RfqDeliveryControls';
import { bidAlternateInclusion, estimatePrice } from './estimateDisplay';

export function RfqResponseHistory({
  path,
  packageId,
  packageRevision,
  onPrepared,
  onOpenReview,
  queryKey,
}: {
  path: string;
  packageId: string;
  packageRevision: number;
  onPrepared: () => Promise<unknown>;
  onOpenReview: (quoteId: string) => void;
  queryKey: readonly unknown[];
}) {
  const { api } = useApi();
  const [open, setOpen] = useState(false);
  const responses = useQuery({
    queryKey: [...queryKey, 'vendor-responses'],
    queryFn: () => api.get(path, { schema: ProjectRfqResponseList }),
    enabled: open,
    refetchInterval: (query) =>
      open && query.state.data?.items.some(({ awardOutcome }) =>
        awardOutcome?.notification === 'queued' || awardOutcome?.notification === 'processing')
        ? 3_000 : false,
  });
  const attempt = useRef<{ responseId: string; id: string } | null>(null);
  const prepare = useMutation({
    mutationFn: ({
      responseId,
      clientRequestId,
    }: {
      responseId: string;
      clientRequestId: string;
    }) =>
      api.post(
        path + '/' + responseId + '/prepare-review',
        {
          expectedPackageRevision: packageRevision,
          clientRequestId,
        },
        { schema: VendorResponseReviewReceipt },
      ),
    onSuccess: async () => {
      await Promise.all([responses.refetch(), onPrepared()]);
    },
    onError: async () => {
      await Promise.all([responses.refetch(), onPrepared()]);
    },
  });
  const latest = new Map<string, number>();
  for (const item of responses.data?.items ?? []) {
    latest.set(item.invitationId, Math.max(item.revision, latest.get(item.invitationId) ?? 0));
  }
  function prepareReview(responseId: string) {
    if (prepare.isPending) return;
    if (attempt.current?.responseId !== responseId)
      attempt.current = { responseId, id: crypto.randomUUID() };
    prepare.mutate({ responseId, clientRequestId: attempt.current.id });
  }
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
          {row.awardOutcome && (
            <p>
              {row.awardOutcome.decision === 'selected' ? 'Selected' : 'Declined'} · Outcome email ·{' '}
              {row.awardOutcome.notification === 'not_requested'
                ? 'Earlier decision'
                : rfqDeliveryLabels[row.awardOutcome.notification]}
            </p>
          )}
          {row.preparedQuoteId && (
            <div>
              <p>Prepared for responsiveness review.</p>
              <button type="button" onClick={() => row.preparedQuoteId && onOpenReview(row.preparedQuoteId)}>
                Open responsiveness review
              </button>
            </div>
          )}
          {!row.preparedQuoteId && row.revision === latest.get(row.invitationId) && (
            <button
              type="button"
              disabled={prepare.isPending}
              onClick={() => prepareReview(row.id)}
            >
              Prepare responsiveness review
            </button>
          )}
          {prepare.error && prepare.variables?.responseId === row.id && (
            <p role="alert">{errorHint(prepare.error)}</p>
          )}
          {row.siteVisitConfirmation && (
            <p>{row.siteVisitConfirmation === 'attended' ? 'Site visit acknowledged' : 'Approved site visit waiver'}</p>
          )}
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
                  {' · ' + bidAlternateInclusion[alternate.inclusion ?? 'optional']}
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
