'use client';

import { VendorPerformance, VendorPerformanceQuery } from '@fieldline/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { errorHint } from '../../lib/api';
import { useApi } from '../../lib/session';

function defaultPeriod() {
  const today = Date.now();
  return {
    start: new Date(today - 90 * 86_400_000).toISOString().slice(0, 10),
    end: new Date(today).toISOString().slice(0, 10),
  };
}

export function VendorPerformancePanel({ orgId, vendorId }: { orgId: string; vendorId: string }) {
  const { api } = useApi();
  const [open, setOpen] = useState(false);
  const [period, setPeriod] = useState(defaultPeriod);
  const [error, setError] = useState('');
  const query = useInfiniteQuery({
    queryKey: ['enterprise', orgId, 'vendor-performance', vendorId, period],
    enabled: open,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.get(`/v1/enterprise/vendors/${vendorId}/performance`, {
        schema: VendorPerformance,
        query: { ...period, cursor: pageParam ?? undefined },
      }),
    getNextPageParam: (page) => page.nextCursor,
  });
  const report = query.data?.pages[0];
  const facts = query.data?.pages.flatMap((page) => page.response.facts) ?? [];
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const next = VendorPerformanceQuery.safeParse({
      start: form.get('start'),
      end: form.get('end'),
    });
    if (!next.success) {
      setError(next.error.issues[0]?.message ?? 'Check the date range.');
      return;
    }
    setError('');
    setPeriod({ start: next.data.start, end: next.data.end });
  }
  return (
    <details
      className="enterprise-panel enterprise-stack"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Vendor performance</summary>
      <form className="enterprise-stack" aria-label="Performance dates" onSubmit={apply}>
        <label>
          Start date <input name="start" type="date" defaultValue={period.start} required />
        </label>
        <label>
          End date <input name="end" type="date" defaultValue={period.end} required />
        </label>
        <button type="submit">Apply performance dates</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {open && query.isPending && <p role="status">Loading performance…</p>}
      {query.isError && (
        <>
          <p role="alert">{errorHint(query.error)}</p>
          <button type="button" onClick={() => void query.refetch()}>
            Retry performance
          </button>
        </>
      )}
      {report && (
        <section aria-label="RFQ response performance">
          <h2>RFQ response</h2>
          {report.response.responseRate === null ? (
            <p>Insufficient RFQ history for this date range.</p>
          ) : (
            <>
              <p>
                {report.response.responseRate}% responded. {report.response.responded} first quotes
                from {report.response.invited} confirmed invitations on closed RFQs.
              </p>
              {report.response.meanResponseMinutes !== null && (
                <p>Average time to first quote {report.response.meanResponseMinutes} minutes.</p>
              )}
              <p>
                As of <time dateTime={report.asOf}>{new Date(report.asOf).toLocaleString()}</time>
              </p>
              <details>
                <summary>View response records</summary>
                <ul aria-label="RFQ response records">
                  {facts.map((fact) => (
                    <li key={fact.deliveryId}>
                      <strong>{fact.title}</strong> · {fact.projectName} · Issue revision{' '}
                      {fact.issuedRevision}
                      <p>
                        Sent{' '}
                        <time dateTime={fact.sentAt}>{new Date(fact.sentAt).toLocaleString()}</time>
                      </p>
                      {fact.respondedAt ? (
                        <p>
                          First quote{' '}
                          <time dateTime={fact.respondedAt}>
                            {new Date(fact.respondedAt).toLocaleString()}
                          </time>
                        </p>
                      ) : (
                        <p>No quote received</p>
                      )}
                    </li>
                  ))}
                </ul>
                {query.hasNextPage && (
                  <button
                    type="button"
                    disabled={query.isFetchingNextPage}
                    onClick={() => void query.fetchNextPage()}
                  >
                    Load more response records
                  </button>
                )}
              </details>
            </>
          )}
        </section>
      )}
    </details>
  );
}
