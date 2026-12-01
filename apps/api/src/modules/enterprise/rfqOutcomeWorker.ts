import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { enterpriseBidApprovedAwards as awards } from '../../db/schema/enterpriseBidAward';
import { enterpriseRfqDeliveries as deliveries } from '../../db/schema/enterpriseRfqDelivery';
import { enterpriseRfqOutcomes as outcomes } from '../../db/schema/enterpriseRfqOutcomes';
import { withPlatform, type Tx } from '../../db/runtime';
import type { WorkerDeps } from '../../jobs/tasks';
import { emailConfigured } from '../../services/networkNotify';
import {
  readRfqDeliveryScope,
  rfqAccessHash,
  rfqAccessToken,
  rfqAccessUrl,
  scopeWhere,
} from './rfqDeliveryData';
import { authorizedRfqSender, sendPrivateRfqMail } from './rfqDeliveryWorker';

export const RfqOutcomeEvent = z.object({
  projectId: z.uuid(),
  packageId: z.uuid(),
  invitationId: z.uuid(),
});

type Status = typeof outcomes.$inferSelect.notification;

export async function deliverRfqAwardOutcome(
  deps: WorkerDeps,
  orgId: string,
  event: z.infer<typeof RfqOutcomeEvent>,
) {
  const scope = { orgId, ...event };
  const filter = and(scopeWhere(outcomes, scope), eq(outcomes.invitationId, event.invitationId));
  const inOrg = <T>(fn: (tx: Tx) => Promise<T>) =>
    withPlatform(deps.platformDb, 'worker.task', null, fn, { orgId, userId: null });
  const transition = (tx: Tx, expected: Status, notification: Status) =>
    tx
      .update(outcomes)
      .set({ notification, notificationUpdatedAt: new Date() })
      .where(and(filter, eq(outcomes.notification, expected)));

  const claim = await inOrg(async (tx) => {
    const [outcome] = await tx
      .select({ notification: outcomes.notification })
      .from(outcomes)
      .where(filter)
      .for('update');
    if (!outcome) return null;
    if (outcome.notification === 'processing') {
      await transition(tx, 'processing', 'unknown');
      return null;
    }
    if (outcome.notification !== 'queued') return null;

    const [record] = await tx
      .select({
        awardId: awards.id,
        approver: awards.awardedByUserId,
        delivery: deliveries,
      })
      .from(awards)
      .innerJoin(
        deliveries,
        and(scopeWhere(deliveries, scope), eq(deliveries.invitationId, event.invitationId)),
      )
      .where(scopeWhere(awards, scope));
    const delivery = record?.delivery;
    const grant = delivery && (await readRfqDeliveryScope(tx, delivery, true, true));
    const token = delivery && rfqAccessToken(deps.config.session.secret, delivery);
    if (
      !record || !delivery || !grant || grant.open !== 'awarded' || !token ||
      rfqAccessHash(token) !== delivery.tokenHash ||
      !(await authorizedRfqSender(tx, orgId, record.approver))
    ) {
      await transition(tx, 'queued', 'failed');
      return null;
    }
    if (!emailConfigured(deps.config)) {
      await transition(tx, 'queued', 'not_connected');
      return null;
    }
    await transition(tx, 'queued', 'processing');
    return {
      awardId: record.awardId,
      approver: record.approver,
      recipient: grant.invitation.recipientEmail,
      url: rfqAccessUrl(deps.config.appOrigin, delivery.id, token),
    };
  });

  if (!claim) return;
  const status = await sendPrivateRfqMail(deps, {
    orgId,
    userId: claim.approver,
    to: claim.recipient,
    subject: 'A decision is available for your RFQ response',
    text: 'Open your private RFQ link to view the decision for your quote.\n\n' + claim.url,
    idempotencyKey: 'enterprise-rfq-outcome-' + claim.awardId + '-' + event.invitationId,
  });
  await inOrg(async (tx) => {
    await transition(tx, 'processing', status);
  });
}
