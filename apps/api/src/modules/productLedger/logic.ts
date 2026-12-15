// Product Ledger pure logic: line math, version totals, seeding from
// stored estimate revisions and job-cost budgets, change-order
// application, plan-change diffing, cost recompute, the approval
// content hash, and CSV export. No I/O — the routes feed it rows and
// the unit tests pin the math.
//
// Honesty rules: a quantity or price that was never entered stays
// null; an amount is computed only from entered inputs; a total over
// unpriced lines is partial and says how many lines are unpriced.
import { createHash } from 'node:crypto';
import type {
  BudgetLineConfidence,
  BudgetLineKind,
  BudgetLineSource,
  LedgerChangeOrderAdjustment,
} from '@fieldline/contracts';

export interface LedgerLineInput {
  costCode: string;
  division: string | null;
  trade: string | null;
  label: string;
  kind: BudgetLineKind;
  quantity: number | null;
  unit: string | null;
  unitPriceMinor: number | null;
  /** Entered lump sum (allowances); used when quantity × price is unavailable. */
  amountMinor: number | null;
  sourceType: BudgetLineSource;
  sourceId: string | null;
  sourceLabel: string | null;
  confidence: BudgetLineConfidence;
  sortOrder: number;
}

/** Exact qty × unit price, rounded half-up; qty never floats (1.005 × 100 = 101, not 100). */
function qtyTimesMinor(qty: number, unitPriceMinor: number): number {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(qty));
  if (!match || !Number.isFinite(qty)) return Math.round(qty * unitPriceMinor);
  const fraction = match[3] ?? '';
  const exponent = Number(match[4] ?? 0) - fraction.length;
  let numerator = BigInt(match[2]! + fraction) * BigInt(Math.trunc(unitPriceMinor));
  let denominator = 1n;
  if (exponent >= 0) numerator *= 10n ** BigInt(exponent);
  else denominator *= 10n ** BigInt(-exponent);
  const negative = (match[1] === '-') !== numerator < 0n;
  const abs = numerator < 0n ? -numerator : numerator;
  const rounded = (abs * 2n + denominator) / (denominator * 2n);
  return Number(negative ? -rounded : rounded);
}

/** Exact (a - b) × unit price, rounded half-up, with a and b read as entered decimals. */
function qtyDifferenceTimesMinor(a: number, b: number, unitPriceMinor: number): number {
  const parse = (v: number): [bigint, number] => {
    const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(v));
    if (!match) return [0n, 0];
    const fraction = match[3] ?? '';
    const coeff = BigInt(match[2]! + fraction) * (match[1] === '-' ? -1n : 1n);
    return [coeff, Number(match[4] ?? 0) - fraction.length];
  };
  const [ac, ae] = parse(a);
  const [bc, be] = parse(b);
  const minExp = Math.min(ae, be);
  const diff = ac * 10n ** BigInt(ae - minExp) - bc * 10n ** BigInt(be - minExp);
  let numerator = diff * BigInt(Math.trunc(unitPriceMinor));
  let denominator = 1n;
  if (minExp >= 0) numerator *= 10n ** BigInt(minExp);
  else denominator *= 10n ** BigInt(-minExp);
  const negative = numerator < 0n;
  const abs = negative ? -numerator : numerator;
  const rounded = (abs * 2n + denominator) / (denominator * 2n);
  return Number(negative ? -rounded : rounded);
}

/** Exact decimal dollars (string or number) to minor units, rounded half-up. */
function decimalDollarsToMinor(value: string | number): number | null {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value).trim());
  if (!match) return null;
  const fraction = match[3] ?? '';
  const exponent = Number(match[4] ?? 0) - fraction.length + 2;
  let numerator = BigInt(match[2]! + fraction);
  let denominator = 1n;
  if (exponent >= 0) numerator *= 10n ** BigInt(exponent);
  else denominator *= 10n ** BigInt(-exponent);
  const abs = numerator;
  const rounded = (abs * 2n + denominator) / (denominator * 2n);
  return Number(match[1] === '-' ? -rounded : rounded);
}

