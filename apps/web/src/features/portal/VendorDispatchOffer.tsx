'use client';

import {
  DecideDispatchOffer,
  DispatchOfferDetail,
  DispatchOfferOutcome,
  DispatchOfferResponse,
} from '@fieldline/contracts';
import { formatMinorUnits } from '@fieldline/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { createApiClient, errorHint, isApiError } from '../../lib/api';
import { DispatchCrewControls } from './DispatchCrewControls';

const api = createApiClient();

const decisions = {
  accepted: 'Accepted',
  declined: 'Declined',
  change_requested: 'Change requested',
};
type Decision = z.infer<typeof DecideDispatchOffer>;

function WorkOrderContact({ name, phone }: { name: string; phone: string }) {
  const number = phone.replace(/[^+0-9]/g, '');
  return (
    <p>
      Work-order contact {name} · {number ? <a href={'tel:' + number}>{phone}</a> : phone}
    </p>
  );
}

export function VendorDispatchOffer({ offerId }: { offerId: string }) {
  const path = '/v1/portal/vendor/dispatch/' + offerId;
  const query = useQuery({
    queryKey: ['portal', 'dispatch-offer', offerId],
    queryFn: () => api.get(path, { schema: DispatchOfferDetail }),
    retry: false,
    gcTime: 0,
  });
  const offer = query.data;
  const outcome = useQuery({
    queryKey: ['portal', 'dispatch-offer-outcome', offerId],
    queryFn: () => api.get(path + '/outcome', { schema: DispatchOfferOutcome }),
    enabled: isApiError(query.error) && query.error.status === 404,
    retry: false,
    gcTime: 0,
  });

  const [decision, setDecision] = useState<Decision['decision'] | null>(null);
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; requestId: string } | null>(null);
  const respond = useMutation({
    mutationFn: (input: Decision) =>
      api.post(path + '/response', input, { schema: DispatchOfferResponse }),
    onSuccess: async () => {
      setDecision(null);
      await query.refetch();
    },
  });

  async function submitResponse(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!decision || respond.isPending) return;
    const fields = new FormData(event.currentTarget);
    const input =
      decision === 'accepted'
        ? {
            decision,
            acknowledgedScope: fields.has('scope'),
            acknowledgedSchedule: fields.has('dates'),
            acknowledgedCompensation: fields.has('compensation'),
          }
        : { decision, reason: fields.get('reason') };
    const key = JSON.stringify(input);
    if (attempt.current?.key !== key) attempt.current = { key, requestId: crypto.randomUUID() };
    const validated = DecideDispatchOffer.safeParse({
      ...input,
      clientRequestId: attempt.current.requestId,
    });
    if (!validated.success) {
      setError(validated.error.issues[0]?.message ?? 'Check your response.');
      return;
    }
    setError('');
    try {
      await respond.mutateAsync(validated.data);
    } catch (cause) {
      setError(errorHint(cause));
    }
  }

  return (
    <main id="fl-main" className="js-public" tabIndex={-1}>
      <section className="js-public__card">
        <h1>Work-order offer</h1>
        <Link href="/portal/vendor/dispatch">Work-order inbox</Link>
        {query.isPending && <p role="status">Loading work order…</p>}
        {query.isError &&
          (isApiError(query.error) && query.error.status === 401 ? (
            <Link
              href={'/sign-in?returnTo=' + encodeURIComponent('/portal/vendor/dispatch/' + offerId)}
            >
              Sign in to open your work order
            </Link>
          ) : outcome.fetchStatus === 'fetching' ? (
            <p role="status">Checking work-order status…</p>
          ) : outcome.data ? (
            <section aria-label="Work-order status">
              <p role="status">
                {outcome.data.status === 'expired'
                  ? 'This offer expired.'
                  : 'A newer work-order offer replaced this one.'}
              </p>
              <WorkOrderContact {...outcome.data.contact} />
            </section>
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
            <WorkOrderContact {...offer.siteContact} />
            <a href={path + '/work-order.pdf'} download>
              Download work order
            </a>
            {offer.response ? (
              <section aria-label="Work-order response">
                <p role="status">{decisions[offer.response.decision]}</p>
                <p>
                  <time>{offer.response.recordedAt}</time>
                </p>
                {offer.response.reason && <p>{offer.response.reason}</p>}
              </section>
            ) : (
              <section aria-label="Respond to work order">
                {!decision && (
                  <>
                    <button type="button" onClick={() => setDecision('accepted')}>
                      Accept
                    </button>
                    <button type="button" onClick={() => setDecision('declined')}>
                      Decline
                    </button>
                    <button type="button" onClick={() => setDecision('change_requested')}>
                      Request change
                    </button>
                  </>
                )}
                {decision && (
                  <form aria-label="Confirm work-order response" onSubmit={submitResponse}>
                    <fieldset disabled={respond.isPending}>
                      <legend>{decisions[decision]}</legend>
                      {decision === 'accepted' ? (
                        <>
                          <label>
                            <input type="checkbox" name="scope" required /> I reviewed the work
                            scope
                          </label>
                          <label>
                            <input type="checkbox" name="dates" required /> I reviewed the requested
                            dates
                          </label>
                          <label>
                            <input type="checkbox" name="compensation" required />{' '}
                            {offer.compensation
                              ? 'I reviewed the stated contractor compensation'
                              : 'I reviewed the compensation terms in my agreement'}
                          </label>
                        </>
                      ) : (
                        <label>
                          Response reason{' '}
                          <textarea name="reason" minLength={5} maxLength={2000} required />
                        </label>
                      )}
                      <button type="submit">Record response</button>
                      <button
                        type="button"
                        onClick={() => {
                          setDecision(null);
                          setError('');
                        }}
                      >
                        Cancel
                      </button>
                    </fieldset>
                  </form>
                )}
              </section>
            )}
            {error && <p role="alert">{error}</p>}
            {offer.response?.decision === 'accepted' && <DispatchCrewControls offerId={offerId} />}
          </>
        )}
      </section>
    </main>
  );
}
