import { and, eq, gt, isNull, notExists, or } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseSettings } from '../../db/schema/enterprise';
import { projectEstimateBudgetConversions as conversions } from '../../db/schema/enterpriseEstimateBudgetConversion';
import { memberships, permissionOverrides } from '../../db/schema/team';
import { notify } from '../../services/notifications';

export const EstimateBudgetConversionEvent = z.object({
  projectId: z.uuid(),
  conversionId: z.uuid(),
  budgetId: z.uuid(),
});

export async function notifyEstimateBudgetConversion(
  tx: Tx,
  orgId: string,
  eventId: string,
  { projectId, conversionId, budgetId }: z.infer<typeof EstimateBudgetConversionEvent>,
) {
  const denied = tx
    .select({ id: permissionOverrides.id })
    .from(permissionOverrides)
    .where(
      and(
        eq(permissionOverrides.orgId, orgId),
        eq(permissionOverrides.membershipId, memberships.id),
        eq(permissionOverrides.action, 'enterprise_budget:read'),
        eq(permissionOverrides.effect, 'deny'),
        or(isNull(permissionOverrides.expiresAt), gt(permissionOverrides.expiresAt, new Date())),
      ),
    );
  const [recipient] = await tx
    .select({ id: memberships.id })
    .from(conversions)
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, orgId), eq(enterpriseSettings.enabled, true)),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, conversions.createdByUserId),
        eq(memberships.status, 'active'),
        notExists(denied),
      ),
    )
    .where(
      and(
        eq(conversions.orgId, orgId),
        eq(conversions.id, conversionId),
        eq(conversions.projectId, projectId),
        eq(conversions.budgetId, budgetId),
      ),
    );
  if (!recipient) return;
  await notify(tx, {
    orgId,
    correlationId: eventId,
    recipientMembershipId: recipient.id,
    title: 'Estimate converted to project budget',
    category: 'system',
    channels: ['in_app'],
    link: '/enterprise/projects/' + projectId + '/budget',
    dedupeKey: 'budget.estimate_converted:' + conversionId,
  });
}
