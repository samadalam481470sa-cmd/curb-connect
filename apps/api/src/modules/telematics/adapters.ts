// Telematics adapter normalization (0123). Pure functions: device/vendor
// payload -> canonical telemetry record (ISO 15143-3/AEMP-style core).
// Every signal is nullable; anything an adapter does not understand stays in
// the retained raw payload — fields are never dropped silently and missing
// signals are never defaulted. Hardware connects later; these functions are
// proven with the sample payloads in adapters.test.ts.
import type { CanonicalTelemetry } from '@fieldline/contracts';

export type AdapterKind = 'j1939_gateway' | 'obd2_light' | 'j1708_legacy' | 'oem_api' | 'aux_sensor' | 'manual';

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : v === 1 ? true : v === 0 ? false : null);
const isoOrNow = (v: unknown, fallback: Date): string => {
  if (typeof v === 'string' && !Number.isNaN(Date.parse(v))) return new Date(v).toISOString();
  if (typeof v === 'number' && Number.isFinite(v)) return new Date(v).toISOString();
  return fallback.toISOString();
};

function empty(reportedAt: string): CanonicalTelemetry {
  return {
    reportedAt,
    latitude: null,
    longitude: null,
    speedKmh: null,
    engineRpm: null,
    engineHours: null,
    fuelLevelPct: null,
    odometerKm: null,
    faultCodes: [],
    drumRpm: null,
    drumDirection: null,
    drumRevolutions: null,
    hydraulicPressure: null,
    waterAddedLiters: null,
    ptoOn: null,
    ambientTempC: null,
  };
}

function applyCommon(rec: CanonicalTelemetry, p: Obj): void {
  const gps = obj(p['gps'] ?? p['location']);
  const set = <K extends keyof CanonicalTelemetry>(key: K, value: CanonicalTelemetry[K]) => {
    if (value !== null && value !== undefined) rec[key] = value;
  };
  set('latitude', num(p['latitude'] ?? gps['latitude'] ?? gps['lat']));
  set('longitude', num(p['longitude'] ?? gps['longitude'] ?? gps['lng'] ?? gps['lon']));
  set('speedKmh', num(p['speedKmh'] ?? p['speed_kmh']));
  const drum = obj(p['drum']);
  set('drumRpm', num(p['drumRpm'] ?? drum['rpm']));
  const dir = (p['drumDirection'] ?? drum['direction']) as unknown;
  if (dir === 'mixing' || dir === 'discharging' || dir === 'stopped' || dir === 'unknown') rec.drumDirection = dir;
  set('drumRevolutions', num(p['drumRevolutions'] ?? drum['revolutions']));
  set('hydraulicPressure', num(p['hydraulicPressure'] ?? drum['hydraulicPressure']));
  set('waterAddedLiters', num(p['waterAddedLiters'] ?? drum['waterAddedLiters']));
  set('ptoOn', bool(p['ptoOn'] ?? p['pto']));
  set('ambientTempC', num(p['ambientTempC']));
}

/**
 * J1939 gateway payload (decoded PGN map from a 9-pin/RP1226 gateway):
 * { timestamp, pgns: { "61444": {engineSpeedRpm}, "65262": {engineCoolantTempC},
 *   "65265": {wheelSpeedKmh}, "65253": {engineHours}, "65248": {odometerKm} },
 *   faults: [{spn, fmi}], gps, drum }
 */
export function normalizeJ1939(payload: Obj, fallbackNow: Date): CanonicalTelemetry {
  const rec = empty(isoOrNow(payload['timestamp'] ?? payload['reportedAt'], fallbackNow));
  const pgns = obj(payload['pgns']);
  rec.engineRpm = num(obj(pgns['61444'])['engineSpeedRpm']);
  rec.speedKmh = num(obj(pgns['65265'])['wheelSpeedKmh']);
  rec.engineHours = num(obj(pgns['65253'])['engineHours']);
  rec.odometerKm = num(obj(pgns['65248'])['odometerKm']);
  rec.ambientTempC = num(obj(pgns['65269'])['ambientTempC']);
  const faults = Array.isArray(payload['faults']) ? payload['faults'] : [];
  rec.faultCodes = faults.map((f) => {
    const fo = obj(f);
    return { spn: num(fo['spn']), fmi: num(fo['fmi']), description: typeof fo['description'] === 'string' ? fo['description'] : null };
  });
  applyCommon(rec, payload);
  if (rec.speedKmh === null) rec.speedKmh = num(obj(pgns['65265'])['wheelSpeedKmh']);
  return rec;
}

