'use client';

import {
  EnterpriseEstimateUnit,
  ProjectEstimateAssemblies,
  PublishEstimateAssembly,
  PublishedEstimateAssembly,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRef, useState } from 'react';
import type { z } from 'zod';
import { isApiError } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';
import { EnterpriseModuleNav } from './EnterpriseModuleNav';
import { SalesLeadFailure } from './EnterpriseSalesLeads';
import { estimatePriceInput, estimateUnitLabel, parseEstimatePrice } from './estimateDisplay';

const path = '/v1/enterprise/estimating/assemblies';
type Assembly = z.infer<typeof PublishedEstimateAssembly>;

export function EstimateAssemblyLibrary() {
  const { api } = useApi();
  const session = useSession();
  const client = useQueryClient();
  const authorized = session.can('estimate:approve');
  const key = orgKey(session.orgId, 'enterprise', 'estimate-assemblies');
  const library = useQuery({
    queryKey: key,
    queryFn: () => api.get(path, { schema: ProjectEstimateAssemblies }),
    enabled: authorized,
  });
  const [source, select] = useState('');
  const items = library.data?.items ?? [];
  const newest = new Map<string, Assembly>();
  for (const row of items) {
    const earlier = newest.get(row.assemblyId);
    if (!earlier || earlier.revisionNumber < row.revisionNumber) newest.set(row.assemblyId, row);
  }
  const latest = [...newest.values()];
  const base = items.find(({ id }) => id === source);
  return (
    <main className="enterprise-suite">
      <header className="enterprise-hero">
        <Link href="/enterprise/estimating" className="enterprise-back">
          ← Estimating
        </Link>
        <h1>Estimate assemblies</h1>
      </header>
      <EnterpriseModuleNav area="estimating" />
      {!authorized && <p role="alert">Estimate assembly publishing is unavailable.</p>}
      {authorized && library.isPending && <p role="status">Loading estimate assemblies…</p>}
      {library.error && (
        <SalesLeadFailure error={library.error} retry={() => void library.refetch()} />
      )}
      {authorized && library.data && (
        <section
          className="enterprise-panel enterprise-stack"
          aria-label="Publish an estimate assembly"
        >
          {latest.length > 0 && (
            <label>
              Base assembly revision
              <select value={source} onChange={(event) => select(event.target.value)}>
                <option value="">New assembly</option>
                {latest.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name} · revision {row.revisionNumber}
                  </option>
                ))}
                {base && !latest.some(({ id }) => id === base.id) && (
                  <option value={base.id}>
                    {base.name} · revision {base.revisionNumber} · Earlier revision
                  </option>
                )}
              </select>
            </label>
          )}
          <AssemblyForm
            key={source}
            base={base}
            onSaved={async (row) => {
              await client.invalidateQueries({ queryKey: key });
              select(row.id);
            }}
            onReload={() => library.refetch()}
          />
        </section>
      )}
    </main>
  );
}

function UnitOptions() {
  return EnterpriseEstimateUnit.options.map((unit) => (
    <option key={unit} value={unit}>
      {estimateUnitLabel(unit)}
    </option>
  ));
}

