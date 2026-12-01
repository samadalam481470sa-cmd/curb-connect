// Pure helpers for the Vendor Payments view. Amounts are integer minor
// units from the API; a null amount renders as missing — never $0.

/** Display an entered amount, or "Amount missing" — never a fake zero. */
export function amountLabel(minor: number | null | undefined, currency = 'USD'): string {
  if (minor === null || minor === undefined) return 'Amount missing';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(minor / 100);
}

/** Plain-language waiver flag for one payment. */
export function waiverFlagLabel(flag: string): string {
  switch (flag) {
    case 'on_file':
      return 'Waiver on file';
    case 'missing':
      return 'No lien waiver on file';
    default:
      return 'Waiver pending';
  }
}

/** How a recorded batch was settled — recorded by hand vs paid via provider. */
export function recordedViaLabel(via: string | null | undefined): string {
  if (via === 'provider') return 'Paid via provider';
  if (via === 'recorded_by_hand') return 'Recorded by hand';
  return 'Not recorded yet';
}

/** Sample CSV header + one row, shown so vendors format files correctly. */
export const INTAKE_SAMPLE_CSV = [
  'vendor_name,invoice_number,po_reference,job_number,cost_code,amount,currency,due_on',
  'Acme Lumber,INV-1001,PO-1042,J-210,06-100,1234.56,USD,2026-12-15',
].join('\n');
