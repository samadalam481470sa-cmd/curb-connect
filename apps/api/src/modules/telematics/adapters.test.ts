// Telematics adapter + parity unit tests (0123). All payloads below are
// SAMPLE fixtures proving the normalization chain without hardware — they
// are test data only and never appear as live data in the product.
import { describe, expect, it } from 'vitest';
import {
  decodeObd2Pid,
  extractDriverEvents,
  normalizeAuxSensor,
  normalizeJ1708,
  normalizeJ1939,
  normalizeManual,
  normalizeObd2,
  normalizeOemApi,
} from './adapters';
import {
  batchClock,
  cycleMinutes,
  deriveStageEvents,
  drumState,
  serviceDue,
  stageTimesFromEvents,
  suggestedLoadStatus,
  telemetryFreshness,
  waitChargeMinor,
  waitMinutes,
  type Zone,
} from './parity';

const NOW = new Date('2026-12-01T08:00:00Z');

describe('J1939 gateway normalization (SAMPLE payload)', () => {
  it('maps decoded PGNs and SPN/FMI faults to the canonical record', () => {
    const rec = normalizeJ1939(
      {
        timestamp: '2026-12-01T07:59:00Z',
        pgns: {
          '61444': { engineSpeedRpm: 1450 },
          '65265': { wheelSpeedKmh: 62 },
          '65253': { engineHours: 8123.5 },
          '65248': { odometerKm: 402110 },
        },
        faults: [{ spn: 110, fmi: 16, description: 'Coolant temp high (sample)' }],
        gps: { latitude: 32.95, longitude: -96.85 },
        drum: { rpm: 12, direction: 'mixing', revolutions: 340 },
      },
      NOW,
    );
    expect(rec.engineRpm).toBe(1450);
    expect(rec.speedKmh).toBe(62);
    expect(rec.engineHours).toBe(8123.5);
    expect(rec.faultCodes[0]).toMatchObject({ spn: 110, fmi: 16 });
    expect(rec.latitude).toBe(32.95);
    expect(rec.drumDirection).toBe('mixing');
    expect(rec.fuelLevelPct).toBeNull(); // not reported -> null, never defaulted
  });
});

describe('OBD-II normalization (SAMPLE payload)', () => {
  it('decodes Mode 01 PIDs with SAE formulas', () => {
    expect(decodeObd2Pid('0C', [0x1a, 0xf8])).toBe(1726); // (256*26+248)/4
    expect(decodeObd2Pid('0D', [80])).toBe(80);
    expect(decodeObd2Pid('05', [120])).toBe(80);
    expect(decodeObd2Pid('2F', [255])).toBe(100);
    expect(decodeObd2Pid('99', [1])).toBeNull();
  });

  it('maps PIDs and DTCs', () => {
    const rec = normalizeObd2(
      { timestamp: '2026-12-01T07:59:00Z', pids: { '0C': [0x1a, 0xf8], '0D': [55] }, dtcs: ['P0300'] },
      NOW,
    );
    expect(rec.engineRpm).toBe(1726);
    expect(rec.speedKmh).toBe(55);
    expect(rec.faultCodes[0]).toMatchObject({ dtc: 'P0300' });
  });
});

describe('J1708 legacy normalization (SAMPLE payload)', () => {
  it('maps decoded parameters', () => {
    const rec = normalizeJ1708(
      { timestamp: '2026-12-01T07:59:00Z', params: { engineRpm: 1300, roadSpeedKmh: 48, engineHours: 15000 } },
      NOW,
    );
    expect(rec.engineRpm).toBe(1300);
    expect(rec.engineHours).toBe(15000);
    expect(rec.latitude).toBeNull();
  });
});

describe('OEM API / AEMP-style normalization (SAMPLE payload)', () => {
  it('maps ISO 15143-3 style fields', () => {
    const rec = normalizeOemApi(
      {
        DateTime: '2026-12-01T07:59:00Z',
        Location: { Latitude: 32.9, Longitude: -96.8 },
        CumulativeOperatingHours: { Hour: 9001.25 },
        Distance: { Odometer: 300500 },
        FaultCodes: [{ SPN: 3216, FMI: 4 }],
      },
      NOW,
    );
    expect(rec.latitude).toBe(32.9);
    expect(rec.engineHours).toBe(9001.25);
    expect(rec.odometerKm).toBe(300500);
    expect(rec.faultCodes[0]).toMatchObject({ spn: 3216, fmi: 4 });
  });
});

