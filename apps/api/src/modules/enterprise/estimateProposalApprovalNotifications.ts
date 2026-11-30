import { and, eq, gt, isNull, notExists, or } from 'drizzle-orm';
import { z } from 'zod';
import { enterpriseSettings } from '../../db/schema/enterprise';
import { projectEstimateProposalApprovals as approvals } from '../../db/schema/enterpriseEstimateProposalApproval';
import { memberships, permissionOverrides } from '../../db/schema/team';
import type { Tx } from '../../db/runtime';
import { notify } from '../../services/notifications';

export const ProjectProposalApprovalEvent = z.object({ approvalId: z.uuid(), projectId: z.uuid() });

export async function notifyProjectProposalApproval(
  tx: Tx,
  orgId: string,
  eventId: string,
  { approvalId, projectId }: z.infer<typeof ProjectProposalApprovalEvent>,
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
    .from(approvals)
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, orgId), eq(enterpriseSettings.enabled, true)),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, approvals.approvedByUserId),
        eq(memberships.status, 'active'),
        notExists(denied),
      ),
    )
    .where(
      and(
        eq(approvals.orgId, orgId),
        eq(approvals.id, approvalId),
        eq(approvals.projectId, projectId),
      ),
    );
  if (!recipient) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient.id,
    title: 'Project proposal scope approved',
    category: 'system',
    link: '/enterprise/projects/' + projectId + '/estimate',
    channels: ['in_app'],
    dedupeKey: 'estimating.proposal_scope_approved:' + approvalId,
    correlationId: eventId,
  });
}
