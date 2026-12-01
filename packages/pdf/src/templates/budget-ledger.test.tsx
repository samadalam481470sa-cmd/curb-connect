import { describe, expect, it } from 'vitest';
import { collectText, documentFor, renderToBuffer } from '../index';
import type { BudgetLedgerSnapshot } from '../snapshots';

const fixture: BudgetLedgerSnapshot = {
  kind: 'budget_ledger',
  meta: {
    documentId: 'BL-J-1001-V2',
    revision: 2,
    issuedAt: '2026-11-30T12:00:00.000Z',
    organization: { name: 'Alam Construction LLC' },
    productName: 'Field Pro',
  },
  jobNumber: 'J-1001',
  jobTitle: 'Maple St Residence',
  ledgerLabel: 'Main budget',
  versionNumber: 2,
  versionStatus: 'approved',
  currency: 'USD',
  lines: [
    {
      costCode: '03-300',
      division: '03 Concrete',
      trade: 'concrete',
      label: 'Slab pour',
      kind: 'work',
      quantity: 42,
      unit: 'yd3',
      unitPriceMinor: 18_500,
      amountMinor: 777_000,
      sourceType: 'takeoff',
      confidence: 'takeoff',
    },
    {
      costCode: '09-900',
      division: '09 Finishes',
      trade: null,
      label: 'Paint allowance',
      kind: 'allowance',
      quantity: null,
      unit: null,
      unitPriceMinor: null,
      amountMinor: null,
      sourceType: 'manual',
      confidence: 'missing',
    },
  ],
  totalMinor: 777_000,
  unpricedLineCount: 1,
  approvals: [
    { party: 'builder', signerName: 'Sam Alam', approvedAt: '2026-11-29T15:00:00.000Z' },
    { party: 'customer', signerName: 'Pat Homeowner', approvedAt: '2026-11-29T16:00:00.000Z' },
  ],
};

describe('budget ledger PDF', () => {
  it('renders version, approvals, and honest missing prices', async () => {
    const text = collectText(documentFor(fixture));
    // The heading splits "version" and the number into separate text
    // nodes; the document id and revision line carry version 2 intact.
    expect(text).toContain('BL-J-1001-V2');
    expect(text).toContain('Rev 2');
    expect(text).toContain('Slab pour');
    expect(text).toContain('Price missing');
    expect(text).toContain('Pat Homeowner');
    const rendered = await renderToBuffer(fixture);
    expect(rendered.buffer.length).toBeGreaterThan(1000);
    expect(rendered.pageCount).toBeGreaterThanOrEqual(1);
  });
});
