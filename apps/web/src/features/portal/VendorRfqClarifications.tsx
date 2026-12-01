'use client';

import { RfqClarificationList, RfqClarificationThread as ThreadSchema } from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import { RfqClarificationThread } from '../enterprise/RfqClarificationThread';
import { useApi } from '../../lib/session';

export function VendorRfqClarifications({ path, token }: { path: string; token: string }) {
  const { api } = useApi();
  const target = path + '/clarifications';
  const query = useQuery({
    queryKey: ['portal', 'vendor-rfq-clarifications', path, token],
    queryFn: () => api.post(target, { token }, { schema: RfqClarificationList }),
    retry: false,
    gcTime: 0,
  });
  return (
    <section aria-label="RFQ clarifications" className="enterprise-stack">
      <h3>RFQ clarifications</h3>
      {query.isPending && <p role="status">Loading clarifications…</p>}
      {query.isError && (
        <div role="alert">
          <p>Clarifications are unavailable.</p>
          <button type="button" onClick={() => void query.refetch()}>
            Retry clarifications
          </button>
        </div>
      )}
      {query.data?.items.length === 0 && <p>No clarification has been published.</p>}
      {query.data?.items.map((thread) => (
        <RfqClarificationThread
          key={thread.id}
          thread={thread}
          onReply={async (input) => {
            await api.post(
              target + '/' + thread.id + '/replies',
              { ...input, token },
              { schema: ThreadSchema },
            );
            await query.refetch();
          }}
          onReload={() => query.refetch()}
        />
      ))}
    </section>
  );
}
