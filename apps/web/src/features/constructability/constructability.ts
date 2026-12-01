// Pure helpers for the Schedule Quality view: entered-value parsing
// and honest labels. The report itself is computed by the API from
// stored schedule data — nothing here invents a finding or a score.
import type { ConstructabilitySeverity, SopRuleSide } from '@fieldline/contracts';

/** Parse a whole-days gap entry ("0", "3"); null when blank/invalid. */
export function parseGapDays(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (!/^\d{1,4}$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= 0 && value <= 3650 ? value : null;
}

/** Trim an entered matcher; blank stays null (not entered). */
export function matcherOrNull(input: string): string | null {
  const trimmed = input.trim();
  return trimmed ? trimmed : null;
}

/** True when at least one matcher was entered on a side. */
export function sideHasMatcher(side: SopRuleSide): boolean {
  return side.trade !== null || side.visitType !== null || side.titleContains !== null;
}

/** Plain-words description of one SOP side, from entered matchers only. */
export function sideLabel(side: SopRuleSide): string {
  const parts: string[] = [];
  if (side.trade) parts.push(`trade "${side.trade}"`);
  if (side.visitType) parts.push(`visit type "${side.visitType}"`);
  if (side.titleContains) parts.push(`title contains "${side.titleContains}"`);
  return parts.length ? parts.join(', ') : 'no matchers entered';
}

export function severityLabel(severity: ConstructabilitySeverity): string {
  return severity === 'hard' ? 'Hard violation' : 'Soft flag';
}

/** Findings count for one check, or "none" — never a fake zero score. */
export function findingsLabel(count: number): string {
  return count === 0 ? 'No findings' : `${count} finding${count === 1 ? '' : 's'}`;
}
