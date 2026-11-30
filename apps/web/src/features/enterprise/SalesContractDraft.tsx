'use client';

import {
  PrepareSalesContract,
  SalesContractPacket,
  SalesContractPreparation,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatMinorUnits, Skeleton } from '@fieldline/ui';
import Link from 'next/link';
import { useRef, useState } from 'react';
import type { z } from 'zod';
import { isApiError } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';
import { SalesLeadFailure } from './EnterpriseSalesLeads';

const records = '/enterprise/sales/opportunities/';
const templates = '/enterprise/sales/legal-templates';

function useContractPreparation(opportunityId: string) {
  const session = useSession();
  const { api } = useApi();
  const target = '/v1' + records + opportunityId + '/contract-packets';
  const permitted =
    session.can('enterprise_sales:manage') && session.can('enterprise_sales:intake');
  const key = orgKey(session.orgId, 'enterprise', 'sales-contract-preparation', opportunityId);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.get(target, { schema: SalesContractPreparation, signal }),
    enabled: permitted,
    refetchOnMount: 'always',
  });
  const denied =
    !permitted || (isApiError(query.error) && [401, 403, 404].includes(query.error.status));
  const view = !denied && query.isFetchedAfterMount ? query.data : undefined;
  return { key, query, view, denied, target, session };
}

export function SalesContractDraftLink({ opportunityId }: { opportunityId: string }) {
  const { view } = useContractPreparation(opportunityId);
  return view?.proposal ? (
    <Link href={records + opportunityId + '/contract'}>Open contract draft</Link>
  ) : null;
}

export function SalesContractDraft({ opportunityId }: { opportunityId: string }) {
  const { key, query, view, denied, target, session } = useContractPreparation(opportunityId);
  const { api } = useApi();
  const client = useQueryClient();
  const [validation, setValidation] = useState('');
  const request = useRef<{ signature: string; id: string } | undefined>(undefined);
  const save = useMutation({
    mutationFn: ({ input, base }: { input: z.infer<typeof PrepareSalesContract>; base: number }) =>
      api.post(target, input, { ifMatch: base, schema: SalesContractPacket }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: key });
    },
    onError: (error) => {
      if (isApiError(error) && [409, 412].includes(error.status)) void query.refetch();
    },
  });
  const proposal = view?.proposal;
  const current = save.data ?? view?.current;
  const locale = session.me.user.locale;
  const proposalContactId = view?.proposalContactId;
  const originalSigner = view?.eligibleSigners.find(({ id }) => id === proposalContactId);
  return (
    <main className="enterprise-suite">
      <header className="enterprise-hero">
        <Link href={records + opportunityId} className="enterprise-back">
          ← Sales opportunity
        </Link>
        <h1>Sales contract draft</h1>
        {view && <p>{view.opportunityName}</p>}
      </header>
      {denied && <p role="alert">The sales contract draft is unavailable.</p>}
      {!denied && query.isPending && (
        <Skeleton variant="card" label="Loading contract preparation" />
      )}
      {!denied && query.isError && (
        <SalesLeadFailure error={query.error} retry={() => void query.refetch()} />
      )}
      {view && (
        <div className="enterprise-stack">
          {current && (
            <section className="enterprise-panel" aria-label="Prepared contract draft">
              <h2>
                {current.number} · Revision {current.revision}
              </h2>
              <p>
                Unsigned draft ·{' '}
                {formatMinorUnits(BigInt(current.totalMinor), current.currency, locale)}
              </p>
              <p>Named signers {current.signers.map(({ name }) => name).join(', ')}</p>
              <a href={target + '/' + current.id + '/pdf'} download>
                Download contract draft PDF
              </a>
            </section>
          )}
          <section className="enterprise-panel" aria-label="Prepare unsigned contract draft">
            <h2>{current ? 'Prepare a revised draft' : 'Prepare an unsigned draft'}</h2>
            <Link href={templates}>Approved legal templates</Link>
            {!proposal && <p>An accepted Sales proposal is required.</p>}
            {proposal && (
              <p>
                Accepted {proposal.number} ·{' '}
                {formatMinorUnits(BigInt(proposal.totalMinor), proposal.currency, locale)}
              </p>
            )}
            {!originalSigner && proposal && (
              <p>The proposal contact needs an active email address.</p>
            )}
            {!view.approvedTemplates.length && (
              <p>Approve a legal template to prepare the draft.</p>
            )}
            {proposal && originalSigner && view.approvedTemplates.length > 0 && (
              <form
                className="enterprise-form"
                aria-label="Prepare sales contract draft"
                onChange={() => {
                  save.reset();
                  setValidation('');
                }}
                onSubmit={(event) => {
                  event.preventDefault();
                  if (save.isPending || query.isFetching) return;
                  const values = new FormData(event.currentTarget);
                  const base = current?.revision ?? 0;
                  const fields = {
                    proposalId: proposal.id,
                    acceptedProposalVersionId: proposal.versionId,
                    templateRevisionId: values.get('templateRevisionId'),
                    signerIds: [originalSigner.id, ...values.getAll('additionalSigners')],
                  };
                  const signature = JSON.stringify([fields, base]);
                  if (request.current?.signature !== signature)
                    request.current = { signature, id: crypto.randomUUID() };
                  const input = PrepareSalesContract.safeParse({
                    ...fields,
                    clientRequestId: request.current.id,
                  });
                  if (!input.success) {
                    setValidation(
                      input.error.issues[0]?.message ?? 'Review the contract draft fields.',
                    );
                    return;
                  }
                  setValidation('');
                  save.mutate({ input: input.data, base });
                }}
              >
                <label>
                  Approved legal template
                  <select name="templateRevisionId" required disabled={save.isPending}>
                    <option value="">Choose a legal template</option>
                    {view.approvedTemplates.map((template) => (
                      <option key={template.id} value={template.id}>
                        {template.name} · Revision {template.revision}
                      </option>
                    ))}
                  </select>
                </label>
                <fieldset disabled={save.isPending}>
                  <legend>Signers</legend>
                  <p>Proposal contact {originalSigner.name}</p>
                  {view.eligibleSigners
                    .filter(({ id }) => id !== originalSigner.id)
                    .map(({ id, name }) => (
                      <label key={id}>
                        <input type="checkbox" name="additionalSigners" value={id} /> {name}
                      </label>
                    ))}
                </fieldset>
                {validation && <p role="alert">{validation}</p>}
                {save.error && <SalesLeadFailure error={save.error} />}
                {save.data && (
                  <p role="status">Saved contract draft revision {save.data.revision}.</p>
                )}
                <button type="submit" disabled={save.isPending || query.isFetching}>
                  {save.isPending ? 'Preparing…' : 'Prepare contract draft'}
                </button>
                <Link href={records + opportunityId}>Cancel</Link>
              </form>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
