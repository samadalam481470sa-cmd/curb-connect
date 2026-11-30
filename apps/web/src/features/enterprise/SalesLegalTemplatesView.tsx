'use client';

import {
  ApproveSalesLegalTemplate,
  SalesLegalTemplate,
  SalesLegalTemplates,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Skeleton } from '@fieldline/ui';
import Link from 'next/link';
import { useRef, useState } from 'react';
import type { z } from 'zod';
import { isApiError } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';
import { SalesLeadFailure } from './EnterpriseSalesLeads';

const path = '/v1/enterprise/sales/legal-templates';

export function SalesLegalTemplatesView() {
  const { api } = useApi();
  const session = useSession();
  const client = useQueryClient();
  const key = orgKey(session.orgId, 'enterprise', 'sales-legal-templates');
  const permitted = session.can('enterprise_sales:manage');
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.get(path, { schema: SalesLegalTemplates, signal }),
    enabled: permitted,
    refetchOnMount: 'always',
  });
  const denied =
    !permitted || (isApiError(query.error) && [401, 403, 404].includes(query.error.status));
  const available = !denied && query.isFetchedAfterMount ? query.data : undefined;
  const [validation, setValidation] = useState('');
  const request = useRef<{ signature: string; id: string } | undefined>(undefined);
  const [draft, edit] = useState<z.infer<typeof SalesLegalTemplate>>();
  const save = useMutation({
    mutationFn: ({
      data,
      revision,
    }: {
      data: z.infer<typeof ApproveSalesLegalTemplate>;
      revision: number;
    }) => api.post(path + '/approval', data, { ifMatch: revision, schema: SalesLegalTemplate }),
    onSuccess: (item) => {
      edit(item);
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({
        queryKey: orgKey(session.orgId, 'enterprise', 'sales-contract-preparation'),
      });
    },
    onError: (error) => {
      if (isApiError(error) && error.status === 412) void query.refetch();
    },
  });
  const newer =
    draft &&
    available?.items.find(
      (item) =>
        item.name.toLowerCase() === draft.name.toLowerCase() && item.revision > draft.revision,
    );
  return (
    <main className="enterprise-suite">
      <header className="enterprise-hero">
        <Link href="/enterprise/sales/leads" className="enterprise-back">
          ← Sales leads
        </Link>
        <h1>Sales legal templates</h1>
      </header>
      {denied && <p role="alert">Sales legal templates are unavailable.</p>}
      {!denied && query.isPending && <Skeleton variant="card" label="Loading legal templates" />}
      {!denied && query.isError && (
        <SalesLeadFailure error={query.error} retry={() => void query.refetch()} />
      )}
      {available && (
        <div className="enterprise-stack">
          <section className="enterprise-panel" aria-label="Approve a legal template">
            <h2>
              {draft ? 'Approve another revision of ' + draft.name : 'Approve a legal template'}
            </h2>
            <form
              className="enterprise-form"
              aria-label="Approve sales legal template"
              key={draft?.id ?? 'new'}
              onChange={() => {
                save.reset();
                setValidation('');
              }}
              onSubmit={(event) => {
                event.preventDefault();
                if (save.isPending || query.isFetching || newer) return;
                const form = new FormData(event.currentTarget);
                const name = String(form.get('name') ?? '').trim();
                const revision = draft?.revision ?? 0;
                const input = {
                  name,
                  jurisdiction: String(form.get('jurisdiction') ?? '').trim(),
                  terms: String(form.get('terms') ?? '')
                    .split(/\r?\n/)
                    .map((term) => term.trim())
                    .filter(Boolean),
                  approvalReason: String(form.get('reason') ?? '').trim(),
                };
                const signature = JSON.stringify([input, revision]);
                if (request.current?.signature !== signature)
                  request.current = { signature, id: crypto.randomUUID() };
                const command = ApproveSalesLegalTemplate.safeParse({
                  ...input,
                  clientRequestId: request.current.id,
                });
                if (!command.success) {
                  setValidation(command.error.issues[0]?.message ?? 'Review the template fields.');
                  return;
                }
                setValidation('');
                save.mutate({ data: command.data, revision });
              }}
            >
              <label>
                Template name
                <input
                  name="name"
                  required
                  minLength={3}
                  maxLength={180}
                  defaultValue={draft?.name}
                  readOnly={Boolean(draft)}
                  disabled={save.isPending}
                />
              </label>
              <label>
                Jurisdiction
                <input
                  name="jurisdiction"
                  required
                  minLength={2}
                  maxLength={160}
                  defaultValue={draft?.jurisdiction}
                  disabled={save.isPending}
                />
              </label>
              <label>
                Legal terms, one clause per line
                <textarea
                  name="terms"
                  required
                  maxLength={40_000}
                  defaultValue={draft?.terms.join('\n')}
                  disabled={save.isPending}
                />
              </label>
              <label>
                Approval reason
                <textarea
                  name="reason"
                  required
                  minLength={3}
                  maxLength={1000}
                  disabled={save.isPending}
                />
              </label>
              {newer && (
                <div role="status">
                  <p>The current approved template is revision {newer.revision}.</p>
                  <button
                    type="button"
                    onClick={() => {
                      save.reset();
                      edit(newer);
                    }}
                  >
                    Open current revision
                  </button>
                </div>
              )}
              {validation && <p role="alert">{validation}</p>}
              {save.error && <SalesLeadFailure error={save.error} />}
              {save.data && (
                <p role="status">
                  Approved {save.data.name} · Revision {save.data.revision}.
                </p>
              )}
              <button type="submit" disabled={save.isPending || query.isFetching || Boolean(newer)}>
                {save.isPending ? 'Approving…' : 'Approve legal template'}
              </button>
              {draft && (
                <button
                  type="button"
                  disabled={save.isPending}
                  onClick={() => {
                    save.reset();
                    edit(undefined);
                  }}
                >
                  Start a new template
                </button>
              )}
            </form>
          </section>
          <section className="enterprise-panel" aria-label="Current approved legal templates">
            <h2>Current approved templates</h2>
            {!available.items.length && <p>No legal templates have been approved.</p>}
            <ul className="enterprise-change-history">
              {available.items.map((item) => (
                <li key={item.id}>
                  <strong>
                    {item.name} · Revision {item.revision}
                  </strong>
                  <span>{item.jurisdiction}</span>
                  <time dateTime={item.approvedAt}>
                    {new Date(item.approvedAt).toLocaleString()}
                  </time>
                  <p>{item.approvalReason}</p>
                  <button
                    type="button"
                    disabled={save.isPending}
                    onClick={() => {
                      save.reset();
                      edit(item);
                    }}
                  >
                    Prepare new revision of {item.name}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </main>
  );
}
