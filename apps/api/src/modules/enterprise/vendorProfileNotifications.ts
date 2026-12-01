import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import {
  enterpriseVendorOnboardingInvites as invites,
  enterpriseVendorOnboardingProfileRevisions as profiles,
} from '../../db/schema/enterpriseVendorOnboarding';
import { memberships } from '../../db/schema/team';
import { notify } from '../../services/notifications';
import { authorizedRfqSender } from './rfqDeliveryWorker';

export const VendorProfileEvent = z.object({ profileId: z.uuid() });

export async function notifyVendorProfile(
  tx: Tx,
  orgId: string,
  eventId: string,
  { profileId }: z.infer<typeof VendorProfileEvent>,
) {
  const [recipient] = await tx
    .select({ id: memberships.id, userId: memberships.userId })
    .from(profiles)
    .innerJoin(invites, and(eq(invites.orgId, orgId), eq(invites.id, profiles.vendorId)))
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, invites.invitedByUserId),
        eq(memberships.status, 'active'),
      ),
    )
    .where(and(eq(profiles.orgId, orgId), eq(profiles.id, profileId)));
  if (!recipient || !(await authorizedRfqSender(tx, orgId, recipient.userId))) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient.id,
    title: 'Vendor profile submitted for review',
    category: 'system',
    link: '/enterprise/bids',
    dedupeKey: 'vendor.onboarding_profile_submitted:' + profileId,
    channels: ['in_app'],
    correlationId: eventId,
  });
}
