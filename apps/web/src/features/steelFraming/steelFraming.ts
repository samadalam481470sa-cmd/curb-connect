// Pure helpers for the Steel Framing view: quantity parsing and labels.
// Quantities are contractor-entered only — a blank field stays null (not
// entered), never a default; an invalid entry stays null too so the API
// never receives a guessed quantity.

/** Parse a pounds entry ("120", "120.5") into a number; null when blank/invalid. */
export function parsePounds(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (!/^\d+(\.\d{1,3})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** Parse a whole-number entry (days, counts); null when blank/invalid. */
export function parseWholeNumber(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

/** Parse a percent entry ("10", "7.5"); null when blank/invalid/out of range. */
export function parsePercent(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (!/^\d+(\.\d{1,3})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= 0 && value <= 100 ? value : null;
}

/** Display an entered quantity, or "Not entered" — never a fake zero. */
export function quantityLabel(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined) return 'Not entered';
  return `${value.toLocaleString('en-US')} ${unit}`;
}

/** Display a progress percent, or "Insufficient data" when it cannot be computed. */
export function progressLabel(value: number | null | undefined): string {
  if (value === null || value === undefined) return 'Insufficient data';
  return `${value}%`;
}