/** quantity × unit price in minor units, rounded to the cent; null when an input is missing. */
export function computeLineAmount(
  quantity: number | null,
  unitPriceMinor: number | null,
  lumpSumMinor: number | null,
): number | null {
  if (quantity !== null && unitPriceMinor !== null) {
    return qtyTimesMinor(quantity, unitPriceMinor);
  }
  return lumpSumMinor;
}

/** Confidence for an amount: missing when there is no amount at all. */
export function lineConfidence(
  amountMinor: number | null,
  sourceType: BudgetLineSource,
): BudgetLineConfidence {
  if (amountMinor === null) return 'missing';
  if (sourceType === 'takeoff') return 'takeoff';
  if (sourceType === 'estimate') return 'estimate';
  return 'entered';
}

export interface VersionTotals {
  /** Sum of priced lines; null when no line is priced. */
  totalMinor: number | null;
  unpricedLineCount: number;
  lineCount: number;
}

export function versionTotals(lines: readonly { amountMinor: number | null }[]): VersionTotals {
  let total: number | null = null;
  let unpriced = 0;
  for (const line of lines) {
    if (line.amountMinor === null) {
      unpriced += 1;
    } else {
      total = (total ?? 0) + line.amountMinor;
    }
  }
  return { totalMinor: total, unpricedLineCount: unpriced, lineCount: lines.length };
}

// ---------------------------------------------------------------- seeding

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const asNumber = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  if (typeof v === 'bigint') return Number(v);
  return null;
};

const asString = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : null;

/** Decimal string ("3744.00") or minor units from a pricing Money-shaped value. */
function moneyToMinor(v: unknown): number | null {
  const rec = asRecord(v);
  if (!rec) {
    // Priced engine lines carry extended.base as a decimal dollar string
    // ("1234.56"); that is dollars, so it converts ×100 to minor units.
    if (typeof v === 'string' && v.trim() !== '') return decimalDollarsToMinor(v);
    if (typeof v === 'number' && Number.isFinite(v)) return decimalDollarsToMinor(v);
    return null;
  }
  const minor = asNumber(rec['minor']);
  if (minor !== null) return Math.round(minor);
  const amount = rec['amount'];
  if (typeof amount === 'string' || typeof amount === 'number') {
    return decimalDollarsToMinor(amount);
  }
  return null;
}

export interface SeedResult {
  lines: LedgerLineInput[];
  /** Lines that could not be read as budget lines (counted, never guessed). */
  skipped: number;
}

/**
 * Seed budget lines from a stored estimate revision's `lines` JSON.
 * Handles the shapes Field Pro writes: studio lines
 * ({systemId, label, amountMinor}), priced engine lines
 * ({code, description, quantity:{base}, unitRate:{base},
 * extended:{base: Money}, unit, status}) and plain
 * ({label|description, amountMinor|totalMinor, quantity?, unit?}).
 * Unpriced engine lines keep a null amount — never a made-up price.
 */
