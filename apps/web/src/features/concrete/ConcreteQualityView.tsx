'use client';

// Concrete Quality (0124): fresh-concrete measurements per load with source
// labels, contractor-entered mix spec ranges, in/out-of-spec flags, cylinder
// results, and a quality report. Entered tests today; sensor values arrive
// only when a truck device reports them. No value is ever invented.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { ErrorNotice, PageHeader } from '../../components/common';
import { RouteGate } from '../../components/RouteGate';
import { errorHint } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';

const SpecCheck = z.object({
  property: z.string(),
  status: z.string(),
  detail: z.string(),
});
const Measurement = z.object({
  id: z.string(),
  loadId: z.string(),
  measuredAt: z.string(),
  source: z.string(),
  testMethod: z.string().nullable(),
  testerName: z.string().nullable(),
  concreteTempF: z.number().nullable(),
  slumpIn: z.number().nullable(),
  airContentPct: z.number().nullable(),
  unitWeightLbFt3: z.number().nullable(),
  waterAddedGal: z.number().nullable(),
  waterAddedLocation: z.string().nullable(),
  ambientTempF: z.number().nullable(),
  ambientHumidityPct: z.number().nullable(),
  drumRevolutions: z.number().nullable(),
  note: z.string().nullable(),
  specChecks: z.array(SpecCheck),
  outOfSpec: z.boolean(),
});
type MeasurementT = z.infer<typeof Measurement>;
const Spec = z.object({
  targetSlumpIn: z.number().nullable(),
  slumpToleranceIn: z.number().nullable(),
  airMinPct: z.number().nullable(),
  airMaxPct: z.number().nullable(),
  tempMinF: z.number().nullable(),
  tempMaxF: z.number().nullable(),
  unitWeightTargetLbFt3: z.number().nullable(),
  unitWeightToleranceLbFt3: z.number().nullable(),
});
const Cylinder = z.object({
  id: z.string(),
  ageDays: z.number(),
  strengthPsi: z.number(),
  labName: z.string().nullable(),
  reportedAt: z.string(),
});
const ReportRow = z.object({
  loadId: z.string(),
  orderId: z.string(),
  jobNumber: z.string(),
  mixName: z.string(),
  ticketNumber: z.string().nullable(),
  measurementCount: z.number(),
  outOfSpecCount: z.number(),
  latest: Measurement.nullable(),
  cylinders: z.array(Cylinder),
});
const Mix = z.object({ id: z.string(), name: z.string(), active: z.boolean() });

const sourceLabel = (s: string) =>
  s === 'entered_test' ? 'entered test' : s === 'sensor' ? 'sensor' : 'estimate (not a measurement)';
const fmt = (iso: string) => new Date(iso).toLocaleString();
const val = (n: number | null, unit: string) => (n == null ? '—' : `${n} ${unit}`);

export function ConcreteQualityView() {
  return (
    <RouteGate routeId="concreteQuality">
      <Content />
    </RouteGate>
  );
}

