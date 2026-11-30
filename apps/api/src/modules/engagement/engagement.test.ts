import { describe, expect, it } from 'vitest';
import { estimatePublicLines } from './index';

describe('estimatePublicLines', () => {
  it('maps label/amountMinor lines for the customer page', () => {
    expect(
      estimatePublicLines([{ label: 'Shingles', quantity: '30', amountMinor: 45_000 }]),
    ).toEqual([
      { description: 'Shingles', quantity: '30', unitPriceMinor: 45_000, amountMinor: 45_000 },
    ]);
  });

  it('maps description and extended.base dollar amounts', () => {
    expect(estimatePublicLines([{ description: 'Labor', extended: { base: '1200.50' } }])).toEqual([
      { description: 'Labor', quantity: '1', unitPriceMinor: 120_050, amountMinor: 120_050 },
    ]);
  });

  it('falls back to systemId/code labels', () => {
    expect(estimatePublicLines([{ systemId: 'roof', amountMinor: 10_000 }])).toEqual([
      { description: 'roof', quantity: '1', unitPriceMinor: 10_000, amountMinor: 10_000 },
    ]);
  });

  it('skips lines it cannot price honestly instead of inventing amounts', () => {
    expect(estimatePublicLines([{ label: 'Mystery' }, null, 'nope', 42, {}])).toEqual([]);
    expect(estimatePublicLines('not an array')).toEqual([]);
    expect(estimatePublicLines(null)).toEqual([]);
  });
});
