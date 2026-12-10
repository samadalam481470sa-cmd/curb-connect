'use client';

import { ArchiveVendor, VendorArchive, VendorArchiveWorkspace } from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { errorHint, isApiError } from '../../lib/api';
import { useApi } from '../../lib/session';

const labels = {
  assignment: 'Project grant',
  ap_invoice: 'Accounts-payable invoice',
  purchase_order: 'Purchase order',
};

export function VendorArchiveControls({ orgId, vendorId }: { orgId: string; vendorId: string }) {
  const { api } = useApi();
  const queries = useQueryClient();
  const [open, setOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const path = `/v1/enterprise/vendors/${vendorId}/archive`;
  const query = useQuery({
    queryKey: ['enterprise', orgId, 'vendor-archive', vendorId],
    queryFn: () => api.get(path, { schema: VendorArchiveWorkspace }),
    enabled: open,
  });
  const preview = query.data;
  const change = useMutation({
    mutationFn: (body: z.infer<typeof ArchiveVendor>) =>
      api.post(path, body, { schema: VendorArchive }),
    onSuccess: async () => {
      setConfirmed(false);
      await queries.invalidateQueries({ queryKey: ['enterprise', orgId] });
    },
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || change.isPending) return;
    const reason = new FormData(event.currentTarget).get('reason');
    const key = JSON.stringify([preview.reviewKey, reviewed, reason]);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    const result = ArchiveVendor.safeParse({
      vendorId,
      reviewKey: preview.reviewKey,
      reviewedOpenWork: reviewed,
      reason,
      clientRequestId: attempt.current.id,
    });
    if (!result.success) {
      setError(result.error.issues[0]?.message ?? 'Check the archive review.');
      return;
    }
    setError('');
    try {
      await change.mutateAsync(result.data);
    } catch (cause) {
      setError(errorHint(cause));
      if (isApiError(cause) && cause.status === 412) {
        setReviewed(false);
        await query.refetch();
      }
    }
  }
  return (
    <details
      className="enterprise-panel enterprise-stack"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Vendor archive</summary>
      {open && query.isPending && <p role="status">Loading existing obligations…</p>}
      {query.isError && (
        <div>
          <p role="alert">{errorHint(query.error)}</p>
          <button type="button" onClick={() => void query.refetch()}>
            Retry archive review
          </button>
        </div>
      )}
      {preview?.archive && (
        <div aria-label="Vendor archive receipt">
          <p>Archived {new Date(preview.archive.archivedAt).toLocaleDateString()}</p>
          <p>{preview.archive.reason}</p>
        </div>
      )}
      {preview && !preview.archive && !confirmed && (
        <button type="button" onClick={() => setConfirmed(true)}>
          Review archive
        </button>
      )}
      {preview &&
        (confirmed || preview.archive) &&
        (preview.reviewRecords.length ? (
          <ul aria-label="Vendor obligations reviewed">
            {preview.reviewRecords.map((record) => (
              <li key={record.kind + record.id}>
                {labels[record.kind]} · {record.label} · {record.state.replaceAll('_', ' ')}
              </li>
            ))}
          </ul>
        ) : (
          <p>No project grants or open linked financial records require review.</p>
        ))}
      {confirmed && preview && !preview.archive && (
        <form aria-label="Archive vendor" className="enterprise-stack" onSubmit={submit}>
          <p>
            Archiving closes new vendor assignments and bidding. Existing project and financial
            history remains available.
          </p>
          {preview.reviewRecords.length > 0 && (
            <label>
              <input
                type="checkbox"
                checked={reviewed}
                onChange={(event) => setReviewed(event.target.checked)}
                disabled={change.isPending}
              />{' '}
              I reviewed the listed project and financial obligations
            </label>
          )}
          <label>
            Archive reason{' '}
            <textarea
              name="reason"
              required
              minLength={5}
              maxLength={500}
              disabled={change.isPending}
            />
          </label>
          <button
            type="submit"
            disabled={change.isPending || Boolean(preview.reviewRecords.length && !reviewed)}
          >
            Archive vendor
          </button>
          <button
            type="button"
            disabled={change.isPending}
            onClick={() => {
              setConfirmed(false);
              setReviewed(false);
              setError('');
            }}
          >
            Cancel archive
          </button>
          {error && <p role="alert">{error}</p>}
        </form>
      )}
    </details>
  );
}
