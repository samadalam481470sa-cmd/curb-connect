'use client';

import { DispatchFieldToday } from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { createApiClient, isApiError } from '../../lib/api';
import { useOnlineStatus } from '../../lib/offline/online';
import { DispatchFieldJournalControls } from './DispatchFieldJournalControls';

const api = createApiClient();
const path = '/portal/vendor/dispatch-field';

export function DispatchFieldTodayView() {
  const online = useOnlineStatus();
  const today = useQuery({
    queryKey: ['portal', 'dispatch-field-today'],
    queryFn: () => api.get('/v1' + path + '/today', { schema: DispatchFieldToday }),
    retry: false,
    gcTime: 0,
  });
  return (
    <main id="fl-main" className="js-public" tabIndex={-1}>
      <section className="js-public__card">
        <h1>Today’s work orders</h1>
        {!online && (
          <p role="status">
            {today.data
              ? 'Offline. Showing the work orders already loaded.'
              : 'Reconnect to load today’s work orders.'}
          </p>
        )}
        {online && today.isPending && <p role="status">Loading your crew’s work…</p>}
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
        {today.isSuccess && today.data.items.length === 0 && (
          <p>No assignments for your crews today.</p>
        )}
        {today.isSuccess &&
          today.data.items.map((item) => (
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