describe('Aux sensor + manual normalization (SAMPLE payloads)', () => {
  it('maps drum signals and leaves engine signals null', () => {
    const rec = normalizeAuxSensor(
      { timestamp: '2026-12-01T07:59:00Z', drumRpm: 18, drumDirection: 'discharging', drumRevolutions: 512, waterAddedLiters: 40, ptoOn: true },
      NOW,
    );
    expect(rec.drumDirection).toBe('discharging');
    expect(rec.waterAddedLiters).toBe(40);
    expect(rec.engineRpm).toBeNull();
  });

  it('manual reports carry only entered values', () => {
    const rec = normalizeManual({ reportedAt: '2026-12-01T07:59:00Z', engineHours: 8000 }, NOW);
    expect(rec.engineHours).toBe(8000);
    expect(rec.latitude).toBeNull();
  });
});

describe('driver events extraction', () => {
  it('only extracts events a device actually reported', () => {
    expect(extractDriverEvents({})).toEqual([]);
    const events = extractDriverEvents({
      driverEvents: [{ type: 'speeding', occurredAt: '2026-12-01T07:50:00Z', value: 92 }],
    });
    expect(events).toHaveLength(1);
    expect(events[0]!.eventType).toBe('speeding');
  });
});

describe('geofence stage derivation (SAMPLE GPS points)', () => {
  const zones: Zone[] = [
    { id: 'plant', kind: 'plant', centerLatitude: 32.95, centerLongitude: -96.85, radiusMeters: 300 },
    { id: 'site', kind: 'jobsite', centerLatitude: 33.05, centerLongitude: -96.75, radiusMeters: 300 },
    { id: 'wash', kind: 'washout', centerLatitude: 32.96, centerLongitude: -96.84, radiusMeters: 200 },
  ];
  it('derives loading -> travel -> arrival -> departure -> washout', () => {
    const at = (m: number) => new Date(Date.parse('2026-12-01T07:00:00Z') + m * 60_000);
    const events = deriveStageEvents(
      [
        { latitude: 32.95, longitude: -96.85, at: at(0) },
        { latitude: 33.0, longitude: -96.8, at: at(20) },
        { latitude: 33.05, longitude: -96.75, at: at(40) },
        { latitude: 33.0, longitude: -96.8, at: at(90) },
        { latitude: 32.96, longitude: -96.84, at: at(110) },
      ],
      zones,
    );
    expect(events.map((e) => e.stage)).toEqual(['loading', 'travel', 'arrival', 'departure', 'washout']);
  });
});

describe('batch clock', () => {
  it('flags near and past the entered limit', () => {
    const batch = new Date('2026-12-01T07:00:00Z');
    expect(batchClock(batch, 90, new Date('2026-12-01T07:30:00Z')).state).toBe('ok');
    expect(batchClock(batch, 90, new Date('2026-12-01T08:20:00Z')).state).toBe('near_limit');
    expect(batchClock(batch, 90, new Date('2026-12-01T08:45:00Z')).state).toBe('past_limit');
  });
});

describe('wait/cycle math + charges', () => {
  it('computes wait and cycle from stage times; charge only with an entered rate', () => {
    const t = stageTimesFromEvents([
      { stage: 'loading', occurredAt: new Date('2026-12-01T07:00:00Z') },
      { stage: 'arrival', occurredAt: new Date('2026-12-01T07:45:00Z') },
      { stage: 'pour', occurredAt: new Date('2026-12-01T08:15:00Z') },
      { stage: 'departure', occurredAt: new Date('2026-12-01T09:00:00Z') },
    ]);
    expect(waitMinutes(t)).toBe(30);
    expect(cycleMinutes(t)).toBe(120);
    expect(waitChargeMinor(30, 12000)).toBe(6000); // $120/hr entered rate
    expect(waitChargeMinor(30, null)).toBeNull(); // never invented
  });
});

describe('drum state + status suggestion (approval still required)', () => {
  it('derives state and only suggests', () => {
    expect(drumState('discharging', 18)).toBe('discharging');
    expect(drumState(null, 0)).toBe('stopped');
    expect(drumState(null, null)).toBe('unknown');
    expect(suggestedLoadStatus('discharging', 'on_site')).toBe('pouring');
    expect(suggestedLoadStatus('mixing', 'on_site')).toBeNull();
  });
});

describe('maintenance due + telemetry freshness', () => {
  it('computes due from hours; unknown hours are not due', () => {
    expect(serviceDue(500, 8000, 8600).due).toBe(true);
    expect(serviceDue(500, 8000, 8200).due).toBe(false);
    expect(serviceDue(500, 8000, null).hoursRemaining).toBeNull();
  });

  it('treats missing/stale telemetry as not connected for scheduling', () => {
    expect(telemetryFreshness(null, NOW).connected).toBe(false);
    const fresh = telemetryFreshness(new Date('2026-12-01T07:55:00Z'), NOW);
    expect(fresh.connected).toBe(true);
    expect(fresh.stale).toBe(false);
    expect(telemetryFreshness(new Date('2026-12-01T06:00:00Z'), NOW).stale).toBe(true);
  });
});