export function seedFromRevisionLines(raw: unknown): SeedResult {
  const lines: LedgerLineInput[] = [];
  let skipped = 0;
  if (!Array.isArray(raw)) return { lines, skipped };
  raw.forEach((item, index) => {
    const rec = asRecord(item);
    if (!rec) {
      skipped += 1;
      return;
    }
    const label =
      asString(rec['label']) ?? asString(rec['description']) ?? asString(rec['name']);
    if (!label) {
      skipped += 1;
      return;
    }
    const costCode =
      asString(rec['costCode']) ??
      asString(rec['systemId']) ??
      asString(rec['code']) ??
      `EST-${index + 1}`;
    const division = asString(rec['division']) ?? asString(rec['phase']);
    const trade = asString(rec['trade']) ?? asString(rec['category']);
    const unit = asString(rec['unit']);

    // Studio lines: amountMinor is already minor units.
    let amountMinor = asNumber(rec['amountMinor']) ?? asNumber(rec['totalMinor']);
    let quantity = asNumber(rec['quantity']);
    let unitPriceMinor = asNumber(rec['unitPriceMinor']) ?? asNumber(rec['unitRateMinor']);

    // Priced engine lines: per-scenario maps; the base scenario is the budget basis.
    const extended = asRecord(rec['extended']);
    if (amountMinor === null && extended) {
      amountMinor = moneyToMinor(extended['base']);
    }
    const qtyMap = asRecord(rec['quantity']);
    if (quantity === null && qtyMap) quantity = asNumber(qtyMap['base']);
    const rateMap = asRecord(rec['unitRate']);
    if (unitPriceMinor === null && rateMap) {
      const rate = asNumber(rateMap['base']);
      if (rate !== null) unitPriceMinor = decimalDollarsToMinor(rate);
    }

    const amount = computeLineAmount(quantity, unitPriceMinor, amountMinor);
    lines.push({
      costCode: costCode.slice(0, 24),
      division,
      trade,
      label,
      kind: 'work',
      quantity,
      unit,
      unitPriceMinor,
      amountMinor: amount,
      sourceType: 'estimate',
      sourceId: null,
      sourceLabel: 'Estimate revision',
      confidence: lineConfidence(amount, 'estimate'),
      sortOrder: index,
    });
  });
  return { lines, skipped };
}

/** Seed budget lines from existing job-cost budget rows (cost code + entered budget). */
export function seedFromJobCostBudgets(
  rows: readonly { costCode: string; label: string; budgetMinor: number }[],
): SeedResult {
  return {
    lines: rows.map((r, index) => ({
      costCode: r.costCode,
      division: null,
      trade: null,
      label: r.label,
      kind: 'work' as const,
      quantity: null,
      unit: null,
      unitPriceMinor: null,
      amountMinor: r.budgetMinor,
      sourceType: 'job_cost' as const,
      sourceId: null,
      sourceLabel: 'Job cost budget',
      confidence: 'entered' as const,
      sortOrder: index,
    })),
    skipped: 0,
  };
}

// ---------------------------------------------------------------- change orders

export interface AppliedLine extends LedgerLineInput {
  /** True when this line was created by the change order. */
  createdByChangeOrder: boolean;
}

export type ApplyAdjustmentsResult =
  | { ok: true; lines: AppliedLine[]; totalDeltaMinor: number }
  | { ok: false; reason: string };

/**
 * Apply change-order adjustments to a copy of the current lines.
 * Matching is by cost code (first match). A delta on an unpriced line
 * is refused — there is no stored amount to change; use setAmountMinor
 * instead. A result below zero is refused. Adjustments with quantity
 * and unit price recompute the amount from those entered inputs.
 */
