import { canWithOverrides } from '@fieldline/contracts';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { withPlatform, type Tx } from '../../db/runtime';
import { enterpriseRfqDeliveries as deliveries } from '../../db/schema/enterpriseRfqDelivery';
import { memberships, permissionOverrides } from '../../db/schema/team';
import type { WorkerDeps } from '../../jobs/tasks';
import { MailerError } from '../../services/mailer-client';
import { emailConfigured } from '../../services/networkNotify';
import { lockRfqVendors } from './rfqVendors';
import {
  readRfqDeliveryScope,
  rfqAccessHash,
  rfqAccessToken,
  rfqAccessUrl,
  scopeWhere,
  type Delivery,
} from './rfqDeliveryData';
import { biddingInvitationsEnabled } from './vendorBiddingPolicyData';

export const RfqDeliveryEvent = z.object({
  projectId: z.uuid(),
  packageId: z.uuid(),
  deliveryId: z.uuid(),
});
type Event = z.infer<typeof RfqDeliveryEvent>;
type Status = Delivery['delivery'];

export async function authorizedRfqSender(tx: Tx, orgId: string, userId: string) {
  const action = 'org:settings_update' as const;
  const [actor] = await tx
    .select({
      role: memberships.role,
      effect: permissionOverrides.effect,
      expiresAt: permissionOverrides.expiresAt,
    })
    .from(memberships)
    .leftJoin(
      permissionOverrides,
      and(
        eq(permissionOverrides.orgId, memberships.orgId),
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
  return Boolean(
    actor &&
    canWithOverrides(
      actor.role,
      action,
      actor.effect
        ? [{ action, effect: actor.effect, expiresAt: actor.expiresAt?.toISOString() }]
        : [],
    ),
  );
}

export async function deliverReviewedRfq(deps: WorkerDeps, orgId: string, event: Event) {
  const filter = and(
    scopeWhere(deliveries, { orgId, ...event }),
    eq(deliveries.id, event.deliveryId),
  );
  const inOrg = <T>(fn: (tx: Tx) => Promise<T>) =>
    withPlatform(deps.platformDb, 'worker.task', null, fn, { orgId, userId: null });
  const transition = (tx: Tx, expected: Status, next: Status) =>
    tx
      .update(deliveries)
      .set({ delivery: next, updatedAt: new Date() })
      .where(and(filter, eq(deliveries.delivery, expected)));
  const claim = await inOrg(async (tx) => {
    await lockRfqVendors(tx, orgId);
    const [row] = await tx.select().from(deliveries).where(filter).for('update');
    if (!row) return null;
    if (row.delivery === 'processing') {
      await transition(tx, 'processing', 'unknown');
      return null;
    }
    if (row.delivery !== 'queued') return null;
    if (!(await biddingInvitationsEnabled(tx, orgId))) {
      await transition(tx, 'queued', 'failed');
      return null;
    }
    const packet = await readRfqDeliveryScope(tx, row);
    const token = rfqAccessToken(deps.config.session.secret, row);
    if (
      !packet || !packet.respondingOpen ||
      rfqAccessHash(token) !== row.tokenHash ||
      !(await authorizedRfqSender(tx, orgId, row.createdByUserId))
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
      row,
      recipient: packet.invitation.recipientEmail,
      title: packet.draft.title,
      organization: packet.organization,
      dueAt: packet.dueAt,
      token,
    };
  });
  if (!claim) return;
  const subject = 'Request for quote: ' + claim.title.replace(/[\r\n]+/g, ' ');
  const link = rfqAccessUrl(deps.config.appOrigin, claim.row.id, claim.token);
  const text =
    claim.organization +
    ' has requested a quote.\n\nOpen your private RFQ link: ' +
    link +
    '\n\nResponses are due at ' +
    claim.dueAt.toISOString() +
    '.';
  const idempotencyKey = 'enterprise-rfq-' + claim.row.id;
  const status = await sendPrivateRfqMail(deps, {
    orgId,
    userId: claim.row.createdByUserId,
    to: claim.recipient,
    subject,
    text,
    idempotencyKey,
  });
  await inOrg(async (tx) => {
    await transition(tx, 'processing', status);
  });
}

export async function sendPrivateRfqMail(
  deps: WorkerDeps,
  { orgId, userId, ...mail }: {
    orgId: string;
    userId: string;
    to: string;
    subject: string;
    text: string;
    idempotencyKey: string;
  },
): Promise<'confirmed' | 'failed' | 'unknown'> {
  try {
    if (deps.mailer.available) {
      await deps.mailer.send({ orgId, userId }, { ...mail, mailbox: null, attachments: [] });
    } else {
      await deps.mail.send(mail);
    }
    return 'confirmed';
  } catch (cause) {
    return cause instanceof MailerError &&
      ['not_connected', 'unavailable', 'reconnect_required', 'invalid_request'].includes(cause.code)
      ? 'failed'
      : 'unknown';
  }
}
