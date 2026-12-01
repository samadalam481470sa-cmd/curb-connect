// Pure helpers for the Drywall Materials view: entered-number parsing
// and honest labels. Every rate, size and price is contractor-entered —
// a blank field stays null (not entered), never a default.

/** Parse a decimal entry ("9", "32.5"); null when blank/invalid. */
export function parseDecimal(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (!/^\d+(\.\d{1,4})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Parse a waste percent entry ("10", "7.5"); null when blank/invalid. */
export function parseWastePercent(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (!/^\d+(\.\d{1,3})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= 0 && value <= 100 ? value : null;
}

/** Parse a dollar entry ("12.50") into exact minor units; null when blank/invalid. */
export function parsePriceToMinor(input: string): number | null {
  const trimmed = input.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!trimmed) return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
  if (!match) return null;
  const minor = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0') || '0');
  return Number.isSafeInteger(minor) ? minor : null;
}

/** Display a computed quantity, or name it missing — never a fake zero. */
export function quantityLabel(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined) return 'Missing input';
  return `${value.toLocaleString('en-US')} ${unit}`;
}

/** Display an entered price, or "Price missing" — never $0. */
export function priceLabel(minor: number | null | undefined, currency = 'USD'): string {
  if (minor === null || minor === undefined) return 'Price missing';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(minor / 100);
}

/** Display a still-needed count, or "Insufficient data" when unknown. */
export function stillNeededLabel(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined) return 'Insufficient data';
  return `${value.toLocaleString('en-US')} ${unit}`;
}
