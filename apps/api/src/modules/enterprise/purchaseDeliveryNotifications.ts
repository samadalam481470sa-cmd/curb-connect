import { and, eq, gt, isNull, notExists, or } from 'drizzle-orm';
import { z } from 'zod';
import { enterpriseSettings } from '../../db/schema/enterprise';
import {
  enterprisePurchaseDeliveryAddresses as addresses,
  enterprisePurchaseOrders as orders,
} from '../../db/schema/enterprisePurchasing';
import { memberships, permissionOverrides } from '../../db/schema/team';
import type { Tx } from '../../db/runtime';
import { notify } from '../../services/notifications';

export const PurchaseDeliveryLinkEvent = z.object({
  projectId: z.uuid(),
  orderId: z.uuid(),
  deliveryAddressId: z.uuid(),
});

export async function notifySavedPurchaseDelivery(
  tx: Tx,
  orgId: string,
  eventId: string,
  { projectId, orderId, deliveryAddressId }: z.infer<typeof PurchaseDeliveryLinkEvent>,
) {
  const deny = tx
    .select({ id: permissionOverrides.id })
    .from(permissionOverrides)
    .where(
      and(
        eq(permissionOverrides.orgId, orgId),
        eq(permissionOverrides.membershipId, memberships.id),
        eq(permissionOverrides.effect, 'deny'),
        eq(permissionOverrides.action, 'org:settings_update'),
        or(isNull(permissionOverrides.expiresAt), gt(permissionOverrides.expiresAt, new Date())),
      ),
    );
  const [recipient] = await tx
    .select({ id: memberships.id })
    .from(orders)
    .innerJoin(
      addresses,
      and(
        eq(addresses.orgId, orders.orgId),
        eq(addresses.projectId, orders.projectId),
        eq(addresses.id, deliveryAddressId),
      ),
    )
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, orgId), eq(enterpriseSettings.enabled, true)),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, orders.createdByUserId),
        eq(memberships.status, 'active'),
        notExists(deny),
      ),
    )
    .where(and(eq(orders.orgId, orgId), eq(orders.id, orderId), eq(orders.projectId, projectId)));
  if (!recipient) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient.id,
    title: 'Purchase draft saved with a project delivery address',
    category: 'system',
    link: '/enterprise/costing',
    dedupeKey: 'purchase.delivery_linked:' + orderId,
    channels: ['in_app'],
    correlationId: eventId,
  });
}
