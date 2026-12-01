import { and, eq, gt, isNull, notExists, or } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseSettings } from '../../db/schema/enterprise';
import { enterpriseRfqInvitationRequests as requests } from '../../db/schema/enterpriseRfqInvitations';
import { memberships, permissionOverrides } from '../../db/schema/team';
import { notify } from '../../services/notifications';

export const RfqInvitationEvent = z.object({
  projectId: z.uuid(),
  packageId: z.uuid(),
  clientRequestId: z.uuid(),
});

export async function notifyRfqInvitationReceipt(
  tx: Tx,
  orgId: string,
  eventId: string,
  { projectId, packageId, clientRequestId }: z.infer<typeof RfqInvitationEvent>,
) {
  const denied = tx
    .select({ id: permissionOverrides.id })
    .from(permissionOverrides)
    .where(
      and(
        eq(permissionOverrides.orgId, orgId),
        eq(permissionOverrides.membershipId, memberships.id),
        eq(permissionOverrides.action, 'job:read'),
        eq(permissionOverrides.effect, 'deny'),
        or(isNull(permissionOverrides.expiresAt), gt(permissionOverrides.expiresAt, new Date())),
      ),
    );
  const [recipient] = await tx
    .select({ id: memberships.id })
    .from(requests)
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, orgId), eq(enterpriseSettings.enabled, true)),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, requests.createdByUserId),
        eq(memberships.status, 'active'),
        notExists(denied),
      ),
    )
    .where(
      and(
        eq(requests.orgId, orgId),
        eq(requests.projectId, projectId),
        eq(requests.packageId, packageId),
        eq(requests.clientRequestId, clientRequestId),
      ),
    );
  if (!recipient) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient.id,
    category: 'system',
    channels: ['in_app'],
    title: 'Qualified RFQ invitations prepared',
    link: '/enterprise/bids',
    dedupeKey: 'bid.vendor_invitations_prepared:' + packageId + ':' + clientRequestId,
    correlationId: eventId,
  });
}
