'use client';

import {
  SuspendEnterpriseVendor,
  VendorSuspension,
  VendorSuspensionReason,
} from '@fieldline/contracts';
import { useMutation } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { errorHint, isApiError } from '../../lib/api';
import { useApi } from '../../lib/session';

const reasons = {
  credential: 'Credential',
  safety: 'Safety',
  quality: 'Quality',
  policy: 'Policy',
  other: 'Other',
};

export function VendorSuspensionForm({
  vendorId,
  revision,
  onSaved,
}: {
  vendorId: string;
  revision: number;
  onSaved: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const confirm = useMutation({
    mutationFn: (input: z.infer<typeof SuspendEnterpriseVendor>) =>
      api.post('/v1/enterprise/vendors/onboarding/' + vendorId + '/suspensions', input, {
        ifMatch: revision,
        schema: VendorSuspension,
      }),
    onSuccess: async () => {
      setEditing(false);
      await onSaved();
    },
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (confirm.isPending) return;
    const fields = new FormData(event.currentTarget);
    const reviewAt = String(fields.get('reviewAt') ?? '');
    setError('');
    try {
      const input = {
        vendorId,
        reasonCode: fields.get('reasonCode'),
        note: fields.get('note'),
        remediationPlan: fields.get('remediationPlan') || null,
        reviewAt: reviewAt ? new Date(reviewAt).toISOString() : null,
      };
      const key = JSON.stringify([revision, input]);
      if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
      await confirm.mutateAsync(
        SuspendEnterpriseVendor.parse({ ...input, clientRequestId: attempt.current.id }),
      );
    } catch (cause) {
      setError(
        cause instanceof z.ZodError
          ? (cause.issues[0]?.message ?? 'Check the form.')
          : errorHint(cause),
      );
    }
  }
  if (!editing)
    return (
      <button type="button" onClick={() => setEditing(true)}>
        Suspend vendor
      </button>
    );
  return (
    <form aria-label="Suspend vendor" className="enterprise-stack" onSubmit={submit}>
      <label>
        Suspension reason
        <select name="reasonCode" required defaultValue="">
          <option value="">Choose a reason</option>
          {VendorSuspensionReason.options.map((value) => (
            <option key={value} value={value}>
              {reasons[value]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Suspension note
        <textarea name="note" minLength={5} maxLength={1000} required />
      </label>
      <label>
        Remediation plan
        <textarea name="remediationPlan" minLength={5} maxLength={1000} />
      </label>
      <label>
        Review date and time
        <input name="reviewAt" type="datetime-local" />
      </label>
      <p>Suspension pauses new assignments and bids. Existing project history stays available.</p>
      {error && <p role="alert">{error}</p>}
      {isApiError(confirm.error) && confirm.error.status === 412 && (
        <button type="button" onClick={() => void onSaved()}>
          Load current qualification
        </button>
      )}
      <button type="submit" disabled={confirm.isPending}>
        Confirm vendor suspension
      </button>
      <button
        type="button"
        disabled={confirm.isPending}
        onClick={() => {
          setEditing(false);
          setError('');
        }}
      >
        Cancel suspension
      </button>
    </form>
  );
}
