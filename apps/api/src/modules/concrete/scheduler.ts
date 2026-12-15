// Dispatch Pilot scheduler (0122). Pure logic, no I/O: given one load, the
// pilot plant's entered settings, and the truck fleet with their existing
// assignments, decide which trucks can take the load and rank them.
//
// Every time input (loading, travel, empty travel, delays) is a
// dispatcher-entered estimate. There is no GPS/telematics feed, so nothing
// here is live tracking and missing inputs are reported as insufficient
// data — never silently replaced with invented defaults.

export type TruckDispatchStatus = 'available' | 'unavailable' | 'out_of_service';

export interface BusyLoad {
  loadId: string;
  /** When loading starts (batch time) when known. */
  batchStartAt: Date | null;
  /** Requested/projected arrival at site when known. */
  arrivalAt: Date | null;
  /** Pour spacing buffer after arrival, minutes, when entered. */
  spacingMinutes: number | null;
}

export interface SchedulerTruck {
  assetId: string;
  name: string;
  capacityYards: number | null;
  status: TruckDispatchStatus;
  availableFrom: Date | null;
  emptyTravelMinutes: number | null;
  busyLoads: BusyLoad[];
}

export interface SchedulerLoad {
  loadId: string;
  orderId: string;
  yards: number | null;
  requestedArrivalAt: Date | null;
  windowStartAt: Date | null;
  windowEndAt: Date | null;
  travelMinutes: number | null;
  spacingMinutes: number | null;
  delayMinutes: number;
  /** Known arrival times of OTHER loads on the same pour/order. */
  siblingArrivals: Date[];
}

export interface SchedulerPlant {
  loadingMinutesPerLoad: number | null;
  plantDelayMinutes: number;
  /** null = availability not set for this mix at this plant. */
  mixAvailable: boolean | null;
}

export interface SchedulerInput {
  now: Date;
  load: SchedulerLoad;
  plant: SchedulerPlant;
  trucks: SchedulerTruck[];
}

export interface RankedTruck {
  assetId: string;
  name: string;
  projectedBatchStartAt: Date;
  projectedArrivalAt: Date;
  projectedLatenessMinutes: number;
  emptyTravelMinutes: number | null;
  notes: string[];
}

export interface IneligibleTruck {
  assetId: string;
  name: string;
  reasons: string[];
}

export interface SchedulerResult {
  eligible: RankedTruck[];
  ineligible: IneligibleTruck[];
  plantReasons: string[];
  insufficientData: string[];
}

const MIN = 60_000;
const addMin = (d: Date, minutes: number) => new Date(d.getTime() + minutes * MIN);
const diffMin = (a: Date, b: Date) => Math.round((a.getTime() - b.getTime()) / MIN);

interface Interval {
  start: Date;
  end: Date;
  loadId: string;
}

function busyIntervals(truck: SchedulerTruck, loading: number, travel: number): Interval[] {
  const out: Interval[] = [];
  for (const b of truck.busyLoads) {
    if (!b.arrivalAt) continue; // unknown timing cannot block; flagged by caller as uncertain
    const end = addMin(b.arrivalAt, b.spacingMinutes ?? 0);
    const start = b.batchStartAt ?? addMin(b.arrivalAt, -(loading + travel));
    out.push({ start, end, loadId: b.loadId });
  }
  return out.sort((x, y) => x.start.getTime() - y.start.getTime());
}

function overlaps(aStart: Date, aEnd: Date, b: Interval): boolean {
  return aStart.getTime() < b.end.getTime() && b.start.getTime() < aEnd.getTime();
}

export interface Projection {
  batchStartAt: Date;
  arrivalAt: Date;
  latenessMinutes: number;
  notes: string[];
}

/**
 * Project one truck for one load. Returns null (with reasons) when the truck
 * cannot take the load. `reasons` collects every failed constraint so the
 * dispatcher sees why, not just that it failed.
 */
