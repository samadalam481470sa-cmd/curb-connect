'use client';

import {
  SetVendorProfileSharing,
  VendorProfileSharingReceipt,
  VendorProfileSharingWorkspace,
  VendorSharingField,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { createApiClient, errorHint, isApiError } from '../../lib/api';

const api = createApiClient();
const labels = {
  legal_name: 'Legal company name',
  trades: 'Trades',
  service_regions: 'Service regions',
};
type Connection = z.infer<typeof VendorProfileSharingWorkspace>['items'][number];

export function VendorPartnerSharing({ vendorId }: { vendorId: string }) {
  const [open, setOpen] = useState(false);
  const path = `/v1/portal/vendor/profiles/${vendorId}/sharing`;
  const query = useQuery({
    queryKey: ['portal', 'vendor-partner-sharing', vendorId],
    queryFn: () => api.get(path, { schema: VendorProfileSharingWorkspace }),
    enabled: open,
    gcTime: 0,
    retry: false,
  });
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Share selected profile fields</summary>
      {open && query.isPending && <p role="status">Loading partner companies…</p>}
      {query.isError && (
        <p role="alert">
          {errorHint(query.error)}{' '}
          <button type="button" onClick={() => void query.refetch()}>
            Retry partners
          </button>
        </p>
      )}
      {query.data?.items.length === 0 && (
        <p>No active company connections include the directory scope.</p>
      )}
      {query.isSuccess &&
        query.data.items.map((connection) => (
          <SharingDecision
            key={connection.connectionId + ':' + (connection.receipt?.revision ?? 0)}
            connection={connection}
            path={path}
            refresh={() => query.refetch()}
          />
        ))}
    </details>
  );
}

function SharingDecision({
  path,
  connection,
  refresh,
}: {
  path: string;
  connection: Connection;
  refresh: () => Promise<unknown>;
}) {
  const [error, setError] = useState('');
  const [fields, setFields] = useState(connection.effectiveFields);
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const version = connection.receipt?.revision ?? 0;
  const mutation = useMutation({
    mutationFn: (body: z.infer<typeof SetVendorProfileSharing>) =>
      api.put(path + '/' + connection.connectionId, body, {
        schema: VendorProfileSharingReceipt,
        ifMatch: version,
      }),
    onSuccess: refresh,
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutation.isPending) return;
    const form = new FormData(event.currentTarget);
    const reason = form.get('reason');
    const key = JSON.stringify([version, fields, reason]);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    const input = SetVendorProfileSharing.safeParse({
      fields,
      reason,
      clientRequestId: attempt.current.id,
    });
    if (!input.success) {
      setError(input.error.issues[0]?.message ?? 'Check the sharing choice.');
      return;
    }
    setError('');
    try {
      await mutation.mutateAsync(input.data);
    } catch (cause) {
      setFields(connection.effectiveFields);
      setError(errorHint(cause));
      if (isApiError(cause) && cause.status === 412) await refresh();
    }
  }
  return (
    <form aria-label={'Sharing with ' + connection.partnerName} onSubmit={submit}>
      <fieldset disabled={mutation.isPending}>
        <legend>
          {connection.partnerName} · {connection.companyName}
        </legend>
        <p>
          {connection.effectiveFields.length
            ? 'Shared fields: ' +
              connection.effectiveFields.map((field) => labels[field]).join(', ')
            : 'Profile sharing is off.'}
        </p>
        {VendorSharingField.options.map((field) => (
          <label key={field}>
            <input
              type="checkbox"
              name="fields"
              value={field}
              checked={fields.includes(field)}
              onChange={(event) => {
                setFields(
                  event.target.checked
                    ? [...fields, field]
                    : fields.filter((value) => value !== field),
                );
              }}
            />
            {labels[field]}
          </label>
        ))}
        <label>
          Sharing reason <textarea name="reason" required minLength={5} maxLength={500} />
        </label>
        <p>
          {fields.length
            ? 'On save, ' +
              connection.partnerName +
              ' can read ' +
              fields.map((field) => labels[field]).join(', ') +
              '.'
            : 'Saving with no fields removes this company’s access.'}
        </p>
        <button type="submit">Save sharing decision</button>
        <button
          type="reset"
          onClick={() => {
            setError('');
            setFields(connection.effectiveFields);
          }}
        >
          Cancel changes
        </button>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {connection.history.length > 0 && (
        <ul aria-label="Sharing decision history">
          {connection.history.map((record) => (
            <li key={record.id}>
              Revision {record.revision} ·{' '}
              {record.fields.length
                ? record.fields.map((field) => labels[field]).join(', ')
                : 'Sharing off'}{' '}
              · {record.reason}
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
