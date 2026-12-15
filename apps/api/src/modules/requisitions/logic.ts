// Requisition + backorder logic (blueprint gap 7). Pure logic, no I/O.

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

/** Exact decimal difference so 0.3 - 0.1 is 0.2, not 0.19999999999999998. */
function decimalDifference(a: number, b: number): number {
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
  return Number(diff) * 10 ** minExp;
}

export type RequisitionStatus = 'draft' | 'submitted' | 'approved' | 'rejected' | 'converted';

const FLOW: Record<RequisitionStatus, RequisitionStatus[]> = {
  draft: ['submitted'],
  submitted: ['approved', 'rejected'],
  approved: ['converted'],
  rejected: ['draft'],
  converted: [],
};

export function canTransitionRequisition(from: RequisitionStatus, to: RequisitionStatus): boolean {
  return FLOW[from].includes(to);
}

export interface RequisitionItem {
  label: string;
  quantity: number;
  unit: string;
  unitPriceMinor: number | null;
}

/** Total of priced items; null when nothing is priced (never invented). */
export function requisitionTotalMinor(items: readonly RequisitionItem[]): number | null {
  let total = 0;
  let priced = false;
  for (const item of items) {
    if (item.unitPriceMinor === null) continue;
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) continue;
    total += qtyTimesMinor(item.quantity, item.unitPriceMinor);
    priced = true;
  }
  return priced ? total : null;
}

export interface PoLineForBackorder {
  lineIndex: number;
  label: string;
  orderedQty: number;
}

export interface BackorderLine {
  lineIndex: number;
  label: string;
  orderedQty: number;
  receivedQty: number;
  backorderedQty: number;
  fullyReceived: boolean;
}

/** Backordered = ordered − received (never negative). */
export function computeBackorders(
  poLines: readonly PoLineForBackorder[],
  receivedByLine: ReadonlyMap<number, number>,
): BackorderLine[] {
  return poLines.map((l) => {
    const receivedQty = receivedByLine.get(l.lineIndex) ?? 0;
    const backorderedQty = Math.max(0, decimalDifference(l.orderedQty, receivedQty));
    return {
      lineIndex: l.lineIndex,
      label: l.label,
      orderedQty: l.orderedQty,
      receivedQty,
      backorderedQty,
      fullyReceived: backorderedQty === 0,
    };
  });
}

/** Days a backorder has been open (order date -> today), floored at 0. */
export function backorderAgeDays(orderCreatedIso: string, todayIso: string): number {
  const start = Date.parse(orderCreatedIso);
  const today = Date.parse(`${todayIso}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(today)) return 0;
  return Math.max(0, Math.floor((today - start) / 86_400_000));
}
