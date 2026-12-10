'use client';

import { VendorDirectoryPage, VendorDirectoryQuery } from '@fieldline/contracts';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, type FormEvent } from 'react';
import type { z } from 'zod';
import { errorHint } from '../../lib/api';
import { useApi, useSession } from '../../lib/session';
import { SuiteStatus } from './schemas';
import { VendorOnboarding } from './VendorOnboarding';
import { VendorPerformancePanel } from './VendorPerformancePanel';
import { VendorFinancialRecords } from './VendorFinancialRecords';
import { VendorArchiveControls } from './VendorArchiveControls';
import { VendorDecision, VendorQualificationDesk } from './VendorQualificationDesk';

type VendorState = NonNullable<z.infer<typeof VendorDirectoryQuery>['status']>;
const statuses: Record<VendorState, string> = {
  pending: 'Pending qualification',
  approved: 'Approved',
  rejected: 'Rejected',
  review_due: 'Review due',
  suspended: 'Suspended',
  archived: 'Archived',
};

export function EnterpriseVendorWorkspace({
  area,
  vendorId,
}: {
  area: 'directory' | 'onboarding' | 'detail';
  vendorId?: string;
}) {
  const session = useSession();
  const { api } = useApi();
  const canInvite = session.can('org:settings_update');
  const canReview = session.can('vendor_compliance:review');
  const canReadPerformance = session.can('vendor_performance:read');
  const available =
    canReview || (area === 'onboarding' && canInvite) || (area === 'detail' && canReadPerformance);
  const suite = useQuery({
    queryKey: ['enterprise', session.orgId, 'vendor-workspace-status'],
    queryFn: () => api.get('/v1/enterprise/status', { schema: SuiteStatus }),
    enabled: available,
  });
  const title =
    area === 'onboarding' ? 'Vendor onboarding' : area === 'detail' ? 'Vendor record' : 'Vendors';
  return (
    <main className="enterprise-suite">
      <header className="enterprise-hero">
        <p className="enterprise-kicker">
          {session.me.memberships.find(({ orgId }) => orgId === session.orgId)?.orgDisplayName ??
            'Enterprise Suite'}
        </p>
        <h1>{title}</h1>
      </header>
      <nav className="enterprise-projectbar" aria-label="Vendor management">
        <Link href="/enterprise">Enterprise Suite</Link>
        {canReview && (
          <Link href="/enterprise/vendors" aria-current={area === 'directory' ? 'page' : undefined}>
            Vendor directory
          </Link>
        )}
        {(canInvite || canReview) && (
          <Link
            href="/enterprise/vendors/onboarding"
            aria-current={area === 'onboarding' ? 'page' : undefined}
          >
            Onboarding
          </Link>
        )}
        {canReview && <Link href="/enterprise/compliance/expirations">Credential expirations</Link>}
        {canReview && <Link href="/enterprise/vendors/partners">Shared vendor profiles</Link>}
        <Link href="/enterprise/bids">Project bidding and assignments</Link>
      </nav>
      {!available ? (
        <p className="enterprise-panel" role="alert">
          Vendor management access is unavailable for this account.
        </p>
      ) : (
        <>
          {suite.isPending && (
            <p className="enterprise-panel" role="status">
              Checking Enterprise Suite access…
            </p>
          )}
          {suite.isError && (
            <div className="enterprise-panel">
              <p role="alert">{errorHint(suite.error)}</p>
              <button type="button" onClick={() => void suite.refetch()}>
                Retry vendor workspace
              </button>
            </div>
          )}
          {suite.data && !suite.data.enabled && (
            <p className="enterprise-panel">
              Enable the Commercial Suite to open vendor management.{' '}
              <Link href="/enterprise">Open Enterprise Suite</Link>
            </p>
          )}
          {suite.data?.enabled && area === 'directory' && (
            <Suspense fallback={<p role="status">Loading vendor filters…</p>}>
              <VendorDirectory orgId={session.orgId} />
            </Suspense>
          )}
          {suite.data?.enabled && area === 'onboarding' && (
            <div className="enterprise-stack">
              {canInvite && <VendorOnboarding orgId={session.orgId} initiallyOpen />}
              {canReview && <VendorQualificationDesk orgId={session.orgId} />}
            </div>
          )}
          {suite.data?.enabled && area === 'detail' && vendorId && (
            <div className="enterprise-panel">
              {canReview && <VendorDecision orgId={session.orgId} vendorId={vendorId} />}
              {canReadPerformance && (
                <VendorPerformancePanel orgId={session.orgId} vendorId={vendorId} />
              )}
              {canInvite && session.can('ap:read') && (
                <>
                  <VendorFinancialRecords
                    orgId={session.orgId}
                    vendorId={vendorId}
                    canLink={session.can('ap:write')}
                  />
                  <VendorArchiveControls orgId={session.orgId} vendorId={vendorId} />
                </>
              )}
            </div>
          )}
        </>
      )}
    </main>
  );
}

