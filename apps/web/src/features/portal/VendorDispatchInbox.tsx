'use client';

import { DispatchOfferInbox } from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { createApiClient, isApiError } from '../../lib/api';

const api = createApiClient();
const path = '/portal/vendor/dispatch';
const labels = {
  awaiting_response: 'Awaiting response',
  accepted: 'Accepted',
  declined: 'Declined',
  change_requested: 'Change requested',
};

export function VendorDispatchInbox() {
  const inbox = useQuery({
    queryKey: ['portal', 'dispatch-inbox'],
    queryFn: () => api.get('/v1' + path, { schema: DispatchOfferInbox }),
    gcTime: 0,
    retry: false,
  });
  return (
    <main id="fl-main" className="js-public" tabIndex={-1}>
      <section className="js-public__card">
        <h1>Work-order inbox</h1>
        {inbox.isPending && <p role="status">Loading work orders…</p>}
        {inbox.isError &&
          (isApiError(inbox.error) && inbox.error.status === 401 ? (
            <Link href={'/sign-in?returnTo=' + encodeURIComponent(path)}>
              Sign in to open your inbox
            </Link>
          ) : (
            <div>
              <p role="alert">Work orders are unavailable for this workspace.</p>
              <button type="button" onClick={() => void inbox.refetch()}>
                Retry work orders
              </button>
            </div>
          ))}
        {inbox.isSuccess && inbox.data.items.length === 0 && <p>No work orders are available.</p>}
        {inbox.isSuccess && inbox.data.items.length > 0 && (
          <ul aria-label="Available work orders">
            {inbox.data.items.map((item) => (
              <li key={item.offerId}>
                <Link href={path + '/' + item.offerId}>
                  {item.projectName} · {item.tradeName}
                </Link>
                <p>
                  {item.builderName} · {labels[item.status]}
                </p>
                <p>
                  <time>{item.requestedStartAt}</time> to <time>{item.requestedEndAt}</time>
                </p>
                <p>
                  Work order {item.draftId} · Revision {item.revision}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
