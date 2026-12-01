import { and, eq, gt, isNull, notExists, or } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseSettings } from '../../db/schema/enterprise';
import {
  enterpriseReviewedRfqs as drafts,
  enterpriseReviewedRfqIssues as issues,
} from '../../db/schema/enterpriseReviewedRfq';
import { enterpriseRfqDeadlineExtensions as extensions } from '../../db/schema/enterpriseRfqDeadlines';
import { memberships, permissionOverrides } from '../../db/schema/team';
import { notify } from '../../services/notifications';

export const ReviewedRfqEvent = z.object({
  projectId: z.uuid(),
  packageId: z.uuid(),
  issueId: z.uuid().optional(),
  extensionId: z.uuid().optional(),
});
export async function notifyReviewedRfq(
  tx: Tx,
  orgId: string,
  eventId: string,
  input: z.infer<typeof ReviewedRfqEvent>,
) {
  const { projectId, packageId, issueId, extensionId } = input;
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
  if (extensionId) {
    if (!issueId) return;
    const [extension] = await tx
      .select({ id: extensions.id })
      .from(extensions)
      .where(
        and(
          eq(extensions.orgId, orgId),
          eq(extensions.projectId, projectId),
          eq(extensions.packageId, packageId),
          eq(extensions.issueId, issueId),
          eq(extensions.id, extensionId),
        ),
      );
    if (!extension) return;
  }
  const [recipient] = await tx
    .select({ id: memberships.id })
    .from(drafts)
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, orgId), eq(enterpriseSettings.enabled, true)),
    )
    .leftJoin(
      issues,
      and(
        eq(issues.orgId, drafts.orgId),
        eq(issues.projectId, drafts.projectId),
        eq(issues.packageId, drafts.packageId),
      ),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.status, 'active'),
        notExists(denied),
        eq(memberships.userId, issueId ? issues.issuedByUserId : drafts.preparedByUserId),
      ),
    )
    .where(
      and(
        eq(drafts.orgId, orgId),
        eq(drafts.projectId, projectId),
        eq(drafts.packageId, packageId),
        issueId ? eq(issues.id, issueId) : undefined,
      ),
    );
  if (!recipient) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient.id,
    category: 'system',
    channels: ['in_app'],
    title: extensionId
      ? 'Reviewed RFQ deadline extended'
      : issueId
        ? 'Reviewed RFQ issue saved'
        : 'Reviewed RFQ draft saved',
    link: '/enterprise/bids',
    dedupeKey: extensionId
      ? 'bid.rfq_deadline_extended:' + extensionId
      : issueId
        ? 'bid.rfq_issue_frozen:' + issueId
        : 'bid.rfq_prepared:' + packageId,
    correlationId: eventId,
  });
}
