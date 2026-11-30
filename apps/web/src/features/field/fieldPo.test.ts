import { describe, expect, it } from 'vitest';
import { buildFieldPoBody, fieldPoTotalMinor } from './fieldPo';

describe('buildFieldPoBody', () => {
  it('requires a job', () => {
    expect(
      buildFieldPoBody({
        jobId: '',
        rows: [{ label: 'Studs', quantity: '10', unit: 'each', price: '' }],
        supplierName: '',
        neededBy: '',
        note: '',
      }),
    ).toEqual({ error: 'pick_job' });
  });

  it('requires at least one item with a positive quantity', () => {
    expect(
      buildFieldPoBody({
        jobId: 'job-1',
        rows: [{ label: '', quantity: '0', unit: '', price: '' }],
        supplierName: '',
        neededBy: '',
        note: '',
      }),
    ).toEqual({ error: 'add_item' });
  });

  it('keeps a blank price missing and defaults the unit to each', () => {
    const result = buildFieldPoBody({
      jobId: 'job-1',
      rows: [{ label: '  Studs  ', quantity: '40', unit: '', price: '' }],
      supplierName: '  ',
      neededBy: '',
      note: '  low  ',
    });
    expect(result).toEqual({
      body: {
        jobId: 'job-1',
        items: [{ label: 'Studs', quantity: 40, unit: 'each', unitPriceMinor: null }],
        supplierName: null,
        neededBy: null,
        note: 'low',
      },
    });
  });

  it('parses an entered price into minor units', () => {
    const result = buildFieldPoBody({
      jobId: 'job-1',
      rows: [{ label: 'Screws', quantity: '2', unit: 'box', price: '12.99' }],
      supplierName: 'Supply Co',
      neededBy: '2026-12-03',
      note: '',
    });
    expect('body' in result && result.body.items[0]?.unitPriceMinor).toBe(1299);
  });
});

describe('fieldPoTotalMinor', () => {
  it('sums priced lines only', () => {
    expect(
      fieldPoTotalMinor([
        { label: 'a', quantity: 2, unit: 'box', unitPriceMinor: 1299 },
        { label: 'b', quantity: 40, unit: 'each', unitPriceMinor: null },
      ]),
    ).toBe(2598);
  });

  it('is null when nothing is priced (never $0 invented)', () => {
    expect(fieldPoTotalMinor([{ label: 'a', quantity: 1, unit: 'each', unitPriceMinor: null }])).toBeNull();
  });
});
