'use client';

import {
  ApproveRfqVendor,
  ApprovedRfqVendor,
  InviteReviewedRfqVendors,
  ProcurementRegion,
  RfqInvitation,
  RfqInvitationList,
  type PublishedRfqScopeTemplate,
  type RfqVendorEligibilityReason,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { errorHint, isApiError } from '../../lib/api';
import { useApi } from '../../lib/session';
import { RfqDeliveryControls } from './RfqDeliveryControls';
import { RfqSiteVisitWaivers } from './RfqSiteVisitWaivers';
import { RfqReminderHistory } from './RfqReminderHistory';

type Profile = z.infer<typeof ApprovedRfqVendor>;
type Template = z.infer<typeof PublishedRfqScopeTemplate>;
const endpoint = '/v1/enterprise/bidding/vendors';
const profilesResponse = z.object({ items: z.array(ApprovedRfqVendor) });
const inviteResult = z.object({ items: z.array(RfqInvitation) });
const eligibility: Record<z.infer<typeof RfqVendorEligibilityReason>, string> = {
  trade_mismatch: 'Unqualified trade',
  region_mismatch: 'Outside procurement region',
  insurance_missing: 'Insurance review missing',
  insurance_expires_before_due: 'Insurance expires before the response deadline',
  consent_missing: 'Invitation consent missing or withdrawn',
  vendor_suspended: 'Vendor compliance suspension',
  vendor_archived: 'Vendor archived',
  invitations_disabled: 'Company bidding invitations paused',
  deadline_passed: 'Response deadline passed',
  package_closed: 'Package has a final decision',
};

function message(error: unknown) {
  return error instanceof z.ZodError
    ? (error.issues[0]?.message ?? 'Review the form.')
    : errorHint(error);
}

export function RfqVendorQualification({
  keyPrefix,
  templates,
  onSaved,
}: {
  keyPrefix: readonly unknown[];
  templates: Template[];
  onSaved: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [picked, pick] = useState('');
  const { api } = useApi();
  const profiles = useQuery({
    queryKey: [...keyPrefix, 'vendor-profiles'],
    queryFn: () => api.get(endpoint, { schema: profilesResponse }),
    enabled: open,
  });
  const selected = profiles.data?.items.find((row) => row.vendorId === picked);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Approve vendor qualifications</summary>
      {open && profiles.isPending && <p role="status">Loading vendor profiles…</p>}
      {profiles.isError && (
        <div>
          <p role="alert">{errorHint(profiles.error)}</p>
          <button type="button" onClick={() => void profiles.refetch()}>
            Retry loading vendor profiles
          </button>
        </div>
      )}
      {profiles.data && (
        <>
          <label>
            Vendor profile
            <select value={picked} onChange={(event) => pick(event.target.value)}>
              <option value="">New vendor</option>
              {profiles.data.items.map(({ vendorId, name, revision }) => (
                <option key={vendorId} value={vendorId}>
                  {name} · Revision {revision}
                </option>
              ))}
            </select>
          </label>
          {templates.length > 0 ? (
            <VendorProfileForm
              key={picked + ':' + (selected?.revision ?? 0)}
              profile={selected}
              templates={templates}
              onSaved={async (saved) => {
                await Promise.all([profiles.refetch(), onSaved()]);
                pick(saved.vendorId);
              }}
            />
          ) : (
            <p>Approve a trade scope template before qualifying vendors.</p>
          )}
        </>
      )}
    </details>
  );
}

function VendorProfileForm({
  profile,
  templates,
  onSaved,
}: {
  profile?: Profile;
  templates: Template[];
  onSaved: (saved: Profile) => Promise<void>;
}) {
  const { api } = useApi();
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const [error, setError] = useState('');
  const mutate = useMutation({
    mutationFn: (input: z.infer<typeof ApproveRfqVendor>) =>
      api.post(endpoint, input, {
        schema: ApprovedRfqVendor,
        ifMatch: profile?.revision ?? 0,
      }),
    onSuccess: onSaved,
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutate.isPending) return;
    const form = new FormData(event.currentTarget);
    const input = {
      vendorId: profile?.vendorId ?? null,
      name: form.get('name'),
      recipientEmail: String(form.get('email') ?? '').trim(),
      tradeIds: form.getAll('trades'),
      regions: String(form.get('regions') ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
      insuranceValidThrough: form.get('insuranceValidThrough') || null,
      insuranceReviewReference: form.get('insuranceReviewReference'),
      invitationConsent: form.get('invitationConsent') === 'on',
      consentReference: form.get('consentReference'),
      approvalReason: form.get('approvalReason'),
    };
    const key = JSON.stringify(input);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    setError('');
    try {
      await mutate.mutateAsync(
        ApproveRfqVendor.parse({ ...input, clientRequestId: attempt.current.id }),
      );
    } catch (cause) {
      setError(message(cause));
    }
  }
  return (
    <form
      className="enterprise-form"
      aria-label="Approve RFQ vendor"
      onSubmit={(event) => void submit(event)}
    >
      <label>
        Vendor name <input name="name" required maxLength={180} defaultValue={profile?.name} />
      </label>
      <label>
        Invitation email{' '}
        <input
          name="email"
          type="email"
          required
          maxLength={254}
          defaultValue={profile?.recipientEmail}
        />
      </label>
      <fieldset>
        <legend>Approved trades</legend>
        {templates.map(({ tradeId, trade }) => (
          <label key={tradeId}>
            <input
              name="trades"
              type="checkbox"
              value={tradeId}
              defaultChecked={profile?.tradeIds.includes(tradeId)}
            />{' '}
            {trade}
          </label>
        ))}
      </fieldset>
      <label>
        Service regions, separated by commas
        <input
          name="regions"
          placeholder="US-TX, US-OK"
          required
          defaultValue={profile?.regions.join(', ')}
        />
      </label>
      <label>
        Insurance valid through{' '}
        <input
          name="insuranceValidThrough"
          type="date"
          defaultValue={profile?.insuranceValidThrough ?? ''}
        />
      </label>
      <label>
        Insurance review reference{' '}
        <input
          name="insuranceReviewReference"
          maxLength={300}
          defaultValue={profile?.insuranceReviewReference}
        />
      </label>
      <label>
        <input
          name="invitationConsent"
          type="checkbox"
          defaultChecked={profile?.invitationConsent}
        />{' '}
        Recipient consents to RFQ invitations
      </label>
      <label>
        Consent reference{' '}
        <input name="consentReference" maxLength={300} defaultValue={profile?.consentReference} />
      </label>
      <label>
        Qualification review reason <textarea name="approvalReason" required maxLength={700} />
      </label>
      {profile && <p>Approved qualification revision {profile.revision}</p>}
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={mutate.isPending}>
        {mutate.isPending ? 'Saving…' : 'Save reviewed qualification'}
      </button>
    </form>
  );
}

export function RfqVendorInvitations({
  path,
  packageId,
  packageRevision,
  siteVisitRequired,
  keyPrefix,
  onRefresh,
}: {
  path: string;
  packageId: string;
  packageRevision: number | null;
  siteVisitRequired: boolean;
  keyPrefix: readonly unknown[];
  onRefresh: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [result, setResult] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const route = path + '/' + packageId + '/invitations';
  const query = useQuery({
    queryKey: [...keyPrefix, 'vendor-invitations', packageId, mode],
    queryFn: () =>
      api.get(route + (mode ? '?region=' + encodeURIComponent(mode) : ''), {
        schema: RfqInvitationList,
      }),
    enabled: open,
  });
  const invite = useMutation({
    mutationFn: (input: z.infer<typeof InviteReviewedRfqVendors>) =>
      api.post(route, input, { schema: inviteResult }),
    onSuccess: async ({ items }) => {
      setResult(
        items.length === 1
          ? 'One recipient invitation saved.'
          : items.length + ' recipient invitations saved.',
      );
      await query.refetch();
    },
  });
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invite.isPending || !query.data?.region) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const input = { region: query.data.region, vendorIds: fields.getAll('vendorIds') };
    const key = JSON.stringify(input);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    setErrors([]);
    setResult('');
    try {
      await invite.mutateAsync(
        InviteReviewedRfqVendors.parse({ ...input, clientRequestId: attempt.current.id }),
      );
      form.reset();
    } catch (cause) {
      const descriptions = isApiError(cause)
        ? cause.problem.errors?.map((error) => error.message)
        : undefined;
      setErrors(descriptions?.length ? descriptions : [message(cause)]);
      if (isApiError(cause)) await query.refetch();
    }
  }
  function chooseRegion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = ProcurementRegion.safeParse(new FormData(event.currentTarget).get('region'));
    if (!parsed.success) {
      setErrors([parsed.error.issues[0]?.message ?? 'Enter a procurement region.']);
      return;
    }
    setErrors([]);
    setMode(parsed.data);
  }
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Qualify and invite vendors</summary>
      {open && query.isPending && <p role="status">Loading RFQ invitations…</p>}
      {query.isError && (
        <div>
          <p role="alert">{errorHint(query.error)}</p>
          <button type="button" onClick={() => void query.refetch()}>
            Retry loading invitations
          </button>
        </div>
      )}
      {query.data && query.data.invitations.length === 0 && (
        <form
          className="enterprise-form"
          aria-label="Choose RFQ procurement region"
          onSubmit={chooseRegion}
        >
          <label>
            Procurement region{' '}
            <input name="region" placeholder="US-TX" defaultValue={mode ?? ''} required />
          </label>
          <button type="submit">Check vendor eligibility</button>
        </form>
      )}
      {query.data?.region && (
        <>
          <p>Procurement region · {query.data.region}</p>
          {query.data.candidates.length === 0 && (
            <p>Approve vendor qualifications to list candidates.</p>
          )}
          {query.data.candidates.length > 0 && (
            <form
              className="enterprise-form"
              aria-label="Save qualified RFQ invitations"
              onSubmit={(event) => void save(event)}
            >
              <fieldset>
                <legend>Vendor candidates</legend>
                {query.data.candidates.map((row) => (
                  <label key={row.vendorId}>
                    <input
                      type="checkbox"
                      name="vendorIds"
                      value={row.vendorId}
                      disabled={Boolean(row.invitationId || row.eligibilityReasons.length)}
                    />{' '}
                    {row.name} · {row.invitationId && 'Invitation saved'}
                    {row.invitationId && row.eligibilityReasons.length > 0 && ' · '}
                    {row.eligibilityReasons.length > 0
                      ? row.eligibilityReasons.map((reason) => eligibility[reason]).join(', ')
                      : !row.invitationId && 'Eligible'}
                  </label>
                ))}
              </fieldset>
              <button
                type="submit"
                disabled={
                  invite.isPending ||
                  !query.data.candidates.some(
                    (row) => !row.invitationId && !row.eligibilityReasons.length,
                  )
                }
              >
                {invite.isPending ? 'Saving…' : 'Save recipient invitations'}
              </button>
            </form>
          )}
          {query.data.invitations.length > 0 && (
            <ul aria-label="Saved recipient invitations">
              {query.data.invitations.map((row) => (
                <li key={row.id}>
                  {row.name} · {row.recipientEmail} · Qualification revision {row.profileRevision}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {open && query.data && packageRevision !== null && query.data.invitations.length > 0 && (
        <RfqDeliveryControls
          path={path + '/' + packageId + '/deliveries'}
          packageRevision={packageRevision}
          invitations={query.data.invitations}
          eligibleIds={query.data.candidates.flatMap(({ invitationId, eligibilityReasons }) =>
            invitationId && !eligibilityReasons.length ? [invitationId] : [],
          )}
          keyPrefix={[...keyPrefix, 'vendor-invitations', packageId]}
          onRefresh={onRefresh}
        />
      )}
      {siteVisitRequired && open && query.data && packageRevision !== null && query.data.invitations.length > 0 && (
        <RfqSiteVisitWaivers
          path={path + '/' + packageId + '/site-visit-waivers'}
          packageRevision={packageRevision}
          invitations={query.data.invitations}
          keyPrefix={[...keyPrefix, 'vendor-invitations', packageId]}
          onRefresh={onRefresh}
        />
      )}
      {open && query.data && packageRevision !== null && query.data.invitations.length > 0 && (
        <RfqReminderHistory
          path={path + '/' + packageId}
          invitations={query.data.invitations}
          keyPrefix={[...keyPrefix, 'vendor-invitations', packageId]}
        />
      )}
      {result && <p role="status">{result}</p>}
      {errors.length > 0 && (
        <ul role="alert">
          {errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      )}
    </details>
  );
}
