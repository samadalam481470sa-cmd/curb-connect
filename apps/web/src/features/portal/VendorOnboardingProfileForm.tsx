'use client';

import {
  SubmitVendorOnboardingProfile,
  VendorOnboardingProfile,
  VendorOnboardingProfileWorkspace,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { createApiClient, errorHint, isApiError } from '../../lib/api';
import { VendorCredentialForm } from './VendorCredentialForm';

type Workspace = z.infer<typeof VendorOnboardingProfileWorkspace>;
type Profile = z.infer<typeof VendorOnboardingProfile>;
const api = createApiClient();

export function VendorOnboardingProfileForm({
  invitationId,
  token,
  onSignIn,
}: {
  invitationId: string;
  token: string;
  onSignIn: () => void;
}) {
  const endpoint = '/v1/portal/vendor/onboarding/' + invitationId + '/profile';
  const workspace = useQuery({
    queryKey: ['portal', 'vendor-onboarding-profile', invitationId, token],
    queryFn: () =>
      api.post(endpoint + '/open', { token }, { schema: VendorOnboardingProfileWorkspace }),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState<Profile | null>(null);
  if (workspace.isPending) return <p role="status">Checking profile access…</p>;
  if (workspace.isError) {
    if (isApiError(workspace.error) && workspace.error.status === 401)
      return (
        <button type="button" onClick={onSignIn}>
          Sign in to complete profile
        </button>
      );
    if (isApiError(workspace.error) && workspace.error.status === 404)
      return <p role="status">Profile access requires the verified account for this invitation.</p>;
    return (
      <>
        <p role="alert">{errorHint(workspace.error)}</p>
        <button type="button" onClick={() => void workspace.refetch()}>
          Retry checking profile access
        </button>
      </>
    );
  }
  const profile = saved ?? workspace.data.profile;
  return (
    <section aria-label="Vendor profile">
      {profile && <p role="status">Profile revision {profile.revision} submitted for review.</p>}
      {editing ? (
        <ProfileForm
          workspace={workspace.data}
          profile={profile}
          endpoint={endpoint}
          token={token}
          onCancel={() => setEditing(false)}
          onSaved={(receipt) => {
            setSaved(receipt);
            setEditing(false);
          }}
        />
      ) : (
        <button type="button" onClick={() => setEditing(true)}>
          {profile ? 'Update submitted profile' : 'Complete profile'}
        </button>
      )}
      <VendorCredentialForm invitationId={invitationId} token={token} />
    </section>
  );
}

function ProfileForm({
  workspace,
  profile,
  endpoint,
  token,
  onCancel,
  onSaved,
}: {
  workspace: Workspace;
  profile: Profile | null;
  endpoint: string;
  token: string;
  onCancel: () => void;
  onSaved: (profile: Profile) => void;
}) {
  const primary = profile?.contacts.find(({ primary }) => primary);
  const existingContacts = profile?.contacts.filter((contact) => !contact.primary);
  const [contactCount, setContactCount] = useState(existingContacts?.length ?? 0);
  const [regionIds, setRegionIds] = useState(profile?.regions.map(({ id }) => id) ?? []);
  const [region, setRegion] = useState('');
  const [error, setError] = useState('');
  const [remote, setRemote] = useState<Profile | null>(null);
  const [revision, setRevision] = useState(profile?.revision ?? 0);
  const attempt = useRef<{ input: string; id: string } | null>(null);
  const save = useMutation({
    mutationFn: (input: z.infer<typeof SubmitVendorOnboardingProfile>) =>
      api.post(endpoint, input, { schema: VendorOnboardingProfile, ifMatch: revision }),
    onSuccess: onSaved,
  });
  const checkLatest = useMutation({
    mutationFn: () =>
      api.post(endpoint + '/open', { token }, { schema: VendorOnboardingProfileWorkspace }),
    onSuccess: ({ profile: current }) => setRemote(current),
    onError: (cause) => setError(errorHint(cause)),
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending || remote) return;
    const form = new FormData(event.currentTarget);
    const contacts = [
      {
        name: form.get('primaryName'),
        email: workspace.verifiedEmail,
        phone: form.get('primaryPhone') || null,
        primary: true,
      },
    ];
    for (let index = 0; index < contactCount; index++) {
      const name = form.get('contactName' + index);
      const email = form.get('contactEmail' + index);
      const phone = form.get('contactPhone' + index);
      if (name || email || phone)
        contacts.push({ name, email: String(email).trim(), phone: phone || null, primary: false });
    }
    const input = {
      token,
      vendorId: workspace.vendorId,
      legalName: form.get('legalName'),
      dba: form.get('dba') || null,
      contacts,
      tradeIds: form.getAll('trades'),
      regionIds,
    };
    const value = JSON.stringify(input);
    if (attempt.current?.input !== value)
      attempt.current = { input: value, id: crypto.randomUUID() };
    setError('');
    try {
      await save.mutateAsync(
        SubmitVendorOnboardingProfile.parse({ ...input, clientRequestId: attempt.current.id }),
      );
    } catch (cause) {
      setError(
        cause instanceof z.ZodError
          ? (cause.issues[0]?.message ?? 'Check the form.')
          : errorHint(cause),
      );
    }
  }
  const conflict = isApiError(save.error) && [409, 412].includes(save.error.status);
  return (
    <form className="enterprise-stack" onSubmit={submit}>
      <label>
        Legal business name
        <input
          name="legalName"
          defaultValue={profile?.legalName ?? workspace.legalName}
          minLength={2}
          maxLength={180}
          required
        />
      </label>
      <label>
        Doing business as
        <input name="dba" defaultValue={profile?.dba ?? ''} minLength={2} maxLength={180} />
      </label>
      <fieldset>
        <legend>Primary business contact</legend>
        <label>
          Contact name
          <input
            name="primaryName"
            defaultValue={primary?.name}
            minLength={2}
            maxLength={120}
            required
          />
        </label>
        <label>
          Verified contact email
          <input type="email" value={workspace.verifiedEmail} readOnly />
        </label>
        <label>
          Contact phone
          <input
            name="primaryPhone"
            type="tel"
            defaultValue={primary?.phone ?? ''}
            maxLength={40}
          />
        </label>
      </fieldset>
      {Array.from({ length: contactCount }, (_, index) => (
        <fieldset key={index}>
          <legend>Additional contact {index + 1}</legend>
          <label>
            Contact name
            <input
              name={'contactName' + index}
              defaultValue={existingContacts?.[index]?.name}
              maxLength={120}
            />
          </label>
          <label>
            Contact email
            <input
              name={'contactEmail' + index}
              type="email"
              defaultValue={existingContacts?.[index]?.email}
              maxLength={254}
            />
          </label>
          <label>
            Contact phone
            <input
              name={'contactPhone' + index}
              type="tel"
              defaultValue={existingContacts?.[index]?.phone ?? ''}
              maxLength={40}
            />
          </label>
        </fieldset>
      ))}
      {contactCount < 19 && (
        <button type="button" onClick={() => setContactCount((count) => count + 1)}>
          Add another contact
        </button>
      )}
      <fieldset>
        <legend>Invited trades</legend>
        {workspace.trades.map(({ id, name }) => (
          <label key={id}>
            <input
              type="checkbox"
              name="trades"
              value={id}
              defaultChecked={
                profile?.trades.some((trade) => trade.id === id) ?? workspace.trades.length === 1
              }
            />{' '}
            {name}
          </label>
        ))}
      </fieldset>
      <label>
        Service region
        <select value={region} onChange={(event) => setRegion(event.target.value)}>
          <option value="">Choose a region</option>
          {workspace.regions
            .filter(({ id }) => !regionIds.includes(id))
            .map(({ id, code, name }) => (
              <option key={id} value={id}>
                {name} ({code})
              </option>
            ))}
        </select>
      </label>
      <button
        type="button"
        disabled={!region || regionIds.length >= 30}
        onClick={() => {
          setRegionIds((ids) => [...ids, region]);
          setRegion('');
        }}
      >
        Add service region
      </button>
      <ul aria-label="Selected service regions">
        {workspace.regions
          .filter(({ id }) => regionIds.includes(id))
          .map(({ id, name }) => (
            <li key={id}>
              {name}{' '}
              <button
                type="button"
                aria-label={'Remove ' + name}
                onClick={() => setRegionIds((ids) => ids.filter((current) => current !== id))}
              >
                Remove
              </button>
            </li>
          ))}
      </ul>
      {error && <p role="alert">{error}</p>}
      {conflict && !remote && (
        <button type="button" disabled={checkLatest.isPending} onClick={() => checkLatest.mutate()}>
          Review current profile revision
        </button>
      )}
      {remote && (
        <div>
          <p>
            Current profile revision {remote.revision} for {remote.legalName}
          </p>
          <p>
            {remote.trades.map(({ name }) => name).join(', ')} ·{' '}
            {remote.regions.map(({ name }) => name).join(', ')}
          </p>
          <button
            type="button"
            onClick={() => {
              setRevision(remote.revision);
              setRemote(null);
              setError('');
              attempt.current = null;
              save.reset();
            }}
          >
            Use my edits with the current revision
          </button>
        </div>
      )}
      <div>
        <button type="submit" disabled={save.isPending || Boolean(remote)}>
          {save.isPending ? 'Submitting…' : 'Submit profile for review'}
        </button>
        <button type="button" disabled={save.isPending} onClick={onCancel}>
          Cancel profile edits
        </button>
      </div>
    </form>
  );
}