export function projectTruck(
  input: SchedulerInput,
  truck: SchedulerTruck,
): { projection: Projection | null; reasons: string[]; overlapConflict: boolean } {
  const { load, plant } = input;
  const reasons: string[] = [];
  const notes: string[] = [];

  if (truck.status !== 'available') {
    reasons.push(`Truck status is "${truck.status}" (dispatcher-entered).`);
  }
  if (load.yards === null) {
    reasons.push('Load yardage is not entered, so truck capacity cannot be checked.');
  } else if (truck.capacityYards === null) {
    reasons.push('Truck capacity is not entered, so capacity cannot be checked.');
  } else if (load.yards > truck.capacityYards) {
    reasons.push(`Load is ${load.yards} yd but truck capacity is ${truck.capacityYards} yd.`);
  }
  if (plant.mixAvailable === false) {
    reasons.push('This mix is marked unavailable at the plant.');
  }
  const loading = plant.loadingMinutesPerLoad;
  const travel = load.travelMinutes;
  if (loading === null) reasons.push('Plant loading minutes per load is not entered.');
  if (travel === null) reasons.push('Travel minutes for this order/site is not entered.');
  const desiredArrival = load.requestedArrivalAt ?? load.windowStartAt;
  if (!desiredArrival) {
    reasons.push('No requested arrival time or delivery window start is entered for this load.');
  }
  if (reasons.length > 0 || loading === null || travel === null || !desiredArrival) {
    return { projection: null, reasons, overlapConflict: false };
  }

  const cycleMinutes = plant.plantDelayMinutes + loading + travel + load.delayMinutes;
  const spacing = load.spacingMinutes ?? 0;
  const intervals = busyIntervals(truck, loading, travel);
  const unknownTiming = truck.busyLoads.filter((b) => !b.arrivalAt).length;
  if (unknownTiming > 0) {
    notes.push(
      `${unknownTiming} existing load(s) on this truck have no arrival time entered and could not be checked for overlap.`,
    );
  }

  // Earliest batch start: truck availability, then slide past busy intervals.
  // A stale availableFrom in the past means the truck is available now;
  // never project a batch start before now.
  let batchStart =
    truck.availableFrom && truck.availableFrom.getTime() > input.now.getTime()
      ? truck.availableFrom
      : input.now;
  let arrival = addMin(batchStart, cycleMinutes);
  let guard = 0;
  let conflict = intervals.find((iv) => overlaps(batchStart, addMin(arrival, spacing), iv));
  while (conflict && guard < 100) {
    batchStart = conflict.end;
    arrival = addMin(batchStart, cycleMinutes);
    conflict = intervals.find((iv) => overlaps(batchStart, addMin(arrival, spacing), iv));
    guard += 1;
  }
  if (conflict) {
    return {
      projection: null,
      reasons: ['Truck has overlapping assignments that cannot be sequenced around this load.'],
      overlapConflict: true,
    };
  }

  // Batch later so the truck arrives at the desired time instead of early,
  // when that later slot is still free.
  if (arrival.getTime() < desiredArrival.getTime()) {
    const shiftedStart = addMin(batchStart, diffMin(desiredArrival, arrival));
    const shiftedArrival = addMin(shiftedStart, cycleMinutes);
    if (!intervals.some((iv) => overlaps(shiftedStart, addMin(shiftedArrival, spacing), iv))) {
      batchStart = shiftedStart;
      arrival = shiftedArrival;
    } else {
      notes.push('Truck would arrive before the requested time; batching later conflicts with another assignment.');
    }
  }

  // Required spacing between loads of the same pour.
  if (spacing > 0) {
    for (const sibling of load.siblingArrivals) {
      if (Math.abs(diffMin(arrival, sibling)) < spacing) {
        const shiftedArrival = addMin(sibling, spacing);
        const shiftedStart = addMin(batchStart, diffMin(shiftedArrival, arrival));
        if (intervals.some((iv) => overlaps(shiftedStart, addMin(shiftedArrival, spacing), iv))) {
          return {
            projection: null,
            reasons: [
              `Cannot keep the required ${spacing} min spacing from another load on this pour without overlapping an existing assignment.`,
            ],
            overlapConflict: true,
          };
        }
        batchStart = shiftedStart;
        arrival = shiftedArrival;
        notes.push(`Arrival shifted to keep ${spacing} min spacing from another load on this pour.`);
      }
    }
  }

  const reference = load.windowEndAt ?? load.requestedArrivalAt ?? desiredArrival;
  const lateness = Math.max(0, diffMin(arrival, reference));
  if (lateness > 0) notes.push(`Projected ${lateness} min after the delivery window (estimate).`);
  if (plant.plantDelayMinutes > 0) notes.push(`Includes the current ${plant.plantDelayMinutes} min plant delay.`);
  if (load.delayMinutes > 0) notes.push(`Includes ${load.delayMinutes} min delay recorded on this load.`);

  return {
    projection: { batchStartAt: batchStart, arrivalAt: arrival, latenessMinutes: lateness, notes },
    reasons: [],
    overlapConflict: false,
  };
}