export function applyAdjustments(
  current: readonly LedgerLineInput[],
  adjustments: readonly LedgerChangeOrderAdjustment[],
): ApplyAdjustmentsResult {
  const lines: AppliedLine[] = current.map((l) => ({ ...l, createdByChangeOrder: false }));
  let totalDeltaMinor = 0;

  for (const adj of adjustments) {
    const idx = lines.findIndex((l) => l.costCode === adj.costCode);
    if (idx === -1) {
      // New line from the change order.
      const label = adj.label?.trim();
      if (!label) {
        return {
          ok: false,
          reason: `Cost code ${adj.costCode} is not in the budget and the adjustment has no label for a new line.`,
        };
      }
      const quantity = adj.quantity ?? null;
      const unitPriceMinor = adj.unitPriceMinor ?? null;
      const amount = computeLineAmount(quantity, unitPriceMinor, adj.setAmountMinor ?? null);
      if (amount === null && adj.amountDeltaMinor !== undefined) {
        return {
          ok: false,
          reason: `New line ${adj.costCode} ("${label}") uses a delta but has no quantity × price or set amount to apply it to.`,
        };
      }
      const finalAmount = amount;
      lines.push({
        costCode: adj.costCode,
        division: adj.division ?? null,
        trade: adj.trade ?? null,
        label,
        kind: adj.kind ?? 'work',
        quantity,
        unit: adj.unit ?? null,
        unitPriceMinor,
        amountMinor: finalAmount,
        sourceType: 'change_order',
        sourceId: null,
        sourceLabel: 'Change order',
        confidence: lineConfidence(finalAmount, 'change_order'),
        sortOrder: lines.length,
        createdByChangeOrder: true,
      });
      totalDeltaMinor += finalAmount ?? 0;
      continue;
    }

    const line = lines[idx]!;
    const before = line.amountMinor;
    const next: AppliedLine = { ...line };
    if (adj.quantity !== undefined && adj.quantity !== null) next.quantity = adj.quantity;
    if (adj.unit !== undefined && adj.unit !== null) next.unit = adj.unit;
    if (adj.unitPriceMinor !== undefined && adj.unitPriceMinor !== null) {
      next.unitPriceMinor = adj.unitPriceMinor;
    }
    if (adj.label?.trim()) next.label = adj.label.trim();
    if (adj.division !== undefined) next.division = adj.division;
    if (adj.trade !== undefined) next.trade = adj.trade;
    if (adj.kind !== undefined) next.kind = adj.kind;

    if (adj.setAmountMinor !== undefined) {
      next.amountMinor = adj.setAmountMinor;
    } else if (
      (adj.quantity !== undefined && adj.quantity !== null) ||
      (adj.unitPriceMinor !== undefined && adj.unitPriceMinor !== null)
    ) {
      next.amountMinor = computeLineAmount(next.quantity, next.unitPriceMinor, before);
      if (adj.amountDeltaMinor !== undefined && next.amountMinor !== null) {
        next.amountMinor += adj.amountDeltaMinor;
      }
    } else if (adj.amountDeltaMinor !== undefined) {
      if (before === null) {
        return {
          ok: false,
          reason: `Line ${line.costCode} ("${line.label}") has no price yet, so a delta cannot be applied. Set the full amount on the change order instead.`,
        };
      }
      next.amountMinor = before + adj.amountDeltaMinor;
    }

    if (next.amountMinor !== null && next.amountMinor < 0) {
      return {
        ok: false,
        reason: `Line ${line.costCode} ("${line.label}") would go below zero. Reduce the credit or split the change order.`,
      };
    }
    next.sourceType = 'change_order';
    next.sourceLabel = 'Change order';
    next.confidence = lineConfidence(next.amountMinor, 'change_order');
    lines[idx] = next;
    totalDeltaMinor += (next.amountMinor ?? 0) - (before ?? 0);
  }

  return { ok: true, lines, totalDeltaMinor };
}

/**
 * The change-order total delta implied by adjustments against current lines
 * (for the CO row). This simulates applyAdjustments sequentially, so the
 * recorded CO amount equals the delta applying it produces: a later
 * set-amount or quantity × price adjustment replaces an earlier delta on
 * the same line instead of stacking on top of it, and a quantity-only or
 * price-only adjustment recomputes from the line's stored other input.
 */
