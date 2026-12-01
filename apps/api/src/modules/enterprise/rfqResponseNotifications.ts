import { canWithOverrides } from '@fieldline/contracts';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseSettings } from '../../db/schema/enterprise';
import { enterpriseReviewedRfqs as drafts } from '../../db/schema/enterpriseReviewedRfq';
import { enterpriseRfqResponses as responses } from '../../db/schema/enterpriseRfqResponses';
import { memberships, permissionOverrides } from '../../db/schema/team';
import { notify } from '../../services/notifications';

export const RfqResponseEvent = z.object({
  projectId: z.uuid(),
  packageId: z.uuid(),
  responseId: z.uuid(),
});

export async function notifyRfqResponse(
  tx: Tx,
  orgId: string,
  eventId: string,
  { projectId, packageId, responseId }: z.infer<typeof RfqResponseEvent>,
  eventType:
    | 'bid.vendor_response_received'
    | 'bid.vendor_response_review_prepared' = 'bid.vendor_response_received',
) {
  const action = 'org:settings_update' as const;
  const [record] = await tx
    .select({
      membership: memberships.id,
      role: memberships.role,
      effect: permissionOverrides.effect,
      expiresAt: permissionOverrides.expiresAt,
    })
    .from(responses)
    .innerJoin(
      drafts,
      and(
        eq(drafts.orgId, orgId),
        eq(drafts.projectId, projectId),
        eq(drafts.packageId, packageId),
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
        eq(memberships.userId, drafts.preparedByUserId),
        eq(memberships.status, 'active'),
      ),
    )
    .leftJoin(
      permissionOverrides,
      and(
        eq(permissionOverrides.orgId, orgId),
        eq(permissionOverrides.membershipId, memberships.id),
        eq(permissionOverrides.action, action),
      ),
    )
    .where(
      and(
        eq(responses.orgId, orgId),
        eq(responses.projectId, projectId),
        eq(responses.packageId, packageId),
        eq(responses.id, responseId),
      ),
    );
  if (!record) return;
  const overrides = record.effect
    ? [{ action, effect: record.effect, expiresAt: record.expiresAt?.toISOString() }]
    : [];
  if (!canWithOverrides(record.role, action, overrides)) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: record.membership,
    category: 'system',
    channels: ['in_app'],
    title:
      eventType === 'bid.vendor_response_received'
        ? 'Vendor RFQ response received'
        : 'Vendor quote ready for responsiveness review',
    link: '/enterprise/bids',
    dedupeKey: eventType + ':' + responseId,
    correlationId: eventId,
  });
}
