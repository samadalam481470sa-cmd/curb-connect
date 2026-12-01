'use client';

import { VendorGrantedProjectList } from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { createApiClient, errorHint } from '../../lib/api';

const api = createApiClient();

export function VendorGrantedProjects({ vendorId }: { vendorId: string }) {
  const [open, setOpen] = useState(false);
  const projects = useQuery({
    queryKey: ['portal', 'vendor-granted-projects', vendorId],
    queryFn: () =>
      api.get('/v1/portal/vendor/profiles/' + vendorId + '/projects', {
        schema: VendorGrantedProjectList,
      }),
    enabled: open,
    retry: false,
    gcTime: 0,
  });
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Assigned projects</summary>
      {open && projects.isPending && <p role="status">Loading assigned projects…</p>}
      {projects.isError && (
        <>
          <p role="alert">{errorHint(projects.error)}</p>
          <button type="button" onClick={() => void projects.refetch()}>
            Retry assigned projects
          </button>
        </>
      )}
      {projects.data?.items.length === 0 && (
        <p>No project assignments are approved for this profile.</p>
      )}
      {Boolean(projects.data?.items.length) && (
        <ul aria-label="Your approved project assignments">
          {projects.data?.items.map(({ id, projectName, tradeName, approvedTradeScope }) => (
            <li key={id}>
              <strong>{projectName}</strong> · {tradeName}
              {approvedTradeScope && <p>{approvedTradeScope}</p>}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
