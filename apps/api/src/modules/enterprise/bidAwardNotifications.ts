import { and, eq, gt, isNull, notExists, or } from 'drizzle-orm';
import { z } from 'zod';
import { enterpriseSettings } from '../../db/schema/enterprise';
import {
  enterpriseBidApprovedAwards as awards,
  enterpriseBidAwardApprovals as approvals,
} from '../../db/schema/enterpriseBidAward';
import { memberships, permissionOverrides } from '../../db/schema/team';
import type { Tx } from '../../db/runtime';
import { notify } from '../../services/notifications';

export const BidAwardEvent = z.object({
  projectId: z.uuid(),
  packageId: z.uuid(),
  recordId: z.uuid(),
});

export async function notifyBidAward(
  tx: Tx,
  orgId: string,
  eventId: string,
  { projectId, packageId, recordId }: z.infer<typeof BidAwardEvent>,
  phase: 'approved' | 'awarded',
) {
  const source =
    phase === 'approved'
      ? tx
          .select({ id: approvals.id, userId: approvals.approvedByUserId })
          .from(approvals)
          .where(
            and(
              eq(approvals.orgId, orgId),
              eq(approvals.projectId, projectId),
              eq(approvals.packageId, packageId),
              eq(approvals.id, recordId),
            ),
          )
          .as('bid_award_actor')
      : tx
          .select({ id: awards.id, userId: awards.awardedByUserId })
          .from(awards)
          .where(
            and(
              eq(awards.orgId, orgId),
              eq(awards.projectId, projectId),
              eq(awards.packageId, packageId),
              eq(awards.id, recordId),
            ),
          )
          .as('bid_award_actor');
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
    .from(source)
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, orgId), eq(enterpriseSettings.enabled, true)),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, source.userId),
        eq(memberships.status, 'active'),
        notExists(deny),
      ),
    );
  if (!recipient) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient.id,
    title: phase === 'approved' ? 'Bid award approval saved' : 'Bid award decision recorded',
    category: 'system',
    link: '/enterprise/bids',
    dedupeKey: 'bid.award_' + phase + ':' + recordId,
    channels: ['in_app'],
    correlationId: eventId,
  });
}
