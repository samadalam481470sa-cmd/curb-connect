'use client';

import {
  ConfirmProjectEstimatePricing,
  ProjectEstimatePricingInput,
  ProjectEstimatePricingPreview,
  ProjectEstimatePricingStatus,
  SavedProjectEstimatePricing,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { z } from 'zod';
import { isApiError } from '../../lib/api';
import { useApi } from '../../lib/session';
import { estimatePrice } from './estimateDisplay';
import { SalesLeadFailure } from './EnterpriseSalesLeads';

type Input = z.infer<typeof ProjectEstimatePricingInput>;
type Mode = Input['pricingMode']['kind'];
type Preview = z.infer<typeof ProjectEstimatePricingPreview>;
type Review = { input: Input; response: Preview; clientRequestId: string };
type Calculation = Preview['calculation'];

export function EstimatePricingReview({
  path,
  selectionKey,
  revision,
  editable,
  onRefresh,
}: {
  path: string;
  selectionKey: readonly unknown[];
  revision: number;
  editable: boolean;
  onRefresh: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const cache = useQueryClient();
  const target = path + '/recalculation';
  const key = [...selectionKey, path, 'pricing-calculation'];
  const state = useQuery({
    queryKey: key,
    queryFn: () => api.get(target, { schema: ProjectEstimatePricingStatus }),
  });
  const [mode, setMode] = useState<Mode>('cost_only');
  const [tax, setTax] = useState<Input['tax']['kind']>('no_tax');
  const [formError, setFormError] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [notice, setNotice] = useState('');
  const preview = useMutation({
    mutationFn: (input: Input) =>
      api.post(target + '/preview', input, {
        ifMatch: revision,
        schema: ProjectEstimatePricingPreview,
      }),
    onSuccess: (response, input) =>
      setReview({ response, input, clientRequestId: crypto.randomUUID() }),
  });
  const save = useMutation({
    mutationFn: ({ input, clientRequestId, response }: Review) =>
      api.post(
        target,
        ConfirmProjectEstimatePricing.parse({
          ...input,
          clientRequestId,
          fingerprint: response.calculation.fingerprint,
        }),
        { ifMatch: response.estimateVersion, schema: SavedProjectEstimatePricing },
      ),
    onSuccess: async () => {
      setReview(null);
      setNotice('Pricing calculation saved.');
      await cache.invalidateQueries({ queryKey: selectionKey });
    },
  });

  const pending = preview.isPending || save.isPending;
  const problem = preview.error ?? save.error;
  const stale = review !== null && review.response.estimateVersion !== revision;
  function discardPreview() {
    setReview(null);
    setFormError('');
    setNotice('');
    preview.reset();
    save.reset();
  }
  if (!editable && !state.isPending && !state.data?.current && !state.error) return null;

  return (
    <details className="enterprise-stack">
      <summary>Estimate pricing calculation</summary>
      {state.isPending && <p role="status">Loading saved calculation…</p>}
      {state.error && <SalesLeadFailure error={state.error} retry={() => void state.refetch()} />}
      {state.data?.current && (
        <section aria-label="Saved estimate calculation">
          <h4>Saved calculation</h4>
          <p>Used estimate version {state.data.current.usedEstimateVersion}</p>
          <PricingTotals calculation={state.data.current.calculation} />
          <details>
            <summary>Saved rounding details</summary>
            <PricingRounding calculation={state.data.current.calculation} />
          </details>
        </section>
      )}
      {editable && (
        <form
          className="enterprise-form"
          aria-label="Preview estimate pricing"
          onChange={discardPreview}
          onSubmit={(event) => {
            event.preventDefault();
            if (pending) return;
            const fields = new FormData(event.currentTarget);
            const input = ProjectEstimatePricingInput.safeParse({
              overheadPercent: fields.get('overhead'),
              pricingMode:
                mode === 'cost_only'
                  ? { kind: mode }
                  : {
                      kind: mode,
                      percent: fields.get('adjustment'),
                    },
              tax:
                tax === 'no_tax'
                  ? { kind: tax, reason: fields.get('taxReference') }
                  : {
                      kind: tax,
                      percent: fields.get('taxPercent'),
                      ruleReference: fields.get('taxReference'),
                    },
            });
            if (!input.success) {
              setFormError(input.error.issues[0]?.message ?? 'Check the pricing inputs.');
              return;
            }
            discardPreview();
            preview.mutate(input.data);
          }}
        >
          <fieldset className="enterprise-form" disabled={pending}>
            <legend>Pricing policy</legend>
            <label>
              Overhead percent{' '}
              <input name="overhead" inputMode="decimal" defaultValue="0" required />
            </label>
            <label>
              Pricing method
              <select value={mode} onChange={(event) => setMode(event.target.value as Mode)}>
                <option value="cost_only">Cost only</option>
                <option value="markup">Markup on cost</option>
                <option value="target_margin">Target gross margin</option>
              </select>
            </label>
            {mode !== 'cost_only' && (
              <label>
                {mode === 'markup' ? 'Markup percent' : 'Target gross margin percent'}
                <input key={mode} name="adjustment" inputMode="decimal" required />
              </label>
            )}
            <label>
              Tax treatment
              <select
                value={tax}
                onChange={(event) => setTax(event.target.value as Input['tax']['kind'])}
              >
                <option value="no_tax">No tax</option>
                <option value="whole_subtotal">Apply rate to the subtotal</option>
              </select>
            </label>
            {tax === 'whole_subtotal' && (
              <label>
                Tax percent <input name="taxPercent" inputMode="decimal" required />
              </label>
            )}
            <label>
              {tax === 'whole_subtotal' ? 'Tax rule reference' : 'Reason for no tax'}
              <input
                key={tax}
                name="taxReference"
                required
                minLength={3}
                maxLength={tax === 'whole_subtotal' ? 300 : 500}
              />
            </label>
          </fieldset>
          <button type="submit" disabled={pending}>
            {preview.isPending ? 'Calculating…' : 'Preview pricing calculation'}
          </button>
        </form>
      )}
      {formError && <p role="alert">{formError}</p>}
      {problem && <SalesLeadFailure error={problem} />}
      {isApiError(problem) && problem.status === 412 && (
        <button type="button" onClick={() => void onRefresh()}>
          Reload estimate version
        </button>
      )}
      {notice && <p role="status">{notice}</p>}
      {review && (
        <section aria-label="Estimate pricing preview" className="enterprise-stack">
          <h4>Review calculated pricing</h4>
          <PricingTotals calculation={review.response.calculation} />
          <PricingRounding calculation={review.response.calculation} />
          {review.response.changes.length ? (
            <div className="enterprise-scroll">
              <table>
                <caption>Line changes since the last calculation</caption>
                <thead>
                  <tr>
                    <th scope="col">Estimate line</th>
                    <th scope="col">Change</th>
                    <th scope="col">Previous line cost</th>
                    <th scope="col">New line cost</th>
                  </tr>
                </thead>
                <tbody>
                  {review.response.changes.map(({ lineId, before, after, change }) => (
                    <tr key={lineId}>
                      <th scope="row">{after?.description ?? before?.description}</th>
                      <td>{change}</td>
                      <td>
                        {before
                          ? estimatePrice(
                              before.extensionMinor,
                              review.response.calculation.currency,
                            )
                          : '—'}
                      </td>
                      <td>
                        {after
                          ? estimatePrice(
                              after.extensionMinor,
                              review.response.calculation.currency,
                            )
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>No line changes since the last calculation.</p>
          )}
          {stale && (
            <p role="alert">The estimate changed. Preview the calculation again before saving.</p>
          )}
          <button
            type="button"
            disabled={pending || stale || !editable}
            onClick={() => save.mutate(review)}
          >
            {save.isPending ? 'Saving calculation…' : 'Save reviewed calculation'}
          </button>
          <button type="button" disabled={pending} onClick={discardPreview}>
            Cancel preview
          </button>
        </section>
      )}
    </details>
  );
}

function PricingTotals({ calculation }: { calculation: Calculation }) {
  const { currency, totals } = calculation;
  return (
    <dl>
      <dt>Direct cost</dt>
      <dd>{estimatePrice(totals.directMinor, currency)}</dd>
      <dt>Overhead</dt>
      <dd>{estimatePrice(totals.overheadMinor, currency)}</dd>
      <dt>Cost basis</dt>
      <dd>{estimatePrice(totals.costBasisMinor, currency)}</dd>
      <dt>Markup</dt>
      <dd>{estimatePrice(totals.markupMinor, currency)}</dd>
      <dt>Sell subtotal</dt>
      <dd>{estimatePrice(totals.subtotalMinor, currency)}</dd>
      <dt>Tax</dt>
      <dd>{estimatePrice(totals.taxMinor, currency)}</dd>
      <dt>Total</dt>
      <dd>{estimatePrice(totals.totalMinor, currency)}</dd>
      <dt>Realized gross margin</dt>
      <dd>
        {totals.grossMarginPercent === null ? 'Unavailable' : totals.grossMarginPercent + '%'}
      </dd>
    </dl>
  );
}

function PricingRounding({ calculation }: { calculation: Calculation }) {
  const labels = {
    line_extension: 'Line cost',
    overhead: 'Overhead',
    sell_subtotal: 'Sell subtotal',
    tax: 'Tax',
  };
  if (!calculation.rounding.length) return <p>No amounts required rounding.</p>;
  const lines = new Map(calculation.lines.map((line) => [line.id, line.description]));
  return (
    <ul aria-label="Rounding to currency minor units">
      {calculation.rounding.map(({ operation, lineId, exactMinor, roundedMinor }) => (
        <li key={operation + (lineId ?? '')}>
          {labels[operation]}
          {lineId ? ' · ' + lines.get(lineId) : ''} · {exactMinor} to {roundedMinor} minor units
        </li>
      ))}
    </ul>
  );
}
