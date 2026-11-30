import { describe, expect, it } from 'vitest';
import { parseBudgetMinor, parseZips } from './ads';

describe('parseBudgetMinor', () => {
  it('parses whole and decimal dollars into minor units', () => {
    expect(parseBudgetMinor('25')).toBe(2500);
    expect(parseBudgetMinor('25.5')).toBe(2550);
    expect(parseBudgetMinor('25.50')).toBe(2550);
    expect(parseBudgetMinor(' 10.99 ')).toBe(1099);
  });

  it('keeps blank and invalid entries unset (never a guessed budget)', () => {
    expect(parseBudgetMinor('')).toBeNull();
    expect(parseBudgetMinor('   ')).toBeNull();
    expect(parseBudgetMinor('abc')).toBeNull();
    expect(parseBudgetMinor('-5')).toBeNull();
    expect(parseBudgetMinor('0')).toBeNull();
    expect(parseBudgetMinor('1.234')).toBeNull();
  });
});

describe('parseZips', () => {
  it('splits comma and space separated ZIPs', () => {
    expect(parseZips('75001, 75002')).toEqual(['75001', '75002']);
    expect(parseZips('75001 75002 75003')).toEqual(['75001', '75002', '75003']);
  });

  it('drops entries that are not 5-digit ZIPs', () => {
    expect(parseZips('75001, abc, 1234, 75002')).toEqual(['75001', '75002']);
    expect(parseZips('')).toEqual([]);
  });
});
