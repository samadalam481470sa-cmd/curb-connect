// Pure helpers for the Product Ledger view: entered-number parsing and
// honest labels. Every price is contractor-entered — a blank field
// stays null (not entered), never a default, and a missing amount is
// shown as "Price missing" / "Insufficient data", never $0.

/** Parse a dollar entry ("12.50", "-300") into exact minor units; null when blank/invalid. */
export function parseMoneyToMinor(input: string): number | null {
  const trimmed = input.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!trimmed) return null;
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
  if (!match) return null;
  const minor = Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0') || '0');
  if (!Number.isSafeInteger(minor)) return null;
  return match[1] === '-' ? -minor : minor;
}

/** Parse a non-negative decimal quantity; null when blank/invalid. */
export function parseQuantity(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (!/^\d+(\.\d{1,6})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** Display money, or name it missing — never a fake $0. */
export function moneyLabel(minor: number | null | undefined, currency = 'USD'): string {
  if (minor === null || minor === undefined) return 'Price missing';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(minor / 100);
}

/** Display a total that may be unknown or partial. */
export function totalLabel(
  minor: number | null | undefined,
  unpricedLineCount: number,
  currency = 'USD',
): string {
  if (minor === null || minor === undefined) return 'Insufficient data';
  const base = new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(minor / 100);
  return unpricedLineCount > 0 ? `${base} (partial — ${unpricedLineCount} line(s) unpriced)` : base;
}

/** Display a quantity with its unit, or "—" when not entered. */
export function quantityText(quantity: number | null | undefined, unit: string | null): string {
  if (quantity === null || quantity === undefined) return '—';
  return `${quantity.toLocaleString('en-US')}${unit ? ` ${unit}` : ''}`;
}

/** Download text (CSV) as a file from the browser. */
export function downloadText(filename: string, text: string, type = 'text/csv'): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** Download a base64 PDF as a file from the browser. */
export function downloadPdf(filename: string, contentBase64: string): void {
  const bytes = Uint8Array.from(atob(contentBase64), (c) => c.charCodeAt(0));
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
