import { describe, expect, it } from 'vitest';
import type { DrywallInputs, StudioRoom } from '@fieldline/contracts';
import {
  computeEstimate,
  computeInventory,
  deliveryFlags,
  matchPoLineMaterial,
  roomSources,
} from './logic';

const fullInputs: DrywallInputs = {
  wallHeightFt: 9,
  includeCeilings: true,
  boardSheetSqFt: 32,
  boardUnit: 'sheet',
  compoundCoverageSqFtPerUnit: 100,
  compoundUnit: 'bucket',
  framingPieceLengthFt: 10,
  framingUnit: 'stud',
  studSpacingIn: 16,
  wastePercent: 10,
  boardUnitPriceMinor: 1200,
  compoundUnitPriceMinor: 1800,
  framingUnitPriceMinor: 500,
};

const rooms: StudioRoom[] = [
  { id: 'r1', name: 'Living', kind: 'living', level: 1, x: 0, y: 0, w: 10, h: 12 },
  { id: 'r2', name: 'Bed', kind: 'bedroom', level: 1, x: 10, y: 0, w: 10, h: 10 },
];

describe('roomSources', () => {
  it('computes perimeter, floor, wall and ceiling areas from stored rectangles', () => {
    const sources = roomSources(rooms, 9, true);
    expect(sources[0]).toMatchObject({ perimeterFt: 44, floorAreaSqFt: 120, wallAreaSqFt: 396, ceilingAreaSqFt: 120 });
    expect(sources[1]).toMatchObject({ perimeterFt: 40, floorAreaSqFt: 100, wallAreaSqFt: 360, ceilingAreaSqFt: 100 });
  });

  it('keeps wall area null when height was not entered', () => {
    const sources = roomSources(rooms, null, false);
    expect(sources[0]!.wallAreaSqFt).toBeNull();
    expect(sources[0]!.ceilingAreaSqFt).toBeNull();
  });
});

describe('computeEstimate', () => {
  it('computes board, compound and framing from rooms with entered waste', () => {
    const sources = roomSources(rooms, 9, true);
    const { results, missingInputs } = computeEstimate(fullInputs, sources, []);
    // board area = (396+120) + (360+100) = 976; with 10% waste / 32 = 33.55 -> 34
    expect(results.boardAreaSqFt).toBe(976);
    expect(results.wallLengthFt).toBe(84);
    const board = results.lines.find((l) => l.materialKey === 'board')!;
    expect(board.quantity).toBe(34);
    expect(board.totalMinor).toBe(34 * 1200);
    const compound = results.lines.find((l) => l.materialKey === 'compound')!;
    expect(compound.quantity).toBe(11); // 976*1.1/100 = 10.736 -> 11
    const framing = results.lines.find((l) => l.materialKey === 'framing')!;
    expect(framing.quantity).toBe(10); // 84*1.1/10 = 9.24 -> 10
    expect(missingInputs).toEqual([]);
    expect(results.fullyPriced).toBe(true);
  });

  it('names missing inputs and nulls quantities instead of inventing values', () => {
    const inputs: DrywallInputs = {
      ...fullInputs,
      wallHeightFt: null,
      boardSheetSqFt: null,
      boardUnitPriceMinor: null,
      wastePercent: null,
    };
    const sources = roomSources(rooms, null, true);
    const { results, missingInputs } = computeEstimate(inputs, sources, []);
    expect(results.boardAreaSqFt).toBeNull();
    const board = results.lines.find((l) => l.materialKey === 'board')!;
    expect(board.quantity).toBeNull();
    expect(board.totalMinor).toBeNull();
    expect(missingInputs).toContain('Wall height (ft)');
    expect(missingInputs).toContain('Board sheet size (sq ft per sheet)');
    expect(missingInputs).toContain('Board unit price');
    // Framing still computes from perimeters without waste.
    const framing = results.lines.find((l) => l.materialKey === 'framing')!;
    expect(framing.quantity).toBe(9); // 84/10 = 8.4 -> 9
  });

  it('adds takeoff area and length quantities and flags uncalibrated ones', () => {
    const { results, missingInputs } = computeEstimate(fullInputs, [], [
      { measurementId: '11111111-1111-4111-8111-111111111111', label: 'Walls A', kind: 'area', unit: 'SF', quantity: 320, trade: 'drywall' },
      { measurementId: '22222222-2222-4222-8222-222222222222', label: 'Run B', kind: 'length', unit: 'LF', quantity: 50, trade: null },
      { measurementId: '33333333-3333-4333-8333-333333333333', label: 'Walls C', kind: 'area', unit: 'SF', quantity: null, trade: null },
    ]);
    expect(results.boardAreaSqFt).toBe(320);
    expect(results.wallLengthFt).toBe(50);
    expect(missingInputs.some((m) => m.includes('Walls C'))).toBe(true);
  });

  it('requires rooms or measurements', () => {
    const { missingInputs } = computeEstimate(fullInputs, [], []);
    expect(missingInputs.some((m) => m.includes('House Studio rooms'))).toBe(true);
  });
});

