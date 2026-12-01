'use client';

import { VendorCredentialList, type VendorCredentialType } from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { z } from 'zod';
import { errorHint } from '../../lib/api';
import { useApi } from '../../lib/session';

const labels: Record<z.infer<typeof VendorCredentialType>, string> = {
  insurance: 'Insurance certificate',
  license: 'License',
  w9: 'W-9',
  safety: 'Safety credential',
};

export function VendorCredentialReview({ orgId, vendorId }: { orgId: string; vendorId: string }) {
  const [open, setOpen] = useState(false);
  const { api } = useApi();
  const url = '/v1/enterprise/vendors/onboarding/' + vendorId + '/credentials';
  const queue = useQuery({
    queryKey: ['enterprise', orgId, 'vendor-onboarding', vendorId, 'credentials'],
    queryFn: () => api.get(url, { schema: VendorCredentialList }),
    enabled: open,
    gcTime: 0,
  });
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Review compliance documents</summary>
      {open && queue.isPending && <p role="status">Loading credential review tasks…</p>}
      {open && queue.isError && (
        <>
          <p role="alert">{errorHint(queue.error)}</p>
          <button type="button" onClick={() => void queue.refetch()}>
            Retry loading credential review tasks
          </button>
        </>
      )}
      {open && queue.data?.items.length === 0 && <p>No credentials awaiting review.</p>}
      {open && Boolean(queue.data?.items.length) && (
        <ul aria-label="Credential review tasks">
          {queue.data?.items.map((row) => (
            <li key={row.id}>
              {labels[row.documentType]} · Revision {row.revision} · Awaiting review
              {row.expiresOn && ' · Expires ' + row.expiresOn}
              {' · '}
              <a href={url + '/' + row.id + '/download'}>Download {row.file.filename}</a>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
