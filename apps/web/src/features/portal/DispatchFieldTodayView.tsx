'use client';

import { DispatchFieldToday } from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { createApiClient, isApiError } from '../../lib/api';
import { useOnlineStatus } from '../../lib/offline/online';
import { getDispatchPacketCache } from '../../lib/offline/dispatchPackets';
import { useMe } from '../../lib/session';
import { DispatchFieldJournalControls } from './DispatchFieldJournalControls';

const api = createApiClient();
const path = '/portal/vendor/dispatch-field';

export function DispatchFieldTodayView() {
  const online = useOnlineStatus();
  const me = useMe();
  const orgId = me.data?.activeOrgId;
  const userId = me.data?.user.id;
  const [expired, setExpired] = useState('');
  const today = useQuery({
    queryKey: ['portal', orgId, userId, 'dispatch-field-today'],
    queryFn: async () => {
      if (!orgId || !userId) throw new Error('No active dispatch workspace.');
      const scope = { orgId, userId };
      const cache = getDispatchPacketCache();
      try {
        const result = await api.get('/v1' + path + '/today', { schema: DispatchFieldToday });
        if (result.userId !== userId || result.orgId !== orgId)
          throw new Error('The dispatch workspace changed.');
        if (result.items.length > 0) await cache.write(scope, result).catch(() => undefined);
        else await cache.clear(scope).catch(() => undefined);
        return result;
      } catch (cause) {
        if (isApiError(cause) && [401, 403, 404].includes(cause.status))
          await cache.clear(scope).catch(() => undefined);
        if (isApiError(cause) && cause.kind === 'network') {
          const saved = await cache.read(scope).catch(() => null);
          if (saved) return saved;
        }
        throw cause;
      }
    },
    enabled: Boolean(orgId && userId && !me.isError),
    networkMode: 'always',
    retry: false,
    gcTime: 0,
  });
  const packets = !me.isError && today.data?.expiresAt !== expired ? today.data : undefined;
  const refetch = today.refetch;
  const expiresAt = packets?.expiresAt;
  useEffect(() => {
    if (!orgId || !userId || !expiresAt) return;
    const timeout = window.setTimeout(
      () => {
        setExpired(expiresAt);
        void getDispatchPacketCache()
          .clear({ orgId, userId })
          .catch(() => undefined);
        if (online) void refetch();
      },
      Math.max(0, Date.parse(expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(timeout);
  }, [expiresAt, online, orgId, refetch, userId]);
  return (
    <main id="fl-main" className="js-public" tabIndex={-1}>
      <section className="js-public__card">
        <h1>Today’s work orders</h1>
        {!online && (
          <p role="status">
            {packets
              ? 'Offline. Showing saved work orders.'
              : 'Reconnect to load today’s work orders.'}
          </p>
        )}
        {me.isSuccess && !orgId && <Link href="/select-workspace">Choose a workspace</Link>}
        {online && userId && orgId && today.isPending && (
          <p role="status">Loading your crew’s work…</p>
        )}
        {today.isError &&
          (isApiError(today.error) && today.error.status === 401 ? (
            <Link href={'/sign-in?returnTo=' + encodeURIComponent(path)}>
              Sign in to view today’s work
            </Link>
          ) : (
            <p role="alert">
              Today’s work is unavailable.{' '}
              <button type="button" onClick={() => void today.refetch()}>
                Retry
              </button>
            </p>
          ))}
        {packets?.items.length === 0 && <p>No assignments for your crews today.</p>}
        {packets?.items.map((item) => (
          <article key={item.reservationId}>
            <h2>
              {item.projectName} · {item.tradeName}
            </h2>
            <p>
              {item.crewName} · {item.builderName}
            </p>
            <p>
              <time>{item.startsAt}</time> to <time>{item.endsAt}</time>
            </p>
            <p>{item.address}</p>
            <a
              href={
                'https://www.google.com/maps/dir/?api=1&destination=' +
                encodeURIComponent(item.address)
              }
              referrerPolicy="no-referrer"
            >
              Directions
            </a>
            <dl>
              <dt>Work scope</dt>
              <dd>{item.scope}</dd>
              <dt>Site contact</dt>
              <dd>
                {item.siteContact.name} · {item.siteContact.phone}
              </dd>
              <dt>Safety instructions</dt>
              <dd>{item.safetyInstructions}</dd>
            </dl>
            <DispatchFieldJournalControls reservationId={item.reservationId} />
          </article>
        ))}
      </section>
    </main>
  );
}
