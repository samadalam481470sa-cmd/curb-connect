import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { withPlatform, type Tx } from '../../db/runtime';
import { enterpriseBidPackages as packages } from '../../db/schema/enterpriseBidding';
import { enterpriseRfqDeliveries as deliveries } from '../../db/schema/enterpriseRfqDelivery';
import { enterpriseRfqReminders as reminders } from '../../db/schema/enterpriseRfqReminders';
import { enterpriseRfqResponses as responses } from '../../db/schema/enterpriseRfqResponses';
import type { WorkerDeps } from '../../jobs/tasks';
import { emailConfigured } from '../../services/networkNotify';
import { readRfqDeliveryScope, rfqAccessHash, rfqAccessToken, rfqAccessUrl, scopeWhere } from './rfqDeliveryData';
import { authorizedRfqSender, sendPrivateRfqMail } from './rfqDeliveryWorker';
import { activeRfqReminderPolicy } from './rfqReminders';
import { lockRfqVendors } from './rfqVendors';
import { biddingInvitationsEnabled } from './vendorBiddingPolicyData';

export const RfqReminderEvent = z.object({ projectId: z.uuid(), packageId: z.uuid(), reminderId: z.uuid() });

export async function deliverRfqReminder(
  deps: WorkerDeps,
  orgId: string,
  { reminderId, ...project }: z.infer<typeof RfqReminderEvent>,
) {
  const scope = { orgId, ...project };
  const filter = and(scopeWhere(reminders, scope), eq(reminders.id, reminderId));
  const inOrg = <T>(fn: (tx: Tx) => Promise<T>) =>
    withPlatform(deps.platformDb, 'worker.task', null, fn, { orgId, userId: null });
  type Status = typeof reminders.$inferSelect.status;
  const transition = (tx: Tx, expected: Status, status: Status) =>
    tx.update(reminders).set({ status, updatedAt: new Date() })
      .where(and(filter, eq(reminders.status, expected)));

  const claim = await inOrg(async (tx) => {
    const [pack] = await tx
      .select({ status: packages.status })
      .from(packages)
      .where(scopeWhere(packages, scope))
      .for('share');
    await lockRfqVendors(tx, orgId);
    const [row] = await tx.select().from(reminders).where(filter).for('update');
    if (!row) return null;
    if (row.status === 'processing') {
      await transition(tx, 'processing', 'unknown');
      return null;
    }
    if (row.status !== 'queued') return null;
    if (pack?.status !== 'collecting' || !(await biddingInvitationsEnabled(tx, orgId))) {
      await transition(tx, 'queued', 'skipped');
      return null;
    }
    if (row.scheduledAt.getTime() > Date.now())
      throw new Error('The RFQ reminder is scheduled for a later time.');
    const [delivery] = await tx.select().from(deliveries)
      .where(and(scopeWhere(deliveries, scope), eq(deliveries.invitationId, row.invitationId)));
    const grant = delivery?.delivery === 'confirmed' && await readRfqDeliveryScope(tx, delivery);
    const token = delivery && rfqAccessToken(deps.config.session.secret, delivery);
    if (
      !delivery || !grant || !grant.respondingOpen || !(await activeRfqReminderPolicy(tx, scope, grant.draft.autoRemind)) || grant.dueAt.getTime() !== row.dueAt.getTime() ||
      !token || rfqAccessHash(token) !== delivery.tokenHash ||
      !(await authorizedRfqSender(tx, orgId, delivery.createdByUserId))
    ) {
      await transition(tx, 'queued', 'skipped');
      return null;
    }
    const [quoted] = await tx.select({ id: responses.id }).from(responses)
      .where(and(scopeWhere(responses, scope), eq(responses.invitationId, row.invitationId))).limit(1);
    if (quoted) {
      await transition(tx, 'queued', 'skipped');
      return null;
    }
    if (!emailConfigured(deps.config)) {
      await transition(tx, 'queued', 'not_connected');
      return null;
    }
    await transition(tx, 'queued', 'processing');
    return {
      userId: delivery.createdByUserId,
      to: grant.invitation.recipientEmail,
      link: rfqAccessUrl(deps.config.appOrigin, delivery.id, token),
    };
  });

  if (!claim) return;
  const status = await sendPrivateRfqMail(deps, {
    orgId,
    userId: claim.userId,
    to: claim.to,
    subject: 'Reminder for your private RFQ',
    text: 'Your quote is due soon. Open the private RFQ to see the current deadline.\n\n' + claim.link,
    idempotencyKey: 'enterprise-rfq-reminder-' + reminderId,
  });
  await inOrg(async (tx) => { await transition(tx, 'processing', status); });
}