function AssemblyForm({
  base,
  onSaved,
  onReload,
}: {
  base?: Assembly;
  onSaved: (row: Assembly) => Promise<void>;
  onReload: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const [componentIds, setComponentIds] = useState(() =>
    Array.from({ length: base?.components.length ?? 1 }, (_, index) => index),
  );
  const nextId = useRef(componentIds.length);
  const [validation, setValidation] = useState('');
  const retry = useRef<{ signature: string; id: string } | null>(null);
  const publish = useMutation({
    mutationFn: (input: z.infer<typeof PublishEstimateAssembly>) =>
      api.post(path, input, {
        ifMatch: base?.revisionNumber ?? 0,
        schema: PublishedEstimateAssembly,
      }),
    onSuccess: onSaved,
  });
  return (
    <form
      className="enterprise-form"
      aria-label="Publish immutable assembly revision"
      onSubmit={(event) => {
        event.preventDefault();
        if (publish.isPending) return;
        const fields = new FormData(event.currentTarget);
        const field = (name: string) => String(fields.get(name) ?? '');
        const currency = field('currency').trim().toUpperCase();
        setValidation('');
        try {
          const input = {
            previousRevisionId: base?.id,
            name: field('name'),
            currency,
            driverUnit: field('driverUnit'),
            components: componentIds.map((id) => ({
              code: field('code-' + id),
              label: field('label-' + id),
              kind: field('kind-' + id),
              unit: field('unit-' + id),
              quantityPerDriver: field('per-' + id),
              wastePercent: field('waste-' + id),
              packageQuantity: field('package-' + id).trim() || undefined,
              unitPriceMinor: parseEstimatePrice(field('price-' + id), currency),
            })),
            reason: field('reason'),
          };
          const signature = JSON.stringify(input);
          if (signature !== retry.current?.signature)
            retry.current = { signature, id: crypto.randomUUID() };
          const parsed = PublishEstimateAssembly.safeParse({
            ...input,
            clientRequestId: retry.current.id,
          });
          if (!parsed.success) {
            setValidation(parsed.error.issues[0]?.message ?? 'Check the assembly inputs.');
            return;
          }
          publish.mutate(parsed.data);
        } catch (error) {
          setValidation(error instanceof Error ? error.message : 'Check the assembly inputs.');
        }
      }}
    >
      {base && (
        <p role="status">
          {base.name} · Published revision {base.revisionNumber}
        </p>
      )}
      <fieldset className="enterprise-form" disabled={publish.isPending}>
        <legend>Assembly revision</legend>
        <label>
          Assembly name{' '}
          <input name="name" required minLength={2} maxLength={180} defaultValue={base?.name} />
        </label>
        <label>
          Currency code{' '}
          <input
            name="currency"
            required
            minLength={3}
            maxLength={3}
            autoCapitalize="characters"
            defaultValue={base?.currency ?? 'USD'}
          />
        </label>
        <label>
          Driver unit{' '}
          <select name="driverUnit" defaultValue={base?.driverUnit ?? 'ea'}>
            <UnitOptions />
          </select>
        </label>
        {componentIds.map((id, index) => {
          const component = base?.components[id];
          return (
            <fieldset key={id} className="enterprise-form">
              <legend>Component {index + 1}</legend>
              <label>
                Component code{' '}
                <input name={'code-' + id} maxLength={40} required defaultValue={component?.code} />
              </label>
              <label>
                Component name{' '}
                <input
                  name={'label-' + id}
                  minLength={2}
                  maxLength={200}
                  required
                  defaultValue={component?.label}
                />
              </label>
              <label>
                Component kind{' '}
                <select name={'kind-' + id} defaultValue={component?.kind ?? 'material'}>
                  <option value="material">Material</option>
                  <option value="labor">Labor</option>
                  <option value="equipment">Equipment</option>
                </select>
              </label>
              <label>
                Component unit{' '}
                <select name={'unit-' + id} defaultValue={component?.unit ?? 'ea'}>
                  <UnitOptions />
                </select>
              </label>
              <label>
                Quantity per driver{' '}
                <input
                  name={'per-' + id}
                  inputMode="decimal"
                  required
                  maxLength={22}
                  defaultValue={component?.quantityPerDriver}
                />
              </label>
              <label>
                Waste percent{' '}
                <input
                  name={'waste-' + id}
                  inputMode="decimal"
                  required
                  maxLength={5}
                  defaultValue={component?.wastePercent ?? '0'}
                />
              </label>
              <label>
                Units per material package (optional)
                <input
                  name={'package-' + id}
                  inputMode="decimal"
                  maxLength={21}
                  defaultValue={component?.packageQuantity}
                />
              </label>
              <label>
                Unit price (optional){' '}
                <input
                  name={'price-' + id}
                  inputMode="decimal"
                  maxLength={22}
                  defaultValue={
                    component && base
                      ? estimatePriceInput(component.unitPriceMinor, base.currency)
                      : ''
                  }
                />
              </label>
              {componentIds.length > 1 && (
                <button
                  type="button"
                  onClick={() => setComponentIds(componentIds.filter((value) => value !== id))}
                >
                  Remove component {index + 1}
                </button>
              )}
            </fieldset>
          );
        })}
        <button
          type="button"
          disabled={componentIds.length >= 60}
          onClick={() => {
            const id = nextId.current++;
            setComponentIds([...componentIds, id]);
          }}
        >
          Add component
        </button>
        <label>
          Publication reason <textarea name="reason" required minLength={3} maxLength={1000} />
        </label>
      </fieldset>
      {validation && <p role="alert">{validation}</p>}
      {publish.error && <SalesLeadFailure error={publish.error} />}
      {isApiError(publish.error) && publish.error.status === 412 && (
        <button type="button" onClick={() => void onReload()}>
          Reload published revisions
        </button>
      )}
      <button type="submit" disabled={publish.isPending}>
        {publish.isPending ? 'Publishing…' : 'Publish assembly revision'}
      </button>
    </form>
  );
}
