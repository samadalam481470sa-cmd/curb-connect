'use client';

import { EstablishedVendorDirectory, EstablishedVendorProfileSummary } from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { createApiClient, errorHint, isApiError } from '../../lib/api';
import { VendorCredentialForm } from './VendorCredentialForm';
import { VendorGrantedProjects } from './VendorGrantedProjects';
import { VendorPartnerSharing } from './VendorPartnerSharing';

const api = createApiClient();
const statuses = {
  pending: 'Pending review',
  approved: 'Approved',
  rejected: 'Not approved',
  review_due: 'Review due',
  suspended: 'Suspended',
  archived: 'Archived',
};

export function EstablishedVendorProfiles() {
  const route = usePathname();
  const router = useRouter();
  const selected = useSearchParams().get('vendor') ?? '';
  function select(vendorId: string) {
    router.push(vendorId ? route + '?vendor=' + encodeURIComponent(vendorId) : route);
  }
  const directory = useQuery({
    queryKey: ['portal', 'established-vendor-profiles'],
    queryFn: () => api.get('/v1/portal/vendor/profiles', { schema: EstablishedVendorDirectory }),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  const admitted = directory.isSuccess && directory.data.items.some(({ id }) => id === selected);
  const summary = useQuery({
    queryKey: ['portal', 'established-vendor-summary', selected],
    queryFn: () =>
      api.get('/v1/portal/vendor/profiles/' + selected, {
        schema: EstablishedVendorProfileSummary,
      }),
    enabled: admitted,
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  const profile = summary.data;
  const accessDenied =
    summary.isError && isApiError(summary.error) && [401, 403, 404].includes(summary.error.status);
  return (
    <main id="fl-main" className="js-public" tabIndex={-1}>
      <section className="js-public__card">
        <h1>Vendor profile</h1>
        <Link href="/portal/vendor/dispatch">Work-order inbox</Link>
        {directory.isPending && <p role="status">Loading profiles…</p>}
        {directory.isError &&
          (isApiError(directory.error) && directory.error.status === 401 ? (
            <Link href="/sign-in?returnTo=%2Fportal%2Fvendor%2Fprofile">
              Sign in to open your profile
            </Link>
          ) : (
            <div>
              <p role="alert">{errorHint(directory.error)}</p>
              <button type="button" onClick={() => void directory.refetch()}>
                Retry profile access
              </button>
            </div>
          ))}
        {directory.data?.items.length === 0 && (
          <p>
            No approved vendor profile is linked to this account. For a pending application, use the
            invitation link from your buyer.
          </p>
        )}
        {Boolean(directory.data?.items.length) && (
          <label>
            Vendor profile
            <select
              value={admitted ? selected : ''}
              onChange={(event) => select(event.target.value)}
            >
              <option value="">Choose a profile</option>
              {directory.data?.items.map(({ id, legalName, company }) => (
                <option key={id} value={id}>
                  {legalName} · {company}
                </option>
              ))}
            </select>
          </label>
        )}
        {selected && directory.isSuccess && !admitted && (
          <p role="alert">This vendor profile is unavailable for your account.</p>
        )}
        {admitted && summary.isPending && (
          <p role="status" aria-busy="true">
            Loading vendor record…
          </p>
        )}
        {admitted &&
          summary.isError &&
          (accessDenied ? (
            <p role="alert">This vendor profile is unavailable for your account.</p>
          ) : (
            <div>
              <p role="alert">{errorHint(summary.error)}</p>
              {isApiError(summary.error) && <p>Request ID {summary.error.correlationId}</p>}
              <button type="button" onClick={() => void summary.refetch()}>
                Retry vendor record
              </button>
            </div>
          ))}
        {selected && <Link href={route}>Back to vendor profiles</Link>}
        {admitted && !summary.isError && profile && (
          <section aria-label={profile.legalName + ' vendor profile'}>
            <h2>{profile.legalName}</h2>
            <p>
              {profile.company} · {statuses[profile.status]}
            </p>
            <p>
              Record {profile.vendorId} · Profile revision {profile.revision}
            </p>
            {profile.nextReviewOn && (
              <p>
                Review date <time dateTime={profile.nextReviewOn}>{profile.nextReviewOn}</time>
              </p>
            )}
            <dl>
              <dt>Trades</dt>
              <dd>{profile.trades.map(({ name }) => name).join(', ')}</dd>
              <dt>Service regions</dt>
              <dd>{profile.regions.map(({ name }) => name).join(', ')}</dd>
            </dl>
            <VendorCredentialForm
              key={profile.vendorId}
              invitationId={profile.vendorId}
              token={null}
              readOnly={profile.status === 'archived'}
            />
            <VendorGrantedProjects
              key={profile.vendorId + ':projects'}
              vendorId={profile.vendorId}
            />
            {profile.status !== 'archived' && (
              <VendorPartnerSharing
                key={profile.vendorId + ':sharing'}
                vendorId={profile.vendorId}
              />
            )}
          </section>
        )}
      </section>
    </main>
  );
}
