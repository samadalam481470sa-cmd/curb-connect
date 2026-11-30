// Dispatch Pilot CSV import (0122). Pure parsing + row validation: the API
// preview endpoint runs this WITHOUT saving; confirm re-validates and saves
// only valid rows. Lookups (job numbers, mix names, plant names) are passed
// in as sets so validation stays testable without a database.

export interface CsvRow {
  line: number;
  values: Record<string, string>;
}

export interface ParsedCsv {
  columns: string[];
  rows: CsvRow[];
}

/** Minimal RFC-4180-style parser: quoted fields, escaped quotes, CRLF. */
export function parseCsv(text: string): ParsedCsv {
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      record.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      record.push(field);
      field = '';
      records.push(record);
      record = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  const nonEmpty = records.filter((r) => r.some((c) => c.trim().length > 0));
  if (nonEmpty.length === 0) return { columns: [], rows: [] };
  const columns = nonEmpty[0]!.map((c) => c.trim().toLowerCase());
  const rows: CsvRow[] = nonEmpty.slice(1).map((cells, idx) => {
    const values: Record<string, string> = {};
    columns.forEach((col, ci) => {
      values[col] = (cells[ci] ?? '').trim();
    });
    return { line: idx + 2, values };
  });
  return { columns, rows };
}

export interface RowValidation<T> {
  line: number;
  valid: boolean;
  errors: string[];
  values: Record<string, string>;
  parsed: T | null;
}

const isIsoDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const isIsoDateTime = (v: string) => !Number.isNaN(Date.parse(v)) && /T/.test(v);

function intInRange(v: string, min: number, max: number): number | null {
  if (!/^-?\d+$/.test(v)) return null;
  const n = Number(v);
  return n >= min && n <= max ? n : null;
}

function positiveNumber(v: string, max: number): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= max ? n : null;
}

export interface ParsedOrderRow {
  jobNumber: string;
  mixName: string;
  pourLocation: string;
  volumeYards: number;
  requestedOn: string;
  windowStartAt: string | null;
  windowEndAt: string | null;
  spacingMinutes: number | null;
  travelMinutes: number | null;
  plantName: string | null;
}

export const ORDER_COLUMNS = [
  'job_number',
  'mix_name',
  'pour_location',
  'volume_yards',
  'requested_on',
  'window_start_at',
  'window_end_at',
  'spacing_minutes',
  'travel_minutes',
  'plant_name',
] as const;

export function validateOrderRows(
  parsed: ParsedCsv,
  lookups: { jobNumbers: ReadonlySet<string>; mixNames: ReadonlySet<string>; plantNames: ReadonlySet<string> },
): RowValidation<ParsedOrderRow>[] {
  const missingCols = ['job_number', 'mix_name', 'pour_location', 'volume_yards', 'requested_on'].filter(
    (c) => !parsed.columns.includes(c),
  );
  return parsed.rows.map((row) => {
    const v = row.values;
    const errors: string[] = [];
    if (missingCols.length > 0) errors.push(`Missing required column(s): ${missingCols.join(', ')}.`);
    const jobNumber = v['job_number'] ?? '';
    const mixName = v['mix_name'] ?? '';
    const pourLocation = v['pour_location'] ?? '';
    if (!jobNumber) errors.push('job_number is required.');
    else if (!lookups.jobNumbers.has(jobNumber)) errors.push(`Job "${jobNumber}" was not found in this company.`);
    if (!mixName) errors.push('mix_name is required.');
    else if (!lookups.mixNames.has(mixName)) errors.push(`Mix design "${mixName}" was not found in this company.`);
    if (!pourLocation) errors.push('pour_location is required.');
    const volumeYards = positiveNumber(v['volume_yards'] ?? '', 100000);
    if (volumeYards === null) errors.push('volume_yards must be a number greater than 0.');
    const requestedOn = v['requested_on'] ?? '';
    if (!isIsoDate(requestedOn)) errors.push('requested_on must be a date like 2026-12-01.');
    const windowStartAt = v['window_start_at'] || null;
    const windowEndAt = v['window_end_at'] || null;
    if (windowStartAt && !isIsoDateTime(windowStartAt)) errors.push('window_start_at must be an ISO date-time.');
    if (windowEndAt && !isIsoDateTime(windowEndAt)) errors.push('window_end_at must be an ISO date-time.');
    if (windowStartAt && windowEndAt && isIsoDateTime(windowStartAt) && isIsoDateTime(windowEndAt) && windowEndAt < windowStartAt) {
      errors.push('window_end_at is before window_start_at.');
    }
    const spacingRaw = v['spacing_minutes'] ?? '';
    const spacingMinutes = spacingRaw === '' ? null : intInRange(spacingRaw, 0, 1440);
    if (spacingRaw !== '' && spacingMinutes === null) errors.push('spacing_minutes must be a whole number 0–1440.');
    const travelRaw = v['travel_minutes'] ?? '';
    const travelMinutes = travelRaw === '' ? null : intInRange(travelRaw, 0, 1440);
    if (travelRaw !== '' && travelMinutes === null) errors.push('travel_minutes must be a whole number 0–1440.');
    const plantName = v['plant_name'] || null;
    if (plantName && !lookups.plantNames.has(plantName)) errors.push(`Plant "${plantName}" was not found. Create the pilot plant first.`);
    const valid = errors.length === 0;
    return {
      line: row.line,
      valid,
      errors,
      values: v,
      parsed: valid
        ? {
            jobNumber,
            mixName,
            pourLocation,
            volumeYards: volumeYards!,
            requestedOn,
            windowStartAt,
            windowEndAt,
            spacingMinutes,
            travelMinutes,
            plantName,
          }
        : null,
    };
  });
}