describe('inventory', () => {
  it('matches PO lines by keyword and unit; receipts count on site', () => {
    const sources = roomSources(rooms, 9, true);
    const { results } = computeEstimate(fullInputs, sources, []);
    const inv = computeInventory(
      results,
      [
        { supplierOrderId: 'o1', supplierName: 'Acme', reference: 'PO-1', label: 'Gypsum board 4x8', quantity: 20, unit: 'sheet' },
        { supplierOrderId: 'o1', supplierName: 'Acme', reference: 'PO-1', label: 'Joint compound bucket', quantity: 5, unit: 'bucket' },
        { supplierOrderId: 'o2', supplierName: 'Acme', reference: 'PO-2', label: 'Screws box', quantity: 3, unit: 'box' },
        { supplierOrderId: 'o2', supplierName: 'Acme', reference: 'PO-2', label: 'Metal stud 10ft', quantity: 40, unit: 'piece' },
      ],
      [{ materialKey: 'board', quantity: 12, unit: 'sheet' }],
    );
    const board = inv.lines.find((l) => l.materialKey === 'board')!;
    expect(board).toMatchObject({ needed: 34, ordered: 20, onSite: 12, stillNeeded: 22 });
    const framing = inv.lines.find((l) => l.materialKey === 'framing')!;
    expect(framing.ordered).toBe(0); // unit mismatch never converted
    expect(inv.unmatchedPoLines.map((l) => l.label)).toContain('Screws box');
    expect(inv.unmatchedPoLines.map((l) => l.label)).toContain('Metal stud 10ft');
    expect(inv.notes.some((n) => n.includes('never converted'))).toBe(true);
  });

  it('still-needed is null when the estimate quantity is unknown', () => {
    const sources = roomSources(rooms, null, true);
    const { results } = computeEstimate({ ...fullInputs, wallHeightFt: null }, sources, []);
    const inv = computeInventory(results, [], []);
    expect(inv.lines.find((l) => l.materialKey === 'board')!.stillNeeded).toBeNull();
  });
});

describe('matchPoLineMaterial', () => {
  it('matches plain keywords and returns null otherwise', () => {
    expect(matchPoLineMaterial('1/2in drywall sheet')).toBe('board');
    expect(matchPoLineMaterial('All-purpose joint mud')).toBe('compound');
    expect(matchPoLineMaterial('Metal stud 3-5/8')).toBe('framing');
    expect(matchPoLineMaterial('Paint primer')).toBeNull();
  });
});

describe('deliveryFlags', () => {
  const task = { title: 'Hang board', startsOn: '2026-12-10', endsOn: '2026-12-14', status: 'not_started' };
  it('flags delivery before the crew task starts', () => {
    expect(deliveryFlags('2026-12-08', task, 'planned')[0]).toContain('before');
  });
  it('flags delivery after the task ends', () => {
    expect(deliveryFlags('2026-12-20', task, 'planned')[0]).toContain('after');
  });
  it('is clean inside the window and flags missing task links', () => {
    expect(deliveryFlags('2026-12-11', task, 'planned')).toEqual([]);
    expect(deliveryFlags('2026-12-11', null, 'planned')[0]).toContain('No schedule task');
  });
});
