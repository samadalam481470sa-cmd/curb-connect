// Dispatch Pilot CSV unit tests (0122): parsing (quotes/CRLF), row-level
// validation for pilot orders and trucks. Preview-without-saving is covered
// at the API layer in pilot.int.test.ts.
import { describe, expect, it } from 'vitest';
import { parseCsv, validateOrderRows, validateTruckRows } from './csv';

const lookups = {
  jobNumbers: new Set(['JOB-100']),
  mixNames: new Set(['4000 psi slab']),
  plantNames: new Set(['Pilot Plant 1']),
};

describe('parseCsv', () => {
  it('parses headers, quoted commas and CRLF', () => {
    const parsed = parseCsv('name,note\r\n"Truck, One","say ""hi"""\r\nTruck Two,plain\r\n');
    expect(parsed.columns).toEqual(['name', 'note']);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]!.values['name']).toBe('Truck, One');
    expect(parsed.rows[0]!.values['note']).toBe('say "hi"');
    expect(parsed.rows[0]!.line).toBe(2);
  });
});

describe('validateOrderRows', () => {
  it('accepts a valid order row', () => {
    const parsed = parseCsv(
      [
        'job_number,mix_name,pour_location,volume_yards,requested_on,window_start_at,window_end_at,spacing_minutes,travel_minutes,plant_name',
        'JOB-100,4000 psi slab,Building A,40,2026-12-01,2026-12-01T08:00:00Z,2026-12-01T09:00:00Z,30,35,Pilot Plant 1',
      ].join('\n'),
    );
    const rows = validateOrderRows(parsed, lookups);
    expect(rows[0]!.valid).toBe(true);
    expect(rows[0]!.parsed!.volumeYards).toBe(40);
    expect(rows[0]!.parsed!.travelMinutes).toBe(35);
  });

  it('reports row-level errors for unknown job/mix and bad numbers', () => {
    const parsed = parseCsv(
      [
        'job_number,mix_name,pour_location,volume_yards,requested_on',
        'JOB-999,Nope Mix,,abc,12/01/2026',
      ].join('\n'),
    );
    const rows = validateOrderRows(parsed, lookups);
    expect(rows[0]!.valid).toBe(false);
    const text = rows[0]!.errors.join(' ');
    expect(text).toContain('JOB-999');
    expect(text).toContain('Nope Mix');
    expect(text).toContain('pour_location');
    expect(text).toContain('volume_yards');
    expect(text).toContain('requested_on');
  });

  it('rejects a window that ends before it starts', () => {
    const parsed = parseCsv(
      [
        'job_number,mix_name,pour_location,volume_yards,requested_on,window_start_at,window_end_at',
        'JOB-100,4000 psi slab,Building A,40,2026-12-01,2026-12-01T10:00:00Z,2026-12-01T09:00:00Z',
      ].join('\n'),
    );
    expect(validateOrderRows(parsed, lookups)[0]!.valid).toBe(false);
  });
});

describe('validateTruckRows', () => {
  it('accepts a valid truck row with defaults', () => {
    const parsed = parseCsv('name,capacity_yards\nMixer 7,10\n');
    const rows = validateTruckRows(parsed, { plantNames: lookups.plantNames });
    expect(rows[0]!.valid).toBe(true);
    expect(rows[0]!.parsed!.dispatchStatus).toBe('available');
  });

  it('rejects duplicates, bad status and unknown home plant', () => {
    const parsed = parseCsv(
      [
        'name,dispatch_status,home_plant_name',
        'Mixer 7,flying,Nowhere Plant',
        'Mixer 7,available,Pilot Plant 1',
      ].join('\n'),
    );
    const rows = validateTruckRows(parsed, { plantNames: lookups.plantNames });
    expect(rows[0]!.valid).toBe(false);
    expect(rows[0]!.errors.join(' ')).toContain('dispatch_status');
    expect(rows[1]!.valid).toBe(false);
    expect(rows[1]!.errors.join(' ')).toContain('Duplicate');
  });
});
