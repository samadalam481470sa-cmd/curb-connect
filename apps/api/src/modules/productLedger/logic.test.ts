import { describe, expect, it } from 'vitest';
import {
  adjustmentsDelta,
  applyAdjustments,
  budgetVersionHash,
  buildLedgerCsv,
  computeLineAmount,
  groupByDivision,
  planChanges,
  recomputeLines,
  seedFromJobCostBudgets,
  seedFromRevisionLines,
  versionTotals,
  type LedgerLineInput,
  type MeasurementNow,
} from './logic';

const line = (over: Partial<LedgerLineInput> = {}): LedgerLineInput => ({
  costCode: '03-300',
  division: '03 Concrete',
  trade: 'concrete',
  label: 'Slab pour',
  kind: 'work',
  quantity: 42,
  unit: 'yd3',
  unitPriceMinor: 18_500,
  amountMinor: 777_000,
  sourceType: 'manual',
  sourceId: null,
  sourceLabel: null,
  confidence: 'entered',
  sortOrder: 0,
  ...over,
});

describe('computeLineAmount', () => {
  it('multiplies quantity by entered unit price, rounded to the cent', () => {
    expect(computeLineAmount(42, 18_500, null)).toBe(777_000);
    expect(computeLineAmount(3.333, 100, null)).toBe(333);
    expect(computeLineAmount(1.005, 100, null)).toBe(101); // exact, not float 100
  });

  it('falls back to an entered lump sum only when qty × price is unavailable', () => {
    expect(computeLineAmount(null, null, 50_000)).toBe(50_000);
    expect(computeLineAmount(2, null, 50_000)).toBe(50_000);
  });

  it('stays null when an input is missing — never $0', () => {
    expect(computeLineAmount(null, 100, null)).toBeNull();
    expect(computeLineAmount(2, null, null)).toBeNull();
  });
});

describe('versionTotals', () => {
  it('sums priced lines and counts unpriced ones', () => {
    expect(versionTotals([{ amountMinor: 100 }, { amountMinor: null }, { amountMinor: 250 }])).toEqual({
      totalMinor: 350,
      unpricedLineCount: 1,
      lineCount: 3,
    });
  });

  it('is null when nothing is priced', () => {
    expect(versionTotals([{ amountMinor: null }]).totalMinor).toBeNull();
    expect(versionTotals([]).totalMinor).toBeNull();
  });
});

describe('seedFromRevisionLines', () => {
  it('reads studio lines (systemId + amountMinor)', () => {
    const { lines, skipped } = seedFromRevisionLines([
      { systemId: 'foundation', label: 'Foundation', amountMinor: 1_200_000, phase: 'Structure' },
      { systemId: 'framing', label: 'Framing', amountMinor: 0 },
    ]);
    expect(skipped).toBe(0);
    expect(lines[0]).toMatchObject({ costCode: 'foundation', amountMinor: 1_200_000, division: 'Structure', confidence: 'estimate' });
    expect(lines[1]?.amountMinor).toBe(0);
  });

  it('reads priced engine lines from the base scenario and keeps unpriced lines null', () => {
    const { lines } = seedFromRevisionLines([
      {
        code: 'SHG-01',
        description: 'Shingles',
        unit: 'SQ',
        status: 'priced',
        quantity: { low: '10', base: '12.5', high: '15' },
        unitRate: { low: '300.00', base: '320.50', high: '340.00' },
        extended: { base: { currency: 'USD', minor: 400_625, amount: '4006.25' } },
      },
      { code: 'UNK-01', description: 'Unknown scope', status: 'unresolved', quantity: null, unitRate: null, extended: null },
    ]);
    expect(lines[0]).toMatchObject({ costCode: 'SHG-01', quantity: 12.5, unitPriceMinor: 32_050, amountMinor: 400_625 });
    expect(lines[1]?.amountMinor).toBeNull();
    expect(lines[1]?.confidence).toBe('missing');
  });

  it('reads extended.base decimal dollars as dollars, not minor units', () => {
    const { lines } = seedFromRevisionLines([
      { code: 'SHG-01', description: 'Shingles', status: 'priced', extended: { base: '1234.56' } },
    ]);
    expect(lines[0]?.amountMinor).toBe(123_456);
  });

  it('skips unreadable items instead of guessing', () => {
    const { lines, skipped } = seedFromRevisionLines([42, { nope: true }, { label: 'Ok', amountMinor: 5 }]);
    expect(lines).toHaveLength(1);
    expect(skipped).toBe(2);
  });
});

describe('seedFromJobCostBudgets', () => {
  it('carries entered budgets as lump-sum lines', () => {
    const { lines } = seedFromJobCostBudgets([{ costCode: '03-300', label: 'Concrete', budgetMinor: 500_000 }]);
    expect(lines[0]).toMatchObject({ amountMinor: 500_000, sourceType: 'job_cost', confidence: 'entered' });
  });
});