export function adjustmentsDelta(
  current: readonly {
    costCode: string;
    amountMinor: number | null;
    quantity?: number | null;
    unitPriceMinor?: number | null;
  }[],
  adjustments: readonly LedgerChangeOrderAdjustment[],
): number {
  interface State {
    amountMinor: number | null;
    quantity: number | null;
    unitPriceMinor: number | null;
  }
  const states = new Map<string, State>();
  for (const line of current) {
    if (!states.has(line.costCode)) {
      states.set(line.costCode, {
        amountMinor: line.amountMinor,
        quantity: line.quantity ?? null,
        unitPriceMinor: line.unitPriceMinor ?? null,
      });
    }
  }
  let total = 0;
  for (const adj of adjustments) {
    const existing = states.get(adj.costCode);
    if (!existing) {
      const amount = computeLineAmount(
        adj.quantity ?? null,
        adj.unitPriceMinor ?? null,
        adj.setAmountMinor ?? null,
      );
      // A delta with nothing to apply it to is refused by applyAdjustments;
      // the CO row still records the entered delta so it is not lost.
      total += amount ?? adj.amountDeltaMinor ?? 0;
      states.set(adj.costCode, {
        amountMinor: amount,
        quantity: adj.quantity ?? null,
        unitPriceMinor: adj.unitPriceMinor ?? null,
      });
      continue;
    }
    const before = existing.amountMinor;
    const next: State = { ...existing };
    if (adj.quantity !== undefined && adj.quantity !== null) next.quantity = adj.quantity;
    if (adj.unitPriceMinor !== undefined && adj.unitPriceMinor !== null) {
      next.unitPriceMinor = adj.unitPriceMinor;
    }
    if (adj.setAmountMinor !== undefined) {
      next.amountMinor = adj.setAmountMinor;
    } else if (
      (adj.quantity !== undefined && adj.quantity !== null) ||
      (adj.unitPriceMinor !== undefined && adj.unitPriceMinor !== null)
    ) {
      next.amountMinor = computeLineAmount(next.quantity, next.unitPriceMinor, before);
      if (adj.amountDeltaMinor !== undefined && next.amountMinor !== null) {
        next.amountMinor += adj.amountDeltaMinor;
      }
    } else if (adj.amountDeltaMinor !== undefined) {
      next.amountMinor = before === null ? null : before + adj.amountDeltaMinor;
      if (before === null) total += adj.amountDeltaMinor;
    }
    if (!(adj.amountDeltaMinor !== undefined && before === null && adj.setAmountMinor === undefined &&
      adj.quantity == null && adj.unitPriceMinor == null)) {
      total += (next.amountMinor ?? 0) - (before ?? 0);
    }
    states.set(adj.costCode, next);
  }
  return total;
}

// ---------------------------------------------------------------- plan changes

export interface MeasurementNow {
  id: string;
  label: string;
  status: string;
  quantity: number | null;
  unit: string;
}

export interface PlanChangeLine {
  lineId: string;
  costCode: string;
  label: string;
  measurementId: string | null;
  measurementLabel: string | null;
  budgetedQuantity: number | null;
  currentQuantity: number | null;
  unit: string | null;
  state: 'quantity_changed' | 'measurement_inactive' | 'quantity_now_unknown';
  suggestedDeltaMinor: number | null;
}

/**
 * Compare takeoff-linked budget lines against the stored measurements
 * as they are now. Only active measurements count; a quantity that
 * became unmeasurable (uncalibrated sheet) is flagged, never guessed.
 */
export function planChanges(
  lines: readonly {
    id: string;
    costCode: string;
    label: string;
    quantity: number | null;
    unit: string | null;
    unitPriceMinor: number | null;
    sourceType: string;
    sourceId: string | null;
  }[],
  measurementsById: ReadonlyMap<string, MeasurementNow>,
): PlanChangeLine[] {
  const changes: PlanChangeLine[] = [];
  for (const line of lines) {
    if (line.sourceType !== 'takeoff' || !line.sourceId) continue;
    const m = measurementsById.get(line.sourceId);
    if (!m || m.status !== 'active') {
      changes.push({
        lineId: line.id,
        costCode: line.costCode,
        label: line.label,
        measurementId: line.sourceId,
        measurementLabel: m?.label ?? null,
        budgetedQuantity: line.quantity,
        currentQuantity: null,
        unit: line.unit,
        state: 'measurement_inactive',
        suggestedDeltaMinor: null,
      });
      continue;
    }
    if (m.quantity === null) {
      if (line.quantity !== null) {
        changes.push({
          lineId: line.id,
          costCode: line.costCode,
          label: line.label,
          measurementId: m.id,
          measurementLabel: m.label,
          budgetedQuantity: line.quantity,
          currentQuantity: null,
          unit: line.unit,
          state: 'quantity_now_unknown',
          suggestedDeltaMinor: null,
        });
      }
      continue;
    }
    if (line.quantity === null || Math.abs(m.quantity - line.quantity) > 1e-9) {
      const suggestedDeltaMinor =
        line.unitPriceMinor !== null && line.quantity !== null
          ? qtyDifferenceTimesMinor(m.quantity, line.quantity, line.unitPriceMinor)
          : null;
      changes.push({
        lineId: line.id,
        costCode: line.costCode,
        label: line.label,
        measurementId: m.id,
        measurementLabel: m.label,
        budgetedQuantity: line.quantity,
        currentQuantity: m.quantity,
        unit: line.unit ?? m.unit,
        state: 'quantity_changed',
        suggestedDeltaMinor,
      });
    }
  }
  return changes;
}

