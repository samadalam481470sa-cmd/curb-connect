import { describe, expect, it } from 'vitest';
import {
  average,
  computeEta,
  cycleMinutesFromStages,
  estimateReturn,
  isWithinNextMinutes,
  litersToGallons,
  totalWaterLiters,
  waitMinutesFromStages,
} from './liveOpsLogic';

const t = (iso: string) => new Date(iso);

describe('computeEta', () => {
  it('entered ETA text wins and is never parsed into a timestamp', () => {
    expect(computeEta({ enteredEta: 'about 9am', requestedArrivalAt: t('2026-11-30T15:00:00Z'), batchTime: null, travelMinutes: null })).toEqual({
      etaAt: null,
      basis: 'entered',
    });
  });

  it('uses requested arrival when present', () => {
    const at = t('2026-11-30T15:00:00Z');
    expect(computeEta({ enteredEta: null, requestedArrivalAt: at, batchTime: null, travelMinutes: null })).toEqual({
      etaAt: at,
      basis: 'requested_arrival',
    });
  });

  it('falls back to batch + entered travel minutes', () => {
    const r = computeEta({ enteredEta: null, requestedArrivalAt: null, batchTime: t('2026-11-30T14:00:00Z'), travelMinutes: 45 });
    expect(r.basis).toBe('batch_plus_travel');
    expect(r.etaAt?.toISOString()).toBe('2026-11-30T14:45:00.000Z');
  });

  it('returns none when no stored input supports an ETA', () => {
    expect(computeEta({ enteredEta: null, requestedArrivalAt: null, batchTime: null, travelMinutes: null })).toEqual({
      etaAt: null,
      basis: 'none',
    });
    expect(computeEta({ enteredEta: '  ', requestedArrivalAt: null, batchTime: t('2026-11-30T14:00:00Z'), travelMinutes: null }).basis).toBe('none');
  });
});

describe('stage durations', () => {
  const stages = [
    { stage: 'arrival', occurredAt: t('2026-11-30T15:00:00Z') },
    { stage: 'pour', occurredAt: t('2026-11-30T15:40:00Z') },
    { stage: 'departure', occurredAt: t('2026-11-30T16:10:00Z') },
  ];

  it('wait is arrival/wait to pour', () => {
    expect(waitMinutesFromStages(stages)).toBe(40);
  });

  it('wait is null without both endpoints', () => {
    expect(waitMinutesFromStages([{ stage: 'arrival', occurredAt: t('2026-11-30T15:00:00Z') }])).toBeNull();
  });

  it('wait ignores a pour recorded before arrival and uses the next pour', () => {
    expect(
      waitMinutesFromStages([
        { stage: 'pour', occurredAt: t('2026-11-30T14:50:00Z') },
        { stage: 'arrival', occurredAt: t('2026-11-30T15:00:00Z') },
        { stage: 'pour', occurredAt: t('2026-11-30T15:40:00Z') },
      ]),
    ).toBe(40);
  });

  it('cycle spans first to last stage event', () => {
    expect(cycleMinutesFromStages(stages)).toBe(70);
    expect(cycleMinutesFromStages([stages[0]!])).toBeNull();
  });
});

describe('water totals', () => {
  it('sums stored events and converts liters to gallons', () => {
    expect(totalWaterLiters([])).toBeNull();
    expect(totalWaterLiters([{ at: '2026-11-30T15:00:00Z', liters: 100, source: 'device' }])).toBe(100);
    expect(litersToGallons(3.785411784)).toBe(1);
  });
});

describe('estimateReturn', () => {
  const base = {
    loadStatus: 'pouring',
    batchTime: t('2026-11-30T14:00:00Z'),
    travelMinutes: 30,
    emptyTravelMinutes: 25,
    lastStageAt: t('2026-11-30T15:40:00Z'),
    lastStage: 'pour',
    now: t('2026-11-30T15:50:00Z'),
  };

  it('estimates from last stage + entered empty travel, basis named', () => {
    const r = estimateReturn(base);
    expect(r.estimatedReturnAt?.toISOString()).toBe('2026-11-30T16:05:00.000Z');
    expect(r.basis).toContain('entered empty travel');
    expect(isWithinNextMinutes(r.estimatedReturnAt, base.now, 60)).toBe(true);
  });

  it('names the missing input instead of inventing a return', () => {
    expect(estimateReturn({ ...base, emptyTravelMinutes: null }).missingReason).toContain('empty-travel');
    expect(estimateReturn({ ...base, loadStatus: 'scheduled' }).missingReason).toContain('not left the plant');
    expect(estimateReturn({ ...base, lastStageAt: null, batchTime: null }).missingReason).toContain('No batch time');
  });
});

describe('average', () => {
  it('returns null for empty input', () => {
    expect(average([])).toBeNull();
    expect(average([10, 20])).toBe(15);
  });
});
