import { Document, Text, View } from '@react-pdf/renderer';
import { formatMoney } from '../format';
import { Banner, Bullets, DocPage, KeyValue, s } from '../layout';
import type { SalesContractDraftSnapshot } from '../snapshots';

export function SalesContractDraftDocument({ snapshot }: { snapshot: SalesContractDraftSnapshot }) {
  const timestamp = new Date(snapshot.meta.issuedAt);
  return (
    <Document
      title={'Unsigned contract draft ' + snapshot.meta.documentId}
      creationDate={timestamp}
      modificationDate={timestamp}
    >
      <DocPage title="Unsigned contract draft" meta={snapshot.meta}>
        <Text style={s.h1}>Unsigned contract draft</Text>
        <Banner tone="warning" title="Prepared for internal review" />
        <KeyValue k="Buyer" v={snapshot.buyer} />
        <KeyValue k="Prepared for signers" v={snapshot.signerNames.join(', ')} />
        <KeyValue
          k="Accepted proposal"
          v={snapshot.proposalNumber + ' · Version ' + snapshot.proposalVersion}
        />
        <KeyValue
          k="Legal template"
          v={snapshot.templateName + ' · Revision ' + snapshot.templateRevision}
        />
        <KeyValue k="Jurisdiction" v={snapshot.jurisdiction} />
        <KeyValue k="Accepted amount" v={formatMoney(snapshot.total)} />
        <Text style={s.h2}>Accepted scope</Text>
        <Bullets items={snapshot.inclusions} />
        {snapshot.exclusions.length > 0 && (
          <View>
            <Text style={s.h2}>Exclusions</Text>
            <Bullets items={snapshot.exclusions} />
          </View>
        )}
        {snapshot.allowances.length > 0 && (
          <View>
            <Text style={s.h2}>Allowances</Text>
            <Bullets
              items={snapshot.allowances.map(
                ({ label, amount }) => label + ' · ' + formatMoney(amount),
              )}
            />
          </View>
        )}
        <Text style={s.h2}>Accepted payment terms</Text>
        <Bullets items={snapshot.paymentTerms} />
        <Text>{snapshot.taxTreatment}</Text>
        <Text style={s.h2}>Approved legal terms</Text>
        <Bullets items={snapshot.terms} />
      </DocPage>
    </Document>
  );
}
