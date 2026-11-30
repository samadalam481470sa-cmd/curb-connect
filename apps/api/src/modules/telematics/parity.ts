// Dispatch parity logic (0123): geofence stage derivation, batch clock,
// wait/cycle math, drum state, maintenance due, DVIR gating. Pure functions
// over real reported/entered data only — nothing here simulates GPS,
// movement, or scores.

export interface Zone {
  id: string;
  kind: 'plant' | 'jobsite' | 'washout';
  centerLatitude: number;
  centerLongitude: number;
  radiusMeters: number;
}

export interface GpsPoint {
  latitude: number;
  longitude: number;
  at: Date;
}

const EARTH_R = 6_371_000;
export function haversineMeters(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.sqrt(h));
}

export function zoneAt(point: GpsPoint, zones: readonly Zone[]): Zone | null {
  let best: Zone | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const z of zones) {
    const d = haversineMeters(point.latitude, point.longitude, z.centerLatitude, z.centerLongitude);
    if (d <= z.radiusMeters && d < bestDist) {
      best = z;
      bestDist = d;
    }
  }
  return best;
}

export type LoadStage = 'loading' | 'travel' | 'arrival' | 'wait' | 'pour' | 'washout' | 'departure';

export interface DerivedStageEvent {
  stage: LoadStage;
  occurredAt: Date;
  zoneId: string | null;
  latitude: number;
  longitude: number;
}

/**
 * Derive load stage transitions from a sequence of real GPS points:
 * enter plant = loading, exit plant = travel, enter jobsite = arrival,
 * exit jobsite = departure, enter washout = washout. Points outside every
 * zone produce no stage (honest: unknown stays unknown).
 */
export function deriveStageEvents(points: readonly GpsPoint[], zones: readonly Zone[]): DerivedStageEvent[] {
  const events: DerivedStageEvent[] = [];
  let currentId: string | null = null;
  let currentKind: Zone['kind'] | null = null;
  for (const p of points) {
    const zone = zoneAt(p, zones);
    if ((zone?.id ?? null) === currentId) continue;
    if (currentId !== null && currentKind !== null && !zone) {
      const stage: LoadStage = currentKind === 'plant' ? 'travel' : 'departure';
      events.push({ stage, occurredAt: p.at, zoneId: currentId, latitude: p.latitude, longitude: p.longitude });
    }
    if (zone) {
      const stage: LoadStage = zone.kind === 'plant' ? 'loading' : zone.kind === 'jobsite' ? 'arrival' : 'washout';
      events.push({ stage, occurredAt: p.at, zoneId: zone.id, latitude: p.latitude, longitude: p.longitude });
    }
    currentId = zone?.id ?? null;
    currentKind = zone?.kind ?? null;
  }
  return events;
}

export interface BatchClock {
  elapsedMinutes: number;
  remainingMinutes: number;
  state: 'ok' | 'near_limit' | 'past_limit';
}

/**
 * Time-since-batch vs the org-entered discharge limit (ASTM C94 reference
 * is 90 minutes; the limit here is always the entered setting, never a
 * hard-coded claim). Near = within 15 minutes of the limit.
 */
export function batchClock(batchTime: Date, limitMinutes: number, now: Date): BatchClock {
  const elapsed = Math.max(0, Math.floor((now.getTime() - batchTime.getTime()) / 60_000));
  const remaining = limitMinutes - elapsed;
  return {
    elapsedMinutes: elapsed,
    remainingMinutes: remaining,
    state: remaining < 0 ? 'past_limit' : remaining <= 15 ? 'near_limit' : 'ok',
  };
}

export interface StageTimes {
  loading?: Date;
  travel?: Date;
  arrival?: Date;
  wait?: Date;
  pour?: Date;
  washout?: Date;
  departure?: Date;
}

export function stageTimesFromEvents(events: readonly { stage: LoadStage; occurredAt: Date }[]): StageTimes {
  const out: StageTimes = {};
  for (const e of [...events].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())) {
    if (!out[e.stage]) out[e.stage] = e.occurredAt;
  }
  return out;
}

/** Wait = arrival -> pour start (or departure when pour was never recorded). */
export function waitMinutes(t: StageTimes): number | null {
  if (!t.arrival) return null;
  const end = t.pour ?? t.departure;
  if (!end) return null;
  return Math.max(0, Math.round((end.getTime() - t.arrival.getTime()) / 60_000));
}

/** Cycle = loading (batch) -> departure. Null when either end is unknown. */
export function cycleMinutes(t: StageTimes): number | null {
  if (!t.loading || !t.departure) return null;
  return Math.max(0, Math.round((t.departure.getTime() - t.loading.getTime()) / 60_000));
}

/** Wait charge from the contractor-entered rate only; null when no rate. */
export function waitChargeMinor(waitMins: number | null, rateMinorPerHour: number | null): number | null {
  if (waitMins === null || rateMinorPerHour === null) return null;
  return Math.round((waitMins / 60) * rateMinorPerHour);
}

/** Drum state from reported direction + rpm. Unknown stays unknown. */
export function drumState(direction: string | null, rpm: number | null): 'mixing' | 'discharging' | 'stopped' | 'unknown' {
  if (direction === 'mixing' || direction === 'discharging' || direction === 'stopped') return direction;
  if (rpm !== null && rpm === 0) return 'stopped';
  return 'unknown';
}

/**
 * A discharging drum may SUGGEST a load status change; it never saves one.
 * Dispatcher approval is still required (same rule as assignments).
 */
export function suggestedLoadStatus(state: ReturnType<typeof drumState>, currentStatus: string): string | null {
  if (state === 'discharging' && (currentStatus === 'on_site' || currentStatus === 'en_route')) return 'pouring';
  return null;
}

export interface ServiceDue {
  due: boolean;
  hoursRemaining: number | null;
}

export function serviceDue(
  intervalHours: number,
  lastDoneHours: number | null,
  currentHours: number | null,
): ServiceDue {
  if (currentHours === null) return { due: false, hoursRemaining: null };
  const base = lastDoneHours ?? 0;
  const remaining = base + intervalHours - currentHours;
  return { due: remaining <= 0, hoursRemaining: Math.round(remaining * 10) / 10 };
}

/** Telemetry is fresh only when a device reported recently; stale/missing = insufficient data. */
export function telemetryFreshness(
  lastSeenAt: Date | null,
  now: Date,
  staleAfterMinutes = 30,
): { connected: boolean; ageSeconds: number | null; stale: boolean } {
  if (!lastSeenAt) return { connected: false, ageSeconds: null, stale: true };
  const ageSeconds = Math.max(0, Math.floor((now.getTime() - lastSeenAt.getTime()) / 1000));
  return { connected: true, ageSeconds, stale: ageSeconds > staleAfterMinutes * 60 };
}
