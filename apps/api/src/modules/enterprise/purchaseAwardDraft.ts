import type { enterpriseBidApprovedAwards as approvedAwards } from '../../db/schema/enterpriseBidAward';
import type { enterpriseBidPackages as packages, enterpriseBidQuotes as quotes } from '../../db/schema/enterpriseBidding';
import { enterprisePurchaseOrders as orders } from '../../db/schema/enterprisePurchasing';
import type { Tx } from '../../db/runtime';
import { problem } from '../../http/problem';
import { enqueue } from '../../jobs/outbox';
import { audit } from './access';
import { queueDraftPurchaseAdvisory } from './financeVarianceAlerts';
import { resolvePurchaseDeliveryAddress } from './purchaseDeliveryAddresses';
import { purchaseSourceLineSnapshot } from './purchaseSourceLineSnapshot';

export async function createPurchaseDraftFromAward(
  tx: Tx,
  pack: typeof packages.$inferSelect,
  quote: typeof quotes.$inferSelect,
  approved: typeof approvedAwards.$inferSelect | undefined,
  userId: string,
  input: { costCode: string; requestedDeliveryOn?: string | null; deliveryAddress?: string; deliveryAddressId?: string },
  correlationId: string,
) {
  const { orgId, projectId } = pack;
  if (approved && approved.budget.costCode !== input.costCode)
    throw problem('validation_failed', 'Use the cost code approved for the awarded scope.');
  const awardSource = approved ? purchaseSourceLineSnapshot(quote, {
    id: approved.id,
    approvalId: approved.approvalId,
    costCode: approved.budget.costCode,
    fxConversion: approved.fxConversion,
    selectedAlternates: approved.selectedAlternates,
  }) : undefined;
  const address = await resolvePurchaseDeliveryAddress(tx, { orgId, projectId }, input);
  const [row] = await tx.insert(orders).values({
    ...address,
    orgId,
    projectId,
    costCode: input.costCode,
    requestedDeliveryOn: input.requestedDeliveryOn,
    bidPackageId: pack.id,
    quoteId: quote.id,
    awardRevision: pack.revision,
    awardSource,
    title: pack.title,
    scope: pack.scope,
    vendorName: quote.vendorName,
    amountMinor: awardSource ? Number(awardSource.totalMinor) : quote.amountMinor,
    quoteValidThrough: quote.validThrough,
    createdByUserId: userId,
  }).returning();
  if (!row) throw problem('internal');
  await audit(tx, orgId, userId, 'purchase_order', row.id, 'purchase_order.drafted', null, row);
  await queueDraftPurchaseAdvisory(tx, row, correlationId);
  if (row.deliveryAddressId) {
    await enqueue(tx, {
      orgId, task: 'purchase.delivery_linked', aggregateType: 'purchase_order', aggregateId: row.id,
      payload: { projectId, orderId: row.id, deliveryAddressId: row.deliveryAddressId },
      correlationId, jobKey: 'purchase.delivery_linked:' + row.id,
    });
  }
  return row;
}
