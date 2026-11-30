// Gov Opportunities view helpers (pure): listing status labels and checked-at formatting.
// Dead links are only ever shown as dead because an actual HTTP check said so; the label
// "Could not check" is what the UI shows when the check itself failed.
export const LISTING_LABELS: Record<string, string> = {
  listed: 'Listed',
  not_listed: 'Not listed',
  requires_setup: 'Needs setup',
  manual_check: 'Check manually',
  unknown: 'Could not check',
};

export function listingLabel(status: string): string {
  return LISTING_LABELS[status] ?? status;
}

export function formatCheckedAt(value: string | null): string {
  if (!value) return 'Not checked yet';
  return `Checked ${new Date(value).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })}`;
}

/** Due date for a verified SAM.gov solicitation, in the reader's local time. */
export function formatSamDueAt(dueAt: string): string {
  return new Date(dueAt).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** Set-aside label. Null means SAM.gov listed none — say so, never invent one. */
export function samSetAsideLabel(setAside: string | null): string {
  return setAside ?? 'No set-aside listed';
}

/** Open/closed label from the server-computed `open` flag. */
export function samOpenLabel(open: boolean): string {
  return open ? 'Open' : 'Closed';
}

/** "Verified on SAM.gov on Nov 29, 2026" — verifiedAt is an ISO date (YYYY-MM-DD). */
export function samVerifiedLabel(verifiedAt: string, source: string): string {
  const date = new Date(`${verifiedAt}T12:00:00.000Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return `Verified on ${source} on ${date}`;
}
