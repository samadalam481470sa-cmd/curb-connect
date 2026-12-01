import { describe, expect, it } from 'vitest';
import { amountLabel, recordedViaLabel, waiverFlagLabel } from './vendorPayments';

describe('vendorPayments helpers', () => {
  it('shows a missing amount as missing, never $0', () => {
    expect(amountLabel(null)).toBe('Amount missing');
    expect(amountLabel(undefined)).toBe('Amount missing');
    expect(amountLabel(0)).toBe('$0.00');
    expect(amountLabel(123456)).toBe('$1,234.56');
  });

  it('keeps recorded-by-hand distinct from paid via provider', () => {
    expect(recordedViaLabel('recorded_by_hand')).toBe('Recorded by hand');
    expect(recordedViaLabel('provider')).toBe('Paid via provider');
    expect(recordedViaLabel(null)).toBe('Not recorded yet');
  });

  it('labels waiver flags plainly', () => {
    expect(waiverFlagLabel('on_file')).toBe('Waiver on file');
    expect(waiverFlagLabel('missing')).toBe('No lien waiver on file');
    expect(waiverFlagLabel('pending')).toBe('Waiver pending');
  });
});
