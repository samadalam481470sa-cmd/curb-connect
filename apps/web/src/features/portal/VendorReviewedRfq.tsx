'use client';

import { RfqVendorAccess, RfqVendorOutcome, RfqVendorPacket } from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState, useSyncExternalStore } from 'react';
import type { z } from 'zod';
import { isApiError } from '../../lib/api';
import { useApi } from '../../lib/session';
import { VendorRfqResponses } from './VendorRfqResponses';
import { VendorRfqClarifications } from './VendorRfqClarifications';

type Plan = z.infer<typeof RfqVendorPacket>['documents'][number];

function subscribe(change: () => void) {
  window.addEventListener('hashchange', change);
  return () => window.removeEventListener('hashchange', change);
}

export function VendorReviewedRfq({ deliveryId }: { deliveryId: string }) {
  const hash = useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => null,
  );
  const credentials = RfqVendorAccess.safeParse({
    token: new URLSearchParams(hash?.slice(1)).get('rfq'),
  });
  const token = credentials.success ? credentials.data.token : '';
  const path = '/v1/portal/vendor/rfqs/' + deliveryId;
  const { api } = useApi();
  const [pendingDocument, setPendingDocument] = useState('');
  const [downloadError, setDownloadError] = useState('');
  const query = useQuery({
    queryKey: ['portal', 'vendor-rfq', deliveryId, token],
    queryFn: () => api.post(path, { token }, { schema: RfqVendorPacket }),
    enabled: Boolean(token),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const packet = query.data;
  const mayHaveOutcome = Boolean(token) && isApiError(query.error) && query.error.status === 404;
  const outcome = useQuery({
    queryKey: ['portal', 'vendor-rfq-outcome', deliveryId, token],
    queryFn: () => api.post(path + '/outcome', { token }, { schema: RfqVendorOutcome }),
    enabled: mayHaveOutcome,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  async function download(plan: Plan) {
    if (pendingDocument || !token) return;
    setPendingDocument(plan.versionId);
    setDownloadError('');
    try {
      const response = await fetch(path + '/documents/' + plan.versionId, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        credentials: 'omit',
      });
      if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'application/pdf')
        throw new Error('Document unavailable');
      const bytes = await response.arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const checksum = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
      if (checksum !== plan.sha256) throw new Error('Document changed');
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = plan.filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch {
      setDownloadError('The approved document is unavailable. Try again.');
    } finally {
      setPendingDocument('');
    }
  }

  return (
    <main id="fl-main" className="js-public" tabIndex={-1}>
      <section className="js-public__card">
        <h1>Request for quote</h1>
        {hash === null || (token && query.isPending) || (mayHaveOutcome && outcome.isPending) ? (
          <p role="status">Checking your private RFQ link…</p>
        ) : outcome.data ? (
          <>
            <h2>{outcome.data.title}</h2>
            <p role="status">
              {outcome.data.outcome === 'selected' ? 'Your quote was selected.' : 'Your quote was declined.'}
            </p>
            <p>
              Quote revision {outcome.data.responseRevision} · Decision recorded{' '}
              <time dateTime={outcome.data.awardedAt}>{new Date(outcome.data.awardedAt).toLocaleString()}</time>
            </p>
          </>
        ) : !token || query.isError ? (
          <div role="alert">
            <p>This RFQ link is unavailable.</p>
            {token && (!isApiError(query.error) || query.error.status >= 500) && (
              <button type="button" onClick={() => void query.refetch()}>
                Retry RFQ
              </button>
            )}
          </div>
        ) : (
          packet && (
            <>
              <h2>{packet.title}</h2>
              <p>
                {packet.trade} · Responses due{' '}
                <time dateTime={packet.dueAt}>{new Date(packet.dueAt).toLocaleString()}</time>
              </p>
              <h3>Work scope</h3>
              <p style={{ whiteSpace: 'pre-wrap' }}>{packet.scope}</p>
              <h3>Approved plan and specification revisions</h3>
              <ul>
                {packet.documents.map((plan) => (
                  <li key={plan.versionId}>
                    <p>
                      {plan.title} · Revision {plan.version}
                    </p>
                    <button
                      type="button"
                      disabled={!packet.respondingOpen || Boolean(pendingDocument)}
                      onClick={() => void download(plan)}
                    >
                      {pendingDocument === plan.versionId
                        ? 'Verification in progress…'
                        : 'Download ' + plan.filename}
                    </button>
                  </li>
                ))}
              </ul>
              {downloadError && <p role="alert">{downloadError}</p>}
              {packet.siteVisitWaived && <p>Buyer approved a site visit waiver.</p>}
              {packet.siteVisitRequired && !packet.siteVisitWaived && packet.respondingOpen && (
                <button type="button" onClick={() => void query.refetch()} disabled={query.isFetching}>
                  Check for an approved site visit waiver
                </button>
              )}
              <VendorRfqResponses
                path={path + '/responses'}
                token={token}
                respondingOpen={packet.respondingOpen}
                allowAlternates={packet.allowAlternates}
                siteVisitNeeded={packet.siteVisitRequired && !packet.siteVisitWaived}
              />
              {packet.respondingOpen && <VendorRfqClarifications path={path} token={token} />}
            </>
          )
        )}
      </section>
    </main>
  );
}
