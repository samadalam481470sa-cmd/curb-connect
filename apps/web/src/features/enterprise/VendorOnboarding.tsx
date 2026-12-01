'use client';

import {
  InviteEnterpriseVendor,
  PublishedRfqScopeTemplate,
  VendorOnboardingInvitation,
  VendorOnboardingInvitationList,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { errorHint } from '../../lib/api';
import { useApi } from '../../lib/session';
import { VendorCredentialReview } from './VendorCredentialReview';

const endpoint = '/v1/enterprise/vendors/onboarding/invitations';
const tradeOptions = z.object({ items: z.array(PublishedRfqScopeTemplate) });

export function VendorOnboarding({
  orgId,
  initiallyOpen = false,
}: {
  orgId: string;
  initiallyOpen?: boolean;
}) {
  const { api } = useApi();
  const [open, setOpen] = useState(initiallyOpen);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const attempt = useRef<{ input: string; id: string } | null>(null);
  const invitations = useQuery({
    queryKey: ['enterprise', orgId, 'vendor-onboarding'],
    queryFn: () => api.get(endpoint, { schema: VendorOnboardingInvitationList }),
    enabled: open,
    refetchInterval: open ? 5000 : false,
  });
  const trades = useQuery({
    queryKey: ['enterprise', orgId, 'vendor-onboarding-trades'],
    queryFn: () => api.get('/v1/enterprise/bidding/scope-templates', { schema: tradeOptions }),
    enabled: open && editing,
  });
  const mutation = useMutation({
    mutationFn: (input: z.infer<typeof InviteEnterpriseVendor>) =>
      api.post(endpoint, input, { schema: VendorOnboardingInvitation }),
    onSuccess: async (record) => {
      setNotice('Invitation recorded for ' + record.legalName + '.');
      setEditing(false);
      attempt.current = null;
      await invitations.refetch();
    },
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutation.isPending) return;
    const fields = new FormData(event.currentTarget);
    const input = {
      legalName: fields.get('legalName'),
      contactEmail: String(fields.get('contactEmail') ?? '').trim(),
      verificationReference: fields.get('verificationReference'),
      tradeIds: fields.getAll('trades'),
    };
    const key = JSON.stringify(input);
    if (attempt.current?.input !== key) attempt.current = { input: key, id: crypto.randomUUID() };
    setError('');
    try {
      await mutation.mutateAsync(
        InviteEnterpriseVendor.parse({ ...input, clientRequestId: attempt.current.id }),
      );
    } catch (cause) {
      setError(
        cause instanceof z.ZodError
          ? (cause.issues[0]?.message ?? 'Check the form.')
          : errorHint(cause),
      );
    }
  }

  return (
    <details
      className="enterprise-panel enterprise-stack"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Vendor onboarding</summary>
      {notice && <p role="status">{notice}</p>}
      {open && invitations.isPending && <p role="status">Loading onboarding invitations…</p>}
      {invitations.isError && (
        <div>
          <p role="alert">{errorHint(invitations.error)}</p>
          <button type="button" onClick={() => void invitations.refetch()}>
            Retry loading invitations
          </button>
        </div>
      )}
      {invitations.data?.items.length === 0 && <p>No vendor onboarding invitations.</p>}
      {Boolean(invitations.data?.items.length) && (
        <ul aria-label="Vendor onboarding invitations">
          {invitations.data?.items.map((record) => (
            <li key={record.id}>
              <strong>{record.legalName}</strong> · {record.contactEmail} ·{' '}
              {record.profileRevision
                ? 'Profile submitted · Revision ' + record.profileRevision
                : record.status === 'invited'
                  ? 'Pending profile'
                  : 'Invitation expired'}{' '}
              · Delivery {record.delivery.replaceAll('_', ' ')} · Expires{' '}
              {new Date(record.expiresAt).toLocaleString()}
              <VendorCredentialReview orgId={orgId} vendorId={record.id} />
            </li>
          ))}
        </ul>
      )}
      {!editing && (
        <button
          type="button"
          onClick={() => {
            setNotice('');
            setEditing(true);
          }}
        >
          Invite vendor
        </button>
      )}
      {editing && (
        <form className="enterprise-stack" onSubmit={submit}>
          <label>
            Legal business name
            <input name="legalName" required minLength={2} maxLength={180} />
          </label>
          <label>
            Verified business email
            <input name="contactEmail" type="email" required maxLength={254} />
          </label>
          <label>
            Contact verification reference
            <input name="verificationReference" required minLength={5} maxLength={300} />
          </label>
          {trades.isPending && <p role="status">Loading approved trades…</p>}
          {trades.isError && (
            <button type="button" onClick={() => void trades.refetch()}>
              Retry loading approved trades
            </button>
          )}
          {trades.data?.items.length === 0 && (
            <p>Approve a trade scope template before inviting a vendor.</p>
          )}
          {Boolean(trades.data?.items.length) && (
            <fieldset>
              <legend>Approved trade scope</legend>
              {trades.data?.items.map(({ tradeId, trade }) => (
                <label key={tradeId}>
                  <input type="checkbox" name="trades" value={tradeId} /> {trade}
                </label>
              ))}
            </fieldset>
          )}
          <p>The invitation expires in seven days. Project access requires a separate approval.</p>
          {error && <p role="alert">{error}</p>}
          <div>
            <button type="submit" disabled={mutation.isPending || !trades.data?.items.length}>
              {mutation.isPending ? 'Recording invitation…' : 'Send onboarding invitation'}
            </button>
            <button
              type="button"
              disabled={mutation.isPending}
              onClick={() => {
                setEditing(false);
                setError('');
                attempt.current = null;
              }}
            >
              Cancel invitation
            </button>
          </div>
        </form>
      )}
    </details>
  );
}
