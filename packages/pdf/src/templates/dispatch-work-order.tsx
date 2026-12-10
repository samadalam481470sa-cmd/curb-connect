import { Document, Text } from '@react-pdf/renderer';
import { formatMoney } from '../format';
import { Bullets, DocPage, KeyValue, s } from '../layout';
import type { DispatchWorkOrderPdfSnapshot } from '../snapshots';

const title = 'Work order draft';
export function DispatchWorkOrderDocument({
  snapshot,
}: {
  snapshot: DispatchWorkOrderPdfSnapshot;
}) {
  const created = new Date(snapshot.meta.issuedAt);
  return (
    <Document
      title={title + ' ' + snapshot.meta.documentId}
      author={snapshot.meta.organization.name}
      creator={snapshot.meta.productName ?? 'Field Pro'}
      creationDate={created}
      modificationDate={created}
    >
      <DocPage meta={snapshot.meta} title={title}>
        <Text style={s.h1}>{title}</Text>
        <KeyValue k="Project" v={snapshot.projectName} />
        <KeyValue k="Contractor" v={snapshot.vendorName} />
        <KeyValue k="Trade" v={snapshot.tradeName} />
        <KeyValue
          k="Purchase order"
          v={snapshot.purchaseOrderId + ' · Revision ' + snapshot.purchaseOrderRevision}
        />
        <KeyValue k="Site" v={'Lot ' + snapshot.lotNumber + ' · ' + snapshot.address} />
        <KeyValue k="Requested start" v={snapshot.requestedStartAt} />
        <KeyValue k="Requested end" v={snapshot.requestedEndAt} />
        <KeyValue
          k="Site contact"
          v={snapshot.siteContact.name + ' · ' + snapshot.siteContact.phone}
        />
        {snapshot.compensation && (
          <KeyValue k="Contractor compensation" v={formatMoney(snapshot.compensation)} />
        )}
        <Text style={s.h2}>Scope revision {snapshot.scopeRevision}</Text>
        <Text>{snapshot.scope}</Text>
        <Text style={s.h2}>Site safety</Text>
        <Text>{snapshot.safetyInstructions}</Text>
        <Text style={s.h2}>Approved plan revisions</Text>
        <Bullets
          items={snapshot.attachments.map(
            ({ filename, revision }) => filename + ' · Revision ' + revision,
          )}
        />
      </DocPage>
    </Document>
  );
}
