// Dispatch Pilot scheduler unit tests (0122): capacity, availability,
// overlap, pour spacing, delivery-window lateness, ranking, and the
// no-eligible-truck / insufficient-data explanations. Pure logic only.
import { describe, expect, it } from 'vitest';
import {
  assessLoadRisk,
  recommendTrucks,
  recheckAssignment,
  type SchedulerInput,
  type SchedulerTruck,
} from './scheduler';

const at = (hhmm: string) => new Date(`2026-12-01T${hhmm}:00Z`);
const NOW = at('06:00');

function truck(over: Partial<SchedulerTruck> = {}): SchedulerTruck {
  return {
    assetId: 'truck-1',
    name: 'Truck 1',
    capacityYards: 10,
    status: 'available',
    availableFrom: null,
    emptyTravelMinutes: 20,
    busyLoads: [],
    ...over,
  };
}

function input(over: Partial<SchedulerInput> = {}): SchedulerInput {
  return {
    now: NOW,
    load: {
      loadId: 'load-1',
      orderId: 'order-1',
      yards: 8,
      requestedArrivalAt: at('08:00'),
      windowStartAt: at('08:00'),
      windowEndAt: at('09:00'),
      travelMinutes: 30,
      spacingMinutes: 30,
      delayMinutes: 0,
      siblingArrivals: [],
    },
    plant: { loadingMinutesPerLoad: 15, plantDelayMinutes: 0, mixAvailable: true },
    trucks: [truck()],
    ...over,
  };
}

describe('recommendTrucks', () => {
  it('ranks an available truck with a projection inside the window', () => {
    const r = recommendTrucks(input());
    expect(r.eligible).toHaveLength(1);
    expect(r.eligible[0]!.projectedArrivalAt.toISOString()).toBe(at('08:00').toISOString());
    expect(r.eligible[0]!.projectedLatenessMinutes).toBe(0);
    expect(r.ineligible).toHaveLength(0);
  });

  it('never projects a batch start before now for a stale availableFrom', () => {
    const base = input();
    const r = recommendTrucks({
      ...base,
      now: at('07:30'),
      load: { ...base.load, requestedArrivalAt: at('08:00'), windowStartAt: at('08:00') },
      trucks: [truck({ availableFrom: at('05:00') })],
    });
    // Cycle is 45 min; batching at now (07:30) arrives 08:15, not in the past.
    expect(r.eligible[0]!.projectedBatchStartAt.toISOString()).toBe(at('07:30').toISOString());
    expect(r.eligible[0]!.projectedArrivalAt.toISOString()).toBe(at('08:15').toISOString());
  });

  it('rejects a truck whose capacity is below the load yardage', () => {
    const r = recommendTrucks(input({ trucks: [truck({ capacityYards: 6 })] }));
    expect(r.eligible).toHaveLength(0);
    expect(r.ineligible[0]!.reasons.join(' ')).toContain('capacity');
  });

  it('rejects unavailable and out-of-service trucks', () => {
    const r = recommendTrucks(
      input({
        trucks: [
          truck({ assetId: 'a', name: 'A', status: 'unavailable' }),
          truck({ assetId: 'b', name: 'B', status: 'out_of_service' }),
        ],
      }),
    );
    expect(r.eligible).toHaveLength(0);
    expect(r.ineligible.map((t) => t.assetId)).toEqual(['a', 'b']);
  });

  it('blocks every truck when the mix is unavailable at the plant', () => {
    const r = recommendTrucks(input({ plant: { loadingMinutesPerLoad: 15, plantDelayMinutes: 0, mixAvailable: false } }));
    expect(r.eligible).toHaveLength(0);
    expect(r.plantReasons.join(' ')).toContain('unavailable at the pilot plant');
  });

  it('reports insufficient data instead of inventing travel/loading times', () => {
    const base = input();
    const r = recommendTrucks({
      ...base,
      load: { ...base.load, travelMinutes: null },
      plant: { loadingMinutesPerLoad: null, plantDelayMinutes: 0, mixAvailable: null },
    });
    expect(r.eligible).toHaveLength(0);
    expect(r.insufficientData.join(' ')).toContain('Travel minutes');
    expect(r.insufficientData.join(' ')).toContain('loading minutes');
    expect(r.insufficientData.join(' ')).toContain('Mix availability');
  });

  it('slides past an existing assignment instead of double-booking the truck', () => {
    const busy = truck({
      availableFrom: at('07:00'),
      busyLoads: [{ loadId: 'other', batchStartAt: at('07:15'), arrivalAt: at('08:00'), spacingMinutes: 30 }],
    });
    const r = recommendTrucks(input({ trucks: [busy] }));
    // Existing load occupies the truck until 08:30 (arrival + spacing), so the
    // new load batches at 08:30 and arrives 09:15 — 15 min past the window end.
    expect(r.eligible).toHaveLength(1);
    expect(r.eligible[0]!.projectedArrivalAt.toISOString()).toBe(at('09:15').toISOString());
    expect(r.eligible[0]!.projectedLatenessMinutes).toBe(15);
  });

  it('keeps required spacing from sibling loads on the same pour', () => {
    const base = input();
    const r = recommendTrucks({ ...base, load: { ...base.load, siblingArrivals: [at('08:10')] } });
    expect(r.eligible).toHaveLength(1);
    expect(r.eligible[0]!.projectedArrivalAt.toISOString()).toBe(at('08:40').toISOString());
  });

  it('ranks by projected lateness first, then empty travel', () => {
    const late = truck({ assetId: 'late', name: 'Late', availableFrom: at('08:30'), emptyTravelMinutes: 5 });
    const onTimeFar = truck({ assetId: 'far', name: 'Far', emptyTravelMinutes: 45 });
    const onTimeNear = truck({ assetId: 'near', name: 'Near', emptyTravelMinutes: 10 });
    const r = recommendTrucks(input({ trucks: [late, onTimeFar, onTimeNear] }));
    expect(r.eligible.map((t) => t.assetId)).toEqual(['near', 'far', 'late']);
  });

  it('a plant delay pushes projections later and can create lateness', () => {
    const base = input();
    const onTime = recommendTrucks(base);
    const delayed = recommendTrucks({
      ...base,
      plant: { loadingMinutesPerLoad: 15, plantDelayMinutes: 90, mixAvailable: true },
      trucks: [truck({ availableFrom: at('07:30') })],
    });
    expect(onTime.eligible[0]!.projectedLatenessMinutes).toBe(0);
    // 07:30 + 90 plant delay + 15 loading + 30 travel = 09:45 arrival, 45 late.
    expect(delayed.eligible[0]!.projectedArrivalAt.toISOString()).toBe(at('09:45').toISOString());
    expect(delayed.eligible[0]!.projectedLatenessMinutes).toBe(45);
  });
});

