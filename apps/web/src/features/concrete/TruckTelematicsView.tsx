'use client';

// Truck Telematics (0123): device registry, connector guide, latest signals,
// geofence zones, DVIR, service reminders, driver events. Everything is
// gated on real device reports — no device = honest not-connected states,
// never simulated positions or scores.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { ErrorNotice, PageHeader } from '../../components/common';
import { RouteGate } from '../../components/RouteGate';
import { errorHint } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';
import { prettyStatus } from '../builderOps/shared';

const Device = z.object({
  id: z.string(),
  truckAssetId: z.string(),
  truckName: z.string(),
  adapterKind: z.string(),
  connectorType: z.string(),
  protocol: z.string(),
  serial: z.string(),
  installedOn: z.string().nullable(),
  status: z.string(),
  lastSeenAt: z.string().nullable(),
  revision: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
type DeviceT = z.infer<typeof Device>;
const DeviceCreated = Device.extend({ deviceKey: z.string() });
const Latest = z.object({
  truckAssetId: z.string(),
  truckName: z.string(),
  telemetry: z
    .object({
      id: z.string(),
      truckAssetId: z.string(),
      deviceId: z.string().nullable(),
      reportedAt: z.string(),
      receivedAt: z.string(),
      adapterKind: z.string(),
      latitude: z.number().nullable(),
      longitude: z.number().nullable(),
      speedKmh: z.number().nullable(),
      engineRpm: z.number().nullable(),
      engineHours: z.number().nullable(),
      fuelLevelPct: z.number().nullable(),
      odometerKm: z.number().nullable(),
      faultCodes: z.array(
        z.object({
          spn: z.number().nullable().optional(),
          fmi: z.number().nullable().optional(),
          dtc: z.string().nullable().optional(),
          description: z.string().nullable().optional(),
        }),
      ),
      drumRpm: z.number().nullable(),
      drumDirection: z.string(),
      drumRevolutions: z.number().nullable(),
      hydraulicPressure: z.number().nullable(),
      waterAddedLiters: z.number().nullable(),
      ptoOn: z.boolean().nullable(),
      ambientTempC: z.number().nullable(),
    })
    .nullable(),
  ageSeconds: z.number().nullable(),
  stale: z.boolean(),
});
const Zone = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  centerLatitude: z.number(),
  centerLongitude: z.number(),
  radiusMeters: z.number(),
  plantId: z.string().nullable(),
});
const ServiceItem = z.object({
  id: z.string(),
  truckAssetId: z.string(),
  truckName: z.string(),
  title: z.string(),
  intervalHours: z.number().nullable(),
  intervalDrumHours: z.number().nullable(),
  lastServiceEngineHours: z.number().nullable(),
  lastServiceDrumHours: z.number().nullable(),
  lastServiceAt: z.string().nullable(),
  currentEngineHours: z.number().nullable(),
  hoursSource: z.string(),
  due: z.boolean(),
  reason: z.string(),
});
const Dvir = z.object({
  id: z.string(),
  truckAssetId: z.string(),
  truckName: z.string(),
  inspectedOn: z.string(),
  tripType: z.string(),
  inspectorName: z.string().nullable(),
  items: z.array(z.object({ key: z.string(), label: z.string(), result: z.string(), note: z.string().nullable() })),
  defectCount: z.number(),
  clearedAt: z.string().nullable(),
  createdAt: z.string(),
});
const DriverEvent = z.object({
  id: z.string(),
  truckAssetId: z.string(),
  truckName: z.string(),
  kind: z.string(),
  occurredAt: z.string(),
  speedKmh: z.number().nullable(),
  detail: z.string().nullable(),
});
const Truck = z.object({ truckAssetId: z.string(), truckName: z.string() });

