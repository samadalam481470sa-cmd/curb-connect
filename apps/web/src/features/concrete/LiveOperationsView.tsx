'use client';

// Concrete live operations (0140): one board over stored dispatch,
// telematics, and quality records. Positions appear only when a truck
// device reported them; ETAs name their basis; slump/water values carry
// their source (entered test vs sensor). Missing data is labeled missing —
// nothing on this screen is simulated.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { ErrorNotice, PageHeader } from '../../components/common';
import { RouteGate } from '../../components/RouteGate';
import { orgKey, useApi, useSession } from '../../lib/session';
import { prettyStatus } from '../builderOps/shared';

const Truck = z.object({
  truckAssetId: z.string(),
  truckName: z.string(),
  driverName: z.string().nullable(),
  dispatchStatus: z.string(),
  deviceConnected: z.boolean(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  speedKmh: z.number().nullable(),
  drumDirection: z.string().nullable(),
  lastSeenAt: z.string().nullable(),
  locationLabel: z.string().nullable(),
  activeLoadId: z.string().nullable(),
  activeLoadStatus: z.string().nullable(),
});
const Site = z.object({
  orderId: z.string(),
  jobId: z.string(),
  jobNumber: z.string(),
  jobTitle: z.string(),
  pourLocation: z.string(),
  plantId: z.string().nullable(),
  plantName: z.string().nullable(),
  status: z.string(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  zoneName: z.string().nullable(),
});
const Load = z.object({
  loadId: z.string(),
  orderId: z.string(),
  jobNumber: z.string(),
  pourLocation: z.string(),
  truckAssetId: z.string().nullable(),
  truckName: z.string().nullable(),
  driverName: z.string().nullable(),
  status: z.string(),
  ticketNumber: z.string().nullable(),
  batchTime: z.string().nullable(),
  yardsLoaded: z.number().nullable(),
  yardsDelivered: z.number().nullable(),
  yardsReturned: z.number().nullable(),
  etaAt: z.string().nullable(),
  etaBasis: z.enum(['entered', 'requested_arrival', 'batch_plus_travel', 'none']),
  enteredEta: z.string().nullable(),
  latestSlumpIn: z.number().nullable(),
  latestSlumpSource: z.enum(['entered_test', 'sensor', 'estimate']).nullable(),
  latestWaterAddedGal: z.number().nullable(),
  latestWaterSource: z.enum(['entered_test', 'sensor', 'estimate']).nullable(),
});
const Board = z.object({
  date: z.string(),
  generatedAt: z.string(),
  trucks: z.array(Truck),
  sites: z.array(Site),
  loads: z.array(Load),
  plants: z.array(z.object({ id: z.string(), name: z.string(), active: z.boolean() })),
  notes: z.array(z.string()),
});
const Flag = z.object({
  flagKey: z.string(),
  kind: z.enum(['water_added', 'returned_concrete', 'long_wait', 'out_of_tolerance', 'past_discharge_limit']),
  loadId: z.string(),
  orderId: z.string(),
  jobNumber: z.string(),
  pourLocation: z.string(),
  truckName: z.string().nullable(),
  detail: z.string(),
  source: z.string(),
  occurredAt: z.string().nullable(),
  read: z.boolean(),
  readAt: z.string().nullable(),
});
const Attention = z.object({
  items: z.array(Flag),
  unreadCount: z.number(),
  longWaitThresholdMinutes: z.number(),
});
const BackAtPlant = z.object({
  generatedAt: z.string(),
  items: z.array(
    z.object({
      truckAssetId: z.string(),
      truckName: z.string(),
      loadId: z.string(),
      jobNumber: z.string(),
      loadStatus: z.string(),
      estimatedReturnAt: z.string().nullable(),
      estimateBasis: z.string().nullable(),
      missingReason: z.string().nullable(),
      within60Minutes: z.boolean(),
    }),
  ),
  notes: z.array(z.string()),
});
const Panels = z.object({
  date: z.string(),
  plantCount: z.number(),
  singlePlant: z.boolean(),
  sites: z.array(
    z.object({
      orderId: z.string(),
      jobId: z.string(),
      jobNumber: z.string(),
      jobTitle: z.string(),
      pourLocation: z.string(),
      plantName: z.string().nullable(),
      status: z.string(),
      volumeYardsOrdered: z.number(),
      yardsBatched: z.number(),
      yardsDelivered: z.number(),
      yardsReturned: z.number(),
      loadCount: z.number(),
      completedLoadCount: z.number(),
      trucksOnSite: z.array(z.object({ truckAssetId: z.string(), truckName: z.string(), loadStatus: z.string() })),
      nextArrivalAt: z.string().nullable(),
      nextArrivalBasis: z.enum(['entered', 'requested_arrival', 'batch_plus_travel', 'none']),
      averageCycleMinutes: z.number().nullable(),
    }),
  ),
  plants: z.array(
    z.object({
      plantId: z.string().nullable(),
      plantName: z.string(),
      orderCount: z.number(),
      loadCount: z.number(),
      yardsBatched: z.number(),
      yardsDelivered: z.number(),
      yardsReturned: z.number(),
      trucksOnSiteCount: z.number(),
      nextArrivalAt: z.string().nullable(),
      averageCycleMinutes: z.number().nullable(),
    }),
  ),
  notes: z.array(z.string()),
});
const Peaks = z.object({
  from: z.string(),
  to: z.string(),
  rows: z.array(
    z.object({
      place: z.string(),
      placeKind: z.enum(['plant', 'site']),
      loadCount: z.number(),
      totalWaitMinutes: z.number().nullable(),
      loadsWithWaitData: z.number(),
      totalWaterAddedGal: z.number().nullable(),
      loadsWithWaterData: z.number(),
      totalReturnedYards: z.number().nullable(),
      incidentCount: z.number(),
    }),
  ),
  notes: z.array(z.string()),
});
const Replay = z.object({
  date: z.string(),
  events: z.array(
    z.object({
      at: z.string(),
      kind: z.enum(['stage', 'telemetry', 'quality', 'load_status']),
      loadId: z.string().nullable(),
      truckAssetId: z.string().nullable(),
      truckName: z.string().nullable(),
      jobNumber: z.string().nullable(),
      label: z.string(),
      source: z.string(),
      latitude: z.number().nullable(),
      longitude: z.number().nullable(),
    }),
  ),
  notes: z.array(z.string()),
});

const fmtTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
const fmtNum = (v: number | null, suffix = '') => (v == null ? 'Not recorded' : `${v}${suffix}`);
const basisLabel: Record<string, string> = {
  entered: 'dispatcher-entered ETA',
  requested_arrival: 'requested arrival time',
  batch_plus_travel: 'batch time + entered travel minutes',
  none: 'no stored basis',
};
const flagLabel: Record<string, string> = {
  water_added: 'Water added',
  returned_concrete: 'Returned concrete',
  long_wait: 'Long wait',
  out_of_tolerance: 'Out of tolerance',
  past_discharge_limit: 'Past discharge limit',
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} style={{ marginTop: 24 }}>
      <h2 style={{ fontSize: 16, marginBottom: 8 }}>{title}</h2>
      {children}
    </section>
  );
}

