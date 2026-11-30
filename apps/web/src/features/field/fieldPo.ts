// Pure helpers for the field extra purchase order form: turn the on-screen
// rows into the requisition request body. Prices are contractor-entered only —
// a blank price stays null (missing) and is never filled in. The total covers
// priced lines only and is null when no line is priced.
import { parseDollarsToMinor } from '../builderOps/shared';

export interface FieldPoRow {
  label: string;
  quantity: string;
  unit: string;
  /** Dollars as typed; blank means no price entered. */
  price: string;
}

export interface FieldPoItem {
  label: string;
  quantity: number;
  unit: string;
  unitPriceMinor: number | null;
}

export interface FieldPoBody {
  jobId: string;
  items: FieldPoItem[];
  supplierName: string | null;
  neededBy: string | null;
  note: string | null;
}

export type FieldPoError = 'pick_job' | 'add_item';

export function buildFieldPoBody(input: {
  jobId: string;
  rows: FieldPoRow[];
  supplierName: string;
  neededBy: string;
  note: string;
}): { body: FieldPoBody } | { error: FieldPoError } {
  if (!input.jobId) return { error: 'pick_job' };
  const items: FieldPoItem[] = [];
  for (const row of input.rows) {
    const label = row.label.trim();
    const quantity = Number(row.quantity);
    if (!label || !Number.isFinite(quantity) || quantity <= 0) continue;
    items.push({
      label,
      quantity,
      unit: row.unit.trim() || 'each',
      unitPriceMinor: parseDollarsToMinor(row.price),
    });
  }
  if (items.length === 0) return { error: 'add_item' };
  return {
    body: {
      jobId: input.jobId,
      items,
      supplierName: input.supplierName.trim() || null,
      neededBy: input.neededBy || null,
      note: input.note.trim() || null,
    },
  };
}

/** Sum of priced lines in minor units; null when no line has a price. */
export function fieldPoTotalMinor(items: readonly FieldPoItem[]): number | null {
  let total = 0;
  let priced = false;
  for (const item of items) {
    if (item.unitPriceMinor === null) continue;
    total += Math.round(item.quantity * item.unitPriceMinor);
    priced = true;
  }
  return priced ? total : null;
}