/** Decode one OBD-II Mode 01 PID from raw data bytes (SAE J1979 formulas). */
export function decodeObd2Pid(pid: string, bytes: number[]): number | null {
  const a = bytes[0];
  const b = bytes[1];
  if (a === undefined) return null;
  switch (pid.toUpperCase()) {
    case '0C': // engine RPM: (256A + B) / 4
      return b === undefined ? null : (256 * a + b) / 4;
    case '0D': // vehicle speed km/h
      return a;
    case '05': // coolant temp °C: A - 40
      return a - 40;
    case '0F': // intake air temp °C: A - 40
      return a - 40;
    case '2F': // fuel level %: 100A/255
      return Math.round((100 * a) / 255);
    case '11': // throttle %: 100A/255
      return Math.round((100 * a) / 255);
    default:
      return null;
  }
}

/**
 * OBD-II (16-pin, medium-duty) payload: { timestamp, pids: {"0C":[bytes]...},
 * dtcs: ["P0300"], gps, drum }. Decoded values may also arrive pre-decoded
 * as { rpm, speedKmh, fuelLevelPct }.
 */
export function normalizeObd2(payload: Obj, fallbackNow: Date): CanonicalTelemetry {
  const rec = empty(isoOrNow(payload['timestamp'] ?? payload['reportedAt'], fallbackNow));
  const pids = obj(payload['pids']);
  const bytesOf = (pid: string): number[] => {
    const v = pids[pid];
    return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : [];
  };
  rec.engineRpm = decodeObd2Pid('0C', bytesOf('0C')) ?? num(payload['rpm']);
  rec.speedKmh = decodeObd2Pid('0D', bytesOf('0D')) ?? num(payload['speedKmh']);
  rec.fuelLevelPct = decodeObd2Pid('2F', bytesOf('2F')) ?? num(payload['fuelLevelPct']);
  rec.ambientTempC = decodeObd2Pid('0F', bytesOf('0F'));
  const dtcs = Array.isArray(payload['dtcs']) ? payload['dtcs'] : [];
  rec.faultCodes = dtcs.filter((d): d is string => typeof d === 'string').map((dtc) => ({ dtc }));
  applyCommon(rec, payload);
  return rec;
}

/**
 * Legacy J1708/J1587 payload (6-pin): decoded parameter map
 * { timestamp, params: { engineRpm, roadSpeedKmh, engineHours, odometerKm }, faults, gps, drum }
 */
export function normalizeJ1708(payload: Obj, fallbackNow: Date): CanonicalTelemetry {
  const rec = empty(isoOrNow(payload['timestamp'] ?? payload['reportedAt'], fallbackNow));
  const params = obj(payload['params']);
  rec.engineRpm = num(params['engineRpm']);
  rec.speedKmh = num(params['roadSpeedKmh']);
  rec.engineHours = num(params['engineHours']);
  rec.odometerKm = num(params['odometerKm']);
  rec.fuelLevelPct = num(params['fuelLevelPct']);
  const faults = Array.isArray(payload['faults']) ? payload['faults'] : [];
  rec.faultCodes = faults.map((f) => {
    const fo = obj(f);
    return { spn: num(fo['spn'] ?? fo['sid']), fmi: num(fo['fmi']), description: typeof fo['description'] === 'string' ? fo['description'] : null };
  });
  applyCommon(rec, payload);
  return rec;
}

/**
 * OEM API / ISO 15143-3 (AEMP 2.0) style payload:
 * { EquipmentHeader, Location: {Latitude, Longitude}, CumulativeOperatingHours,
 *   FuelUsed, Distance, EngineStatus, FaultCodes: [...] } — field names vary
 * slightly by vendor feed; common aliases are accepted.
 */
