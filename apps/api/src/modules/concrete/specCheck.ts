// Concrete quality spec checks (0124). Pure logic: compares entered/sensor
// measurements against contractor-entered mix spec ranges. Missing spec =
// "no spec entered" (never a default pass); missing value = "not measured".
// Nothing is defaulted or invented.

export interface MixSpec {
  targetSlumpIn: number | null;
  slumpToleranceIn: number | null;
  airMinPct: number | null;
  airMaxPct: number | null;
  tempMinF: number | null;
  tempMaxF: number | null;
  unitWeightTargetLbFt3: number | null;
  unitWeightToleranceLbFt3: number | null;
}

export interface MeasurementValues {
  concreteTempF: number | null;
  slumpIn: number | null;
  airContentPct: number | null;
  unitWeightLbFt3: number | null;
}

export type SpecProperty = 'slump' | 'air_content' | 'concrete_temp' | 'unit_weight';
export type SpecStatus = 'in_spec' | 'out_of_spec' | 'no_spec_entered' | 'not_measured';

export interface SpecCheck {
  property: SpecProperty;
  status: SpecStatus;
  detail: string;
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, ''));

function rangeCheck(
  property: SpecProperty,
  label: string,
  unit: string,
  value: number | null,
  min: number | null,
  max: number | null,
): SpecCheck {
  if (min == null && max == null) {
    return { property, status: 'no_spec_entered', detail: `No ${label} spec range entered on the mix design.` };
  }
  if (value == null) return { property, status: 'not_measured', detail: `${label} was not measured.` };
  if (min != null && value < min) {
    return { property, status: 'out_of_spec', detail: `${label} ${fmt(value)} ${unit} is below the entered minimum ${fmt(min)} ${unit}.` };
  }
  if (max != null && value > max) {
    return { property, status: 'out_of_spec', detail: `${label} ${fmt(value)} ${unit} is above the entered maximum ${fmt(max)} ${unit}.` };
  }
  return { property, status: 'in_spec', detail: `${label} ${fmt(value)} ${unit} is within the entered range.` };
}

function toleranceCheck(
  property: SpecProperty,
  label: string,
  unit: string,
  value: number | null,
  target: number | null,
  tolerance: number | null,
): SpecCheck {
  if (target == null || tolerance == null) {
    return { property, status: 'no_spec_entered', detail: `No ${label} target/tolerance entered on the mix design.` };
  }
  return rangeCheck(property, label, unit, value, target - tolerance, target + tolerance);
}

export function specChecks(values: MeasurementValues, spec: MixSpec): SpecCheck[] {
  return [
    toleranceCheck('slump', 'Slump', 'in', values.slumpIn, spec.targetSlumpIn, spec.slumpToleranceIn),
    rangeCheck('air_content', 'Air content', '%', values.airContentPct, spec.airMinPct, spec.airMaxPct),
    rangeCheck('concrete_temp', 'Concrete temperature', '°F', values.concreteTempF, spec.tempMinF, spec.tempMaxF),
    toleranceCheck(
      'unit_weight',
      'Unit weight',
      'lb/ft³',
      values.unitWeightLbFt3,
      spec.unitWeightTargetLbFt3,
      spec.unitWeightToleranceLbFt3,
    ),
  ];
}

export function isOutOfSpec(checks: readonly SpecCheck[]): boolean {
  return checks.some((c) => c.status === 'out_of_spec');
}

/** Human source label — estimates are never presented as measured values. */
export function sourceLabel(source: 'entered_test' | 'sensor' | 'estimate'): string {
  return source === 'entered_test' ? 'entered test' : source === 'sensor' ? 'sensor' : 'estimate (not a measurement)';
}