export interface ParsedTruckRow {
  name: string;
  identifier: string | null;
  capacityYards: number | null;
  dispatchStatus: 'available' | 'unavailable' | 'out_of_service';
  locationLabel: string | null;
  emptyTravelMinutes: number | null;
  driverName: string | null;
  homePlantName: string | null;
}

export const TRUCK_COLUMNS = [
  'name',
  'identifier',
  'capacity_yards',
  'dispatch_status',
  'location_label',
  'empty_travel_minutes',
  'driver_name',
  'home_plant_name',
] as const;

const STATUSES = ['available', 'unavailable', 'out_of_service'] as const;

export function validateTruckRows(
  parsed: ParsedCsv,
  lookups: { plantNames: ReadonlySet<string> },
): RowValidation<ParsedTruckRow>[] {
  const seen = new Set<string>();
  return parsed.rows.map((row) => {
    const v = row.values;
    const errors: string[] = [];
    if (!parsed.columns.includes('name')) errors.push('Missing required column: name.');
    const name = v['name'] ?? '';
    if (!name) errors.push('name is required.');
    else if (seen.has(name.toLowerCase())) errors.push(`Duplicate truck name "${name}" in this file.`);
    else seen.add(name.toLowerCase());
    const capRaw = v['capacity_yards'] ?? '';
    const capacityYards = capRaw === '' ? null : positiveNumber(capRaw, 1000);
    if (capRaw !== '' && capacityYards === null) errors.push('capacity_yards must be a number greater than 0.');
    const statusRaw = (v['dispatch_status'] ?? '').toLowerCase();
    const dispatchStatus = (STATUSES as readonly string[]).includes(statusRaw)
      ? (statusRaw as ParsedTruckRow['dispatchStatus'])
      : statusRaw === ''
        ? 'available'
        : null;
    if (dispatchStatus === null) errors.push(`dispatch_status must be one of: ${STATUSES.join(', ')}.`);
    const emptyRaw = v['empty_travel_minutes'] ?? '';
    const emptyTravelMinutes = emptyRaw === '' ? null : intInRange(emptyRaw, 0, 1440);
    if (emptyRaw !== '' && emptyTravelMinutes === null) errors.push('empty_travel_minutes must be a whole number 0–1440.');
    const homePlantName = v['home_plant_name'] || null;
    if (homePlantName && !lookups.plantNames.has(homePlantName)) {
      errors.push(`Home plant "${homePlantName}" was not found. Create the pilot plant first.`);
    }
    const valid = errors.length === 0;
    return {
      line: row.line,
      valid,
      errors,
      values: v,
      parsed: valid
        ? {
            name,
            identifier: v['identifier'] || null,
            capacityYards,
            dispatchStatus: dispatchStatus!,
            locationLabel: v['location_label'] || null,
            emptyTravelMinutes,
            driverName: v['driver_name'] || null,
            homePlantName,
          }
        : null,
    };
  });
}