export function normalizeOemApi(payload: Obj, fallbackNow: Date): CanonicalTelemetry {
  const rec = empty(isoOrNow(payload['DateTime'] ?? payload['timestamp'] ?? payload['reportedAt'], fallbackNow));
  const loc = obj(payload['Location'] ?? payload['location']);
  rec.latitude = num(loc['Latitude'] ?? loc['latitude']);
  rec.longitude = num(loc['Longitude'] ?? loc['longitude']);
  const hours = obj(payload['CumulativeOperatingHours']);
  rec.engineHours = num(hours['Hour'] ?? hours['hours'] ?? payload['engineHours']);
  const dist = obj(payload['Distance']);
  rec.odometerKm = num(dist['Odometer'] ?? dist['odometerKm'] ?? payload['odometerKm']);
  rec.speedKmh = num(payload['speedKmh'] ?? obj(payload['Speed'])['kmh']);
  rec.engineRpm = num(payload['engineRpm']);
  rec.fuelLevelPct = num(payload['fuelLevelPct'] ?? obj(payload['Fuel'])['levelPct']);
  const faults = Array.isArray(payload['FaultCodes']) ? payload['FaultCodes'] : Array.isArray(payload['faults']) ? payload['faults'] : [];
  rec.faultCodes = faults.map((f) => {
    const fo = obj(f);
    return {
      spn: num(fo['spn'] ?? fo['SPN']),
      fmi: num(fo['fmi'] ?? fo['FMI']),
      dtc: typeof fo['dtc'] === 'string' ? fo['dtc'] : typeof fo['DTC'] === 'string' ? fo['DTC'] : null,
      description: typeof fo['description'] === 'string' ? fo['description'] : null,
    };
  });
  applyCommon(rec, payload);
  if (rec.latitude === null) rec.latitude = num(loc['Latitude']);
  return rec;
}

/**
 * Auxiliary sensor payload (drum/aux inputs, e.g. IOX-AUXM style):
 * { timestamp, drumRpm, drumDirection, drumRevolutions, hydraulicPressure,
 *   waterAddedLiters, ptoOn }
 */
export function normalizeAuxSensor(payload: Obj, fallbackNow: Date): CanonicalTelemetry {
  const rec = empty(isoOrNow(payload['timestamp'] ?? payload['reportedAt'], fallbackNow));
  applyCommon(rec, payload);
  return rec;
}

/** Dispatcher-entered manual report (pilot default; labeled manual, never device data). */
export function normalizeManual(payload: Obj, fallbackNow: Date): CanonicalTelemetry {
  const rec = empty(isoOrNow(payload['reportedAt'] ?? payload['timestamp'], fallbackNow));
  applyCommon(rec, payload);
  rec.engineHours = num(payload['engineHours']);
  rec.odometerKm = num(payload['odometerKm']);
  rec.fuelLevelPct = num(payload['fuelLevelPct']);
  return rec;
}

export function normalizeTelemetry(kind: AdapterKind, payload: Obj, fallbackNow: Date): CanonicalTelemetry {
  switch (kind) {
    case 'j1939_gateway':
      return normalizeJ1939(payload, fallbackNow);
    case 'obd2_light':
      return normalizeObd2(payload, fallbackNow);
    case 'j1708_legacy':
      return normalizeJ1708(payload, fallbackNow);
    case 'oem_api':
      return normalizeOemApi(payload, fallbackNow);
    case 'aux_sensor':
      return normalizeAuxSensor(payload, fallbackNow);
    case 'manual':
      return normalizeManual(payload, fallbackNow);
  }
}

/** Driver events are extracted ONLY from device payloads that report them. */
export function extractDriverEvents(payload: Obj): { eventType: string; occurredAt: string | null; value: number | null }[] {
  const events = Array.isArray(payload['driverEvents']) ? payload['driverEvents'] : [];
  const allowed = ['speeding', 'harsh_braking', 'harsh_acceleration', 'harsh_cornering', 'other'];
  return events
    .map((e) => {
      const eo = obj(e);
      const type = typeof eo['type'] === 'string' ? eo['type'] : 'other';
      return {
        eventType: allowed.includes(type) ? type : 'other',
        occurredAt: typeof eo['occurredAt'] === 'string' ? eo['occurredAt'] : null,
        value: num(eo['value']),
      };
    })
    .filter((e) => e.occurredAt !== null);
}
