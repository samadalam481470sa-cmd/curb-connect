'use client';

import { EstablishedVendorDirectory } from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { createApiClient, errorHint, isApiError } from '../../lib/api';
import { VendorCredentialForm } from './VendorCredentialForm';
import { VendorGrantedProjects } from './VendorGrantedProjects';

const api = createApiClient();

export function EstablishedVendorProfiles() {
  const [selected, setSelected] = useState('');
  const directory = useQuery({
    queryKey: ['portal', 'established-vendor-profiles'],
    queryFn: () => api.get('/v1/portal/vendor/profiles', { schema: EstablishedVendorDirectory }),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  const profile = directory.data?.items.find(({ id }) => id === selected);
  return (
    <main id="fl-main" className="js-public" tabIndex={-1}>
      <section className="js-public__card">
        <h1>Vendor profile</h1>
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
            <select value={selected} onChange={(event) => setSelected(event.target.value)}>
              <option value="">Choose a profile</option>
              {directory.data?.items.map(({ id, legalName, company }) => (
                <option key={id} value={id}>
                  {legalName} · {company}
                </option>
              ))}
            </select>
          </label>
        )}
        {profile && (
          <section aria-label={profile.legalName + ' vendor profile'}>
            <h2>{profile.legalName}</h2>
            <p>{profile.company}</p>
            <VendorCredentialForm key={profile.id} invitationId={profile.id} token={null} />
            <VendorGrantedProjects key={profile.id + ':projects'} vendorId={profile.id} />
          </section>
        )}
      </section>
    </main>
  );
}