function VendorDirectory({ orgId }: { orgId: string }) {
  const { api } = useApi();
  const router = useRouter();
  const params = useSearchParams();
  const validated = VendorDirectoryQuery.pick({ search: true, status: true }).safeParse({
    search: params.get('search') || undefined,
    status: params.get('status') || undefined,
  });
  const filter: Pick<z.infer<typeof VendorDirectoryQuery>, 'search' | 'status'> = validated.success
    ? validated.data
    : {};
  const filterKey = JSON.stringify(filter);
  const results = useInfiniteQuery({
    queryKey: ['enterprise', orgId, 'vendor-directory', filter],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.get('/v1/enterprise/vendors/directory', {
        schema: VendorDirectoryPage,
        query: { ...filter, cursor: pageParam ?? undefined },
      }),
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
  });
  const records = results.data?.pages.flatMap(({ items }) => items) ?? [];
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const search = String(form.get('search') ?? '').trim();
    const selected = VendorDirectoryQuery.shape.status.safeParse(form.get('status') || undefined);
    const next = new URLSearchParams();
    if (search) next.set('search', search);
    if (selected.success && selected.data) next.set('status', selected.data);
    router.push('/enterprise/vendors' + (next.size ? '?' + next.toString() : ''), {
      scroll: false,
    });
  }
  return (
    <section className="enterprise-panel enterprise-stack" aria-label="Vendor directory results">
      <form
        key={filterKey}
        aria-label="Filter vendors"
        className="enterprise-form"
        onSubmit={apply}
      >
        <label>
          Search by vendor name
          <input name="search" type="search" maxLength={120} defaultValue={filter.search ?? ''} />
        </label>
        <label>
          Qualification status
          <select name="status" defaultValue={filter.status ?? ''}>
            <option value="">All statuses</option>
            {Object.entries(statuses).map(([value, title]) => (
              <option key={value} value={value}>
                {title}
              </option>
            ))}
          </select>
        </label>
        <button type="submit">Apply vendor filters</button>
      </form>
      {results.isPending && <p role="status">Loading vendor directory…</p>}
      {results.isError && (
        <div>
          <p role="alert">{errorHint(results.error)}</p>
          <button type="button" onClick={() => void results.refetch()}>
            Retry loading vendors
          </button>
        </div>
      )}
      {results.isSuccess && records.length === 0 && (
        <p>
          {filter.search || filter.status
            ? 'No matching vendors.'
            : 'No vendors are in the directory.'}
        </p>
      )}
      {records.length > 0 && (
        <ul aria-label="Vendor directory">
          {records.map((record) => (
            <li key={record.id}>
              <Link href={'/enterprise/vendors/' + record.id}>{record.legalName}</Link> ·{' '}
              {statuses[record.status]}
              {record.profileRevision && ' · Profile revision ' + record.profileRevision}
              {record.tradeNames.length > 0 && <p>{record.tradeNames.join(', ')}</p>}
              {record.regionCodes.length > 0 && <p>{record.regionCodes.join(', ')}</p>}
              {record.nextReviewOn && <p>Next review {record.nextReviewOn}</p>}
            </li>
          ))}
        </ul>
      )}
      {results.hasNextPage && (
        <button disabled={results.isFetchingNextPage} onClick={() => void results.fetchNextPage()}>
          More vendors
        </button>
      )}
    </section>
  );
}
