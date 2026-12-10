'use client';

import { DispatchOfferDetail } from '@fieldline/contracts';
import { formatMinorUnits } from '@fieldline/ui';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { createApiClient, isApiError } from '../../lib/api';

const api = createApiClient();

export function VendorDispatchOffer({ offerId }: { offerId: string }) {
  const path = '/v1/portal/vendor/dispatch/' + offerId;
  const query = useQuery({
    queryKey: ['portal', 'dispatch-offer', offerId],
    queryFn: () => api.get(path, { schema: DispatchOfferDetail }),
    retry: false,
    gcTime: 0,
  });
  const offer = query.data;
  return (
    <main id="fl-main" className="js-public" tabIndex={-1}>
      <section className="js-public__card">
        <h1>Work-order offer</h1>
        {query.isPending && <p role="status">Loading work order…</p>}
        {query.isError &&
          (isApiError(query.error) && query.error.status === 401 ? (
            <Link
              href={'/sign-in?returnTo=' + encodeURIComponent('/portal/vendor/dispatch/' + offerId)}
            >
              Sign in to open your work order
            </Link>
          ) : (
            <div>
              <p role="alert">This work-order offer is unavailable for your account.</p>
              <button type="button" onClick={() => void query.refetch()}>
                Retry work order
              </button>
            </div>
          ))}
        {!query.isError && offer && (
          <>
            <h2>
              {offer.projectName} · {offer.tradeName}
            </h2>
            <p>
              {offer.builderName} · Work order {offer.draftId} · Revision {offer.revision}
            </p>
            <p>
              {offer.address} · Lot {offer.lotNumber}
            </p>
            <p>
              Requested window <time>{offer.requestedStartAt}</time> to{' '}
              <time>{offer.requestedEndAt}</time>
            </p>
            <p>
              Offer expires <time>{offer.expiresAt}</time>
            </p>
            <dl>
              <dt>Work scope</dt>
              <dd>{offer.scope}</dd>
              <dt>Site contact</dt>
              <dd>
                {offer.siteContact.name} · {offer.siteContact.phone}
              </dd>
              <dt>Safety instructions</dt>
              <dd>{offer.safetyInstructions}</dd>
              {offer.compensation && (
                <>
                  <dt>Contractor compensation</dt>
                  <dd>
                    {formatMinorUnits(
                      BigInt(offer.compensation.amountMinor),
                      offer.compensation.currency,
                      'en-US',
                    )}
                  </dd>
                </>
              )}
            </dl>
            <a href={path + '/work-order.pdf'} download>
              Download work order
            </a>
          </>
        )}
      </section>
    </main>
  );
}
