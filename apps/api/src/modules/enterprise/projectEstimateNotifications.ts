import { and, eq, gt, isNull, notExists, or } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import { enterpriseEstimates } from '../../db/schema/enterpriseEstimates';
import { enterpriseSettings } from '../../db/schema/enterprise';
import { memberships, permissionOverrides } from '../../db/schema/team';
import { notify } from '../../services/notifications';

export async function notifyProjectEstimateDraft(
  tx: Tx,
  {
    orgId,
    projectId,
    estimateId,
    eventId,
  }: {
    orgId: string;
    projectId: string;
    estimateId: string;
    eventId: string;
  },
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
    .select({ membershipId: memberships.id })
    .from(enterpriseEstimates)
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, orgId), eq(enterpriseSettings.enabled, true)),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, enterpriseEstimates.createdByUserId),
        eq(memberships.status, 'active'),
        notExists(denied),
      ),
    )
    .where(
      and(
        eq(enterpriseEstimates.orgId, orgId),
        eq(enterpriseEstimates.projectId, projectId),
        eq(enterpriseEstimates.id, estimateId),
      ),
    );
  if (!recipient) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient.membershipId,
    title: 'Project estimate draft saved',
    category: 'system',
    link: '/enterprise/projects/' + projectId + '/estimate',
    dedupeKey: 'estimating.draft_created:' + estimateId,
    channels: ['in_app'],
    correlationId: eventId,
  });
}
