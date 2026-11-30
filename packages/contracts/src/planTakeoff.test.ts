// Plan takeoff math tests: ft-in parsing, scale calibration, scale check,
// measurement quantities, assembly waste. Pure functions shared by API + web.
import { describe, expect, it } from 'vitest';
import {
  applyAssembly,
  checkScaleDimension,
  computeMeasurementQuantity,
  computeUnitsPerPoint,
  formatFeetInchesArch,
  parseFeetInches,
  polygonAreaPoints,
  polylineLengthPoints,
  scaleLabelFor,
  type PlanTakeoffAssemblyLine,
  type PlanTakeoffPoint,
} from './planTakeoff';

describe('parseFeetInches', () => {
  it('parses architectural dash form', () => {
    expect(parseFeetInches('12-6')).toBeCloseTo(12.5, 10);
    expect(parseFeetInches('12-6 1/2')).toBeCloseTo(12 + 6.5 / 12, 10);
    expect(parseFeetInches('0-9')).toBeCloseTo(0.75, 10);
  });

  it('parses feet/inches symbol and word forms', () => {
    expect(parseFeetInches(`12' 6"`)).toBeCloseTo(12.5, 10);
    expect(parseFeetInches(`12'6"`)).toBeCloseTo(12.5, 10);
    expect(parseFeetInches('12 ft 6 in')).toBeCloseTo(12.5, 10);
    expect(parseFeetInches(`12'`)).toBe(12);
    expect(parseFeetInches('12 ft')).toBe(12);
  });

  it('parses inches only and plain decimal feet', () => {
    expect(parseFeetInches('6"')).toBeCloseTo(0.5, 10);
    expect(parseFeetInches('6 1/2"')).toBeCloseTo(6.5 / 12, 10);
    expect(parseFeetInches('12.5')).toBe(12.5);
    expect(parseFeetInches('3')).toBe(3);
  });

  it('returns null for unreadable input instead of guessing', () => {
    expect(parseFeetInches('')).toBeNull();
    expect(parseFeetInches('abc')).toBeNull();
    expect(parseFeetInches('12-14')).toBeNull(); // inches must be under 12
    expect(parseFeetInches('-5')).toBeNull();
    expect(parseFeetInches('1/0')).toBeNull();
  });
});

describe('formatFeetInchesArch', () => {
  it('formats feet as architectural feet-inches', () => {
    expect(formatFeetInchesArch(12.5)).toBe(`12'-6"`);
    expect(formatFeetInchesArch(12)).toBe(`12'-0"`);
    expect(formatFeetInchesArch(0.75)).toBe(`0'-9"`);
    expect(formatFeetInchesArch(12 + 6.5 / 12)).toBe(`12'-6 1/2"`);
  });

  it('round-trips through parseFeetInches', () => {
    for (const feet of [0.5, 3.25, 12.5, 40.75]) {
      expect(parseFeetInches(formatFeetInchesArch(feet))).toBeCloseTo(feet, 6);
    }
  });
});

describe('computeUnitsPerPoint', () => {
  it('two-point: real feet over drawing distance', () => {
    const upp = computeUnitsPerPoint({
      method: 'two_point',
      pointA: { x: 0, y: 0 },
      pointB: { x: 300, y: 400 }, // 500 points apart
      realLengthFeet: 25,
    });
    expect(upp).toBeCloseTo(0.05, 12);
  });

  it('stated: 1/4 inch = 1 foot gives 1 foot per 18 points', () => {
    const upp = computeUnitsPerPoint({
      method: 'stated',
      drawingInches: 0.25,
      realFeet: 1,
      label: `1/4" = 1'-0"`,
    });
    expect(upp).toBeCloseTo(1 / 18, 12);
  });

  it('stated: 1/8 inch = 1 foot gives 1 foot per 9 points', () => {
    const upp = computeUnitsPerPoint({
      method: 'stated',
      drawingInches: 0.125,
      realFeet: 1,
      label: `1/8" = 1'-0"`,
    });
    expect(upp).toBeCloseTo(1 / 9, 12);
  });

  it('rejects identical calibration points', () => {
    expect(() =>
      computeUnitsPerPoint({
        method: 'two_point',
        pointA: { x: 10, y: 10 },
        pointB: { x: 10, y: 10 },
        realLengthFeet: 10,
      }),
    ).toThrow(RangeError);
  });

  it('labels carry the method for the audit trail', () => {
    expect(
      scaleLabelFor({
        method: 'two_point',
        pointA: { x: 0, y: 0 },
        pointB: { x: 10, y: 0 },
        realLengthFeet: 12.5,
        realLengthText: '12-6',
      }),
    ).toContain('12-6');
    expect(
      scaleLabelFor({ method: 'stated', drawingInches: 0.25, realFeet: 1, label: `1/4" = 1'-0"` }),
    ).toContain('stated scale');
  });
});

