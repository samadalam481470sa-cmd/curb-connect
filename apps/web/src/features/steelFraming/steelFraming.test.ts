import { describe, expect, it } from 'vitest';
import { parsePercent, parsePounds, parseWholeNumber, progressLabel, quantityLabel } from './steelFraming';

describe('parsePounds', () => {
  it('parses entered pounds', () => {
    expect(parsePounds('120')).toBe(120);
    expect(parsePounds('120.5')).toBe(120.5);
    expect(parsePounds(' 0 ')).toBe(0);
  });

  it('keeps blank and invalid entries unset (never a guessed quantity)', () => {
    expect(parsePounds('')).toBeNull();
    expect(parsePounds('abc')).toBeNull();
    expect(parsePounds('-5')).toBeNull();
    expect(parsePounds('1.2345')).toBeNull();
  });
});

describe('parseWholeNumber / parsePercent', () => {
  it('parses days and percents, rejects the rest', () => {
    expect(parseWholeNumber('14')).toBe(14);
    expect(parseWholeNumber('1.5')).toBeNull();
    expect(parseWholeNumber('')).toBeNull();
    expect(parsePercent('7.5')).toBe(7.5);
    expect(parsePercent('101')).toBeNull();
    expect(parsePercent('')).toBeNull();
  });
});

describe('labels', () => {
  it('never shows a missing quantity as zero', () => {
    expect(quantityLabel(null, 'lb')).toBe('Not entered');
    expect(quantityLabel(120, 'lb')).toBe('120 lb');
    expect(progressLabel(null)).toBe('Insufficient data');
    expect(progressLabel(40)).toBe('40%');
  });
});
