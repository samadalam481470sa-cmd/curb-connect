import { and, desc, eq } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import { enterpriseRfqDeliveries as deliveries } from '../../db/schema/enterpriseRfqDelivery';
import { enterpriseRfqResponses as responses } from '../../db/schema/enterpriseRfqResponses';
import { enterpriseRfqReviewSources as sources } from '../../db/schema/enterpriseRfqReviewSources';
import { problem } from '../../http/problem';
import { readRfqDeliveryScope, type DeliveryScope } from './rfqDeliveryData';
import { lockRfqVendors } from './rfqVendors';


export function reviewSourceScope(scope: DeliveryScope) {
  return and(
    eq(sources.orgId, scope.orgId),
    eq(sources.projectId, scope.projectId),
    eq(sources.packageId, scope.packageId),
  );
}

export async function currentReviewedVendorResponse(
  tx: Tx,
  scope: DeliveryScope,
  invitationId: string,
  responseId: string,
) {
  await lockRfqVendors(tx, scope.orgId);
  const [latest] = await tx
    .select()
    .from(responses)
    .where(
      and(
        eq(responses.orgId, scope.orgId),
        eq(responses.projectId, scope.projectId),
        eq(responses.packageId, scope.packageId),
        eq(responses.invitationId, invitationId),
      ),
    )
    .orderBy(desc(responses.revision))
    .limit(1);
  if (latest?.id !== responseId)
    throw problem('precondition_failed', 'Review the latest vendor response before continuing.');
  const [delivery] = await tx
    .select()
    .from(deliveries)
    .where(
      and(
        eq(deliveries.orgId, scope.orgId),
        eq(deliveries.projectId, scope.projectId),
        eq(deliveries.packageId, scope.packageId),
        eq(deliveries.invitationId, invitationId),
        eq(deliveries.id, latest.deliveryId),
      ),
    );
  const receiver = delivery && (await readRfqDeliveryScope(tx, delivery, true));
  if (!receiver)
    throw problem(
      'conflict',
      'Review the current vendor qualification and invitation before continuing.',
    );
  return { latest, vendorName: receiver.invitation.vendorName };
}

export async function assertReviewedVendorQuoteCurrent(
  tx: Tx,
  scope: DeliveryScope,
  quoteId: string,
) {
  const [linked] = await tx
    .select()
    .from(sources)
    .where(and(reviewSourceScope(scope), eq(sources.quoteId, quoteId)));
  if (linked)
    await currentReviewedVendorResponse(tx, scope, linked.invitationId, linked.responseId);
}