const ADAPTERS = [
  { value: 'j1939_gateway', label: 'J1939 gateway (9-pin heavy truck)' },
  { value: 'obd2_light', label: 'OBD-II (16-pin medium-duty)' },
  { value: 'j1708_legacy', label: 'J1708 legacy (6-pin)' },
  { value: 'oem_api', label: 'OEM / AEMP API feed' },
  { value: 'aux_sensor', label: 'Auxiliary sensor (drum/aux)' },
  { value: 'manual', label: 'Manual (dispatcher-entered)' },
];
const CONNECTORS = [
  { value: 'nine_pin_black', label: '9-pin black (J1939 250 kbit/s, older)' },
  { value: 'nine_pin_green', label: '9-pin green (J1939 500 kbit/s, 2016+)' },
  { value: 'six_pin', label: '6-pin (J1708/J1587, older)' },
  { value: 'sixteen_pin_obd2', label: '16-pin OBD-II (medium-duty)' },
  { value: 'rp1226_14pin', label: '14-pin RP1226 (newest)' },
  { value: 'oem_builtin', label: 'OEM built-in telematics' },
  { value: 'aux_input', label: 'Auxiliary input' },
  { value: 'none', label: 'None / manual' },
];
const DVIR_ITEMS = [
  { key: 'drum_rollers', label: 'Drum rollers / drum surface' },
  { key: 'chute_lock', label: 'Chute lock + hopper' },
  { key: 'hydraulic_discharge', label: 'Hydraulic drum drive / discharge' },
  { key: 'water_tank', label: 'Water tank + washout hose' },
  { key: 'washout', label: 'Washout / drum cleanliness' },
  { key: 'brakes', label: 'Brakes' },
  { key: 'lights', label: 'Lights + reflectors' },
  { key: 'tires_wheels', label: 'Tires + wheels' },
  { key: 'steering', label: 'Steering' },
  { key: 'mirrors_wipers', label: 'Mirrors + wipers' },
  { key: 'leaks', label: 'Fluid leaks (oil/hydraulic/coolant)' },
  { key: 'safety_equipment', label: 'Safety equipment (extinguisher, triangles)' },
];

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—');

