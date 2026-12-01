import { describe, expect, it } from 'vitest';
import {
  parseDecimal,
  parsePriceToMinor,
  parseWastePercent,
  priceLabel,
  quantityLabel,
  stillNeededLabel,
} from './drywall';

describe('drywall helpers', () => {
  it('parses entered decimals and keeps blanks null', () => {
    expect(parseDecimal('9')).toBe(9);
    expect(parseDecimal('32.5')).toBe(32.5);
    expect(parseDecimal('')).toBeNull();
    expect(parseDecimal('abc')).toBeNull();
    expect(parseDecimal('0')).toBeNull();
  });

  it('parses waste percent within range only', () => {
    expect(parseWastePercent('10')).toBe(10);
    expect(parseWastePercent('7.5')).toBe(7.5);
    expect(parseWastePercent('150')).toBeNull();
    expect(parseWastePercent('')).toBeNull();
  });

  it('parses dollar prices to exact minor units', () => {
    expect(parsePriceToMinor('12.50')).toBe(1250);
    expect(parsePriceToMinor('$1,200')).toBe(120000);
    expect(parsePriceToMinor('')).toBeNull();
    expect(parsePriceToMinor('12.345')).toBeNull();
  });

  it('labels missing values honestly', () => {
    expect(quantityLabel(null, 'sheet')).toBe('Missing input');
    expect(quantityLabel(34, 'sheet')).toBe('34 sheet');
    expect(priceLabel(null)).toBe('Price missing');
    expect(priceLabel(1200)).toBe('$12.00');
    expect(stillNeededLabel(null, 'sheet')).toBe('Insufficient data');
    expect(stillNeededLabel(22, 'sheet')).toBe('22 sheet');
  });
});
