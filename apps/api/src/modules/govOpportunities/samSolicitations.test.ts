// Verified SAM.gov solicitations tests. No network — the list is curated in code and
// every value was checked on its primary SAM.gov page on 2026-11-29.
import { describe, expect, it } from 'vitest';
import { GovSamSolicitationSchema } from '@fieldline/contracts';
import { samSolicitationsFor, VERIFIED_SAM_SOLICITATIONS } from './samSolicitations';

describe('VERIFIED_SAM_SOLICITATIONS', () => {
  it('holds the three verified entries', () => {
    expect(VERIFIED_SAM_SOLICITATIONS).toHaveLength(3);
    expect(VERIFIED_SAM_SOLICITATIONS.map((e) => e.solicitationNumber)).toEqual([
      'W912QR25RA013',
      'N6945027R0004',
      '36C77626B0028_1',
    ]);
  });

  it('every URL is on sam.gov and every due date parses', () => {
    for (const entry of VERIFIED_SAM_SOLICITATIONS) {
      expect(entry.url).toMatch(/^https:\/\/sam\.gov\//);
      expect(Number.isNaN(new Date(entry.dueAt).getTime())).toBe(false);
      expect(entry.source).toBe('SAM.gov');
      expect(entry.verifiedAt).toBe('2026-11-29');
    }
  });

  it('keeps the Fort Worth set-aside null — SAM.gov lists none', () => {
    const fortWorth = VERIFIED_SAM_SOLICITATIONS.find(
      (e) => e.solicitationNumber === 'N6945027R0004',
    );
    expect(fortWorth?.setAside).toBeNull();
  });
});

describe('samSolicitationsFor', () => {
  it('sorts by due date, earliest first', () => {
    const result = samSolicitationsFor(new Date('2026-11-29T12:00:00.000Z'));
    expect(result.map((e) => e.solicitationNumber)).toEqual([
      'W912QR25RA013',
      '36C77626B0028_1',
      'N6945027R0004',
    ]);
  });

  it('marks entries open before their due date and closed after', () => {
    const before = samSolicitationsFor(new Date('2026-11-29T12:00:00.000Z'));
    expect(before.every((e) => e.open)).toBe(true);

    const after = samSolicitationsFor(new Date('2027-02-01T00:00:00.000Z'));
    expect(after.every((e) => !e.open)).toBe(true);

    const middle = samSolicitationsFor(new Date('2026-12-10T00:00:00.000Z'));
    expect(middle.find((e) => e.solicitationNumber === 'W912QR25RA013')?.open).toBe(false);
    expect(middle.find((e) => e.solicitationNumber === '36C77626B0028_1')?.open).toBe(true);
  });

  it('returns entries that satisfy the contract schema', () => {
    for (const entry of samSolicitationsFor(new Date('2026-11-29T12:00:00.000Z'))) {
      expect(() => GovSamSolicitationSchema.parse(entry)).not.toThrow();
    }
  });
});