export function TruckTelematicsView() {
  return (
    <RouteGate routeId="truckTelematics">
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
  const refresh = () => void queryClient.invalidateQueries({ queryKey: orgKey(session.orgId, 'telematics') });
  const onError = (cause: unknown) => setError(errorHint(cause));
  const done = (msg: string) => {
    setError('');
    setNote(msg);
    refresh();
  };

  const devices = useQuery({
    queryKey: orgKey(session.orgId, 'telematics', 'devices'),
    queryFn: () => api.get('/v1/telematics/devices', { schema: z.object({ items: z.array(Device) }) }),
  });
  const latest = useQuery({
    queryKey: orgKey(session.orgId, 'telematics', 'latest'),
    queryFn: () => api.get('/v1/telematics/latest', { schema: z.object({ items: z.array(Latest) }) }),
  });
  const trucks = useQuery({
    queryKey: orgKey(session.orgId, 'telematics', 'trucks'),
    queryFn: () => api.get('/v1/concrete/pilot/board', { schema: z.object({ trucks: z.array(Truck) }) }),
  });
  const zones = useQuery({
    queryKey: orgKey(session.orgId, 'telematics', 'zones'),
    queryFn: () => api.get('/v1/telematics/zones', { schema: z.object({ items: z.array(Zone) }) }),
  });
  const service = useQuery({
    queryKey: orgKey(session.orgId, 'telematics', 'service'),
    queryFn: () => api.get('/v1/telematics/service-items', { schema: z.object({ items: z.array(ServiceItem) }) }),
  });
  const dvir = useQuery({
    queryKey: orgKey(session.orgId, 'telematics', 'dvir'),
    queryFn: () => api.get('/v1/telematics/dvir', { schema: z.object({ items: z.array(Dvir) }) }),
  });
  const events = useQuery({
    queryKey: orgKey(session.orgId, 'telematics', 'events'),
    queryFn: () => api.get('/v1/telematics/driver-events', { schema: z.object({ items: z.array(DriverEvent) }) }),
  });

  // device form
  const [deviceForm, setDeviceForm] = useState({ truckAssetId: '', adapterKind: 'j1939_gateway', connectorType: 'nine_pin_green', protocol: 'j1939', serial: '', installedOn: '' });
  const [shownKey, setShownKey] = useState('');
  const createDevice = useMutation({
    mutationFn: () =>
      api.post(
        '/v1/telematics/devices',
        {
          truckAssetId: deviceForm.truckAssetId,
          adapterKind: deviceForm.adapterKind,
          connectorType: deviceForm.connectorType,
          protocol: deviceForm.protocol || null,
          serial: deviceForm.serial.trim(),
          installedOn: deviceForm.installedOn || null,
        },
        { schema: DeviceCreated },
      ),
    onSuccess: (r) => {
      setShownKey(r.deviceKey);
      done('Device registered. Copy the device key now — it is shown once and stored hashed.');
    },
    onError,
  });
  const rotateKey = useMutation({
    mutationFn: (d: DeviceT) => api.post(`/v1/telematics/devices/${d.id}/rotate-key`, {}, { schema: z.object({ deviceId: z.string(), deviceKey: z.string() }) }),
    onSuccess: (r) => {
      setShownKey(r.deviceKey);
      done('New device key generated. Copy it now — shown once. The old key no longer works.');
    },
    onError,
  });
  const setDeviceStatus = useMutation({
    mutationFn: (v: { device: DeviceT; status: string }) =>
      api.patch(`/v1/telematics/devices/${v.device.id}`, { status: v.status }, { schema: Device }),
    onSuccess: () => done('Device status saved.'),
    onError,
  });

  // zones
  const [zoneForm, setZoneForm] = useState({ name: '', kind: 'plant', lat: '', lng: '', radius: '150' });
  const createZone = useMutation({
    mutationFn: () =>
      api.post(
        '/v1/telematics/zones',
        { name: zoneForm.name.trim(), kind: zoneForm.kind, centerLatitude: Number(zoneForm.lat), centerLongitude: Number(zoneForm.lng), radiusMeters: Number(zoneForm.radius) || 150 },
        { schema: Zone },
      ),
    onSuccess: () => done('Zone saved. GPS reports inside it will timestamp load stages automatically.'),
    onError,
  });

  // service items
  const [serviceForm, setServiceForm] = useState({ truckAssetId: '', title: '', intervalHours: '', intervalDrumHours: '', lastEngineHours: '', lastDrumHours: '' });
  const createService = useMutation({
    mutationFn: () =>
      api.post(
        '/v1/telematics/service-items',
        {
          truckAssetId: serviceForm.truckAssetId,
          title: serviceForm.title.trim(),
          intervalHours: serviceForm.intervalHours.trim() ? Number(serviceForm.intervalHours) : null,
          intervalDrumHours: serviceForm.intervalDrumHours.trim() ? Number(serviceForm.intervalDrumHours) : null,
          lastServiceEngineHours: serviceForm.lastEngineHours.trim() ? Number(serviceForm.lastEngineHours) : null,
          lastServiceDrumHours: serviceForm.lastDrumHours.trim() ? Number(serviceForm.lastDrumHours) : null,
        },
        { schema: ServiceItem },
      ),
    onSuccess: () => done('Service item saved.'),
    onError,
  });
  const completeService = useMutation({
    mutationFn: (item: z.infer<typeof ServiceItem>) =>
      api.post(`/v1/telematics/service-items/${item.id}/complete`, { engineHours: item.currentEngineHours }, { schema: ServiceItem }),
    onSuccess: () => done('Service marked complete at current hours.'),
    onError,
  });

  // DVIR
  const today = new Date().toISOString().slice(0, 10);
  const [dvirForm, setDvirForm] = useState<{ truckAssetId: string; tripType: string; inspectorName: string; results: Record<string, string> }>({
    truckAssetId: '',
    tripType: 'pre_trip',
    inspectorName: '',
    results: {},
  });
  const submitDvir = useMutation({
    mutationFn: () =>
      api.post(
        '/v1/telematics/dvir',
        {
          truckAssetId: dvirForm.truckAssetId,
          inspectedOn: today,
          tripType: dvirForm.tripType,
          inspectorName: dvirForm.inspectorName.trim() || null,
          items: DVIR_ITEMS.map((i) => ({ key: i.key, label: i.label, result: dvirForm.results[i.key] ?? 'ok' })),
        },
        { schema: Dvir },
      ),
    onSuccess: (r) => done(r.defectCount > 0 ? `DVIR saved with ${r.defectCount} defect(s) — truck is gated out of the scheduler until cleared.` : 'DVIR saved — no defects.'),
    onError,
  });
  const clearDvir = useMutation({
    mutationFn: (d: z.infer<typeof Dvir>) => api.post(`/v1/telematics/dvir/${d.id}/clear`, {}, { schema: Dvir }),
    onSuccess: () => done('DVIR defects cleared.'),
    onError,
  });

  const gpsTrucks = (latest.data?.items ?? []).filter((l) => l.telemetry && l.telemetry.latitude != null && l.telemetry.longitude != null);

  return (
    <div>
      <PageHeader title="Truck Telematics" description="Mixer-truck device connections, signals, zones and inspections. No device = no telemetry." />
      {error ? <ErrorNotice error={error} /> : null}
      {note ? <p role="status">{note}</p> : null}
      {shownKey ? (
        <div className="cc-panel" role="alert">
          <h3>Device key (shown once)</h3>
          <code>{shownKey}</code>
          <p className="web-small">Put this in the gateway config as the x-device-key header for POST /v1/telematics/ingest. It is stored hashed and cannot be shown again.</p>
          <button type="button" className="cc-btn cc-btn--sm" onClick={() => setShownKey('')}>I saved it — hide</button>
        </div>
      ) : null}

      <section className="cc-panel">
        <h3>Which connector does my truck have?</h3>
        <ul>
          <li><strong>Heavy mixer trucks (most):</strong> round 9-pin Deutsch under the dash. Black = J1939 250 kbit/s (older), green = 500 kbit/s (2016+). Use a J1939 gateway.</li>
          <li><strong>Older trucks:</strong> 6-pin Deutsch with J1708/J1587.</li>
          <li><strong>Newest trucks:</strong> 14-pin RP1226 plus the 9-pin.</li>
          <li><strong>Medium-duty (e.g. Ford F-650/F-750):</strong> 16-pin OBD-II.</li>
          <li><strong>Factory telematics:</strong> OEM API feed (ISO 15143-3 / AEMP 2.0 style) via webhook.</li>
          <li>Car OBD-II dongles (ELM327) do not read heavy trucks. Drum signals may need an auxiliary input or sensor if not on the bus.</li>
        </ul>
        <p className="web-small">Full install path: docs/mixer-telematics-obd.md in the repo. Manual entry on the Dispatch Pilot board works fully until hardware is installed.</p>
      </section>

      <section className="cc-panel">
        <h3>Latest signals per truck</h3>
        {gpsTrucks.length > 0 ? (
          <p>
            Live positions (real GPS reports only):{' '}
            {gpsTrucks.map((l) => `${l.truckName}: ${l.telemetry?.latitude}, ${l.telemetry?.longitude} (${l.ageSeconds ?? '?'}s ago)`).join(' · ')}
          </p>
        ) : (
          <p>No GPS reports yet — no map is shown. The board stays a list with entered status.</p>
        )}
        {(latest.data?.items ?? []).map((l) => (
          <div key={l.truckAssetId} className="cc-panel">
            <p>
              <strong>{l.truckName}</strong>{' '}
              {l.telemetry
                ? `· ${l.telemetry.adapterKind} report ${fmt(l.telemetry.reportedAt)} (${l.ageSeconds ?? '?'}s ago${l.stale ? ', STALE' : ''}) · speed ${
                    l.telemetry.speedKmh ?? '—'
                  } km/h · engine ${l.telemetry.engineRpm ?? '—'} rpm / ${l.telemetry.engineHours ?? '—'} h · fuel ${l.telemetry.fuelLevelPct ?? '—'}% · drum ${
                    l.telemetry.drumDirection
                  }${l.telemetry.drumRpm != null ? ` ${l.telemetry.drumRpm} rpm` : ''}${l.telemetry.drumRevolutions != null ? ` · ${l.telemetry.drumRevolutions} rev` : ''}${
                    l.telemetry.faultCodes.length
                      ? ` · faults: ${l.telemetry.faultCodes.map((f) => (f.spn != null ? `SPN ${f.spn}${f.fmi != null ? `/${f.fmi}` : ''}` : (f.dtc ?? 'fault'))).join(', ')}`
                      : ''
                  }`
                : '· not connected — no device has reported. Status comes from dispatcher entry.'}
            </p>
          </div>
        ))}
        {(latest.data?.items ?? []).length === 0 ? <p>No trucks yet.</p> : null}
      </section>

      <section className="cc-panel">
        <h3>Device registry</h3>
        {(devices.data?.items ?? []).map((d) => (
          <p key={d.id}>
            <strong>{d.truckName}</strong> · {d.adapterKind} · {prettyStatus(d.connectorType)} · serial {d.serial} · {prettyStatus(d.status)} · last seen{' '}
            {fmt(d.lastSeenAt)}
            {canWrite ? (
              <span>
                <button type="button" className="cc-btn cc-btn--sm" onClick={() => rotateKey.mutate(d)}>New key</button>
                {d.status !== 'disabled' ? (
                  <button type="button" className="cc-btn cc-btn--sm" onClick={() => setDeviceStatus.mutate({ device: d, status: 'disabled' })}>Disable</button>
                ) : (
                  <button type="button" className="cc-btn cc-btn--sm" onClick={() => setDeviceStatus.mutate({ device: d, status: 'registered' })}>Enable</button>
                )}
              </span>
            ) : null}
          </p>
        ))}
        {(devices.data?.items ?? []).length === 0 ? <p>No devices registered. Register the gateway when hardware is installed.</p> : null}
        {canWrite ? (
          <div className="cc-grid">
            <select aria-label="Truck" value={deviceForm.truckAssetId} onChange={(e) => setDeviceForm((p) => ({ ...p, truckAssetId: e.target.value }))}>
              <option value="">Select a truck…</option>
              {(trucks.data?.trucks ?? []).map((t) => <option key={t.truckAssetId} value={t.truckAssetId}>{t.truckName}</option>)}
            </select>
            <select aria-label="Adapter kind" value={deviceForm.adapterKind} onChange={(e) => setDeviceForm((p) => ({ ...p, adapterKind: e.target.value }))}>
              {ADAPTERS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
            </select>
            <select aria-label="Connector type" value={deviceForm.connectorType} onChange={(e) => setDeviceForm((p) => ({ ...p, connectorType: e.target.value }))}>
              {CONNECTORS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
            <input aria-label="Serial" placeholder="Device serial" value={deviceForm.serial} onChange={(e) => setDeviceForm((p) => ({ ...p, serial: e.target.value }))} />
            <input type="date" aria-label="Installed date" value={deviceForm.installedOn} onChange={(e) => setDeviceForm((p) => ({ ...p, installedOn: e.target.value }))} />
            <button type="button" className="cc-btn" disabled={!deviceForm.truckAssetId || !deviceForm.serial.trim()} onClick={() => createDevice.mutate()}>
              Register device + generate key
            </button>
          </div>
        ) : null}
      </section>

      <section className="cc-panel">
        <h3>Geofence zones</h3>
        {(zones.data?.items ?? []).map((zn) => (
          <p key={zn.id}>{zn.name} · {prettyStatus(zn.kind)} · {zn.centerLatitude}, {zn.centerLongitude} · radius {zn.radiusMeters} m</p>
        ))}
        {(zones.data?.items ?? []).length === 0 ? <p>No zones yet. Without GPS, stages are entered manually on the Dispatch Pilot board.</p> : null}
        {canWrite ? (
          <div className="cc-grid">
            <input aria-label="Zone name" placeholder="Zone name" value={zoneForm.name} onChange={(e) => setZoneForm((p) => ({ ...p, name: e.target.value }))} />
            <select aria-label="Zone kind" value={zoneForm.kind} onChange={(e) => setZoneForm((p) => ({ ...p, kind: e.target.value }))}>
              <option value="plant">Plant</option>
              <option value="jobsite">Jobsite</option>
              <option value="washout">Washout</option>
            </select>
            <input aria-label="Center latitude" placeholder="Latitude" inputMode="decimal" value={zoneForm.lat} onChange={(e) => setZoneForm((p) => ({ ...p, lat: e.target.value }))} />
            <input aria-label="Center longitude" placeholder="Longitude" inputMode="decimal" value={zoneForm.lng} onChange={(e) => setZoneForm((p) => ({ ...p, lng: e.target.value }))} />
            <input aria-label="Radius meters" placeholder="Radius m" inputMode="numeric" value={zoneForm.radius} onChange={(e) => setZoneForm((p) => ({ ...p, radius: e.target.value }))} />
            <button type="button" className="cc-btn cc-btn--sm" disabled={!zoneForm.name.trim() || !zoneForm.lat.trim() || !zoneForm.lng.trim()} onClick={() => createZone.mutate()}>Add zone</button>
          </div>
        ) : null}
      </section>

      <section className="cc-panel">
        <h3>Maintenance by hours</h3>
        {(service.data?.items ?? []).map((s) => (
          <p key={s.id}>
            <strong>{s.truckName}</strong> · {s.title} · {s.due ? 'DUE' : 'ok'} — {s.reason} (hours source: {s.hoursSource})
            {canWrite && s.due ? <button type="button" className="cc-btn cc-btn--sm" onClick={() => completeService.mutate(s)}>Mark serviced</button> : null}
          </p>
        ))}
        {(service.data?.items ?? []).length === 0 ? <p>No service items yet. Hours come from telemetry when a device reports, otherwise from entered hours on the pilot board.</p> : null}
        {canWrite ? (
          <div className="cc-grid">
            <select aria-label="Truck" value={serviceForm.truckAssetId} onChange={(e) => setServiceForm((p) => ({ ...p, truckAssetId: e.target.value }))}>
              <option value="">Select a truck…</option>
              {(trucks.data?.trucks ?? []).map((t) => <option key={t.truckAssetId} value={t.truckAssetId}>{t.truckName}</option>)}
            </select>
            <input aria-label="Service title" placeholder="e.g. Drum rollers grease" value={serviceForm.title} onChange={(e) => setServiceForm((p) => ({ ...p, title: e.target.value }))} />
            <input aria-label="Engine hour interval" placeholder="Engine-hour interval" inputMode="decimal" value={serviceForm.intervalHours} onChange={(e) => setServiceForm((p) => ({ ...p, intervalHours: e.target.value }))} />
            <input aria-label="Drum hour interval" placeholder="Drum-hour interval" inputMode="decimal" value={serviceForm.intervalDrumHours} onChange={(e) => setServiceForm((p) => ({ ...p, intervalDrumHours: e.target.value }))} />
            <input aria-label="Last service engine hours" placeholder="Hours at last service" inputMode="decimal" value={serviceForm.lastEngineHours} onChange={(e) => setServiceForm((p) => ({ ...p, lastEngineHours: e.target.value }))} />
            <button type="button" className="cc-btn cc-btn--sm" disabled={!serviceForm.truckAssetId || !serviceForm.title.trim()} onClick={() => createService.mutate()}>Add service item</button>
          </div>
        ) : null}
      </section>

      <section className="cc-panel">
        <h3>Mixer DVIR checklist</h3>
        {(dvir.data?.items ?? []).map((d) => (
          <p key={d.id}>
            <strong>{d.truckName}</strong> · {d.inspectedOn} · {prettyStatus(d.tripType)} · {d.defectCount} defect(s)
            {d.clearedAt ? ' · cleared' : d.defectCount > 0 ? ' · OPEN — truck gated out of scheduler' : ''}
            {canWrite && d.defectCount > 0 && !d.clearedAt ? (
              <button type="button" className="cc-btn cc-btn--sm" onClick={() => clearDvir.mutate(d)}>Clear defects</button>
            ) : null}
          </p>
        ))}
        {(dvir.data?.items ?? []).length === 0 ? <p>No inspections recorded yet.</p> : null}
        {canWrite ? (
          <div>
            <div className="cc-grid">
              <select aria-label="DVIR truck" value={dvirForm.truckAssetId} onChange={(e) => setDvirForm((p) => ({ ...p, truckAssetId: e.target.value }))}>
                <option value="">Select a truck…</option>
                {(trucks.data?.trucks ?? []).map((t) => <option key={t.truckAssetId} value={t.truckAssetId}>{t.truckName}</option>)}
              </select>
              <select aria-label="Trip type" value={dvirForm.tripType} onChange={(e) => setDvirForm((p) => ({ ...p, tripType: e.target.value }))}>
                <option value="pre_trip">Pre-trip</option>
                <option value="post_trip">Post-trip</option>
              </select>
              <input aria-label="Inspector" placeholder="Inspector name" value={dvirForm.inspectorName} onChange={(e) => setDvirForm((p) => ({ ...p, inspectorName: e.target.value }))} />
            </div>
            {DVIR_ITEMS.map((item) => (
              <div key={item.key} className="cc-grid">
                <span>{item.label}</span>
                <select aria-label={item.label} value={dvirForm.results[item.key] ?? 'ok'} onChange={(e) => setDvirForm((p) => ({ ...p, results: { ...p.results, [item.key]: e.target.value } }))}>
                  <option value="ok">OK</option>
                  <option value="defect">Defect</option>
                  <option value="na">N/A</option>
                </select>
              </div>
            ))}
            <button type="button" className="cc-btn" disabled={!dvirForm.truckAssetId} onClick={() => submitDvir.mutate()}>Save DVIR</button>
          </div>
        ) : null}
      </section>

      <section className="cc-panel">
        <h3>Driver events (device-reported only)</h3>
        {(events.data?.items ?? []).map((e) => (
          <p key={e.id}>{e.truckName} · {prettyStatus(e.kind)} · {fmt(e.occurredAt)}{e.speedKmh != null ? ` · ${e.speedKmh} km/h` : ''}{e.detail ? ` · ${e.detail}` : ''}</p>
        ))}
        {(events.data?.items ?? []).length === 0 ? <p>No device-reported events. Events are never simulated.</p> : null}
      </section>
    </div>
  );
}
