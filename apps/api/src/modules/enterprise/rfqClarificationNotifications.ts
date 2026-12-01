import { canWithOverrides } from '@fieldline/contracts';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseSettings } from '../../db/schema/enterprise';
import {
  enterpriseRfqClarificationReplies as replies,
  enterpriseRfqClarifications as threads,
} from '../../db/schema/enterpriseRfqClarifications';
import { enterpriseReviewedRfqs as drafts } from '../../db/schema/enterpriseReviewedRfq';
import { memberships, permissionOverrides } from '../../db/schema/team';
import { notify } from '../../services/notifications';
import { clarificationWhere } from './rfqClarificationData';

export const RfqClarificationEvent = z.object({
  projectId: z.uuid(),
  packageId: z.uuid(),
  threadId: z.uuid(),
  revision: z.number().int().positive(),
  actor: z.enum(['buyer', 'vendor']),
});

export async function notifyRfqClarification(
  tx: Tx,
  orgId: string,
  eventId: string,
  { projectId, packageId, threadId, revision, actor }: z.infer<typeof RfqClarificationEvent>,
) {
  const scope = { orgId, projectId, packageId };
  const action = 'org:settings_update' as const;
  const [receipt] = await tx
    .select({
      threadBuyerId: threads.createdByUserId,
      preparerId: drafts.preparedByUserId,
      replyBuyerId: replies.buyerUserId,
      replyAuthor: replies.author,
    })
    .from(threads)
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
    .leftJoin(
      replies,
      and(
        clarificationWhere(replies, scope),
        eq(replies.clarificationId, threads.id),
        eq(replies.revision, revision),
      ),
    )
    .where(and(clarificationWhere(threads, scope), eq(threads.id, threadId)));
  if (!receipt) return;
  const recordedAuthor =
    revision > 1 ? receipt.replyAuthor : receipt.threadBuyerId ? 'buyer' : 'vendor';
  if (recordedAuthor !== actor) return;
  const userId =
    actor === 'buyer' && revision > 1
      ? receipt.replyBuyerId
      : (receipt.threadBuyerId ?? receipt.preparerId);
  if (!userId) return;
  const [recipient] = await tx
    .select({
      id: memberships.id,
      role: memberships.role,
      effect: permissionOverrides.effect,
      expiresAt: permissionOverrides.expiresAt,
    })
    .from(memberships)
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
        eq(memberships.orgId, orgId),
        eq(memberships.userId, userId),
        eq(memberships.status, 'active'),
      ),
    );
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
    title:
      actor === 'vendor'
        ? revision === 1
          ? 'Vendor requested RFQ clarification'
          : 'Vendor replied to RFQ clarification'
        : 'RFQ clarification published',
    link: '/enterprise/bids',
    dedupeKey: 'bid.rfq_clarification_changed:' + threadId + ':' + revision,
    correlationId: eventId,
  });
}
