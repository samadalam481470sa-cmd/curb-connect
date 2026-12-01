import { canWithOverrides } from '@fieldline/contracts';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseSettings } from '../../db/schema/enterprise';
import { enterpriseBidFxRates as rates } from '../../db/schema/enterpriseBidFx';
import { memberships, permissionOverrides } from '../../db/schema/team';
import { notify } from '../../services/notifications';

export const BidFxRateEvent = z.object({ rateId: z.uuid() });

export async function notifyBidFxRate(tx: Tx, orgId: string, eventId: string, rateId: string) {
  const action = 'org:settings_update' as const;
  const [recipient] = await tx
    .select({
      id: memberships.id,
      role: memberships.role,
      effect: permissionOverrides.effect,
      expiresAt: permissionOverrides.expiresAt,
    })
    .from(rates)
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, orgId), eq(enterpriseSettings.enabled, true)),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, rates.recordedByUserId),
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
    .where(and(eq(rates.orgId, orgId), eq(rates.id, rateId)));
  if (!recipient) return;
  const overrides = recipient.effect
    ? [{ action, effect: recipient.effect, expiresAt: recipient.expiresAt?.toISOString() }]
    : [];
  if (!canWithOverrides(recipient.role, action, overrides)) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient.id,
    category: 'system',
    channels: ['in_app'],
    title: 'Bid exchange rate recorded',
    link: '/enterprise/bids',
    dedupeKey: 'bid.fx_rate_recorded:' + rateId,
    correlationId: eventId,
  });
}
