import { describe, expect, it } from 'vitest';
import {
  formatCheckedAt,
  formatSamDueAt,
  listingLabel,
  samOpenLabel,
  samSetAsideLabel,
  samVerifiedLabel,
} from './govOpportunities';

describe('listingLabel', () => {
  it('labels every listing status in plain language', () => {
    expect(listingLabel('listed')).toBe('Listed');
    expect(listingLabel('not_listed')).toBe('Not listed');
    expect(listingLabel('requires_setup')).toBe('Needs setup');
    expect(listingLabel('manual_check')).toBe('Check manually');
    expect(listingLabel('unknown')).toBe('Could not check');
  });
});

describe('formatCheckedAt', () => {
  it('says not checked yet before the first scan', () => {
    expect(formatCheckedAt(null)).toBe('Not checked yet');
  });

  it('shows the check time after a scan', () => {
    expect(formatCheckedAt('2026-11-24T12:00:00.000Z')).toMatch(/Checked Nov 24/);
  });
});

describe('formatSamDueAt', () => {
  it('formats the due date with month, day, and year', () => {
    expect(formatSamDueAt('2026-12-23T18:00:00.000Z')).toMatch(/Dec 23, 2026/);
    expect(formatSamDueAt('2027-01-08T20:00:00.000Z')).toMatch(/Jan 8, 2027/);
  });
});

describe('samSetAsideLabel', () => {
  it('shows the published set-aside', () => {
    expect(samSetAsideLabel('Total Small Business Set-Aside (FAR 19.5)')).toBe(
      'Total Small Business Set-Aside (FAR 19.5)',
    );
  });

  it('says no set-aside listed when SAM.gov published none', () => {
    expect(samSetAsideLabel(null)).toBe('No set-aside listed');
  });
});

describe('samOpenLabel', () => {
  it('labels open and closed entries', () => {
    expect(samOpenLabel(true)).toBe('Open');
    expect(samOpenLabel(false)).toBe('Closed');
  });
});

describe('samVerifiedLabel', () => {
  it('shows the verification date and source', () => {
    expect(samVerifiedLabel('2026-11-29', 'SAM.gov')).toBe('Verified on SAM.gov on Nov 29, 2026');
  });
});