describe('applyAdjustments', () => {
  it('applies a delta to a priced line', () => {
    const result = applyAdjustments([line()], [{ costCode: '03-300', amountDeltaMinor: 10_000 }]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.lines[0]?.amountMinor).toBe(787_000);
      expect(result.lines[0]?.sourceType).toBe('change_order');
      expect(result.totalDeltaMinor).toBe(10_000);
    }
  });

  it('sets an absolute amount and creates new lines', () => {
    const result = applyAdjustments(
      [line({ amountMinor: null, unitPriceMinor: null, confidence: 'missing' })],
      [
        { costCode: '03-300', setAmountMinor: 900_000 },
        { costCode: '09-900', label: 'Paint allowance', kind: 'allowance', setAmountMinor: 25_000 },
      ],
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.lines[0]?.amountMinor).toBe(900_000);
      expect(result.lines[1]).toMatchObject({ costCode: '09-900', amountMinor: 25_000, createdByChangeOrder: true });
      expect(result.totalDeltaMinor).toBe(925_000);
    }
  });

  it('recomputes from entered quantity and unit price', () => {
    const result = applyAdjustments([line()], [{ costCode: '03-300', quantity: 50, unitPriceMinor: 20_000 }]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.lines[0]?.amountMinor).toBe(1_000_000);
  });

  it('a new line with no entered amount stays unpriced (null), never $0', () => {
    const result = applyAdjustments([line()], [{ costCode: '09-900', label: 'Paint allowance' }]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.lines[1]).toMatchObject({ amountMinor: null, confidence: 'missing' });
      expect(result.totalDeltaMinor).toBe(0);
    }
  });

  it('refuses a delta on an unpriced line with a plain reason', () => {
    const result = applyAdjustments(
      [line({ amountMinor: null, unitPriceMinor: null, confidence: 'missing' })],
      [{ costCode: '03-300', amountDeltaMinor: 5_000 }],
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('no price yet');
  });

  it('refuses results below zero and unlabeled new lines', () => {
    expect(applyAdjustments([line()], [{ costCode: '03-300', amountDeltaMinor: -900_000 }]).ok).toBe(false);
    expect(applyAdjustments([line()], [{ costCode: '99-999', setAmountMinor: 100 }]).ok).toBe(false);
  });
});

describe('adjustmentsDelta', () => {
  it('matches sequential application: a later qty × price replaces an earlier delta', () => {
    // Applying in order: 777k + 10k = 787k, then qty × price sets 1,000k.
    // Total delta is 223k on that line, not 10k + 223k stacked.
    const current = [{ costCode: '03-300', amountMinor: 777_000, quantity: 42, unitPriceMinor: 18_500 }];
    expect(
      adjustmentsDelta(current, [
        { costCode: '03-300', amountDeltaMinor: 10_000 },
        { costCode: '09-900', label: 'Paint', setAmountMinor: 25_000 },
        { costCode: '03-300', quantity: 50, unitPriceMinor: 20_000 },
      ]),
    ).toBe(25_000 + (1_000_000 - 777_000));
  });

  it('prices quantity-only and price-only adjustments from the stored other input', () => {
    const current = [{ costCode: '03-300', amountMinor: 777_000, quantity: 42, unitPriceMinor: 18_500 }];
    expect(adjustmentsDelta(current, [{ costCode: '03-300', quantity: 50 }])).toBe(
      50 * 18_500 - 777_000,
    );
    expect(adjustmentsDelta(current, [{ costCode: '03-300', unitPriceMinor: 20_000 }])).toBe(
      42 * 20_000 - 777_000,
    );
    expect(
      adjustmentsDelta(current, [{ costCode: '03-300', quantity: 50, amountDeltaMinor: 5_000 }]),
    ).toBe(50 * 18_500 + 5_000 - 777_000);
  });
});

describe('planChanges', () => {
  const measurements = new Map<string, MeasurementNow>([
    ['m1', { id: 'm1', label: 'Slab area', status: 'active', quantity: 50, unit: 'yd3' }],
    ['m2', { id: 'm2', label: 'Old line', status: 'proposed', quantity: 10, unit: 'LF' }],
    ['m3', { id: 'm3', label: 'Uncalibrated', status: 'active', quantity: null, unit: 'SF' }],
  ]);
  const base = {
    id: 'l1',
    costCode: '03-300',
    label: 'Slab pour',
    quantity: 42,
    unit: 'yd3',
    unitPriceMinor: 18_500,
    sourceType: 'takeoff',
    sourceId: 'm1',
  };

  it('flags changed quantities with a suggested delta', () => {
    const changes = planChanges([base], measurements);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      state: 'quantity_changed',
      budgetedQuantity: 42,
      currentQuantity: 50,
      suggestedDeltaMinor: 148_000,
    });
  });

  it('flags inactive and now-unknown measurements, and ignores matching lines', () => {
    const changes = planChanges(
      [
        { ...base, id: 'l2', sourceId: 'm2' },
        { ...base, id: 'l3', sourceId: 'm3' },
        { ...base, id: 'l4', quantity: 50 },
        { ...base, id: 'l5', sourceType: 'manual', sourceId: null },
      ],
      measurements,
    );
    expect(changes.map((c) => c.state)).toEqual(['measurement_inactive', 'quantity_now_unknown']);
  });
});