// ---------------------------------------------------------------- recompute

export interface RecomputeLine {
  lineId: string;
  costCode: string;
  label: string;
  before: {
    quantity: number | null;
    unitPriceMinor: number | null;
    amountMinor: number | null;
    confidence: BudgetLineConfidence;
  };
  after: {
    quantity: number | null;
    unitPriceMinor: number | null;
    amountMinor: number | null;
    confidence: BudgetLineConfidence;
  };
  changed: boolean;
  basis: string;
}

/**
 * Recompute line amounts from stored quantities and entered unit
 * prices, with contractor-entered overrides by cost code and optional
 * quantity refresh from linked takeoff measurements. Blank prices stay
 * missing. Pure: returns before/after; the caller decides to apply.
 */
export function recomputeLines(
  lines: readonly {
    id: string;
    costCode: string;
    label: string;
    quantity: number | null;
    unitPriceMinor: number | null;
    amountMinor: number | null;
    sourceType: string;
    sourceId: string | null;
    confidence: BudgetLineConfidence;
  }[],
  overrides: readonly { costCode: string; unitPriceMinor: number }[],
  measurementsById: ReadonlyMap<string, MeasurementNow>,
  refreshQuantities: boolean,
): RecomputeLine[] {
  const overrideByCode = new Map(overrides.map((o) => [o.costCode, o.unitPriceMinor]));
  return lines.map((line) => {
    const before = {
      quantity: line.quantity,
      unitPriceMinor: line.unitPriceMinor,
      amountMinor: line.amountMinor,
      confidence: line.confidence,
    };
    let quantity = line.quantity;
    let basis = 'Stored quantity and entered price.';
    if (refreshQuantities && line.sourceType === 'takeoff' && line.sourceId) {
      const m = measurementsById.get(line.sourceId);
      if (m && m.status === 'active' && m.quantity !== null) {
        quantity = m.quantity;
        basis = `Quantity from plan measurement "${m.label}".`;
      } else if (m && m.status === 'active') {
        basis = `Plan measurement "${m.label}" has no measurable quantity yet; stored quantity kept.`;
      } else {
        basis = 'Linked plan measurement is no longer active; stored quantity kept.';
      }
    }
    const override = overrideByCode.get(line.costCode);
    const unitPriceMinor = override ?? line.unitPriceMinor;
    if (override !== undefined) basis += ' Unit price from entered override.';
    const amountMinor = computeLineAmount(quantity, unitPriceMinor, line.amountMinor);
    if (amountMinor === null) {
      basis =
        unitPriceMinor === null
          ? 'Price missing — enter a unit price to price this line.'
          : 'Quantity missing — enter a quantity to price this line.';
    }
    const after = {
      quantity,
      unitPriceMinor,
      amountMinor,
      confidence: lineConfidence(
        amountMinor,
        line.sourceType === 'takeoff' ? 'takeoff' : line.sourceType === 'estimate' ? 'estimate' : 'manual',
      ),
    };
    const changed =
      before.quantity !== after.quantity ||
      before.unitPriceMinor !== after.unitPriceMinor ||
      before.amountMinor !== after.amountMinor;
    return { lineId: line.id, costCode: line.costCode, label: line.label, before, after, changed, basis };
  });
}

// ---------------------------------------------------------------- approval hash

export interface HashableLine {
  costCode: string;
  division: string | null;
  trade: string | null;
  label: string;
  kind: string;
  quantity: number | null;
  unit: string | null;
  unitPriceMinor: number | null;
  amountMinor: number | null;
}

