// Spec-check unit tests (0124). SAMPLE values only.
import { describe, expect, it } from 'vitest';
import { isOutOfSpec, sourceLabel, specChecks, type MixSpec } from './specCheck';

const SPEC: MixSpec = {
  targetSlumpIn: 4,
  slumpToleranceIn: 1,
  airMinPct: 4,
  airMaxPct: 7,
  tempMinF: 50,
  tempMaxF: 90,
  unitWeightTargetLbFt3: 145,
  unitWeightToleranceLbFt3: 3,
};

const NO_SPEC: MixSpec = {
  targetSlumpIn: null,
  slumpToleranceIn: null,
  airMinPct: null,
  airMaxPct: null,
  tempMinF: null,
  tempMaxF: null,
  unitWeightTargetLbFt3: null,
  unitWeightToleranceLbFt3: null,
};

describe('spec checks (SAMPLE)', () => {
  it('flags slump outside target ± tolerance', () => {
    const checks = specChecks({ concreteTempF: 70, slumpIn: 6.5, airContentPct: 5.5, unitWeightLbFt3: 146 }, SPEC);
    expect(checks.find((c) => c.property === 'slump')?.status).toBe('out_of_spec');
    expect(isOutOfSpec(checks)).toBe(true);
  });

  it('passes values inside entered ranges', () => {
    const checks = specChecks({ concreteTempF: 70, slumpIn: 4.25, airContentPct: 5.5, unitWeightLbFt3: 146 }, SPEC);
    expect(checks.every((c) => c.status === 'in_spec')).toBe(true);
    expect(isOutOfSpec(checks)).toBe(false);
  });

  it('missing spec is "no spec entered", never a default pass', () => {
    const checks = specChecks({ concreteTempF: 70, slumpIn: 4, airContentPct: 5, unitWeightLbFt3: 145 }, NO_SPEC);
    expect(checks.every((c) => c.status === 'no_spec_entered')).toBe(true);
    expect(isOutOfSpec(checks)).toBe(false);
  });

  it('missing value is "not measured" when a spec exists', () => {
    const checks = specChecks({ concreteTempF: null, slumpIn: null, airContentPct: null, unitWeightLbFt3: null }, SPEC);
    expect(checks.every((c) => c.status === 'not_measured')).toBe(true);
  });

  it('boundary values are in spec', () => {
    const checks = specChecks({ concreteTempF: 90, slumpIn: 5, airContentPct: 7, unitWeightLbFt3: 148 }, SPEC);
    expect(checks.every((c) => c.status === 'in_spec')).toBe(true);
  });

  it('estimate source label never reads as a measurement', () => {
    expect(sourceLabel('estimate')).toContain('not a measurement');
    expect(sourceLabel('entered_test')).toBe('entered test');
    expect(sourceLabel('sensor')).toBe('sensor');
  });
});
