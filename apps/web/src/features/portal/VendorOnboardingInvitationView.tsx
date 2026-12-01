'use client';

import { VendorOnboardingAccess, VendorOnboardingPacket } from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { useApi } from '../../lib/session';

function subscribe(change: () => void) {
  window.addEventListener('hashchange', change);
  return () => window.removeEventListener('hashchange', change);
}

export function VendorOnboardingInvitationView({ invitationId }: { invitationId: string }) {
  const hash = useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => null,
  );
  const parsed = VendorOnboardingAccess.safeParse({
    token: new URLSearchParams(hash?.slice(1)).get('invite'),
  });
  const token = parsed.success ? parsed.data.token : '';
  const { api } = useApi();
  const invitation = useQuery({
    queryKey: ['portal', 'vendor-onboarding', invitationId, token],
    queryFn: () =>
      api.post(
        '/v1/portal/vendor/onboarding/' + invitationId,
        { token },
        { schema: VendorOnboardingPacket },
      ),
    enabled: Boolean(token),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  return (
    <main id="fl-main" className="js-public" tabIndex={-1}>
      <section className="js-public__card">
        <h1>Vendor onboarding invitation</h1>
        {(hash === null || (token && invitation.isPending)) && (
          <p role="status">Opening invitation…</p>
        )}
        {hash !== null && !token && (
          <p role="alert">Open the complete invitation link from your email.</p>
        )}
        {invitation.isError && (
          <>
            <p role="alert">This invitation is unavailable or expired.</p>
            <button
              type="button"
              onClick={() => void invitation.refetch()}
              disabled={invitation.isFetching}
            >
              Try again
            </button>
          </>
        )}
        {invitation.data && (
          <>
            <h2>{invitation.data.legalName}</h2>
            <p>{invitation.data.invitedBy} invited your company to onboard as a vendor.</p>
            <ul aria-label="Invited trades">
              {invitation.data.trades.map(({ id, name }) => (
                <li key={id}>{name}</li>
              ))}
            </ul>
            <p>Expires {new Date(invitation.data.expiresAt).toLocaleString()}</p>
          </>
        )}
      </section>
    </main>
  );
}
