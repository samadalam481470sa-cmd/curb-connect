import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { withPlatform, type Tx } from '../../db/runtime';
import {
  dispatchOfferDeliveries as deliveries,
  dispatchOfferGrants as grants,
} from '../../db/schema/enterpriseDispatchOffer';
import type { WorkerDeps } from '../../jobs/tasks';
import { emailConfigured } from '../../services/networkNotify';
import { activeDispatchOffer } from './dispatchOfferData';
import { sendPrivateRfqMail } from './rfqDeliveryWorker';

export const DispatchOfferEvent = z.object({ projectId: z.uuid(), deliveryId: z.uuid() });
type Event = z.infer<typeof DispatchOfferEvent>;
type Status = typeof deliveries.$inferSelect.status;

export async function deliverDispatchOffer(deps: WorkerDeps, orgId: string, event: Event) {
  const filter = and(
    eq(deliveries.orgId, orgId),
    eq(deliveries.projectId, event.projectId),
    eq(deliveries.id, event.deliveryId),
  );
  const inOrg = <T>(fn: (tx: Tx) => Promise<T>) =>
    withPlatform(deps.platformDb, 'worker.task', null, fn, { orgId, userId: null });
  const transition = (tx: Tx, expected: Status, status: Status) =>
    tx
      .update(deliveries)
      .set({ status, updatedAt: new Date() })
      .where(and(filter, eq(deliveries.status, expected)));
  const packet = await inOrg(async (tx) => {
    const [delivery] = await tx.select().from(deliveries).where(filter).for('update');
    if (!delivery) return null;
    if (delivery.status === 'processing') {
      await transition(tx, 'processing', 'unknown');
      return null;
    }
    if (delivery.status !== 'queued') return null;
    const [grant] = await tx
      .select()
      .from(grants)
      .where(
        and(
          eq(grants.orgId, orgId),
          eq(grants.projectId, event.projectId),
          eq(grants.id, delivery.grantId),
        ),
      );
    const offer =
      grant &&
      (await activeDispatchOffer(tx, grant.id, grant.recipientOrgId, grant.recipientUserId));
    if (!offer) {
      await transition(tx, 'queued', 'failed');
      return null;
    }
    if (!emailConfigured(deps.config)) {
      await transition(tx, 'queued', 'not_connected');
      return null;
    }
    await transition(tx, 'queued', 'processing');
    return { delivery, grant, offer };
  });
  if (!packet) return;
  const { delivery, grant, offer } = packet;
  const { draftId, draftRevision } = offer.batch;
  const link = new URL('/portal/vendor/dispatch/' + grant.id, deps.config.appOrigin).href;
  const status = await sendPrivateRfqMail(deps, {
    orgId,
    userId: delivery.queuedByUserId,
    to: grant.recipientEmail,
    subject: 'Work order ' + draftId + ' · Revision ' + draftRevision,
    text: 'Open your private Field Pro work order: ' + link,
    idempotencyKey: 'enterprise-dispatch-' + delivery.id,
  });
  await inOrg(async (tx) => {
    await transition(tx, 'processing', status);
  });
}
