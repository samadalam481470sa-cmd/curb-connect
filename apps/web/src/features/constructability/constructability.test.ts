import { describe, expect, it } from 'vitest';
import {
  findingsLabel,
  matcherOrNull,
  parseGapDays,
  severityLabel,
  sideHasMatcher,
  sideLabel,
} from './constructability';

describe('constructability helpers', () => {
  it('parses entered gap days and keeps blanks missing', () => {
    expect(parseGapDays('0')).toBe(0);
    expect(parseGapDays('3')).toBe(3);
    expect(parseGapDays('')).toBeNull();
    expect(parseGapDays('-1')).toBeNull();
    expect(parseGapDays('1.5')).toBeNull();
  });

  it('trims matchers and keeps blanks null', () => {
    expect(matcherOrNull('  hvac ')).toBe('hvac');
    expect(matcherOrNull('   ')).toBeNull();
  });

  it('labels SOP sides from entered matchers only', () => {
    expect(sideHasMatcher({ trade: null, visitType: null, titleContains: null })).toBe(false);
    expect(sideHasMatcher({ trade: 'hvac', visitType: null, titleContains: null })).toBe(true);
    expect(sideLabel({ trade: 'hvac', visitType: 'Rough-in', titleContains: null })).toBe(
      'trade "hvac", visit type "Rough-in"',
    );
    expect(sideLabel({ trade: null, visitType: null, titleContains: null })).toBe(
      'no matchers entered',
    );
  });

  it('labels severities and finding counts plainly', () => {
    expect(severityLabel('hard')).toBe('Hard violation');
    expect(severityLabel('soft')).toBe('Soft flag');
    expect(findingsLabel(0)).toBe('No findings');
    expect(findingsLabel(1)).toBe('1 finding');
    expect(findingsLabel(4)).toBe('4 findings');
  });
});
