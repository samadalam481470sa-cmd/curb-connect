'use client';

import { SharedPartnerVendorProfiles } from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { errorHint, isApiError } from '../../lib/api';
import { useApi, useSession } from '../../lib/session';

export function SharedPartnerVendors() {
  const { api } = useApi();
  const session = useSession();
  const authorized = Boolean(session.orgId && session.can('vendor_compliance:review'));
  const partners = useQuery({
    queryKey: ['enterprise', session.orgId, 'shared-partner-vendors'],
    queryFn: () =>
      api.get('/v1/enterprise/vendors/partner-profiles', { schema: SharedPartnerVendorProfiles }),
    enabled: authorized,
  });
  const denied =
    !authorized || (isApiError(partners.error) && [401, 403, 404].includes(partners.error.status));
  return (
    <main className="enterprise-suite">
      <header className="enterprise-hero">
        <h1>Shared vendor profiles</h1>
      </header>
      <nav className="enterprise-projectbar" aria-label="Vendor management">
        <Link href="/enterprise/vendors">Vendor directory</Link>
      </nav>
      {denied ? (
        <p className="enterprise-panel" role="alert">
          Shared vendor profiles are unavailable for this account.
        </p>
      ) : (
        <section className="enterprise-panel enterprise-stack">
          {partners.isPending && <p role="status">Loading shared profiles…</p>}
          {partners.isError && (
            <p role="alert">
              {errorHint(partners.error)}{' '}
              <button type="button" onClick={() => void partners.refetch()}>
                Retry shared profiles
              </button>
            </p>
          )}
          {partners.isSuccess && partners.data.items.length === 0 && (
            <p>No connected vendors have opted to share fields with this company.</p>
          )}
          {partners.isSuccess && partners.data.items.length > 0 && (
            <ul className="enterprise-stack" aria-label="Shared vendor profiles">
              {partners.data.items.map((profile) => (
                <li className="enterprise-panel" key={profile.id}>
                  <h2>{profile.legalName ?? 'Shared profile'}</h2>
                  {profile.trades && <p>Trades · {profile.trades.join(', ')}</p>}
                  {profile.serviceRegions && (
                    <p>Service regions · {profile.serviceRegions.join(', ')}</p>
                  )}
                  <p>
                    Shared on{' '}
                    <time dateTime={profile.sharedAt}>
                      {new Date(profile.sharedAt).toLocaleDateString()}
                    </time>
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </main>
  );
}