function Content() {
  const session = useSession();
  const { api } = useApi();
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const canWrite = session.check('concrete:write').allowed;
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);

  const report = useQuery({
    queryKey: orgKey(session.orgId, 'quality', 'report', from, to),
    queryFn: () => api.get(`/v1/concrete/pilot/quality-report?from=${from}&to=${to}`, { schema: z.object({ items: z.array(ReportRow) }) }),
  });
  const mixes = useQuery({
    queryKey: orgKey(session.orgId, 'quality', 'mixes'),
    queryFn: () => api.get('/v1/concrete/mix-designs', { schema: z.object({ items: z.array(Mix) }) }),
  });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: orgKey(session.orgId, 'quality') });
  const onError = (cause: unknown) => setError(errorHint(cause));
  const done = (msg: string) => {
    setError('');
    setNote(msg);
    refresh();
  };

  // spec ranges
  const [specMix, setSpecMix] = useState('');
  const [specInputs, setSpecInputs] = useState<Record<string, string>>({});
  const saveSpec = useMutation({
    mutationFn: () => {
      const n = (k: string) => (specInputs[k]?.trim() ? Number(specInputs[k]) : null);
      return api.patch(
        `/v1/concrete/mix-designs/${specMix}/spec-ranges`,
        {
          targetSlumpIn: n('targetSlumpIn'),
          slumpToleranceIn: n('slumpToleranceIn'),
          airMinPct: n('airMinPct'),
          airMaxPct: n('airMaxPct'),
          tempMinF: n('tempMinF'),
          tempMaxF: n('tempMaxF'),
          unitWeightTargetLbFt3: n('unitWeightTargetLbFt3'),
          unitWeightToleranceLbFt3: n('unitWeightToleranceLbFt3'),
        },
        { schema: Spec },
      );
    },
    onSuccess: () => done('Spec ranges saved on the mix design.'),
    onError,
  });

  // measurement entry per load
  const [entry, setEntry] = useState<Record<string, Record<string, string>>>({});
  const entryFor = (loadId: string) => entry[loadId] ?? {};
  const setField = (loadId: string, field: string, value: string) =>
    setEntry((prev) => ({ ...prev, [loadId]: { ...prev[loadId], [field]: value } }));
  const addMeasurement = useMutation({
    mutationFn: (loadId: string) => {
      const e = entryFor(loadId);
      const n = (k: string) => (e[k]?.trim() ? Number(e[k]) : null);
      return api.post(
        `/v1/concrete/pilot/loads/${loadId}/quality`,
        {
          source: e.source || 'entered_test',
          testMethod: e.testMethod || null,
          testerName: e.testerName?.trim() || null,
          concreteTempF: n('concreteTempF'),
          slumpIn: n('slumpIn'),
          airContentPct: n('airContentPct'),
          unitWeightLbFt3: n('unitWeightLbFt3'),
          waterAddedGal: n('waterAddedGal'),
          waterAddedLocation: e.waterAddedLocation || null,
          ambientTempF: n('ambientTempF'),
          ambientHumidityPct: n('ambientHumidityPct'),
          drumRevolutions: n('drumRevolutions'),
          note: e.note?.trim() || null,
        },
        { schema: Measurement },
      );
    },
    onSuccess: (r) => done(r.outOfSpec ? 'Measurement saved — OUT OF SPEC against the entered mix ranges.' : 'Measurement saved.'),
    onError,
  });

  // history per load
  const [history, setHistory] = useState<Record<string, { items: MeasurementT[]; spec: z.infer<typeof Spec> }>>({});
  const loadHistory = useMutation({
    mutationFn: (loadId: string) =>
      api.get(`/v1/concrete/pilot/loads/${loadId}/quality`, { schema: z.object({ items: z.array(Measurement), spec: Spec }) }),
    onSuccess: (r, loadId) => setHistory((prev) => ({ ...prev, [loadId]: r })),
    onError,
  });

  // cylinders
  const [cyl, setCyl] = useState<Record<string, { ageDays: string; strengthPsi: string; labName: string }>>({});
  const addCylinder = useMutation({
    mutationFn: (loadId: string) => {
      const c = cyl[loadId] ?? { ageDays: '28', strengthPsi: '', labName: '' };
      return api.post(
        `/v1/concrete/pilot/loads/${loadId}/cylinders`,
        { ageDays: Number(c.ageDays) || 28, strengthPsi: Number(c.strengthPsi) || 0, labName: c.labName.trim() || null },
        { schema: Cylinder },
      );
    },
    onSuccess: () => done('Cylinder result saved.'),
    onError,
  });

  const renderMeasurement = (m: MeasurementT) => (
    <div key={m.id}>
      <p>
        {fmt(m.measuredAt)} · source: <strong>{sourceLabel(m.source)}</strong>
        {m.testMethod ? ` · ${m.testMethod}` : ''}
        {m.testerName ? ` · tester ${m.testerName}` : ''} · temp {val(m.concreteTempF, '°F')} · slump {val(m.slumpIn, 'in')} · air{' '}
        {val(m.airContentPct, '%')} · unit weight {val(m.unitWeightLbFt3, 'lb/ft³')}
        {m.waterAddedGal != null ? ` · water ${m.waterAddedGal} gal${m.waterAddedLocation ? ` at ${m.waterAddedLocation}` : ''}` : ''}
        {m.ambientTempF != null ? ` · ambient ${m.ambientTempF} °F` : ''}
        {m.drumRevolutions != null ? ` · drum ${m.drumRevolutions} rev` : ''}
      </p>
      <ul>
        {m.specChecks.map((c) => (
          <li key={c.property}>
            {c.status === 'out_of_spec' ? <strong>OUT OF SPEC: </strong> : null}
            {c.detail}
          </li>
        ))}
      </ul>
      {m.note ? <p className="web-small">{m.note}</p> : null}
    </div>
  );

  return (
    <div>
      <PageHeader title="Concrete Quality" description="Fresh-concrete measurements per load against entered mix spec ranges." />
      {error ? <ErrorNotice error={error} /> : null}
      {note ? <p role="status">{note}</p> : null}
      <p className="web-small">
        Field tests: temperature (ASTM C1064), slump (ASTM C143), air content (ASTM C231/C173), unit weight (ASTM C138), sampling
        (ASTM C172), cylinders (ASTM C31/C39). Values are entered test results today; sensor values appear only when a truck device
        reports them. Estimates are always labeled and never shown as measurements.
      </p>

      <section className="cc-panel">
        <h3>Mix spec ranges (contractor-entered)</h3>
        <p className="web-small">No range entered = “no spec entered” on checks — never a default pass.</p>
        {canWrite ? (
          <div className="cc-grid">
            <select aria-label="Mix design" value={specMix} onChange={(e) => setSpecMix(e.target.value)}>
              <option value="">Select a mix…</option>
              {(mixes.data?.items ?? []).filter((m) => m.active).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            {(
              [
                ['targetSlumpIn', 'Target slump (in)'],
                ['slumpToleranceIn', 'Slump ± (in)'],
                ['airMinPct', 'Air min %'],
                ['airMaxPct', 'Air max %'],
                ['tempMinF', 'Temp min °F'],
                ['tempMaxF', 'Temp max °F'],
                ['unitWeightTargetLbFt3', 'Unit weight target lb/ft³'],
                ['unitWeightToleranceLbFt3', 'Unit weight ± lb/ft³'],
              ] as const
            ).map(([k, label]) => (
              <input
                key={k}
                aria-label={label}
                placeholder={label}
                inputMode="decimal"
                value={specInputs[k] ?? ''}
                onChange={(e) => setSpecInputs((p) => ({ ...p, [k]: e.target.value }))}
              />
            ))}
            <button type="button" className="cc-btn cc-btn--sm" disabled={!specMix} onClick={() => saveSpec.mutate()}>Save spec ranges</button>
          </div>
        ) : (
          <p>Spec ranges are managed by dispatchers.</p>
        )}
      </section>

      <section className="cc-panel">
        <h3>Quality report</h3>
        <div className="cc-grid">
          <input type="date" aria-label="From date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <input type="date" aria-label="To date" value={to} onChange={(e) => setTo(e.target.value)} />
          <button type="button" className="cc-btn cc-btn--sm" onClick={() => refresh()}>Reload</button>
        </div>
        {(report.data?.items ?? []).map((row) => {
          const e = entryFor(row.loadId);
          const h = history[row.loadId];
          const c = cyl[row.loadId] ?? { ageDays: '28', strengthPsi: '', labName: '' };
          return (
            <div key={row.loadId} className="cc-panel">
              <p>
                <strong>{row.jobNumber}</strong> · {row.mixName} · ticket {row.ticketNumber ?? '—'} · {row.measurementCount} measurement(s)
                {row.outOfSpecCount > 0 ? ` · ${row.outOfSpecCount} OUT OF SPEC` : ''}
              </p>
              {row.latest ? renderMeasurement(row.latest) : <p>No measurements recorded for this load.</p>}
              {row.cylinders.length > 0 ? (
                <p className="web-small">
                  Cylinders: {row.cylinders.map((cy) => `${cy.ageDays}-day ${cy.strengthPsi} psi${cy.labName ? ` (${cy.labName})` : ''}`).join(' · ')}
                </p>
              ) : null}
              {canWrite ? (
                <div className="cc-grid">
                  <select aria-label="Source" value={e.source || 'entered_test'} onChange={(ev) => setField(row.loadId, 'source', ev.target.value)}>
                    <option value="entered_test">Entered test</option>
                    <option value="estimate">Estimate (labeled)</option>
                  </select>
                  <select aria-label="Test method" value={e.testMethod || ''} onChange={(ev) => setField(row.loadId, 'testMethod', ev.target.value)}>
                    <option value="">Method…</option>
                    {['ASTM C1064', 'ASTM C143', 'ASTM C231', 'ASTM C173', 'ASTM C138', 'ASTM C172', 'other'].map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                  <input aria-label="Tester" placeholder="Tester name" value={e.testerName ?? ''} onChange={(ev) => setField(row.loadId, 'testerName', ev.target.value)} />
                  <input aria-label="Concrete temp F" placeholder="Concrete temp °F" inputMode="decimal" value={e.concreteTempF ?? ''} onChange={(ev) => setField(row.loadId, 'concreteTempF', ev.target.value)} />
                  <input aria-label="Slump inches" placeholder="Slump (in)" inputMode="decimal" value={e.slumpIn ?? ''} onChange={(ev) => setField(row.loadId, 'slumpIn', ev.target.value)} />
                  <input aria-label="Air content percent" placeholder="Air %" inputMode="decimal" value={e.airContentPct ?? ''} onChange={(ev) => setField(row.loadId, 'airContentPct', ev.target.value)} />
                  <input aria-label="Unit weight" placeholder="Unit weight lb/ft³" inputMode="decimal" value={e.unitWeightLbFt3 ?? ''} onChange={(ev) => setField(row.loadId, 'unitWeightLbFt3', ev.target.value)} />
                  <input aria-label="Water added gallons" placeholder="Water added (gal)" inputMode="decimal" value={e.waterAddedGal ?? ''} onChange={(ev) => setField(row.loadId, 'waterAddedGal', ev.target.value)} />
                  <select aria-label="Water added location" value={e.waterAddedLocation || ''} onChange={(ev) => setField(row.loadId, 'waterAddedLocation', ev.target.value)}>
                    <option value="">Water at…</option>
                    <option value="plant">Plant</option>
                    <option value="site">Site</option>
                  </select>
                  <input aria-label="Ambient temp F" placeholder="Ambient °F" inputMode="decimal" value={e.ambientTempF ?? ''} onChange={(ev) => setField(row.loadId, 'ambientTempF', ev.target.value)} />
                  <input aria-label="Humidity percent" placeholder="Humidity %" inputMode="decimal" value={e.ambientHumidityPct ?? ''} onChange={(ev) => setField(row.loadId, 'ambientHumidityPct', ev.target.value)} />
                  <input aria-label="Drum revolutions" placeholder="Drum rev at discharge" inputMode="decimal" value={e.drumRevolutions ?? ''} onChange={(ev) => setField(row.loadId, 'drumRevolutions', ev.target.value)} />
                  <button type="button" className="cc-btn cc-btn--sm" onClick={() => addMeasurement.mutate(row.loadId)}>Record measurement</button>
                  <button type="button" className="cc-btn cc-btn--sm" onClick={() => loadHistory.mutate(row.loadId)}>History</button>
                </div>
              ) : null}
              {canWrite ? (
                <div className="cc-grid">
                  <input aria-label="Cylinder age days" placeholder="Age (days)" inputMode="numeric" value={c.ageDays} onChange={(ev) => setCyl((p) => ({ ...p, [row.loadId]: { ...c, ageDays: ev.target.value } }))} />
                  <input aria-label="Cylinder strength psi" placeholder="Strength (psi)" inputMode="numeric" value={c.strengthPsi} onChange={(ev) => setCyl((p) => ({ ...p, [row.loadId]: { ...c, strengthPsi: ev.target.value } }))} />
                  <input aria-label="Lab name" placeholder="Lab name" value={c.labName} onChange={(ev) => setCyl((p) => ({ ...p, [row.loadId]: { ...c, labName: ev.target.value } }))} />
                  <button type="button" className="cc-btn cc-btn--sm" disabled={!c.strengthPsi.trim()} onClick={() => addCylinder.mutate(row.loadId)}>Add cylinder result</button>
                </div>
              ) : null}
              {h ? (
                <div className="cc-panel">
                  <h4>History ({h.items.length})</h4>
                  {h.items.length === 0 ? <p>No measurements recorded for this load.</p> : h.items.map(renderMeasurement)}
                </div>
              ) : null}
            </div>
          );
        })}
        {(report.data?.items ?? []).length === 0 ? <p>No loads in this date range. Create orders in Concrete Dispatch or load sample data on the Dispatch Pilot board.</p> : null}
      </section>
    </div>
  );
}
