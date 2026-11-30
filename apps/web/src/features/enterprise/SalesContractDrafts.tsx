'use client';

import { SalesContractPacketPage } from '@fieldline/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { formatMinorUnits, Skeleton } from '@fieldline/ui';
import Link from 'next/link';
import type { z } from 'zod';
import { isApiError } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';
import { SalesLeadFailure } from './EnterpriseSalesLeads';

export function SalesContractDrafts() {
  const { api } = useApi();
  const session = useSession();
  const permitted =
    session.can('enterprise_sales:manage') && session.can('enterprise_sales:intake');
  const query = useInfiniteQuery({
    queryKey: orgKey(session.orgId, 'enterprise', 'sales-contracts'),
    queryFn: ({ pageParam, signal }) =>
      api.get('/v1/enterprise/sales/contracts', {
        query: { cursor: pageParam },
        schema: SalesContractPacketPage,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (page: z.infer<typeof SalesContractPacketPage>) => page.nextCursor,
    enabled: permitted,
    refetchOnMount: 'always',
  });
  const denied =
    !permitted || (isApiError(query.error) && [401, 403, 404].includes(query.error.status));
  const view = !denied && query.isFetchedAfterMount ? query.data : undefined;
  const packets = view?.pages.flatMap(({ items }) => items) ?? [];
  return (
    <main className="enterprise-suite">
      <header className="enterprise-hero">
        <Link href="/enterprise/sales/leads" className="enterprise-back">
          ← Sales leads
        </Link>
        <h1>Sales contracts</h1>
      </header>
      {denied && <p role="alert">Sales contracts are unavailable.</p>}
      {!denied && !view && !query.error && (
        <Skeleton variant="card" label="Loading contract drafts" />
      )}
      {!denied && query.error && (
        <SalesLeadFailure error={query.error} retry={() => void query.refetch()} />
      )}
      {view && (
        <section className="enterprise-panel" aria-label="Prepared sales contracts">
          <h2>Unsigned contract drafts</h2>
          <nav className="enterprise-media-toolbar" aria-label="Contract preparation">
            <Link href="/enterprise/sales/pipeline">Sales pipeline</Link>
            <Link href="/enterprise/sales/legal-templates">Approved legal templates</Link>
          </nav>
          {!packets.length && <p>Prepare a contract draft from an accepted Sales proposal.</p>}
          <ul className="enterprise-change-history">
            {packets.map((packet) => (
              <li key={packet.id}>
                <Link
                  href={'/enterprise/sales/opportunities/' + packet.opportunityId + '/contract'}
                >
                  {packet.number}
                </Link>
                <strong>{packet.opportunityName}</strong>
                <span>
                  Revision {packet.revision} ·{' '}
                  {formatMinorUnits(
                    BigInt(packet.totalMinor),
                    packet.currency,
                    session.me.user.locale,
                  )}
                </span>
                <time dateTime={packet.preparedAt}>
                  {new Date(packet.preparedAt).toLocaleString()}
                </time>
              </li>
            ))}
          </ul>
          {query.hasNextPage && (
            <button
              type="button"
              onClick={() => void query.fetchNextPage()}
              disabled={query.isFetchingNextPage}
            >
              Show older drafts
            </button>
          )}
        </section>
      )}
    </main>
  );
}
