import { Document, Text } from '@react-pdf/renderer';
import { formatMoney } from '../format';
import { Banner, DocPage, KeyValue, Table, s } from '../layout';
import type { BudgetLedgerSnapshot } from '../snapshots';

const TITLE = 'Budget ledger';

export function BudgetLedgerDocument({ snapshot }: { snapshot: BudgetLedgerSnapshot }) {
  const money = (minor: number | null) =>
    minor === null
      ? 'Price missing'
      : formatMoney({ amountMinor: minor, currency: snapshot.currency });
  const qty = (v: number | null, unit: string | null) =>
    v === null ? '—' : `${v.toLocaleString('en-US')}${unit ? ` ${unit}` : ''}`;

  return (
    <Document
      title={`${TITLE} ${snapshot.jobNumber} v${snapshot.versionNumber} ${snapshot.meta.documentId}`}
      author={snapshot.meta.organization.name}
      creator={snapshot.meta.productName ?? 'Field Pro'}
      producer={snapshot.meta.productName ?? 'Field Pro'}
      language={snapshot.meta.locale ?? 'en-US'}
      creationDate={new Date(snapshot.meta.issuedAt)}
      modificationDate={new Date(snapshot.meta.issuedAt)}
    >
      <DocPage meta={snapshot.meta} title={TITLE}>
        <Text style={s.h1}>
          {TITLE} — version {snapshot.versionNumber}
        </Text>
        <KeyValue k="Job" v={`${snapshot.jobNumber} — ${snapshot.jobTitle}`} />
        <KeyValue k="Ledger" v={snapshot.ledgerLabel} />
        <KeyValue k="Contractor" v={snapshot.meta.organization.name} />
        <KeyValue k="Version status" v={snapshot.versionStatus} />
        <KeyValue k="Document" v={snapshot.meta.documentId} />
        {snapshot.approvals.map((a) => (
          <KeyValue
            key={`${a.party}-${a.signerName}`}
            k={`Approved (${a.party})`}
            v={`${a.signerName} — ${a.approvedAt.slice(0, 10)}`}
          />
        ))}

        <Banner tone="warning" title="Budget version as stored">
          This sheet prints one stored budget version exactly as recorded. Amounts come from
          contractor-entered prices and stored plan quantities; a line with no entered price
          prints as "Price missing" and is not included in the total. Approved versions change
          only through formal change orders.
        </Banner>

        <Text style={s.h2}>Budget lines</Text>
        <Table
          columns={[
            { header: 'Code', width: 1, cell: (r) => r.costCode },
            { header: 'Description', width: 3, cell: (r) => r.label },
            { header: 'Division', width: 2, cell: (r) => r.division ?? '—' },
            { header: 'Qty', width: 2, align: 'right', cell: (r) => qty(r.quantity, r.unit) },
            { header: 'Unit price', width: 2, align: 'right', cell: (r) => money(r.unitPriceMinor) },
            { header: 'Amount', width: 2, align: 'right', cell: (r) => money(r.amountMinor) },
          ]}
          rows={snapshot.lines}
          rowKey={(r, i) => `${r.costCode}-${i}`}
        />

        <Text style={s.h2}>Totals</Text>
        <KeyValue
          k="Total (priced lines)"
          v={snapshot.totalMinor === null ? 'Insufficient data' : money(snapshot.totalMinor)}
        />
        <KeyValue k="Unpriced lines" v={String(snapshot.unpricedLineCount)} />
      </DocPage>
    </Document>
  );
}