describe('recheckAssignment (save-time double-booking prevention)', () => {
  it('passes for a free eligible truck', () => {
    const r = recheckAssignment(input(), 'truck-1');
    expect(r.ok).toBe(true);
    expect(r.overlapConflict).toBe(false);
  });

  it('fails with reasons when the truck became unavailable after the recommendation', () => {
    const r = recheckAssignment(input({ trucks: [truck({ status: 'unavailable' })] }), 'truck-1');
    expect(r.ok).toBe(false);
    expect(r.reasons.join(' ')).toContain('unavailable');
  });

  it('fails for an unknown truck', () => {
    const r = recheckAssignment(input(), 'nope');
    expect(r.ok).toBe(false);
  });
});

describe('assessLoadRisk (board flags after delay / truck loss)', () => {
  it('flags an unassigned load', () => {
    const r = assessLoadRisk(input(), null);
    expect(r.atRisk).toBe(true);
    expect(r.riskReasons.join(' ')).toContain('No truck assigned');
  });

  it('flags a load whose assigned truck became unavailable', () => {
    const r = assessLoadRisk(input({ trucks: [truck({ status: 'out_of_service' })] }), 'truck-1');
    expect(r.atRisk).toBe(true);
    expect(r.riskReasons.join(' ')).toContain('out_of_service');
  });

  it('flags a load pushed past its window by a plant delay', () => {
    const base = input();
    const r = assessLoadRisk(
      {
        ...base,
        plant: { loadingMinutesPerLoad: 15, plantDelayMinutes: 120, mixAvailable: true },
        trucks: [truck({ availableFrom: at('07:30') })],
      },
      'truck-1',
    );
    expect(r.atRisk).toBe(true);
    expect(r.projectedLatenessMinutes).toBeGreaterThan(0);
  });

  it('does not flag an on-time assigned load', () => {
    const r = assessLoadRisk(input(), 'truck-1');
    expect(r.atRisk).toBe(false);
    expect(r.projectedLatenessMinutes).toBe(0);
  });
});