export function LiveOperationsView() {
  const { api } = useApi();
  const session = useSession();
  const queryClient = useQueryClient();
  const today = new Date().toISOString().slice(0, 10);
  const [date, setDate] = useState(today);
  const [peaksFrom, setPeaksFrom] = useState(today);
  const [peaksTo, setPeaksTo] = useState(today);
  const key = orgKey(session.orgId);

  const board = useQuery({
    queryKey: [...key, 'live-ops-board', date],
    queryFn: () => api.get(`/v1/concrete/live-ops/board?date=${date}`, { schema: Board }),
  });
  const attention = useQuery({
    queryKey: [...key, 'live-ops-attention', date],
    queryFn: () => api.get(`/v1/concrete/live-ops/attention?from=${date}&to=${date}`, { schema: Attention }),
  });
  const backAtPlant = useQuery({
    queryKey: [...key, 'live-ops-back-at-plant'],
    queryFn: () => api.get('/v1/concrete/live-ops/back-at-plant', { schema: BackAtPlant }),
  });
  const panels = useQuery({
    queryKey: [...key, 'live-ops-panels', date],
    queryFn: () => api.get(`/v1/concrete/live-ops/panels?date=${date}`, { schema: Panels }),
  });
  const peaks = useQuery({
    queryKey: [...key, 'live-ops-peaks', peaksFrom, peaksTo],
    queryFn: () => api.get(`/v1/concrete/live-ops/peaks?from=${peaksFrom}&to=${peaksTo}`, { schema: Peaks }),
  });
  const replay = useQuery({
    queryKey: [...key, 'live-ops-replay', date],
    queryFn: () => api.get(`/v1/concrete/live-ops/replay?date=${date}`, { schema: Replay }),
  });

  const markRead = useMutation({
    mutationFn: (flagKey: string) =>
      api.post('/v1/concrete/live-ops/attention/read', { flagKey }, { schema: z.object({ flagKey: z.string(), readAt: z.string() }) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...key, 'live-ops-attention'] });
    },
  });

  const loading = board.isLoading || attention.isLoading || panels.isLoading;
  const error = board.error ?? attention.error ?? panels.error;

  return (
    <RouteGate routeId="liveOperations">
      <PageHeader
        title="Live Operations"
        description="Trucks, sites, and loads from stored dispatch and device records. Positions and readings appear only when a device or an entered test recorded them."
      />
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
        <label>
          Day
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} style={{ display: 'block', marginTop: 4 }} />
        </label>
        <label>
          Peaks from
          <input type="date" value={peaksFrom} onChange={(e) => setPeaksFrom(e.target.value)} style={{ display: 'block', marginTop: 4 }} />
        </label>
        <label>
          Peaks to
          <input type="date" value={peaksTo} onChange={(e) => setPeaksTo(e.target.value)} style={{ display: 'block', marginTop: 4 }} />
        </label>
      </div>

      {loading ? <p role="status">Loading live operations…</p> : null}
      {error ? <ErrorNotice error={error} /> : null}

      {board.data ? (
        <Section title="Operations board">
          {board.data.notes.map((n) => (
            <p key={n} role="note">{n}</p>
          ))}
          <h3>Trucks</h3>
          {board.data.trucks.length === 0 ? (
            <p>No trucks in the fleet registry yet.</p>
          ) : (
            <ul>
              {board.data.trucks.map((t) => (
                <li key={t.truckAssetId}>
                  <strong>{t.truckName}</strong>
                  {t.driverName ? ` — ${t.driverName}` : ''} · {prettyStatus(t.dispatchStatus)}
                  {t.activeLoadStatus ? ` · load ${prettyStatus(t.activeLoadStatus)}` : ''}
                  {t.latitude != null && t.longitude != null
                    ? ` · ${t.latitude.toFixed(5)}, ${t.longitude.toFixed(5)}${t.speedKmh != null ? ` at ${t.speedKmh} km/h` : ''} (device, last seen ${fmtTime(t.lastSeenAt)})`
                    : t.deviceConnected
                      ? ' · device connected, no position reported yet'
                      : ` · no device position${t.locationLabel ? ` — entered location: ${t.locationLabel}` : ''}`}
                  {t.drumDirection ? ` · drum ${t.drumDirection}` : ''}
                </li>
              ))}
            </ul>
          )}
          <h3>Sites</h3>
          {board.data.sites.length === 0 ? (
            <p>No concrete orders requested on {date}.</p>
          ) : (
            <ul>
              {board.data.sites.map((s) => (
                <li key={s.orderId}>
                  <strong>{s.jobNumber}</strong> {s.jobTitle} — {s.pourLocation} · {prettyStatus(s.status)}
                  {s.plantName ? ` · plant ${s.plantName}` : ''}
                  {s.latitude != null ? ` · pin ${s.latitude.toFixed(5)}, ${s.longitude?.toFixed(5)} (${s.zoneName ?? 'geofence'})` : ' · no geofence pin'}
                </li>
              ))}
            </ul>
          )}
          <h3>Loads</h3>
          {board.data.loads.length === 0 ? (
            <p>No loads on orders for {date}.</p>
          ) : (
            <ul>
              {board.data.loads.map((l) => (
                <li key={l.loadId}>
                  <strong>{l.jobNumber}</strong> — {l.pourLocation}
                  {l.truckName ? ` · ${l.truckName}` : ' · no truck assigned'} · {prettyStatus(l.status)}
                  {l.ticketNumber ? ` · ticket ${l.ticketNumber}` : ''}
                  {l.etaBasis === 'entered'
                    ? ` · ETA (entered): ${l.enteredEta ?? '—'}`
                    : l.etaAt
                      ? ` · ETA ${fmtTime(l.etaAt)} (${basisLabel[l.etaBasis]})`
                      : ' · ETA not recorded'}
                  {` · slump ${fmtNum(l.latestSlumpIn, ' in')}${l.latestSlumpSource ? ` (${l.latestSlumpSource.replace(/_/g, ' ')})` : ''}`}
                  {` · water ${fmtNum(l.latestWaterAddedGal, ' gal')}${l.latestWaterSource ? ` (${l.latestWaterSource.replace(/_/g, ' ')})` : ''}`}
                </li>
              ))}
            </ul>
          )}
        </Section>
      ) : null}

      {attention.data ? (
        <Section title={`Attention${attention.data.unreadCount > 0 ? ` (${attention.data.unreadCount} unread)` : ''}`}>
          {attention.data.items.length === 0 ? (
            <p>No attention flags from stored records for {date}.</p>
          ) : (
            <ul>
              {attention.data.items.map((f) => (
                <li key={f.flagKey} style={{ opacity: f.read ? 0.65 : 1 }}>
                  <strong>{flagLabel[f.kind] ?? f.kind}</strong> — {f.jobNumber} · {f.pourLocation}
                  {f.truckName ? ` · ${f.truckName}` : ''}. {f.detail} Source: {f.source}.
                  {f.read ? ` Read ${fmtTime(f.readAt)}.` : (
                    <button type="button" onClick={() => markRead.mutate(f.flagKey)} disabled={markRead.isPending} style={{ marginLeft: 8 }}>
                      Mark read
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {markRead.error ? <ErrorNotice error={markRead.error} /> : null}
        </Section>
      ) : null}

      {backAtPlant.data ? (
        <Section title="Back at plant (next 60 minutes)">
          {backAtPlant.data.notes.map((n) => (
            <p key={n} role="note">{n}</p>
          ))}
          {backAtPlant.data.items.length === 0 ? (
            <p>No trucks on active loads right now.</p>
          ) : (
            <ul>
              {backAtPlant.data.items.map((r) => (
                <li key={r.loadId}>
                  <strong>{r.truckName}</strong> — {r.jobNumber} · {prettyStatus(r.loadStatus)}
                  {r.estimatedReturnAt
                    ? ` · returns about ${fmtTime(r.estimatedReturnAt)} (${r.estimateBasis})${r.within60Minutes ? ' — within 60 minutes' : ''}`
                    : ` · no estimate: ${r.missingReason ?? 'insufficient stored data'}`}
                </li>
              ))}
            </ul>
          )}
        </Section>
      ) : null}

      {panels.data ? (
        <Section title="Site and plant panels">
          {panels.data.notes.map((n) => (
            <p key={n} role="note">{n}</p>
          ))}
          <h3>Per site</h3>
          {panels.data.sites.length === 0 ? (
            <p>No sites for {date}.</p>
          ) : (
            <ul>
              {panels.data.sites.map((s) => (
                <li key={s.orderId}>
                  <strong>{s.jobNumber}</strong> — {s.pourLocation} · ordered {s.volumeYardsOrdered} yd · batched {s.yardsBatched} yd · delivered{' '}
                  {s.yardsDelivered} yd · returned {s.yardsReturned} yd · loads {s.completedLoadCount}/{s.loadCount} complete
                  {s.trucksOnSite.length > 0 ? ` · on site: ${s.trucksOnSite.map((t) => t.truckName).join(', ')}` : ''}
                  {s.nextArrivalAt ? ` · next arrival ${fmtTime(s.nextArrivalAt)} (${basisLabel[s.nextArrivalBasis]})` : ''}
                  {s.averageCycleMinutes != null ? ` · avg cycle ${s.averageCycleMinutes} min` : ' · cycle time not recorded'}
                </li>
              ))}
            </ul>
          )}
          <h3>{panels.data.singlePlant ? 'Plant' : 'Per plant'}</h3>
          {panels.data.plants.length === 0 ? (
            <p>No plant activity for {date}.</p>
          ) : (
            <ul>
              {panels.data.plants.map((p) => (
                <li key={`${p.plantId ?? p.plantName}`}>
                  <strong>{p.plantName}</strong> · orders {p.orderCount} · loads {p.loadCount} · batched {p.yardsBatched} yd · delivered{' '}
                  {p.yardsDelivered} yd · returned {p.yardsReturned} yd · trucks on site {p.trucksOnSiteCount}
                  {p.nextArrivalAt ? ` · next arrival ${fmtTime(p.nextArrivalAt)}` : ''}
                  {p.averageCycleMinutes != null ? ` · avg cycle ${p.averageCycleMinutes} min` : ''}
                </li>
              ))}
            </ul>
          )}
        </Section>
      ) : null}

      {peaks.data ? (
        <Section title={`Peaks (${peaks.data.from} to ${peaks.data.to})`}>
          {peaks.data.notes.map((n) => (
            <p key={n} role="note">{n}</p>
          ))}
          {peaks.data.rows.length === 0 ? (
            <p>No peak data in this range.</p>
          ) : (
            <ul>
              {peaks.data.rows.map((r) => (
                <li key={`${r.placeKind}:${r.place}`}>
                  <strong>{r.place}</strong> ({r.placeKind}) · loads {r.loadCount} · wait{' '}
                  {r.totalWaitMinutes != null ? `${r.totalWaitMinutes} min across ${r.loadsWithWaitData} load(s)` : 'not recorded'} · water{' '}
                  {r.totalWaterAddedGal != null ? `${r.totalWaterAddedGal} gal across ${r.loadsWithWaterData} load(s)` : 'not recorded'} · returned{' '}
                  {r.totalReturnedYards != null ? `${r.totalReturnedYards} yd` : 'not recorded'} · incidents {r.incidentCount}
                </li>
              ))}
            </ul>
          )}
        </Section>
      ) : null}

      {replay.data ? (
        <Section title={`Day replay — ${replay.data.date}`}>
          {replay.data.notes.map((n) => (
            <p key={n} role="note">{n}</p>
          ))}
          {replay.data.events.length === 0 ? (
            <p>Nothing recorded to replay for this day.</p>
          ) : (
            <ol>
              {replay.data.events.map((e, i) => (
                <li key={`${e.at}-${i}`}>
                  {fmtTime(e.at)} — {e.label}
                  {e.truckName ? ` · ${e.truckName}` : ''}
                  {e.jobNumber ? ` · ${e.jobNumber}` : ''} · source {e.source}
                  {e.latitude != null ? ` · ${e.latitude.toFixed(5)}, ${e.longitude?.toFixed(5)}` : ''}
                </li>
              ))}
            </ol>
          )}
        </Section>
      ) : null}
    </RouteGate>
  );
}
