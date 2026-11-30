import { describe, expect, it } from 'vitest';
import {
  DOCUMENT_LINK_DEFAULT_DAYS,
  documentClickUrl,
  documentTermsHash,
  documentTokenHash,
  documentViewUrl,
  engagementSummary,
  estimateTermsHash,
  invoiceTermsHash,
  newDocumentToken,
  proposalTermsHash,
  type EngagementRow,
} from './engagement';

const at = new Date('2026-11-30T12:00:00.000Z');

function row(overrides: Partial<EngagementRow> = {}): EngagementRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    orgId: '22222222-2222-4222-8222-222222222222',
    createdAt: at,
    updatedAt: at,
    subjectType: 'invoice',
    subjectId: '33333333-3333-4333-8333-333333333333',
    subjectVersionId: null,
    tokenHash: 'hash',
    sealedToken: 'sealed',
    recipientName: 'Customer',
    recipientEmail: 'customer@example.com',
    expiresAt: at,
    revokedAt: null,
    createdByUserId: null,
    notifyUserId: null,
    firstOpenedAt: null,
    lastOpenedAt: null,
    openCount: 0,
    firstClickedAt: null,
    lastClickedAt: null,
    clickCount: 0,
    signedAt: null,
    signerName: null,
    documentSha256: null,
    envelopeId: null,
    notifiedFirstOpenAt: null,
    revision: 1,
    ...overrides,
  };
}

describe('document view-link tokens', () => {
  it('generates unique URL-safe tokens', () => {
    const a = newDocumentToken();
    const b = newDocumentToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(a.length).toBeGreaterThanOrEqual(40);
  });

  it('hashes tokens deterministically and never returns the token itself', () => {
    const token = newDocumentToken();
    expect(documentTokenHash(token)).toBe(documentTokenHash(token));
    expect(documentTokenHash(token)).not.toContain(token);
    expect(documentTokenHash(token)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('puts the token in the URL fragment for the view page', () => {
    expect(documentViewUrl('https://app.example.com/', 'tok123')).toBe(
      'https://app.example.com/view#t=tok123',
    );
  });

  it('builds the click-tracked redirect URL for email call-to-action links', () => {
    expect(documentClickUrl('https://api.example.com', 'tok123')).toBe(
      'https://api.example.com/v1/portal/document/click?t=tok123',
    );
  });

  it('keeps a sane default link lifetime', () => {
    expect(DOCUMENT_LINK_DEFAULT_DAYS).toBeGreaterThan(0);
    expect(DOCUMENT_LINK_DEFAULT_DAYS).toBeLessThanOrEqual(365);
  });
});

describe('engagementSummary', () => {
  it('reports an unopened document as not opened (never implies an open)', () => {
    const summary = engagementSummary(row());
    expect(summary.firstOpenedAt).toBeNull();
    expect(summary.lastOpenedAt).toBeNull();
    expect(summary.openCount).toBe(0);
    expect(summary.signedAt).toBeNull();
    expect(summary.linkRevoked).toBe(false);
  });

  it('carries recorded opens, clicks and signature through', () => {
    const opened = new Date('2026-11-30T13:00:00.000Z');
    const summary = engagementSummary(
      row({
        firstOpenedAt: opened,
        lastOpenedAt: opened,
        openCount: 2,
        firstClickedAt: opened,
        clickCount: 1,
        signedAt: opened,
        signerName: 'Customer',
      }),
    );
    expect(summary.firstOpenedAt).toBe(opened.toISOString());
    expect(summary.openCount).toBe(2);
    expect(summary.clickCount).toBe(1);
    expect(summary.signedAt).toBe(opened.toISOString());
    expect(summary.signerName).toBe('Customer');
  });

  it('marks revoked links', () => {
    expect(engagementSummary(row({ revokedAt: at })).linkRevoked).toBe(true);
  });
});

describe('document terms hashing (signature attestation)', () => {
  const invoice = {
    number: 'INV-1',
    recipientName: 'Customer',
    currency: 'USD',
    subtotalMinor: 100_000,
    taxMinor: 8_250,
    totalMinor: 108_250,
    dueOn: '2026-12-30',
  };
  const lines = [
    { description: 'Roof tear-off', quantity: '1', unitPriceMinor: 100_000, amountMinor: 100_000 },
  ];

  it('is deterministic for the same terms', () => {
    expect(invoiceTermsHash(invoice, lines)).toBe(invoiceTermsHash(invoice, lines));
    expect(invoiceTermsHash(invoice, lines)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes when the total changes', () => {
    expect(invoiceTermsHash({ ...invoice, totalMinor: 108_251 }, lines)).not.toBe(
      invoiceTermsHash(invoice, lines),
    );
  });

  it('changes when a line changes', () => {
    const other = [{ ...lines[0]!, amountMinor: 99_000 }];
    expect(invoiceTermsHash(invoice, other)).not.toBe(invoiceTermsHash(invoice, lines));
  });

  it('hashes proposal versions and options', () => {
    const proposal = { number: 'P-1', title: 'Re-roof' };
    const version = {
      versionNumber: 2,
      content: { scope: 'Full replacement' },
      subtotalMinor: 200_000,
      taxMinor: 0,
      totalMinor: 200_000,
      depositMinor: 50_000,
    };
    const options = [
      { key: 'good', kind: 'package', label: 'Good', amountMinor: 200_000, isDefault: true },
    ];
    expect(proposalTermsHash(proposal, version, options)).toBe(
      proposalTermsHash(proposal, version, options),
    );
    expect(
      proposalTermsHash(proposal, { ...version, versionNumber: 3 }, options),
    ).not.toBe(proposalTermsHash(proposal, version, options));
  });

  it('hashes estimate revisions', () => {
    const estimate = { number: 'E-1' };
    const revision = {
      revisionNumber: 1,
      currency: 'USD',
      subtotalMinor: 50_000,
      taxMinor: 0,
      totalMinor: 50_000,
      lines: [{ label: 'Materials', amountMinor: 50_000 }],
      scenarios: [],
    };
    expect(estimateTermsHash(estimate, revision)).toBe(estimateTermsHash(estimate, revision));
    expect(estimateTermsHash(estimate, { ...revision, totalMinor: 50_001 })).not.toBe(
      estimateTermsHash(estimate, revision),
    );
  });

  it('documentTermsHash is a stable SHA-256 of canonical JSON', () => {
    expect(documentTermsHash({ a: 1 })).toBe(documentTermsHash({ a: 1 }));
    expect(documentTermsHash({ a: 1 })).not.toBe(documentTermsHash({ a: 2 }));
  });
});