describe('checkScaleDimension', () => {
  it('reports zero error when the scale agrees with the drawing', () => {
    const result = checkScaleDimension({ x: 0, y: 0 }, { x: 500, y: 0 }, 0.05, 25);
    expect(result.computedFeet).toBeCloseTo(25, 10);
    expect(result.errorPercent).toBeCloseTo(0, 10);
  });

  it('reports percent error against the stated length', () => {
    // Scale says 500 points = 25 ft; drawing states 20 ft → 25% high.
    const result = checkScaleDimension({ x: 0, y: 0 }, { x: 500, y: 0 }, 0.05, 20);
    expect(result.errorPercent).toBeCloseTo(25, 10);
  });

  it('refuses to check without a scale', () => {
    expect(() => checkScaleDimension({ x: 0, y: 0 }, { x: 1, y: 0 }, 0, 10)).toThrow(RangeError);
  });
});

describe('measurement geometry', () => {
  const square: PlanTakeoffPoint[] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];

  it('shoelace area in square points', () => {
    expect(polygonAreaPoints(square)).toBe(10_000);
    // Winding order does not matter.
    expect(polygonAreaPoints([...square].reverse())).toBe(10_000);
  });

  it('polyline length in points', () => {
    expect(
      polylineLengthPoints([
        { x: 0, y: 0 },
        { x: 300, y: 400 },
        { x: 300, y: 900 },
      ]),
    ).toBe(1000);
  });

  it('area quantity applies the scale squared', () => {
    // 100x100 points at 0.1 ft/point = 10 ft x 10 ft = 100 SF.
    expect(computeMeasurementQuantity('area', square, 0.1)).toEqual({ quantity: 100, unit: 'SF' });
  });

  it('length quantity applies the scale once', () => {
    expect(
      computeMeasurementQuantity(
        'length',
        [
          { x: 0, y: 0 },
          { x: 500, y: 0 },
        ],
        0.05,
      ),
    ).toEqual({ quantity: 25, unit: 'LF' });
  });

  it('count quantity is the marker count, scale-independent', () => {
    expect(computeMeasurementQuantity('count', square, null)).toEqual({ quantity: 4, unit: 'ea' });
  });

  it('uncalibrated sheets produce no area/length quantities', () => {
    expect(computeMeasurementQuantity('area', square, null)).toBeNull();
    expect(
      computeMeasurementQuantity(
        'length',
        [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
        ],
        null,
      ),
    ).toBeNull();
  });

  it('too few points produce no quantity', () => {
    expect(
      computeMeasurementQuantity(
        'area',
        [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
        ],
        0.1,
      ),
    ).toBeNull();
    expect(computeMeasurementQuantity('length', [{ x: 0, y: 0 }], 0.1)).toBeNull();
    expect(computeMeasurementQuantity('count', [], 0.1)).toBeNull();
  });
});

describe('applyAssembly', () => {
  const lines: PlanTakeoffAssemblyLine[] = [
    { material: 'Floor tile', qtyPerUnit: 1, unit: 'SF', wastePercent: 10, unitPriceCents: 250 },
    { material: 'Thinset', qtyPerUnit: 0.02, unit: 'bag', wastePercent: 5, unitPriceCents: null },
  ];

  it('applies per-unit quantity and waste', () => {
    const out = applyAssembly(100, lines);
    expect(out[0]!.quantity).toBeCloseTo(110, 10);
    expect(out[0]!.amountCents).toBe(27_500);
    expect(out[1]!.quantity).toBeCloseTo(2.1, 10);
    // No price entered → no amount invented.
    expect(out[1]!.amountCents).toBeNull();
  });

  it('null measurement quantity yields null material quantities', () => {
    const out = applyAssembly(null, lines);
    expect(out.every((l) => l.quantity === null && l.amountCents === null)).toBe(true);
  });

  it('zero waste leaves the quantity exact', () => {
    const out = applyAssembly(50, [
      { material: 'Grout', qtyPerUnit: 0.1, unit: 'bag', wastePercent: 0, unitPriceCents: 900 },
    ]);
    expect(out[0]!.quantity).toBeCloseTo(5, 10);
    expect(out[0]!.amountCents).toBe(4500);
  });
});
