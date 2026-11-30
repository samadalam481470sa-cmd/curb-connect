'use client';

import {
  ConvertEstimateToProjectBudget,
  EstimateBudgetConversionOptions,
  EstimateBudgetConversionReceipt,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { isApiError } from '../../lib/api';
import { useApi, useSession } from '../../lib/session';
import { estimatePrice } from './estimateDisplay';
import { SalesLeadFailure } from './EnterpriseSalesLeads';

type Options = z.infer<typeof EstimateBudgetConversionOptions>;
type Convert = z.infer<typeof ConvertEstimateToProjectBudget>;

export function EstimateBudgetConversion({
  projectId,
  path,
  selectionKey,
  revision,
  refresh,
}: {
  projectId: string;
  path: string;
  selectionKey: readonly unknown[];
  revision: number;
  refresh: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const permitted = useSession().can('enterprise_budget:approve');
  const cache = useQueryClient();
  const target = path + '/budget-conversion';
  const key = [...selectionKey, path, 'budget-conversion'];
  const state = useQuery({
    queryKey: key,
    queryFn: () => api.get(target, { schema: EstimateBudgetConversionOptions }),
    enabled: permitted,
  });
  const [formError, setFormError] = useState('');
  const attempt = useRef<{ hash: string; id: string } | null>(null);
  const convert = useMutation({
    mutationFn: (input: Convert) =>
      api.post(target, input, { schema: EstimateBudgetConversionReceipt, ifMatch: revision }),
    onSuccess: async (receipt) => {
      cache.setQueryData(
        key,
        (options: Options | undefined) => options && { ...options, receipt, existingBudget: true },
      );
      await cache.invalidateQueries({ queryKey: selectionKey });
    },
  });
  if (!permitted) return null;
  const current = state.data;
  const accepted = current?.accepted;
  const stale = Boolean(current && current.estimateVersion !== revision);
  const busy = state.isPending || convert.isPending;
  const receipt = current?.receipt;
  const costCodes = current?.costCodes ?? [];
  const hasOverhead = accepted ? BigInt(accepted.overheadMinor) > 0n : false;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accepted || !current || current.existingBudget || stale || busy) return;
    const fields = new FormData(event.currentTarget);
    const values = {
      proposalId: accepted.proposalId,
      mappings: accepted.lines.map(({ id }) => ({
        estimateLineId: id,
        costCodeId: fields.get(id),
      })),
      overheadCostCodeId: hasOverhead ? fields.get('overhead') : null,
      reason: fields.get('reason'),
    };
    const hash = JSON.stringify([revision, values]);
    if (attempt.current?.hash !== hash) attempt.current = { hash, id: crypto.randomUUID() };
    const input = ConvertEstimateToProjectBudget.safeParse({
      ...values,
      clientRequestId: attempt.current.id,
    });
    if (!input.success) {
      setFormError('Choose a cost code for every source amount and enter the approval reason.');
      return;
    }
    setFormError('');
    convert.mutate(input.data);
  }

  async function reload() {
    await refresh();
    await state.refetch();
  }

  const options = costCodes.map(({ id, code, label }) => (
    <option value={id} key={id}>
      {code} · {label}
    </option>
  ));
  return (
    <details
      className="enterprise-stack"
      onToggle={(event) => {
        if (event.currentTarget.open) void state.refetch();
      }}
    >
      <summary>Convert accepted estimate to budget</summary>
      {state.isPending && <p role="status">Loading project budget sources…</p>}
      {state.error && <SalesLeadFailure error={state.error} retry={() => void reload()} />}
      {stale && (
        <p role="status">
          The selected estimate has changed.{' '}
          <button type="button" onClick={() => void reload()}>
            Reload estimate
          </button>
        </p>
      )}
      {receipt ? (
        <section aria-label="Converted project budget">
          <h4>Approved baseline</h4>
          <p>{estimatePrice(receipt.totalMinor, receipt.currency)}</p>
          <ul>
            {receipt.lines.map(({ costCodeId, code, label, amountMinor }) => (
              <li key={costCodeId}>
                {code} · {label} · {estimatePrice(amountMinor, receipt.currency)}
              </li>
            ))}
          </ul>
          <Link href={'/enterprise/projects/' + projectId + '/budget'}>Open project budget</Link>
        </section>
      ) : current?.existingBudget ? (
        <p>
          This project already has a baseline.{' '}
          <Link href={'/enterprise/projects/' + projectId + '/budget'}>Open project budget</Link>
        </p>
      ) : current && !accepted ? (
        <p>Wait for acceptance of the issued proposal for this estimate revision.</p>
      ) : accepted && costCodes.length === 0 ? (
        <p>Add the project cost codes before converting this estimate.</p>
      ) : (
        accepted && (
          <form
            className="enterprise-form"
            aria-label="Approve estimate budget mapping"
            onSubmit={submit}
          >
            <p>Accepted proposal {accepted.proposalNumber}</p>
            <p>The baseline includes reviewed direct costs and overhead.</p>
            {accepted.lines.map(({ id, description, amountMinor }, index) => (
              <label key={id}>
                Cost code for line {index + 1} · {description} ·{' '}
                {estimatePrice(amountMinor, accepted.currency)}
                <select name={id} required defaultValue="">
                  <option value="" disabled>
                    Choose cost code
                  </option>
                  {options}
                </select>
              </label>
            ))}
            {hasOverhead && (
              <label>
                Overhead cost code · {estimatePrice(accepted.overheadMinor, accepted.currency)}
                <select name="overhead" required defaultValue="">
                  <option value="" disabled>
                    Choose cost code
                  </option>
                  {options}
                </select>
              </label>
            )}
            <label>
              Mapping and approval reason{' '}
              <textarea name="reason" minLength={3} maxLength={500} required />
            </label>
            {formError && <p role="alert">{formError}</p>}
            {convert.error && (
              <SalesLeadFailure
                error={convert.error}
                retry={
                  isApiError(convert.error) && [409, 412].includes(convert.error.status)
                    ? () => void reload()
                    : () => convert.variables && convert.mutate(convert.variables)
                }
              />
            )}
            <button type="submit" disabled={stale || busy}>
              {convert.isPending ? 'Creating baseline…' : 'Approve mapping and create baseline'}
            </button>
          </form>
        )
      )}
    </details>
  );
}
