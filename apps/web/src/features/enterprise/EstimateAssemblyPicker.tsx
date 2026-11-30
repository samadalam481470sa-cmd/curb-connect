'use client';

import {
  ApplyEstimateAssembly,
  EnterpriseEstimateDetail,
  EstimateAssemblyPreview,
  PreviewEstimateAssembly,
  ProjectEstimateAssemblies,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { z } from 'zod';
import { isApiError } from '../../lib/api';
import { useApi } from '../../lib/session';
import { estimatePrice, estimateUnitLabel } from './estimateDisplay';
import { SalesLeadFailure } from './EnterpriseSalesLeads';

type Prepared = {
  data: z.infer<typeof EstimateAssemblyPreview>;
  input: z.infer<typeof PreviewEstimateAssembly>;
  requestId: string;
};

export function EstimateAssemblyPicker({
  path,
  keyPrefix,
  revision,
  onReload,
  onApplied,
}: {
  path: string;
  keyPrefix: readonly unknown[];
  revision: number;
  onReload: () => Promise<unknown>;
  onApplied: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const root = path + '/assemblies';
  const catalog = useQuery({
    queryKey: [...keyPrefix, 'assembly-choices'],
    queryFn: () => api.get(root, { schema: ProjectEstimateAssemblies }),
  });
  const [selection, select] = useState('');
  const [overrides, setOverrides] = useState<string[]>([]);
  const [prepared, prepare] = useState<Prepared | null>(null);
  const [validation, setValidation] = useState('');
  const [saved, setSaved] = useState('');
  const source = catalog.data?.items.find((row) => row.id === selection);
  const preview = useMutation({
    mutationFn: (input: z.infer<typeof PreviewEstimateAssembly>) =>
      api.post(root + '/preview', input, { ifMatch: revision, schema: EstimateAssemblyPreview }),
    onSuccess: (data, input) => prepare({ data, input, requestId: crypto.randomUUID() }),
  });
  const apply = useMutation({
    mutationFn: (review: Prepared) =>
      api.post(
        root,
        ApplyEstimateAssembly.parse({
          ...review.input,
          fingerprint: review.data.fingerprint,
          clientRequestId: review.requestId,
        }),
        { ifMatch: review.data.estimateRevision, schema: EnterpriseEstimateDetail },
      ),
    onSuccess: async () => {
      setSaved('Assembly lines added.');
      prepare(null);
      await onApplied();
    },
  });
  const pending = preview.isPending || apply.isPending;
  const error = preview.error ?? apply.error;

  function resetReview() {
    prepare(null);
    setValidation('');
    setSaved('');
    preview.reset();
    apply.reset();
  }

  return (
    <details className="enterprise-stack">
      <summary>Add published assembly</summary>
      {catalog.isPending && <p role="status">Loading published assemblies…</p>}
      {catalog.error && (
        <SalesLeadFailure error={catalog.error} retry={() => void catalog.refetch()} />
      )}
      {catalog.data?.items.length === 0 && (
        <p>No published assemblies use this estimate currency.</p>
      )}
      {!!catalog.data?.items.length && (
        <form
          className="enterprise-form"
          aria-label="Preview an assembly"
          onChange={resetReview}
          onSubmit={(event) => {
            event.preventDefault();
            if (!source || pending) return;
            const fields = new FormData(event.currentTarget);
            const input = PreviewEstimateAssembly.safeParse({
              assemblyRevisionId: source.id,
              driverQuantity: fields.get('driver'),
              unit: source.driverUnit,
              overrides: overrides.map((code) => ({
                componentCode: code,
                quantity: fields.get('quantity-' + code),
                reason: fields.get('reason-' + code),
              })),
            });
            if (!input.success) {
              setValidation(input.error.issues[0]?.message ?? 'Check assembly quantities.');
              return;
            }
            resetReview();
            preview.mutate(input.data);
          }}
        >
          <fieldset className="enterprise-form" disabled={pending}>
            <legend>Assembly inputs</legend>
            <label>
              Published assembly
              <select
                value={selection}
                onChange={(event) => {
                  select(event.target.value);
                  setOverrides([]);
                }}
                required
              >
                <option value="">Choose a revision</option>
                {catalog.data.items.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name} · revision {row.revisionNumber}
                  </option>
                ))}
              </select>
            </label>
            {source && (
              <div key={source.id} className="enterprise-stack">
                <label>
                  Driver quantity ({estimateUnitLabel(source.driverUnit)})
                  <input name="driver" inputMode="decimal" required maxLength={21} />
                </label>
                {source.components.map(({ code, label, unit, kind }) => (
                  <fieldset key={code}>
                    <legend>
                      {label} · {kind}
                    </legend>
                    <label>
                      <input
                        type="checkbox"
                        checked={overrides.includes(code)}
                        onChange={(event) => {
                          setOverrides(
                            event.target.checked
                              ? [...overrides, code]
                              : overrides.filter((id) => id !== code),
                          );
                        }}
                      />
                      Override {label} quantity
                    </label>
                    {overrides.includes(code) && (
                      <>
                        <label>
                          Override quantity ({estimateUnitLabel(unit)})
                          <input
                            name={'quantity-' + code}
                            inputMode="decimal"
                            required
                            maxLength={21}
                          />
                        </label>
                        <label>
                          Reason for override
                          <input name={'reason-' + code} required minLength={3} maxLength={1000} />
                        </label>
                      </>
                    )}
                  </fieldset>
                ))}
              </div>
            )}
          </fieldset>
          <button type="submit" disabled={!source || pending}>
            {preview.isPending ? 'Calculating…' : 'Preview assembly lines'}
          </button>
        </form>
      )}
      {validation && <p role="alert">{validation}</p>}
      {error && <SalesLeadFailure error={error} />}
      {isApiError(error) && error.status === 412 && (
        <button type="button" onClick={() => void onReload()}>
          Reload estimate revision
        </button>
      )}
      {saved && <p role="status">{saved}</p>}
      {prepared && (
        <section aria-label="Assembly preview" className="enterprise-stack">
          <h4>
            {prepared.data.name} · revision {prepared.data.revisionNumber}
          </h4>
          <div className="enterprise-scroll">
            <table>
              <caption>Assembly quantities and unit prices</caption>
              <thead>
                <tr>
                  <th scope="col">Component</th>
                  <th scope="col">Calculated quantity</th>
                  <th scope="col">Quantity to save</th>
                  <th scope="col">Unit price</th>
                </tr>
              </thead>
              <tbody>
                {prepared.data.lines.map(
                  ({ component, calculatedQuantity, quantity, overrideReason }) => (
                    <tr key={component.code}>
                      <th scope="row">
                        {component.label} · {component.kind}
                      </th>
                      <td>
                        {calculatedQuantity} {estimateUnitLabel(component.unit)}
                      </td>
                      <td>
                        {quantity} {estimateUnitLabel(component.unit)}
                        {overrideReason && ' · ' + overrideReason}
                        {!overrideReason &&
                          component.packageQuantity &&
                          ' · Package of ' + component.packageQuantity}
                      </td>
                      <td>
                        {component.unitPriceMinor === null
                          ? 'Unpriced'
                          : estimatePrice(component.unitPriceMinor, prepared.data.currency)}
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
          {prepared.data.estimateRevision !== revision && (
            <p role="alert">
              The estimate changed. Preview the assembly again before adding lines.
            </p>
          )}
          <button
            type="button"
            disabled={pending || prepared.data.estimateRevision !== revision}
            onClick={() => apply.mutate(prepared)}
          >
            {apply.isPending ? 'Adding assembly lines…' : 'Confirm assembly lines'}
          </button>
          <button type="button" disabled={pending} onClick={() => prepare(null)}>
            Cancel preview
          </button>
        </section>
      )}
    </details>
  );
}
