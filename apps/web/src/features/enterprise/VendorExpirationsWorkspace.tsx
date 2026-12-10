'use client';

import { VendorExpirationRange, VendorExpirationsPage } from '@fieldline/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { errorHint, isApiError } from '../../lib/api';
import { useApi, useSession } from '../../lib/session';
import { VendorExpiryWarningControls } from './VendorExpiryWarningControls';

const route = '/enterprise/compliance/expirations';
const denied = 'Credential expiration access is unavailable for this account.';
const types = { insurance: 'Insurance', license: 'License', w9: 'W-9', safety: 'Safety' };

export function VendorExpirationsWorkspace() {
  const session = useSession();
  const orgId = session.orgId;
  const organization = session.me.memberships.find((membership) => membership.orgId === orgId);
  const canReview = orgId && session.can('vendor_compliance:review');
  return (
    <main className="enterprise-suite">
      <header className="enterprise-hero">
        {organization && <p className="enterprise-kicker">{organization.orgDisplayName}</p>}
        <h1>Credential expirations</h1>
      </header>
      <nav className="enterprise-projectbar" aria-label="Vendor management">
        <Link href="/enterprise">Enterprise Suite</Link>
        {canReview && <Link href="/enterprise/vendors">Vendor directory</Link>}
        <Link href="/portal/vendor/profile">My vendor credentials</Link>
      </nav>
      {canReview ? (
        <>
          <Suspense
            fallback={
              <p className="enterprise-panel" role="status">
                Loading expirations…
              </p>
            }
          >
            <ExpirationRecords key={orgId} orgId={orgId} />
          </Suspense>
          {session.can('org:settings_update') && (
            <VendorExpiryWarningControls key={orgId} orgId={orgId} />
          )}
        </>
      ) : (
        <p className="enterprise-panel" role="alert">
          {denied}
        </p>
      )}
    </main>
  );
}

function ExpirationRecords({ orgId }: { orgId: string }) {
  const { api } = useApi();
  const router = useRouter();
  const params = useSearchParams();
  const parsed = VendorExpirationRange.safeParse(params.get('range'));
  const range = parsed.success ? parsed.data : '60';
  const query = useInfiniteQuery({
    queryKey: ['enterprise', orgId, 'vendor-expirations', range],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.get('/v1' + route, {
        schema: VendorExpirationsPage,
        query: { range, cursor: pageParam ?? undefined },
      }),
    getNextPageParam: (page) => page.nextCursor,
  });
  const records = query.data?.pages.flatMap(({ items }) => items) ?? [];
  const date = query.data?.pages[0]?.effectiveOn;
  const forbidden = isApiError(query.error) && [403, 404].includes(query.error.status);
  if (forbidden)
    return (
      <p className="enterprise-panel" role="alert">
        {denied}
      </p>
    );
  return (
    <section className="enterprise-panel enterprise-stack" aria-label="Expiring vendor credentials">
      <label>
        Expiration range
        <select
          value={range}
          onChange={(event) => router.push(route + '?range=' + event.target.value)}
        >
          <option value="30">Next 30 days</option>
          <option value="60">Next 60 days</option>
          <option value="90">Next 90 days</option>
          <option value="expired">Expired</option>
          <option value="all">All dates</option>
        </select>
      </label>
      {query.isPending && <p role="status">Loading credential records…</p>}
      {query.isError && (
        <div role="alert">
          <p>{errorHint(query.error)}</p>
          {isApiError(query.error) && <p>Request ID {query.error.correlationId}</p>}
          <button type="button" onClick={() => void query.refetch()}>
            Retry expirations
          </button>
        </div>
      )}
      {query.isSuccess && records.length === 0 && (
        <p>
          No current credential revisions match this range.{' '}
          <Link href="/enterprise/vendors">Open vendor records</Link>
        </p>
      )}
      {records.length > 0 && (
        <>
          <p>
            Latest submitted revision for each credential type as of <time>{date}</time>.
          </p>
          <ul className="enterprise-stack" aria-label="Credential expiration records">
            {records.map((record) => (
              <li className="enterprise-panel" key={record.credentialId}>
                <h2>
                  <Link href={'/enterprise/vendors/' + record.vendorId}>{record.legalName}</Link>
                </h2>
                <p>
                  {types[record.documentType]} · Revision {record.revision} · Expires{' '}
                  <time dateTime={record.expiresOn}>{record.expiresOn}</time>
                </p>
                {date && record.expiresOn < date && <p>Expired</p>}
                {record.suspended && <p>Vendor suspended</p>}
              </li>
            ))}
          </ul>
        </>
      )}
      {query.hasNextPage && (
        <button
          type="button"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetchingNextPage ? 'Loading records…' : 'Load more credentials'}
        </button>
      )}
    </section>
  );
}
