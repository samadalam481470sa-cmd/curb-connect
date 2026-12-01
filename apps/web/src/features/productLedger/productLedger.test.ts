import { describe, expect, it } from 'vitest';
import {
  moneyLabel,
  parseMoneyToMinor,
  parseQuantity,
  quantityText,
  totalLabel,
} from './productLedger';

describe('parseMoneyToMinor', () => {
  it('parses exact dollar entries including negatives for credits', () => {
    expect(parseMoneyToMinor('12.50')).toBe(1250);
    expect(parseMoneyToMinor('$1,200')).toBe(120_000);
    expect(parseMoneyToMinor('-300.25')).toBe(-30_025);
    expect(parseMoneyToMinor('0')).toBe(0);
  });

  it('keeps blank and invalid entries null (not entered)', () => {
    expect(parseMoneyToMinor('')).toBeNull();
    expect(parseMoneyToMinor('  ')).toBeNull();
    expect(parseMoneyToMinor('abc')).toBeNull();
    expect(parseMoneyToMinor('12.345')).toBeNull();
  });
});

describe('parseQuantity', () => {
  it('parses decimal quantities and rejects negatives', () => {
    expect(parseQuantity('42')).toBe(42);
    expect(parseQuantity('3.5')).toBe(3.5);
    expect(parseQuantity('-1')).toBeNull();
    expect(parseQuantity('')).toBeNull();
  });
});

describe('labels stay honest', () => {
  it('never renders a missing price as $0', () => {
    expect(moneyLabel(null)).toBe('Price missing');
    expect(moneyLabel(undefined)).toBe('Price missing');
    expect(moneyLabel(0)).toBe('$0.00');
    expect(moneyLabel(1250)).toBe('$12.50');
  });

  it('labels unknown and partial totals', () => {
    expect(totalLabel(null, 2)).toBe('Insufficient data');
    expect(totalLabel(100_000, 0)).toBe('$1,000.00');
    expect(totalLabel(100_000, 1)).toContain('partial');
  });

  it('renders quantities with units', () => {
    expect(quantityText(42, 'yd3')).toBe('42 yd3');
    expect(quantityText(null, 'yd3')).toBe('—');
  });
});
