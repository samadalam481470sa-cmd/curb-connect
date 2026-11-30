import { and, eq, gt, isNull, notExists, or } from 'drizzle-orm';
import { z } from 'zod';
import { enterpriseSettings } from '../../db/schema/enterprise';
import { projectEstimatePricingCalculations as calculations } from '../../db/schema/enterpriseEstimatePricing';
import { memberships, permissionOverrides } from '../../db/schema/team';
import type { Tx } from '../../db/runtime';
import { notify } from '../../services/notifications';

export const EstimatePricingSavedEvent = z.object({
  calculationId: z.uuid(),
  estimateRevisionId: z.uuid(),
  projectId: z.uuid(),
});

export async function notifyEstimatePricingSaved(
  tx: Tx,
  orgId: string,
  eventId: string,
  { calculationId, estimateRevisionId, projectId }: z.infer<typeof EstimatePricingSavedEvent>,
) {
  const denied = tx
    .select({ id: permissionOverrides.id })
    .from(permissionOverrides)
    .where(
      and(
        eq(permissionOverrides.orgId, orgId),
        eq(permissionOverrides.membershipId, memberships.id),
        eq(permissionOverrides.effect, 'deny'),
        eq(permissionOverrides.action, 'estimate:read'),
        or(isNull(permissionOverrides.expiresAt), gt(permissionOverrides.expiresAt, new Date())),
      ),
    );
  const [recipient] = await tx
    .select({ id: memberships.id })
    .from(calculations)
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, orgId), eq(enterpriseSettings.enabled, true)),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, calculations.createdByUserId),
        eq(memberships.status, 'active'),
        notExists(denied),
      ),
    )
    .where(
      and(
        eq(calculations.orgId, orgId),
        eq(calculations.id, calculationId),
        eq(calculations.projectId, projectId),
        eq(calculations.estimateRevisionId, estimateRevisionId),
      ),
    );
  if (!recipient) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient.id,
    title: 'Estimate pricing calculation saved',
    category: 'system',
    link: '/enterprise/projects/' + projectId + '/estimate',
    dedupeKey: 'estimating.price_calculated:' + calculationId,
    channels: ['in_app'],
    correlationId: eventId,
  });
}
