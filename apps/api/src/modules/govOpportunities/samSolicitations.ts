// Verified SAM.gov solicitations for the Gov Opportunities finder.
//
// Every value below was checked live on its primary SAM.gov page on 2026-11-29.
// Dates and set-asides are as published there. SAM.gov amendments move due dates
// often — re-verify each entry on its primary page before relying on it, and when
// you update an entry, change `verifiedAt` to the date you re-checked it.
//
// Honesty rules: only primary-page-confirmed values go in this list. When SAM.gov
// does not publish a field (for example, no set-aside), the field stays null — it
// is never filled in from a secondary source or guessed.
import type { GovSamSolicitation } from '@fieldline/contracts';

export type SamSolicitationEntry = Omit<GovSamSolicitation, 'open'>;

export const VERIFIED_SAM_SOLICITATIONS: SamSolicitationEntry[] = [
  {
    noticeId: '2e26f13fb79f4c1ca9059267fb248068',
    solicitationNumber: 'W912QR25RA013',
    title:
      'Design-Build Maintenance and Repair Army Reserve (MRAR) of Equipment Concentration Site (ECS), B-56767, at North Fort Hood, TX',
    agency: 'Department of the Army — U.S. Army Corps of Engineers, Louisville District',
    location: 'North Fort Hood (Gatesville), TX 76528',
    dueAt: '2026-12-08T19:00:00.000Z',
    setAside: 'Total Small Business Set-Aside (FAR 19.5)',
    url: 'https://sam.gov/opp/2e26f13fb79f4c1ca9059267fb248068/view',
    note: 'Two-phase design-build. Amendments are issued to Phase II selected offerors only. Due date extended from December 2 by Amendment 0005.',
    verifiedAt: '2026-11-29',
    source: 'SAM.gov',
  },
  {
    noticeId: '3f6466922b68496a9d8dec7e10d99885',
    solicitationNumber: 'N6945027R0004',
    title: 'RFP - P1050 MAINTENANCE HANGAR AT NAS JRB FORT WORTH, TEXAS',
    agency: 'Department of the Navy — NAVFAC Southeast',
    location: 'NAS JRB Fort Worth, TX',
    dueAt: '2027-01-08T20:00:00.000Z',
    setAside: null,
    url: 'https://sam.gov/opp/3f6466922b68496a9d8dec7e10d99885/view',
    note: 'Due date extended from December 15, 2026. No set-aside listed on SAM.gov.',
    verifiedAt: '2026-11-29',
    source: 'SAM.gov',
  },
  {
    noticeId: '7a878d7a66a940568852b52c2fb8a9a6',
    solicitationNumber: '36C77626B0028_1',
    title: '763-25-700 EHRM Infrastructure Upgrades Construction Dallas CMOP, TX',
    agency: 'Department of Veterans Affairs — PCAC (36C776)',
    location: 'Dallas, TX 75216',
    dueAt: '2026-12-23T18:00:00.000Z',
    setAside: 'Service-Disabled Veteran-Owned Small Business (SDVOSB) Set-Aside (FAR 19.14)',
    url: 'https://sam.gov/opp/7a878d7a66a940568852b52c2fb8a9a6/view',
    note: null,
    verifiedAt: '2026-11-29',
    source: 'SAM.gov',
  },
];

/** Verified entries sorted by due date (earliest first), each with `open` computed for `now`. */
export function samSolicitationsFor(now: Date): GovSamSolicitation[] {
  return [...VERIFIED_SAM_SOLICITATIONS]
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
    .map((entry) => ({ ...entry, open: new Date(entry.dueAt).getTime() > now.getTime() }));
}