/** Rank every truck for a load. Eligible trucks sort by lateness, then empty travel. */
export function recommendTrucks(input: SchedulerInput): SchedulerResult {
  const plantReasons: string[] = [];
  const insufficientData: string[] = [];
  if (input.plant.mixAvailable === false) {
    plantReasons.push('This mix is marked unavailable at the pilot plant, so no truck can be loaded with it.');
  }
  if (input.plant.mixAvailable === null) {
    insufficientData.push('Mix availability at the plant has not been set for this mix.');
  }
  if (input.plant.loadingMinutesPerLoad === null) {
    insufficientData.push('Plant loading minutes per load is not entered.');
  }
  if (input.load.travelMinutes === null) {
    insufficientData.push('Travel minutes for this order/site is not entered (dispatcher estimate required).');
  }
  if (input.load.yards === null) insufficientData.push('Load yardage is not entered.');
  if (!input.load.requestedArrivalAt && !input.load.windowStartAt) {
    insufficientData.push('No requested arrival time or delivery window start is entered for this load.');
  }

  const eligible: RankedTruck[] = [];
  const ineligible: IneligibleTruck[] = [];
  for (const truck of input.trucks) {
    const { projection, reasons } = projectTruck(input, truck);
    if (projection) {
      eligible.push({
        assetId: truck.assetId,
        name: truck.name,
        projectedBatchStartAt: projection.batchStartAt,
        projectedArrivalAt: projection.arrivalAt,
        projectedLatenessMinutes: projection.latenessMinutes,
        emptyTravelMinutes: truck.emptyTravelMinutes,
        notes: projection.notes,
      });
    } else {
      ineligible.push({ assetId: truck.assetId, name: truck.name, reasons });
    }
  }
  eligible.sort((a, b) => {
    if (a.projectedLatenessMinutes !== b.projectedLatenessMinutes) {
      return a.projectedLatenessMinutes - b.projectedLatenessMinutes;
    }
    const ae = a.emptyTravelMinutes ?? Number.POSITIVE_INFINITY;
    const be = b.emptyTravelMinutes ?? Number.POSITIVE_INFINITY;
    if (ae !== be) return ae - be;
    return a.name.localeCompare(b.name);
  });
  return { eligible, ineligible, plantReasons, insufficientData };
}

/**
 * Save-time recheck for one chosen truck. `overlapConflict` is a hard
 * double-booking block even for dispatcher overrides; other reasons block
 * unless the dispatcher explicitly overrides with a reason.
 */
export function recheckAssignment(
  input: SchedulerInput,
  truckAssetId: string,
): { ok: boolean; overlapConflict: boolean; reasons: string[]; projection: Projection | null } {
  const truck = input.trucks.find((t) => t.assetId === truckAssetId);
  if (!truck) return { ok: false, overlapConflict: false, reasons: ['That truck is not in the pilot fleet.'], projection: null };
  const { projection, reasons, overlapConflict } = projectTruck(input, truck);
  return { ok: projection !== null, overlapConflict, reasons, projection };
}

export interface RiskAssessment {
  projectedArrivalAt: Date | null;
  projectedLatenessMinutes: number | null;
  atRisk: boolean;
  riskReasons: string[];
}

/**
 * Board risk flag for an already-assigned (or unassigned) future load under
 * current plant/truck conditions. Used after a plant delay or a truck
 * becoming unavailable to flag affected loads.
 */
export function assessLoadRisk(input: SchedulerInput, assignedTruckAssetId: string | null): RiskAssessment {
  const riskReasons: string[] = [];
  if (!assignedTruckAssetId) {
    return {
      projectedArrivalAt: null,
      projectedLatenessMinutes: null,
      atRisk: true,
      riskReasons: ['No truck assigned yet.'],
    };
  }
  const truck = input.trucks.find((t) => t.assetId === assignedTruckAssetId);
  if (!truck) {
    return {
      projectedArrivalAt: null,
      projectedLatenessMinutes: null,
      atRisk: true,
      riskReasons: ['Assigned truck is no longer in the pilot fleet.'],
    };
  }
  if (truck.status !== 'available') {
    riskReasons.push(`Assigned truck is now "${truck.status}".`);
  }
  const { projection, reasons } = projectTruck(input, truck);
  if (!projection) {
    return {
      projectedArrivalAt: null,
      projectedLatenessMinutes: null,
      atRisk: true,
      riskReasons: [...riskReasons, ...reasons],
    };
  }
  if (projection.latenessMinutes > 0) {
    riskReasons.push(
      `Projected arrival is ${projection.latenessMinutes} min after the delivery window (estimate from entered times).`,
    );
  }
  return {
    projectedArrivalAt: projection.arrivalAt,
    projectedLatenessMinutes: projection.latenessMinutes,
    atRisk: riskReasons.length > 0,
    riskReasons,
  };
}
