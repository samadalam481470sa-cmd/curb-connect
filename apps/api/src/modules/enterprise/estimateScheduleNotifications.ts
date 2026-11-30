import { and, eq, gt, isNotNull, isNull, notExists, or } from 'drizzle-orm';
import { z } from 'zod';
import { enterpriseSettings } from '../../db/schema/enterprise';
import { projectEstimateScheduleDrafts as drafts } from '../../db/schema/enterpriseEstimateSchedule';
import { memberships, permissionOverrides } from '../../db/schema/team';
import type { Tx } from '../../db/runtime';
import { notify } from '../../services/notifications';

export const EstimateScheduleEvent = z.object({
  projectId: z.uuid(),
  draftId: z.uuid(),
  estimateRevisionId: z.uuid(),
});

export async function notifyEstimateSchedule(
  tx: Tx,
  orgId: string,
  eventId: string,
  { projectId, draftId, estimateRevisionId }: z.infer<typeof EstimateScheduleEvent>,
  phase: 'drafted' | 'published',
) {
  const denied = tx
    .select({ id: permissionOverrides.id })
    .from(permissionOverrides)
    .where(
      and(
        eq(permissionOverrides.orgId, orgId),
        eq(permissionOverrides.membershipId, memberships.id),
        eq(permissionOverrides.effect, 'deny'),
        eq(permissionOverrides.action, 'schedule:read'),
        or(isNull(permissionOverrides.expiresAt), gt(permissionOverrides.expiresAt, new Date())),
      ),
    );
  const [recipient] = await tx
    .select({ id: memberships.id })
    .from(drafts)
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, orgId), eq(enterpriseSettings.enabled, true)),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, drafts.createdByUserId),
        eq(memberships.status, 'active'),
        notExists(denied),
      ),
    )
    .where(
      and(
        eq(drafts.orgId, orgId),
        eq(drafts.id, draftId),
        eq(drafts.projectId, projectId),
        eq(drafts.estimateRevisionId, estimateRevisionId),
        phase === 'published' ? isNotNull(drafts.publishedAt) : undefined,
      ),
    );
  if (!recipient) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient.id,
    title: phase === 'drafted' ? 'Estimate schedule draft saved' : 'Estimate schedule published',
    category: 'system',
    link: '/enterprise/projects/' + projectId + '/estimate',
    dedupeKey: 'estimating.schedule_' + phase + ':' + draftId,
    channels: ['in_app'],
    correlationId: eventId,
  });
}
