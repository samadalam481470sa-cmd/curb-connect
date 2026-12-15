// Pure computations for concrete live operations (0140). Everything here
// works from stored records only: no position, ETA, wait, or reading is
// produced unless the stored inputs exist, and every computed value names
// its basis so the UI can label it.

export type EtaBasis = 'entered' | 'requested_arrival' | 'batch_plus_travel' | 'none';

export interface EtaInputs {
  enteredEta: string | null;
  requestedArrivalAt: Date | null;
  batchTime: Date | null;
  travelMinutes: number | null;
}

/**
 * ETA from stored data, in trust order: a dispatcher-entered ETA text is
 * shown as entered (never parsed into a fake timestamp); otherwise the
 * load's requested arrival; otherwise batch time + dispatcher-entered
 * travel minutes. Returns null timestamp when nothing supports one.
 */
export function computeEta(inputs: EtaInputs): { etaAt: Date | null; basis: EtaBasis } {
  if (inputs.enteredEta && inputs.enteredEta.trim().length > 0) {
    return { etaAt: null, basis: 'entered' };
  }
  if (inputs.requestedArrivalAt) return { etaAt: inputs.requestedArrivalAt, basis: 'requested_arrival' };
  if (inputs.batchTime && inputs.travelMinutes != null && inputs.travelMinutes > 0) {
    return {
      etaAt: new Date(inputs.batchTime.getTime() + inputs.travelMinutes * 60_000),
      basis: 'batch_plus_travel',
    };
  }
  return { etaAt: null, basis: 'none' };
}

export interface StagePoint {
  stage: string;
  occurredAt: Date;
}

/** Wait minutes = arrival/wait stage to pour stage, from stored stage events. */
export function waitMinutesFromStages(stages: StagePoint[]): number | null {
  const sorted = [...stages].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const start = sorted.find((s) => s.stage === 'wait' || s.stage === 'arrival');
  if (!start) return null;
  const pour = sorted.find(
    (s) => s.stage === 'pour' && s.occurredAt > start.occurredAt,
  );
  if (!pour) return null;
  return Math.round((pour.occurredAt.getTime() - start.occurredAt.getTime()) / 60_000);
}

/** Cycle minutes = first stage event to departure (or last event), when both exist. */
export function cycleMinutesFromStages(stages: StagePoint[]): number | null {
  if (stages.length < 2) return null;
  const sorted = [...stages].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  if (last.occurredAt <= first.occurredAt) return null;
  return Math.round((last.occurredAt.getTime() - first.occurredAt.getTime()) / 60_000);
}

export interface WaterEventLike {
  at: string;
  liters: number;
  source: string;
}

export function totalWaterLiters(events: WaterEventLike[]): number | null {
  if (events.length === 0) return null;
  return events.reduce((sum, e) => sum + (Number.isFinite(e.liters) ? e.liters : 0), 0);
}

export const LITERS_PER_GALLON = 3.785411784;

export function litersToGallons(liters: number): number {
  return Math.round((liters / LITERS_PER_GALLON) * 100) / 100;
}

export interface BackAtPlantInputs {
  loadStatus: string;
  batchTime: Date | null;
  travelMinutes: number | null;
  emptyTravelMinutes: number | null;
  /** Latest stage event time for the load, when recorded. */
  lastStageAt: Date | null;
  lastStage: string | null;
  now: Date;
}

/**
 * Estimated plant return for a truck on an active load. Only estimated when
 * the truck has left the plant (en_route/on_site/pouring) AND an entered
 * empty-travel estimate exists. Basis is always named; otherwise the caller
 * reports the missing input instead of a number.
 */
export function estimateReturn(inputs: BackAtPlantInputs): {
  estimatedReturnAt: Date | null;
  basis: string | null;
  missingReason: string | null;
} {
  if (!['en_route', 'on_site', 'pouring'].includes(inputs.loadStatus)) {
    return {
      estimatedReturnAt: null,
      basis: null,
      missingReason: `Load status is '${inputs.loadStatus}' — the truck has not left the plant yet.`,
    };
  }
  if (inputs.emptyTravelMinutes == null) {
    return {
      estimatedReturnAt: null,
      basis: null,
      missingReason: 'No entered empty-travel minutes for this truck — add them on the truck profile to estimate returns.',
    };
  }
  const anchor = inputs.lastStageAt ?? inputs.batchTime;
  if (!anchor) {
    return {
      estimatedReturnAt: null,
      basis: null,
      missingReason: 'No batch time or stage event recorded for this load yet.',
    };
  }
  const anchorLabel = inputs.lastStageAt
    ? `last stage event (${inputs.lastStage ?? 'recorded'})`
    : 'batch time';
  return {
    estimatedReturnAt: new Date(anchor.getTime() + inputs.emptyTravelMinutes * 60_000),
    basis: `${anchorLabel} + ${inputs.emptyTravelMinutes} min entered empty travel`,
    missingReason: null,
  };
}

export function isWithinNextMinutes(at: Date | null, now: Date, minutes: number): boolean {
  if (!at) return false;
  const diff = at.getTime() - now.getTime();
  return diff >= -5 * 60_000 && diff <= minutes * 60_000;
}

export function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10;
}
