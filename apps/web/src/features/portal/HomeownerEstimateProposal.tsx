'use client';

import {
  AcceptProjectEstimateProposal,
  GuestProjectEstimateProposal,
  ProjectProposalGuestAccess,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, useSyncExternalStore } from 'react';
import { isApiError } from '../../lib/api';
import { useApi } from '../../lib/session';
import { estimatePrice } from '../enterprise/estimateDisplay';
import { tokenFromHash } from '../jobs/customerStatus';

function subscribe(change: () => void) {
  window.addEventListener('hashchange', change);
  return () => window.removeEventListener('hashchange', change);
}

export function HomeownerEstimateProposal({ projectId }: { projectId: string }) {
  const { api } = useApi();
  const hash = useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => null,
  );
  const link = ProjectProposalGuestAccess.safeParse({ token: hash && tokenFromHash(hash) });
  const token = link.success ? link.data.token : '';
  const target = '/v1/portal/homeowner/projects/' + projectId + '/proposal';
  const key = ['portal', 'estimate-proposal', projectId, token];
  const cache = useQueryClient();
  const state = useQuery({
    queryKey: key,
    queryFn: () => api.post(target, { token }, { schema: GuestProjectEstimateProposal }),
    enabled: Boolean(token),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const [confirmed, setConfirmed] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const attempt = useRef<{ document: string; id: string } | null>(null);
  const accept = useMutation({
    mutationFn: async (pdfSha256: string) => {
      const document = token + ':' + pdfSha256;
      if (attempt.current?.document !== document)
        attempt.current = { document, id: crypto.randomUUID() };
      return api.post(
        target + '/accept',
        AcceptProjectEstimateProposal.parse({
          token,
          pdfSha256,
          confirm: true,
          clientRequestId: attempt.current.id,
        }),
        { schema: GuestProjectEstimateProposal },
      );
    },
    onSuccess: (result) => {
      cache.setQueryData(key, result);
    },
  });
  const proposal = state.data;
  const scope = proposal?.scope;

  async function download() {
    if (!proposal || downloading) return;
    setDownloadError('');
    setDownloading(true);
    try {
      const result = await fetch(target + '/pdf', {
        method: 'POST',
        body: JSON.stringify({ token }),
        headers: { 'content-type': 'application/json' },
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      if (!result.ok || result.headers.get('etag') !== '"' + proposal.pdfSha256 + '"')
        throw new Error('PDF unavailable');
      const blob = await result.blob();
      const hash = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())),
        (byte) => byte.toString(16).padStart(2, '0'),
      ).join('');
      if (hash !== proposal.pdfSha256) throw new Error('PDF integrity check failed');
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = proposal.number + '.pdf';
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch {
      setDownloadError('The approved PDF could not be downloaded. Try again.');
    } finally {
      setDownloading(false);
    }
  }

  return (
    <main id="fl-main" className="js-public" tabIndex={-1}>
      <section className="js-public__card">
        <h1>Project proposal</h1>
        {hash === null || (token && state.isPending) ? (
          <p role="status">Checking your private proposal link…</p>
        ) : !token || state.isError ? (
          <div role="alert">
            <p>This proposal link is unavailable.</p>
            {token && (!isApiError(state.error) || state.error.status >= 500) && (
              <button type="button" onClick={() => void state.refetch()}>
                Retry link
              </button>
            )}
          </div>
        ) : (
          proposal &&
          scope && (
            <>
              <p>
                {scope.companyName} · {proposal.number}
              </p>
              <h2>{scope.title}</h2>
              <p>
                Prepared for {proposal.recipientName} · Valid through {proposal.validUntil}
              </p>
              <h3>Included work</h3>
              <ul>
                {scope.inclusions.map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
              {scope.exclusions.length > 0 && (
                <>
                  <h3>Exclusions</h3>
                  <ul>
                    {scope.exclusions.map((line, index) => (
                      <li key={index}>{line}</li>
                    ))}
                  </ul>
                </>
              )}
              {scope.allowances.length > 0 && (
                <>
                  <h3>Included allowances</h3>
                  <ul>
                    {scope.allowances.map(({ label, amountMinor }, index) => (
                      <li key={index}>
                        {label} · {estimatePrice(amountMinor, scope.currency)}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <dl>
                <dt>Tax</dt>
                <dd>{estimatePrice(scope.taxMinor, scope.currency)}</dd>
                <dt>Total</dt>
                <dd>{estimatePrice(scope.totalMinor, scope.currency)}</dd>
              </dl>
              <p>{scope.taxTreatment}</p>
              <button type="button" disabled={downloading} onClick={() => void download()}>
                {downloading ? 'Checking document…' : 'Download approved proposal PDF'}
              </button>
              {downloadError && <p role="alert">{downloadError}</p>}
              {proposal.acceptedAt ? (
                <p role="status">
                  Accepted on {new Date(proposal.acceptedAt).toLocaleDateString()}
                </p>
              ) : (
                <form
                  aria-label="Accept the project proposal"
                  className="enterprise-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (confirmed && !accept.isPending) accept.mutate(proposal.pdfSha256);
                  }}
                >
                  <label>
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(event) => setConfirmed(event.currentTarget.checked)}
                    />{' '}
                    I accept the scope and price in this proposal.
                  </label>
                  {accept.error && (
                    <p role="alert">
                      {isApiError(accept.error) && [404, 409, 412].includes(accept.error.status)
                        ? 'Reload the proposal to check its current status.'
                        : 'Acceptance could not be confirmed. You can try again.'}
                    </p>
                  )}
                  {accept.error && (
                    <button type="button" onClick={() => void state.refetch()}>
                      Reload proposal
                    </button>
                  )}
                  <button type="submit" disabled={!confirmed || accept.isPending}>
                    {accept.isPending ? 'Recording acceptance…' : 'Accept proposal'}
                  </button>
                </form>
              )}
            </>
          )
        )}
      </section>
    </main>
  );
}