describe('recomputeLines', () => {
  const measurements = new Map<string, MeasurementNow>([
    ['m1', { id: 'm1', label: 'Slab area', status: 'active', quantity: 50, unit: 'yd3' }],
  ]);
  const base = {
    id: 'l1',
    costCode: '03-300',
    label: 'Slab pour',
    quantity: 42,
    unitPriceMinor: 18_500,
    amountMinor: 777_000,
    sourceType: 'takeoff',
    sourceId: 'm1',
    confidence: 'takeoff' as const,
  };

  it('refreshes quantity from the measurement and applies overrides', () => {
    const [r] = recomputeLines([base], [{ costCode: '03-300', unitPriceMinor: 20_000 }], measurements, true);
    expect(r?.after).toMatchObject({ quantity: 50, unitPriceMinor: 20_000, amountMinor: 1_000_000, confidence: 'takeoff' });
    expect(r?.changed).toBe(true);
    expect(r?.basis).toContain('override');
  });

  it('keeps missing prices missing with a plain basis', () => {
    const [r] = recomputeLines(
      [{ ...base, unitPriceMinor: null, amountMinor: null, confidence: 'missing' as const }],
      [],
      measurements,
      false,
    );
    expect(r?.after.amountMinor).toBeNull();
    expect(r?.basis).toContain('Price missing');
  });
});

describe('budgetVersionHash', () => {
  it('is stable for identical content and changes with the content', () => {
    const input = {
      ledgerId: 'led-1',
      versionNumber: 1,
      currency: 'USD',
      lines: [
        {
          costCode: '03-300',
          division: '03 Concrete',
          trade: 'concrete',
          label: 'Slab pour',
          kind: 'work',
          quantity: 42,
          unit: 'yd3',
          unitPriceMinor: 18_500,
          amountMinor: 777_000,
        },
      ],
    };
    expect(budgetVersionHash(input)).toBe(budgetVersionHash(structuredClone(input)));
    expect(budgetVersionHash({ ...input, versionNumber: 2 })).not.toBe(budgetVersionHash(input));
  });
});

describe('groupByDivision + buildLedgerCsv', () => {
  it('groups lines and totals each division', () => {
    const groups = groupByDivision([
      { division: '03 Concrete', amountMinor: 100, actualMinor: 40 },
      { division: '03 Concrete', amountMinor: null, actualMinor: 10 },
      { division: null, amountMinor: 50, actualMinor: 0 },
    ]);
    expect(groups[0]).toMatchObject({ division: '03 Concrete', budgetMinor: 100, actualMinor: 50, unpricedLineCount: 1 });
    expect(groups[1]?.division).toBe('No division entered');
  });

  it('exports a labeled CSV with version, approvals and honest blanks', () => {
    const csv = buildLedgerCsv({
      ledgerLabel: 'Main budget',
      jobNumber: 'J-1001',
      jobTitle: 'Maple St',
      versionNumber: 2,
      versionStatus: 'approved',
      currency: 'USD',
      exportedAt: '2026-11-30T12:00:00.000Z',
      approvals: [{ party: 'builder', signerName: 'Sam Alam', approvedAt: '2026-11-29T15:00:00.000Z' }],
      lines: [
        {
          costCode: '03-300',
          division: '03 Concrete',
          trade: 'concrete',
          label: 'Slab pour',
          kind: 'work',
          quantity: 42,
          unit: 'yd3',
          unitPriceMinor: 18_500,
          amountMinor: 777_000,
          sourceType: 'takeoff',
          confidence: 'takeoff',
        },
        {
          costCode: '09-900',
          division: null,
          trade: null,
          label: 'Paint, allowance',
          kind: 'allowance',
          quantity: null,
          unit: null,
          unitPriceMinor: null,
          amountMinor: null,
          sourceType: 'manual',
          confidence: 'missing',
        },
      ],
    });
    expect(csv).toContain('Budget version,2');
    expect(csv).toContain('Approved (builder),Sam Alam');
    expect(csv).toContain('03-300,03 Concrete,concrete,Slab pour,work,42,yd3,185.00,7770.00,takeoff,takeoff');
    expect(csv).toContain('"Paint, allowance"');
    expect(csv).toContain('Total (priced lines),7770.00');
    expect(csv).toContain('Unpriced lines,1');
  });
});