/** Stable hash of the exact version content being approved (typed-name attestation evidence). */
export function budgetVersionHash(input: {
  ledgerId: string;
  versionNumber: number;
  currency: string;
  lines: readonly HashableLine[];
}): string {
  const canonical = JSON.stringify({
    ledgerId: input.ledgerId,
    versionNumber: input.versionNumber,
    currency: input.currency,
    lines: input.lines.map((l) => ({
      costCode: l.costCode,
      division: l.division,
      trade: l.trade,
      label: l.label,
      kind: l.kind,
      quantity: l.quantity,
      unit: l.unit,
      unitPriceMinor: l.unitPriceMinor,
      amountMinor: l.amountMinor,
    })),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

// ---------------------------------------------------------------- grouping + CSV

export interface GroupedLine<T> {
  division: string;
  lines: T[];
  budgetMinor: number | null;
  actualMinor: number;
  unpricedLineCount: number;
}

/** Group view lines by entered division, keeping line order inside each group. */
export function groupByDivision<T extends { division: string | null; amountMinor: number | null; actualMinor: number }>(
  lines: readonly T[],
): GroupedLine<T>[] {
  const groups = new Map<string, GroupedLine<T>>();
  for (const line of lines) {
    const division = line.division?.trim() ? line.division : 'No division entered';
    const group = groups.get(division) ?? {
      division,
      lines: [],
      budgetMinor: null,
      actualMinor: 0,
      unpricedLineCount: 0,
    };
    group.lines.push(line);
    if (line.amountMinor === null) group.unpricedLineCount += 1;
    else group.budgetMinor = (group.budgetMinor ?? 0) + line.amountMinor;
    group.actualMinor += line.actualMinor;
    groups.set(division, group);
  }
  return [...groups.values()];
}

const csvCell = (v: string | number | null | undefined): string => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const dollars = (minor: number | null): string =>
  minor === null ? '' : (minor / 100).toFixed(2);

/** Versioned budget as CSV text, labeled with version + approval state. */
export function buildLedgerCsv(input: {
  ledgerLabel: string;
  jobNumber: string;
  jobTitle: string;
  versionNumber: number;
  versionStatus: string;
  currency: string;
  exportedAt: string;
  approvals: readonly { party: string; signerName: string; approvedAt: string }[];
  lines: readonly {
    costCode: string;
    division: string | null;
    trade: string | null;
    label: string;
    kind: string;
    quantity: number | null;
    unit: string | null;
    unitPriceMinor: number | null;
    amountMinor: number | null;
    sourceType: string;
    confidence: string;
  }[];
}): string {
  const totals = versionTotals(input.lines);
  const rows: string[] = [
    `Product Ledger export,${csvCell(input.ledgerLabel)}`,
    `Job,${csvCell(`${input.jobNumber} — ${input.jobTitle}`)}`,
    `Budget version,${input.versionNumber}`,
    `Version status,${csvCell(input.versionStatus)}`,
    `Currency,${csvCell(input.currency)}`,
    `Exported,${csvCell(input.exportedAt)}`,
    ...input.approvals.map(
      (a) => `Approved (${csvCell(a.party)}),${csvCell(a.signerName)},${csvCell(a.approvedAt)}`,
    ),
    '',
    'cost_code,division,trade,label,kind,quantity,unit,unit_price,amount,source,confidence',
    ...input.lines.map((l) =>
      [
        csvCell(l.costCode),
        csvCell(l.division),
        csvCell(l.trade),
        csvCell(l.label),
        csvCell(l.kind),
        csvCell(l.quantity),
        csvCell(l.unit),
        csvCell(dollars(l.unitPriceMinor)),
        csvCell(dollars(l.amountMinor)),
        csvCell(l.sourceType),
        csvCell(l.confidence),
      ].join(','),
    ),
    '',
    `Total (priced lines),${csvCell(dollars(totals.totalMinor))}`,
    `Unpriced lines,${totals.unpricedLineCount}`,
  ];
  return rows.join('\n') + '\n';
}
