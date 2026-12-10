import { DispatchWorkOrderPreview } from '@fieldline/contracts';
import { formatMoney, renderToBuffer } from '@fieldline/pdf';
import type { z } from 'zod';
import type { dispatchDraftRevisions } from '../../db/schema/enterpriseDispatch';

type Draft = typeof dispatchDraftRevisions.$inferSelect;
type Preview = z.infer<typeof DispatchWorkOrderPreview>;

export function dispatchPreview(
  { draftId, revision, snapshot }: Draft,
  includeCompensation: boolean,
) {
  const {
    projectName,
    builderName,
    assignment,
    lot,
    plans,
    purchaseOrder,
    recipientEmail,
    currency,
    requestedStartAt,
    requestedEndAt,
    siteContact,
    safetyInstructions,
  } = snapshot;
  const subject = ['Work order draft', draftId, assignment.tradeName, projectName]
    .join(' · ')
    .replace(/\s+/g, ' ');
  const compensation = includeCompensation
    ? { amountMinor: purchaseOrder.amountMinor, currency }
    : null;
  const body = [
    'Work order ' + draftId + ' · Revision ' + revision,
    builderName + ' · ' + projectName,
    'Site: Lot ' + lot.lotNumber + ' · ' + lot.address,
    'Requested window: ' + requestedStartAt + ' to ' + requestedEndAt,
    'Site contact: ' + siteContact.name + ' · ' + siteContact.phone,
    'Scope: ' + assignment.scope,
    ...(compensation ? ['Contractor compensation: ' + formatMoney(compensation)] : []),
    'Safety: ' + safetyInstructions,
    'Approved plan revisions: ' +
      plans.map(({ filename, revision }) => filename + ' r' + revision).join(', '),
  ].join('\n');
  return DispatchWorkOrderPreview.parse({
    draftId,
    revision,
    projectName,
    builderName,
    recipientEmail,
    vendorName: assignment.vendorName,
    tradeName: assignment.tradeName,
    scope: assignment.scope,
    scopeRevision: assignment.scopeRevision,
    purchaseOrderId: purchaseOrder.id,
    purchaseOrderRevision: purchaseOrder.revision,
    lotNumber: lot.lotNumber,
    address: lot.address,
    requestedStartAt,
    requestedEndAt,
    siteContact,
    safetyInstructions,
    attachments: plans,
    compensation,
    subject,
    body,
  });
}

export function renderDispatchPreview(preview: Preview, createdAt: string) {
  const {
    draftId,
    revision,
    builderName,
    recipientEmail: _recipient,
    subject: _subject,
    body: _body,
    ...packet
  } = preview;
  return renderToBuffer({
    ...packet,
    kind: 'dispatch_work_order',
    meta: {
      documentId: draftId,
      revision,
      issuedAt: createdAt,
      organization: { name: builderName },
    },
  });
}
