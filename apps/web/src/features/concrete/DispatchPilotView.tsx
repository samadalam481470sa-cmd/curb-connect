'use client';

// Dispatch Pilot (0122/0123): one-plant, dispatcher-approved ready-mix
// dispatch. Recommendations come from the server scheduler; nothing is
// saved without dispatcher approval. All times are dispatcher-entered
// estimates — no GPS is connected unless a truck device reports (see Truck
// Telematics), and the board labels source and age wherever telemetry shows.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { ErrorNotice, PageHeader } from '../../components/common';
import { RouteGate } from '../../components/RouteGate';
import { errorHint } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';
import { prettyStatus } from '../builderOps/shared';

const Plant = z.object({
  id: z.string(),
  name: z.string(),
  loadingMinutesPerLoad: z.number().nullable(),
  plantDelayMinutes: z.number(),
  active: z.boolean(),
  revision: z.number(),
  updatedAt: z.string(),
});
const PlantMix = z.object({ mixDesignId: z.string(), mixName: z.string(), available: z.boolean() });
const Telemetry = z.object({
  connected: z.boolean(),
  lastSeenAt: z.string().nullable(),
  adapterKind: z.string().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  speedKmh: z.number().nullable(),
  drumDirection: z.string().nullable(),
  engineHours: z.number().nullable(),
  ageSeconds: z.number().nullable(),
});
const Truck = z.object({
  truckAssetId: z.string(),
  truckName: z.string(),
  identifier: z.string().nullable(),
  fleetStatus: z.string(),
  capacityYards: z.number().nullable(),
  homePlantId: z.string().nullable(),
  dispatchStatus: z.string(),
  availableFrom: z.string().nullable(),
  locationLabel: z.string().nullable(),
  emptyTravelMinutes: z.number().nullable(),
  driverName: z.string().nullable(),
  isSample: z.boolean(),
  updatedAt: z.string().nullable(),
  enteredEngineHours: z.number().nullable().optional(),
  enteredDrumHours: z.number().nullable().optional(),
  dvirDefectOpen: z.boolean().optional(),
  telemetry: Telemetry.nullable().optional(),
});
type TruckT = z.infer<typeof Truck>;
const Order = z.object({
  id: z.string(),
  jobId: z.string(),
  jobNumber: z.string(),
  jobTitle: z.string(),
  mixDesignId: z.string(),
  mixName: z.string(),
  pourLocation: z.string(),
  volumeYards: z.number(),
  requestedOn: z.string(),
  windowStartAt: z.string().nullable(),
  windowEndAt: z.string().nullable(),
  spacingMinutes: z.number().nullable(),
  travelMinutes: z.number().nullable(),
  delayMinutes: z.number(),
  dischargeLimitMinutes: z.number().nullable().optional(),
  waitRateMinorPerHour: z.number().nullable().optional(),
  plantId: z.string().nullable(),
  status: z.string(),
  isSample: z.boolean(),
  updatedAt: z.string(),
});
type OrderT = z.infer<typeof Order>;
const BatchClock = z.object({
  batchTime: z.string(),
  limitMinutes: z.number(),
  elapsedMinutes: z.number(),
  remainingMinutes: z.number(),
  state: z.string(),
});
const Load = z.object({
  id: z.string(),
  orderId: z.string(),
  truckAssetId: z.string().nullable(),
  truckName: z.string().nullable(),
  driverName: z.string().nullable(),
  batchTime: z.string().nullable(),
  requestedArrivalAt: z.string().nullable(),
  yardsLoaded: z.number().nullable(),
  yardsDelivered: z.number().nullable(),
  ticketNumber: z.string().nullable(),
  status: z.string(),
  delayMinutes: z.number(),
  assignedAt: z.string().nullable(),
  isSample: z.boolean(),
  projectedArrivalAt: z.string().nullable(),
  projectedLatenessMinutes: z.number().nullable(),
  atRisk: z.boolean(),
  riskReasons: z.array(z.string()),
  batchClock: BatchClock.nullable().optional(),
  drumRevolutions: z.number().nullable().optional(),
  qualityOutOfSpec: z.boolean().nullable().optional(),
  qualityReasons: z.array(z.string()).optional(),
  waterAddedEvents: z
    .array(z.object({ at: z.string(), liters: z.number(), source: z.string() }))
    .optional(),
  updatedAt: z.string(),
});
type LoadT = z.infer<typeof Load>;
const Freshness = z.object({
  plantUpdatedAt: z.string().nullable(),
  trucksUpdatedAt: z.string().nullable(),
  ordersUpdatedAt: z.string().nullable(),
  loadsUpdatedAt: z.string().nullable(),
  generatedAt: z.string(),
  estimateNotice: z.string(),
});
const Board = z.object({
  date: z.string(),
  plant: Plant.nullable(),
  plantMixes: z.array(PlantMix),
  trucks: z.array(Truck),
  orders: z.array(Order),
  loads: z.array(Load),
  freshness: Freshness,
});
const Recommendation = z.object({
  truckAssetId: z.string(),
  truckName: z.string(),
  projectedBatchStartAt: z.string(),
  projectedArrivalAt: z.string(),
  projectedLatenessMinutes: z.number(),
  emptyTravelMinutes: z.number().nullable(),
  notes: z.array(z.string()),
});
const Recommendations = z.object({
  loadId: z.string(),
  eligible: z.array(Recommendation),
  ineligible: z.array(z.object({ truckAssetId: z.string(), truckName: z.string(), reasons: z.array(z.string()) })),
  plantReasons: z.array(z.string()),
  insufficientData: z.array(z.string()),
  freshness: Freshness,
});
const Explain = z.object({
  loadId: z.string(),
  aiConnected: z.boolean(),
  explanation: z.string().nullable(),
  message: z.string(),
  recommendations: Recommendations,
});
const CsvRow = z.object({
  line: z.number(),
  valid: z.boolean(),
  errors: z.array(z.string()),
  values: z.record(z.string(), z.string()),
});
const CsvPreview = z.object({
  kind: z.string(),
  columns: z.array(z.string()),
  rows: z.array(CsvRow),
  validCount: z.number(),
  invalidCount: z.number(),
});
const CsvConfirm = z.object({ kind: z.string(), savedCount: z.number(), rows: z.array(CsvRow) });
const Job = z.object({ id: z.string(), number: z.string(), title: z.string() });
const Mix = z.object({ id: z.string(), name: z.string(), active: z.boolean() });
const StageEvent = z.object({
  id: z.string(),
  loadId: z.string(),
  stage: z.string(),
  occurredAt: z.string(),
  source: z.string(),
  zoneId: z.string().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  note: z.string().nullable(),
});
const PourVerification = z.object({
  loadId: z.string(),
  arrivalAt: z.string().nullable(),
  pourStartAt: z.string().nullable(),
  pourCompleteAt: z.string().nullable(),
  departureAt: z.string().nullable(),
  gps: z.object({ latitude: z.number(), longitude: z.number(), source: z.string() }).nullable(),
  photoRefs: z.array(z.object({ label: z.string(), reference: z.string() })),
  stageEvents: z.array(StageEvent),
  drumRevolutions: z.number().nullable(),
  waterAddedEvents: z.array(z.object({ at: z.string(), liters: z.number(), source: z.string() })),
});
const WaitCycle = z.object({
  items: z.array(
    z.object({
      loadId: z.string(),
      orderId: z.string(),
      jobNumber: z.string(),
      pourLocation: z.string(),
      waitMinutes: z.number().nullable(),
      cycleMinutes: z.number().nullable(),
      waitChargeMinor: z.number().nullable(),
    }),
  ),
});

const fmtTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—');
const toLocalInput = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 16) : '');
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

export function DispatchPilotView() {
  return (
    <RouteGate routeId="dispatchPilot">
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
  const [date, setDate] = useState(today);

  const board = useQuery({
    queryKey: orgKey(session.orgId, 'dispatchPilot', 'board', date),
    queryFn: () => api.get(`/v1/concrete/pilot/board?date=${date}`, { schema: Board }),
  });
  const jobs = useQuery({
    queryKey: orgKey(session.orgId, 'dispatchPilot', 'jobs'),
    queryFn: () => api.get('/v1/jobs', { schema: z.object({ items: z.array(Job) }) }),
  });
  const mixes = useQuery({
    queryKey: orgKey(session.orgId, 'dispatchPilot', 'mixes'),
    queryFn: () => api.get('/v1/concrete/mix-designs', { schema: z.object({ items: z.array(Mix) }) }),
  });
  const waitCycle = useQuery({
    queryKey: orgKey(session.orgId, 'dispatchPilot', 'waitCycle', date),
    queryFn: () => api.get(`/v1/concrete/pilot/reports/wait-cycle?from=${date}&to=${date}`, { schema: WaitCycle }),
  });

  const refresh = () => void queryClient.invalidateQueries({ queryKey: orgKey(session.orgId, 'dispatchPilot') });
  const onError = (cause: unknown) => setError(errorHint(cause));
  const done = (msg: string) => {
    setError('');
    setNote(msg);
    refresh();
  };

  // --- plant
  const [plantName, setPlantName] = useState('');
  const [loadingMins, setLoadingMins] = useState('');
  const [plantDelay, setPlantDelay] = useState('');
  const createPlant = useMutation({
    mutationFn: () =>
      api.post('/v1/concrete/pilot/plant', { name: plantName.trim(), loadingMinutesPerLoad: loadingMins ? Number(loadingMins) : null }, { schema: Plant }),
    onSuccess: () => done('Pilot plant created.'),
    onError,
  });
  const updatePlant = useMutation({
    mutationFn: (plant: z.infer<typeof Plant>) =>
      api.patch(
        `/v1/concrete/pilot/plant/${plant.id}`,
        { loadingMinutesPerLoad: loadingMins ? Number(loadingMins) : plant.loadingMinutesPerLoad },
        { schema: Plant },
      ),
    onSuccess: () => done('Plant settings saved.'),
    onError,
  });
  const setPlantDelayMut = useMutation({
    mutationFn: (plant: z.infer<typeof Plant>) =>
      api.post(`/v1/concrete/pilot/plant/${plant.id}/delay`, { delayMinutes: Number(plantDelay) || 0 }, { schema: Plant }),
    onSuccess: () => done('Plant delay recorded — at-risk flags and recommendations updated.'),
    onError,
  });
  const setMixAvail = useMutation({
    mutationFn: (v: { plantId: string; mixDesignId: string; available: boolean }) =>
      api.put(`/v1/concrete/pilot/plant/${v.plantId}/mixes`, { mixDesignId: v.mixDesignId, available: v.available }, { schema: z.object({ items: z.array(PlantMix) }) }),
    onSuccess: () => done('Mix availability saved.'),
    onError,
  });

  // --- truck profiles
  const [truckInputs, setTruckInputs] = useState<Record<string, { capacity: string; location: string; empty: string; driver: string; engineHours: string; drumHours: string }>>({});
  const truckInput = (t: TruckT) =>
    truckInputs[t.truckAssetId] ?? {
      capacity: t.capacityYards != null ? String(t.capacityYards) : '',
      location: t.locationLabel ?? '',
      empty: t.emptyTravelMinutes != null ? String(t.emptyTravelMinutes) : '',
      driver: t.driverName ?? '',
      engineHours: t.enteredEngineHours != null ? String(t.enteredEngineHours) : '',
      drumHours: t.enteredDrumHours != null ? String(t.enteredDrumHours) : '',
    };
  const setTruckInput = (id: string, field: string, value: string) =>
    setTruckInputs((prev) => ({ ...prev, [id]: { ...truckInput(board.data?.trucks.find((x) => x.truckAssetId === id) ?? ({} as TruckT)), ...prev[id], [field]: value } }));
  const saveProfile = useMutation({
    mutationFn: (t: TruckT) => {
      const i = truckInput(t);
      return api.put(
        `/v1/concrete/pilot/trucks/${t.truckAssetId}/profile`,
        {
          capacityYards: i.capacity.trim() ? Number(i.capacity) : null,
          locationLabel: i.location.trim() || null,
          emptyTravelMinutes: i.empty.trim() ? Number(i.empty) : null,
          driverName: i.driver.trim() || null,
          enteredEngineHours: i.engineHours.trim() ? Number(i.engineHours) : null,
          enteredDrumHours: i.drumHours.trim() ? Number(i.drumHours) : null,
        },
        { schema: Truck },
      );
    },
    onSuccess: () => done('Truck dispatch profile saved.'),
    onError,
  });
  const setTruckStatus = useMutation({
    mutationFn: (v: { truck: TruckT; status: string }) =>
      api.post(`/v1/concrete/pilot/trucks/${v.truck.truckAssetId}/status`, { dispatchStatus: v.status }, { schema: Truck }),
    onSuccess: () => done('Truck status saved — recommendations and risk flags updated.'),
    onError,
  });

  // --- recommendations + assignment
  const [recs, setRecs] = useState<Record<string, z.infer<typeof Recommendations>>>({});
  const [explain, setExplain] = useState<Record<string, z.infer<typeof Explain>>>({});
  const [overrideReason, setOverrideReason] = useState<Record<string, string>>({});
  const loadRecs = useMutation({
    mutationFn: (load: LoadT) => api.get(`/v1/concrete/pilot/loads/${load.id}/recommendations`, { schema: Recommendations }),
    onSuccess: (r) => {
      setError('');
      setRecs((prev) => ({ ...prev, [r.loadId]: r }));
    },
    onError,
  });
  const assign = useMutation({
    mutationFn: (v: { load: LoadT; truckAssetId: string | null; override: boolean }) =>
      api.post(
        `/v1/concrete/pilot/loads/${v.load.id}/assign`,
        { truckAssetId: v.truckAssetId, approve: true, override: v.override, reason: overrideReason[v.load.id]?.trim() || null },
        { schema: Load },
      ),
    onSuccess: () => done('Assignment saved after dispatcher approval. Reload the board to confirm it persisted.'),
    onError,
  });
  const explainMut = useMutation({
    mutationFn: (load: LoadT) => api.post(`/v1/concrete/pilot/loads/${load.id}/explain`, {}, { schema: Explain }),
    onSuccess: (r) => {
      setError('');
      setExplain((prev) => ({ ...prev, [r.loadId]: r }));
      setRecs((prev) => ({ ...prev, [r.loadId]: r.recommendations }));
    },
    onError,
  });

  // --- delays, loads, order scheduling
  const [delayInputs, setDelayInputs] = useState<Record<string, string>>({});
  const loadDelay = useMutation({
    mutationFn: (load: LoadT) =>
      api.post(`/v1/concrete/pilot/loads/${load.id}/delay`, { delayMinutes: Number(delayInputs[load.id]) || 0 }, { schema: Load }),
    onSuccess: () => done('Load delay recorded.'),
    onError,
  });
  const orderDelay = useMutation({
    mutationFn: (order: OrderT) =>
      api.post(`/v1/concrete/pilot/orders/${order.id}/delay`, { delayMinutes: Number(delayInputs[order.id]) || 0 }, { schema: Order }),
    onSuccess: () => done('Order delay recorded.'),
    onError,
  });
  const [newLoad, setNewLoad] = useState<Record<string, { arrival: string; yards: string; ticket: string }>>({});
  const addLoad = useMutation({
    mutationFn: (order: OrderT) => {
      const i = newLoad[order.id] ?? { arrival: '', yards: '', ticket: '' };
      return api.post(
        `/v1/concrete/pilot/orders/${order.id}/loads`,
        {
          requestedArrivalAt: fromLocalInput(i.arrival),
          yardsLoaded: i.yards.trim() ? Number(i.yards) : null,
          ticketNumber: i.ticket.trim() || null,
        },
        { schema: Load },
      );
    },
    onSuccess: () => done('Load added.'),
    onError,
  });
  const [orderInputs, setOrderInputs] = useState<Record<string, { start: string; end: string; spacing: string; travel: string; limit: string; waitRate: string }>>({});
  const saveOrderScheduling = useMutation({
    mutationFn: (order: OrderT) => {
      const i = orderInputs[order.id] ?? { start: '', end: '', spacing: '', travel: '', limit: '', waitRate: '' };
      return api.patch(
        `/v1/concrete/pilot/orders/${order.id}`,
        {
          plantId: board.data?.plant?.id ?? null,
          windowStartAt: fromLocalInput(i.start) ?? order.windowStartAt,
          windowEndAt: fromLocalInput(i.end) ?? order.windowEndAt,
          spacingMinutes: i.spacing.trim() ? Number(i.spacing) : order.spacingMinutes,
          travelMinutes: i.travel.trim() ? Number(i.travel) : order.travelMinutes,
          dischargeLimitMinutes: i.limit.trim() ? Number(i.limit) : (order.dischargeLimitMinutes ?? null),
          waitRateMinorPerHour: i.waitRate.trim() ? Math.round(Number(i.waitRate) * 100) : (order.waitRateMinorPerHour ?? null),
        },
        { schema: Order },
      );
    },
    onSuccess: () => done('Order scheduling saved.'),
    onError,
  });

  // --- stages, water, pour verification
  const [stageInputs, setStageInputs] = useState<Record<string, { stage: string; at: string }>>({});
  const [waterInputs, setWaterInputs] = useState<Record<string, string>>({});
  const [pourRecords, setPourRecords] = useState<Record<string, z.infer<typeof PourVerification>>>({});
  const stages = useQuery({
    queryKey: orgKey(session.orgId, 'dispatchPilot', 'stages', date),
    queryFn: async () => {
      const out: Record<string, z.infer<typeof StageEvent>[]> = {};
      for (const load of board.data?.loads ?? []) {
        const r = await api.get(`/v1/concrete/pilot/loads/${load.id}/stages`, { schema: z.object({ items: z.array(StageEvent) }) });
        out[load.id] = r.items;
      }
      return out;
    },
    enabled: Boolean(board.data),
  });
  const addStage = useMutation({
    mutationFn: (load: LoadT) => {
      const i = stageInputs[load.id] ?? { stage: 'arrival', at: '' };
      return api.post(
        `/v1/concrete/pilot/loads/${load.id}/stages`,
        { stage: i.stage, occurredAt: fromLocalInput(i.at) ?? new Date().toISOString() },
        { schema: StageEvent },
      );
    },
    onSuccess: () => done('Stage timestamp recorded (entered).'),
    onError,
  });
  const addWater = useMutation({
    mutationFn: (load: LoadT) =>
      api.post(`/v1/concrete/pilot/loads/${load.id}/water-events`, { liters: Number(waterInputs[load.id]) || 0, source: 'dispatcher_entered' }, { schema: z.object({ ok: z.boolean() }) }),
    onSuccess: () => done('Water-added event logged.'),
    onError,
  });
  const loadPour = useMutation({
    mutationFn: (load: LoadT) => api.get(`/v1/concrete/pilot/loads/${load.id}/pour-verification`, { schema: PourVerification }),
    onSuccess: (r) => setPourRecords((prev) => ({ ...prev, [r.loadId]: r })),
    onError,
  });

  // --- CSV import
  const [csvKind, setCsvKind] = useState<'orders' | 'trucks'>('orders');
  const [csvText, setCsvText] = useState('');
  const [preview, setPreview] = useState<z.infer<typeof CsvPreview> | null>(null);
  const [confirmResult, setConfirmResult] = useState<z.infer<typeof CsvConfirm> | null>(null);
  const previewMut = useMutation({
    mutationFn: () => api.post('/v1/concrete/pilot/import/preview', { kind: csvKind, csv: csvText }, { schema: CsvPreview }),
    onSuccess: (r) => {
      setError('');
      setPreview(r);
      setConfirmResult(null);
    },
    onError,
  });
  const confirmMut = useMutation({
    mutationFn: () => api.post('/v1/concrete/pilot/import/confirm', { kind: csvKind, csv: csvText }, { schema: CsvConfirm }),
    onSuccess: (r) => {
      setConfirmResult(r);
      done(`Import saved ${r.savedCount} valid row(s). Invalid rows were skipped and are listed below.`);
    },
    onError,
  });
  const onCsvFile = (file: File | undefined) => {
    if (!file) return;
    void file.text().then((t) => setCsvText(t));
  };

  // --- sample data
  const [sampleJob, setSampleJob] = useState('');
  const [sampleMix, setSampleMix] = useState('');
  const sampleMut = useMutation({
    mutationFn: () =>
      api.post(
        '/v1/concrete/pilot/sample-data',
        { jobId: sampleJob, mixDesignId: sampleMix, requestedOn: date },
        { schema: z.object({ plantId: z.string(), truckAssetIds: z.array(z.string()), orderIds: z.array(z.string()), loadIds: z.array(z.string()), message: z.string() }) },
      ),
    onSuccess: (r) => done(r.message),
    onError,
  });

  const plant = board.data?.plant ?? null;
  const loadsByOrder = new Map<string, LoadT[]>();
  for (const l of board.data?.loads ?? []) {
    const list = loadsByOrder.get(l.orderId) ?? [];
    list.push(l);
    loadsByOrder.set(l.orderId, list);
  }

  return (
    <div>
      <PageHeader title="Dispatch Pilot" description="One-plant ready-mix dispatch with dispatcher-approved assignments." />
      {error ? <ErrorNotice error={error} /> : null}
      {note ? <p role="status">{note}</p> : null}
      <p className="web-small">
        {board.data?.freshness.estimateNotice ??
          'Projections use dispatcher-entered estimates. No GPS/telematics is connected unless a truck device reports.'}{' '}
        Data last updated: plant {fmtTime(board.data?.freshness.plantUpdatedAt ?? null)} · trucks{' '}
        {fmtTime(board.data?.freshness.trucksUpdatedAt ?? null)} · orders {fmtTime(board.data?.freshness.ordersUpdatedAt ?? null)} · loads{' '}
        {fmtTime(board.data?.freshness.loadsUpdatedAt ?? null)}.
      </p>

      <section className="cc-panel">
        <h3>Pilot plant</h3>
        {plant ? (
          <div>
            <p>
              <strong>{plant.name}</strong> · loading {plant.loadingMinutesPerLoad ?? 'not entered'} min/load · current plant delay{' '}
              {plant.plantDelayMinutes} min · updated {fmtTime(plant.updatedAt)}
            </p>
            {canWrite ? (
              <div className="cc-grid">
                <input aria-label="Loading minutes per load" placeholder="Loading min/load" inputMode="numeric" value={loadingMins} onChange={(e) => setLoadingMins(e.target.value)} />
                <button type="button" className="cc-btn cc-btn--sm" onClick={() => updatePlant.mutate(plant)}>Save loading time</button>
                <input aria-label="Plant delay minutes" placeholder="Plant delay (min)" inputMode="numeric" value={plantDelay} onChange={(e) => setPlantDelay(e.target.value)} />
                <button type="button" className="cc-btn cc-btn--sm" onClick={() => setPlantDelayMut.mutate(plant)}>Record plant delay</button>
              </div>
            ) : null}
            <h4>Mix availability at this plant</h4>
            <ul>
              {(board.data?.plantMixes ?? []).map((m) => (
                <li key={m.mixDesignId}>
                  {m.mixName}: {m.available ? 'available' : 'UNAVAILABLE'}
                  {canWrite ? (
                    <button
                      type="button"
                      className="cc-btn cc-btn--sm"
                      onClick={() => setMixAvail.mutate({ plantId: plant.id, mixDesignId: m.mixDesignId, available: !m.available })}
                    >
                      Mark {m.available ? 'unavailable' : 'available'}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : canWrite ? (
          <div className="cc-grid">
            <input aria-label="Plant name" placeholder="Plant name" value={plantName} onChange={(e) => setPlantName(e.target.value)} />
            <input aria-label="Loading minutes per load" placeholder="Loading min/load" inputMode="numeric" value={loadingMins} onChange={(e) => setLoadingMins(e.target.value)} />
            <button type="button" className="cc-btn" disabled={!plantName.trim()} onClick={() => createPlant.mutate()}>Create pilot plant</button>
          </div>
        ) : (
          <p>No pilot plant yet.</p>
        )}
      </section>

      <section className="cc-panel">
        <h3>Trucks</h3>
        {(board.data?.trucks ?? []).map((t) => {
          const i = truckInput(t);
          return (
            <div key={t.truckAssetId} className="cc-panel">
              <p>
                <strong>{t.truckName}</strong>
                {t.isSample ? ' (SAMPLE)' : ''} · {t.dispatchStatus}
                {t.capacityYards != null ? ` · ${t.capacityYards} yd` : ' · capacity not entered'}
                {t.locationLabel ? ` · at: ${t.locationLabel} (entered)` : ''}
                {t.driverName ? ` · driver ${t.driverName}` : ''}
                {t.dvirDefectOpen ? ' · DVIR DEFECT OPEN — gated out of scheduler' : ''}
              </p>
              <p className="web-small">
                {t.telemetry
                  ? `Device telemetry (${t.telemetry.adapterKind ?? 'device'}): last report ${fmtTime(t.telemetry.lastSeenAt)}${
                      t.telemetry.ageSeconds != null ? ` (${t.telemetry.ageSeconds}s ago)` : ''
                    }${t.telemetry.latitude != null ? ` · GPS ${t.telemetry.latitude}, ${t.telemetry.longitude}` : ' · no GPS in last report'}${
                      t.telemetry.drumDirection ? ` · drum ${t.telemetry.drumDirection}` : ''
                    }`
                  : 'No device telemetry — status above is dispatcher-entered.'}
              </p>
              {canWrite ? (
                <div className="cc-grid">
                  <input aria-label="Capacity yards" placeholder="Capacity yd" inputMode="decimal" value={i.capacity} onChange={(e) => setTruckInput(t.truckAssetId, 'capacity', e.target.value)} />
                  <input aria-label="Location label" placeholder="Location (entered)" value={i.location} onChange={(e) => setTruckInput(t.truckAssetId, 'location', e.target.value)} />
                  <input aria-label="Empty travel minutes" placeholder="Empty travel min" inputMode="numeric" value={i.empty} onChange={(e) => setTruckInput(t.truckAssetId, 'empty', e.target.value)} />
                  <input aria-label="Driver" placeholder="Driver" value={i.driver} onChange={(e) => setTruckInput(t.truckAssetId, 'driver', e.target.value)} />
                  <input aria-label="Entered engine hours" placeholder="Engine hours (entered)" inputMode="decimal" value={i.engineHours} onChange={(e) => setTruckInput(t.truckAssetId, 'engineHours', e.target.value)} />
                  <input aria-label="Entered drum hours" placeholder="Drum hours (entered)" inputMode="decimal" value={i.drumHours} onChange={(e) => setTruckInput(t.truckAssetId, 'drumHours', e.target.value)} />
                  <button type="button" className="cc-btn cc-btn--sm" onClick={() => saveProfile.mutate(t)}>Save profile</button>
                  {(['available', 'unavailable', 'out_of_service'] as const).map((s) => (
                    <button key={s} type="button" className="cc-btn cc-btn--sm" disabled={t.dispatchStatus === s} onClick={() => setTruckStatus.mutate({ truck: t, status: s })}>
                      {prettyStatus(s)}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
        {(board.data?.trucks ?? []).length === 0 ? <p>No trucks in the fleet registry yet. Import trucks below or add fleet assets first.</p> : null}
      </section>

      <section className="cc-panel">
        <h3>Board</h3>
        <div className="cc-grid">
          <input type="date" aria-label="Board date" value={date} onChange={(e) => setDate(e.target.value)} />
          <button type="button" className="cc-btn cc-btn--sm" onClick={() => refresh()}>Reload board</button>
        </div>
        {(board.data?.orders ?? []).map((o) => {
          const oi = orderInputs[o.id] ?? { start: '', end: '', spacing: '', travel: '', limit: '', waitRate: '' };
          return (
            <div key={o.id} className="cc-panel">
              <p>
                <strong>{o.jobNumber} — {o.jobTitle}</strong> · {o.mixName} · {o.volumeYards} yd³ @ {o.pourLocation}
                {o.isSample ? ' (SAMPLE)' : ''} · {prettyStatus(o.status)}
                {o.windowStartAt ? ` · window ${fmtTime(o.windowStartAt)}–${fmtTime(o.windowEndAt)}` : ' · window not set'}
                {o.travelMinutes != null ? ` · travel ${o.travelMinutes} min (entered)` : ' · travel not entered'}
                {o.spacingMinutes != null ? ` · spacing ${o.spacingMinutes} min` : ''}
                {o.dischargeLimitMinutes != null ? ` · discharge limit ${o.dischargeLimitMinutes} min (entered setting)` : ''}
                {o.delayMinutes ? ` · delay ${o.delayMinutes} min` : ''}
              </p>
              {canWrite ? (
                <div className="cc-grid">
                  <input type="datetime-local" aria-label="Window start" value={oi.start || toLocalInput(o.windowStartAt)} onChange={(e) => setOrderInputs((p) => ({ ...p, [o.id]: { ...oi, start: e.target.value } }))} />
                  <input type="datetime-local" aria-label="Window end" value={oi.end || toLocalInput(o.windowEndAt)} onChange={(e) => setOrderInputs((p) => ({ ...p, [o.id]: { ...oi, end: e.target.value } }))} />
                  <input aria-label="Spacing minutes" placeholder="Spacing min" inputMode="numeric" value={oi.spacing} onChange={(e) => setOrderInputs((p) => ({ ...p, [o.id]: { ...oi, spacing: e.target.value } }))} />
                  <input aria-label="Travel minutes" placeholder="Travel min (estimate)" inputMode="numeric" value={oi.travel} onChange={(e) => setOrderInputs((p) => ({ ...p, [o.id]: { ...oi, travel: e.target.value } }))} />
                  <input aria-label="Discharge limit minutes" placeholder="Discharge limit min (e.g. 90)" inputMode="numeric" value={oi.limit} onChange={(e) => setOrderInputs((p) => ({ ...p, [o.id]: { ...oi, limit: e.target.value } }))} />
                  <input aria-label="Wait rate dollars per hour" placeholder="Wait rate $/hr (entered)" inputMode="decimal" value={oi.waitRate} onChange={(e) => setOrderInputs((p) => ({ ...p, [o.id]: { ...oi, waitRate: e.target.value } }))} />
                  <button type="button" className="cc-btn cc-btn--sm" onClick={() => saveOrderScheduling.mutate(o)}>Save scheduling</button>
                  <input aria-label="Order delay minutes" placeholder="Order delay min" inputMode="numeric" value={delayInputs[o.id] ?? ''} onChange={(e) => setDelayInputs((p) => ({ ...p, [o.id]: e.target.value }))} />
                  <button type="button" className="cc-btn cc-btn--sm" onClick={() => orderDelay.mutate(o)}>Record order delay</button>
                </div>
              ) : null}
              <ul>
                {(loadsByOrder.get(o.id) ?? []).map((l) => {
                  const r = recs[l.id];
                  const ex = explain[l.id];
                  const si = stageInputs[l.id] ?? { stage: 'arrival', at: '' };
                  const pv = pourRecords[l.id];
                  return (
                    <li key={l.id}>
                      <p>
                        Ticket {l.ticketNumber ?? '—'} · {prettyStatus(l.status)}
                        {l.isSample ? ' (SAMPLE)' : ''}
                        {l.truckName ? ` · truck ${l.truckName}` : ' · no truck assigned'}
                        {l.requestedArrivalAt ? ` · requested ${fmtTime(l.requestedArrivalAt)}` : ''}
                        {l.yardsLoaded != null ? ` · ${l.yardsLoaded} yd` : ''}
                        {l.projectedArrivalAt ? ` · projected ${fmtTime(l.projectedArrivalAt)} (estimate)` : ''}
                        {l.projectedLatenessMinutes ? ` · ${l.projectedLatenessMinutes} min late (estimate)` : ''}
                        {l.delayMinutes ? ` · delay ${l.delayMinutes} min` : ''}
                        {l.batchClock
                          ? ` · batch clock: ${l.batchClock.elapsedMinutes}/${l.batchClock.limitMinutes} min (${l.batchClock.state.replace('_', ' ')})`
                          : ''}
                        {l.drumRevolutions != null ? ` · drum ${l.drumRevolutions} rev` : ''}
                        {l.qualityOutOfSpec ? ' · QUALITY OUT OF SPEC' : l.qualityOutOfSpec === false ? ' · quality in spec' : ''}
                      </p>
                      {l.qualityOutOfSpec && (l.qualityReasons ?? []).length > 0 ? (
                        <p role="alert">Quality: {(l.qualityReasons ?? []).join(' ')}</p>
                      ) : null}
                      {l.atRisk ? (
                        <p role="alert">AT RISK: {l.riskReasons.join(' ')}</p>
                      ) : null}
                      {(l.waterAddedEvents ?? []).length > 0 ? (
                        <p className="web-small">
                          Water added: {(l.waterAddedEvents ?? []).map((w) => `${w.liters}L (${w.source})`).join(', ')}
                        </p>
                      ) : null}
                      <p className="web-small">
                        Stages: {(stages.data?.[l.id] ?? []).map((s) => `${s.stage} ${fmtTime(s.occurredAt)} (${s.source})`).join(' → ') || 'none recorded'}
                      </p>
                      {canWrite ? (
                        <div className="cc-grid">
                          <button type="button" className="cc-btn cc-btn--sm" onClick={() => loadRecs.mutate(l)}>Get recommendations</button>
                          <button type="button" className="cc-btn cc-btn--sm" onClick={() => explainMut.mutate(l)}>Explain with AI</button>
                          <input aria-label="Load delay minutes" placeholder="Load delay min" inputMode="numeric" value={delayInputs[l.id] ?? ''} onChange={(e) => setDelayInputs((p) => ({ ...p, [l.id]: e.target.value }))} />
                          <button type="button" className="cc-btn cc-btn--sm" onClick={() => loadDelay.mutate(l)}>Record load delay</button>
                          <select aria-label="Stage" value={si.stage} onChange={(e) => setStageInputs((p) => ({ ...p, [l.id]: { ...si, stage: e.target.value } }))}>
                            {['loading', 'travel', 'arrival', 'wait', 'pour', 'washout', 'departure'].map((s) => (
                              <option key={s} value={s}>{s}</option>
                            ))}
                          </select>
                          <input type="datetime-local" aria-label="Stage time" value={si.at} onChange={(e) => setStageInputs((p) => ({ ...p, [l.id]: { ...si, at: e.target.value } }))} />
                          <button type="button" className="cc-btn cc-btn--sm" onClick={() => addStage.mutate(l)}>Record stage (entered)</button>
                          <input aria-label="Water added liters" placeholder="Water added (L)" inputMode="decimal" value={waterInputs[l.id] ?? ''} onChange={(e) => setWaterInputs((p) => ({ ...p, [l.id]: e.target.value }))} />
                          <button type="button" className="cc-btn cc-btn--sm" onClick={() => addWater.mutate(l)}>Log water</button>
                          <button type="button" className="cc-btn cc-btn--sm" onClick={() => loadPour.mutate(l)}>Pour verification</button>
                          {l.truckAssetId ? (
                            <button type="button" className="cc-btn cc-btn--sm" onClick={() => assign.mutate({ load: l, truckAssetId: null, override: false })}>Unassign (approve)</button>
                          ) : null}
                        </div>
                      ) : null}
                      {r ? (
                        <div className="cc-panel">
                          <h4>Recommendations (nothing saved until you approve)</h4>
                          {r.plantReasons.map((x) => <p key={x} role="alert">{x}</p>)}
                          {r.insufficientData.map((x) => <p key={x} className="web-small">Insufficient data: {x}</p>)}
                          <ol>
                            {r.eligible.map((t) => (
                              <li key={t.truckAssetId}>
                                <strong>{t.truckName}</strong> · arrive {fmtTime(t.projectedArrivalAt)} · {t.projectedLatenessMinutes} min late
                                {t.emptyTravelMinutes != null ? ` · empty travel ${t.emptyTravelMinutes} min` : ' · empty travel not entered'}
                                {t.notes.length ? ` · ${t.notes.join(' ')}` : ''}
                                {canWrite ? (
                                  <button type="button" className="cc-btn cc-btn--sm" onClick={() => assign.mutate({ load: l, truckAssetId: t.truckAssetId, override: false })}>
                                    Approve assignment
                                  </button>
                                ) : null}
                              </li>
                            ))}
                          </ol>
                          {r.eligible.length === 0 ? <p>No truck qualifies right now — reasons below.</p> : null}
                          <ul>
                            {r.ineligible.map((t) => (
                              <li key={t.truckAssetId}>
                                {t.truckName}: {t.reasons.join(' ')}
                                {canWrite ? (
                                  <span>
                                    <input aria-label="Override reason" placeholder="Override reason (required)" value={overrideReason[l.id] ?? ''} onChange={(e) => setOverrideReason((p) => ({ ...p, [l.id]: e.target.value }))} />
                                    <button type="button" className="cc-btn cc-btn--sm" onClick={() => assign.mutate({ load: l, truckAssetId: t.truckAssetId, override: true })}>
                                      Override assign
                                    </button>
                                  </span>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                          <p className="web-small">Generated {fmtTime(r.freshness.generatedAt)}. {r.freshness.estimateNotice}</p>
                        </div>
                      ) : null}
                      {ex ? (
                        <div className="cc-panel">
                          <h4>AI explanation</h4>
                          <p>{ex.message}</p>
                          {ex.explanation ? <p>{ex.explanation}</p> : null}
                          {!ex.aiConnected ? <p className="web-small">Recommendations above work without AI.</p> : null}
                        </div>
                      ) : null}
                      {pv ? (
                        <div className="cc-panel">
                          <h4>Pour verification record</h4>
                          <p>
                            Arrival {fmtTime(pv.arrivalAt)} · pour start {fmtTime(pv.pourStartAt)} · pour complete {fmtTime(pv.pourCompleteAt)} ·
                            departure {fmtTime(pv.departureAt)}
                            {pv.gps ? ` · GPS ${pv.gps.latitude}, ${pv.gps.longitude} (${pv.gps.source})` : ' · no GPS reported'}
                            {pv.drumRevolutions != null ? ` · drum ${pv.drumRevolutions} rev` : ''}
                          </p>
                          <p className="web-small">
                            Photos: {pv.photoRefs.length ? pv.photoRefs.map((p) => p.reference).join(', ') : 'none attached'} · Water:{' '}
                            {pv.waterAddedEvents.length ? pv.waterAddedEvents.map((w) => `${w.liters}L (${w.source})`).join(', ') : 'none logged'}
                          </p>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {canWrite ? (
                <div className="cc-grid">
                  <input type="datetime-local" aria-label="Requested arrival" value={newLoad[o.id]?.arrival ?? ''} onChange={(e) => setNewLoad((p) => ({ ...p, [o.id]: { arrival: e.target.value, yards: p[o.id]?.yards ?? '', ticket: p[o.id]?.ticket ?? '' } }))} />
                  <input aria-label="Yards" placeholder="Yards" inputMode="decimal" value={newLoad[o.id]?.yards ?? ''} onChange={(e) => setNewLoad((p) => ({ ...p, [o.id]: { arrival: p[o.id]?.arrival ?? '', yards: e.target.value, ticket: p[o.id]?.ticket ?? '' } }))} />
                  <input aria-label="Ticket number" placeholder="Ticket #" value={newLoad[o.id]?.ticket ?? ''} onChange={(e) => setNewLoad((p) => ({ ...p, [o.id]: { arrival: p[o.id]?.arrival ?? '', yards: p[o.id]?.yards ?? '', ticket: e.target.value } }))} />
                  <button type="button" className="cc-btn cc-btn--sm" onClick={() => addLoad.mutate(o)}>Add load</button>
                </div>
              ) : null}
            </div>
          );
        })}
        {(board.data?.orders ?? []).length === 0 ? <p>No orders for this date. Create orders in Concrete Dispatch or import them below.</p> : null}
      </section>

      <section className="cc-panel">
        <h3>Wait-time + cycle-time ({date})</h3>
        <table>
          <thead>
            <tr><th>Job</th><th>Pour</th><th>Wait</th><th>Cycle</th><th>Wait charge</th></tr>
          </thead>
          <tbody>
            {(waitCycle.data?.items ?? []).map((r) => (
              <tr key={r.loadId}>
                <td>{r.jobNumber}</td>
                <td>{r.pourLocation}</td>
                <td>{r.waitMinutes != null ? `${r.waitMinutes} min` : '—'}</td>
                <td>{r.cycleMinutes != null ? `${r.cycleMinutes} min` : '—'}</td>
                <td>{r.waitChargeMinor != null ? `$${(r.waitChargeMinor / 100).toFixed(2)}` : 'rate not entered'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {(waitCycle.data?.items ?? []).length === 0 ? <p>No loads with stage times yet — record stages on the board or connect GPS devices.</p> : null}
      </section>

      <section className="cc-panel">
        <h3>CSV import (preview before saving)</h3>
        <div className="cc-grid">
          <select aria-label="Import kind" value={csvKind} onChange={(e) => setCsvKind(e.target.value as 'orders' | 'trucks')}>
            <option value="orders">Pilot orders</option>
            <option value="trucks">Pilot trucks</option>
          </select>
          <input type="file" accept=".csv,text/csv" aria-label="CSV file" onChange={(e) => onCsvFile(e.target.files?.[0])} />
        </div>
        <p className="web-small">
          {csvKind === 'orders'
            ? 'Columns: job_number, mix_name, pour_location, volume_yards, requested_on, window_start_at, window_end_at, spacing_minutes, travel_minutes, plant_name'
            : 'Columns: name, identifier, capacity_yards, dispatch_status, location_label, empty_travel_minutes, driver_name, home_plant_name'}
        </p>
        <textarea aria-label="CSV text" rows={6} value={csvText} onChange={(e) => setCsvText(e.target.value)} placeholder="Paste CSV here or choose a file…" />
        <div className="cc-grid">
          <button type="button" className="cc-btn cc-btn--sm" disabled={!csvText.trim()} onClick={() => previewMut.mutate()}>Preview (no save)</button>
          {canWrite ? (
            <button type="button" className="cc-btn cc-btn--sm" disabled={!preview || preview.validCount === 0} onClick={() => confirmMut.mutate()}>
              Confirm — save valid rows only
            </button>
          ) : null}
        </div>
        {preview ? (
          <div>
            <p>{preview.validCount} valid · {preview.invalidCount} invalid. Nothing has been saved yet.</p>
            <table>
              <thead><tr><th>Line</th><th>Status</th><th>Errors / values</th></tr></thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.line}>
                    <td>{r.line}</td>
                    <td>{r.valid ? 'valid' : 'INVALID'}</td>
                    <td>{r.valid ? Object.values(r.values).join(' · ') : r.errors.join(' ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {confirmResult ? <p role="status">Saved {confirmResult.savedCount} row(s). Invalid rows were skipped.</p> : null}
      </section>

      {canWrite ? (
        <section className="cc-panel">
          <h3>Sample pilot data</h3>
          <p className="web-small">Creates clearly-labeled SAMPLE plant, trucks, orders and loads on the board date so you can try the flow. Cancel them when done.</p>
          <div className="cc-grid">
            <select aria-label="Sample job" value={sampleJob} onChange={(e) => setSampleJob(e.target.value)}>
              <option value="">Select a job…</option>
              {(jobs.data?.items ?? []).map((j) => <option key={j.id} value={j.id}>{j.number} — {j.title}</option>)}
            </select>
            <select aria-label="Sample mix" value={sampleMix} onChange={(e) => setSampleMix(e.target.value)}>
              <option value="">Select a mix…</option>
              {(mixes.data?.items ?? []).filter((m) => m.active).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            <button type="button" className="cc-btn" disabled={!sampleJob || !sampleMix} onClick={() => sampleMut.mutate()}>Load sample data</button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
