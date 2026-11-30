// Pure helpers for the Ads view: dollar-to-minor-unit parsing and ZIP list
// parsing. Budgets are contractor-entered only — a blank field stays null
// (not set), never a default; an invalid entry stays null too so the API
// never receives a guessed budget.

/** Parse a dollar string ("25", "25.5", "25.50") into minor units; null when blank/invalid. */
export function parseBudgetMinor(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const minor = Math.round(Number(trimmed) * 100);
  return minor > 0 ? minor : null;
}

/** Plain label for a connector state, shown on the connection card. */
export function connectorStateLabel(state: string): string {
  switch (state) {
    case 'not_configured':
      return 'Meta app not configured yet';
    case 'not_connected':
      return 'Not connected';
    case 'connected':
      return 'Connected';
    case 'token_expired':
      return 'Access expired — sign in again';
    case 'revoked':
      return 'Disconnected';
    case 'no_ad_account':
      return 'Connected — pick an ad account';
    default:
      return state;
  }
}

/** Whether the create-account form has everything Meta needs (never guessed). */
export function createAccountReady(businessName: string, currency: string, timezone: string): boolean {
  return businessName.trim().length > 0 && /^[A-Z]{3}$/.test(currency.trim()) && timezone.trim().length > 0;
}

/** Split a comma/space separated ZIP entry into clean 5-digit ZIPs (invalid entries dropped). */
export function parseZips(input: string): string[] {
  return input
    .split(/[\s,]+/)
    .map((z) => z.trim())
    .filter((z) => /^\d{5}$/.test(z));
}
