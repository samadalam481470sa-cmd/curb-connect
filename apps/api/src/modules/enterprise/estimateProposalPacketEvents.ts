import { canWithOverrides } from '@fieldline/contracts';
import { and, eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { enterpriseSettings } from '../../db/schema/enterprise';
import { projectEstimateProposalPackets as packets } from '../../db/schema/enterpriseEstimateProposalIssue';
import { organizations } from '../../db/schema/orgs';
import { memberships, permissionOverrides } from '../../db/schema/team';
import { withPlatform, type Tx } from '../../db/runtime';
import type { WorkerDeps } from '../../jobs/tasks';
import { MailerError } from '../../services/mailer-client';
import { emailConfigured } from '../../services/networkNotify';
import { notify } from '../../services/notifications';
import {
  proposalPacketRecipient,
  proposalPacketSummary,
  proposalPacketToken,
  proposalPacketTokenHash,
  proposalPacketUrl,
  verifiedProposalRecipient,
  type ProposalPacket,
} from './estimateProposalPacketData';
import { companyPricing } from './salesEstimateSources';

export const ProjectProposalPacketEvent = z.object({ packetId: z.uuid(), projectId: z.uuid() });
type Event = z.infer<typeof ProjectProposalPacketEvent>;

function packetScope(orgId: string, { packetId, projectId }: Event) {
  return and(eq(packets.orgId, orgId), eq(packets.id, packetId), eq(packets.projectId, projectId));
}

async function authorizedSender(tx: Tx, orgId: string, userId: string) {
  const action = 'proposal:send' as const;
  const [membership] = await tx
    .select({
      id: memberships.id,
      role: memberships.role,
      effect: permissionOverrides.effect,
      expiresAt: permissionOverrides.expiresAt,
    })
    .from(memberships)
    .innerJoin(
      organizations,
      and(eq(organizations.id, memberships.orgId), eq(organizations.status, 'active')),
    )
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, memberships.orgId), eq(enterpriseSettings.enabled, true)),
    )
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
  if (!membership) return null;
  const overrides = membership.effect
    ? [{ action, effect: membership.effect, expiresAt: membership.expiresAt?.toISOString() }]
    : [];
  return canWithOverrides(membership.role, action, overrides) ? membership.id : null;
}

export async function deliverProjectProposalPacket(deps: WorkerDeps, orgId: string, event: Event) {
  const scope = packetScope(orgId, event);
  const connection = <T>(fn: (tx: Tx) => Promise<T>) =>
    withPlatform(deps.platformDb, 'worker.task', null, fn, { orgId, userId: null });
  const set = (
    tx: Tx,
    delivery: ProposalPacket['delivery'],
    expected: ProposalPacket['delivery'],
  ) =>
    tx
      .update(packets)
      .set({ delivery, deliveryUpdatedAt: new Date() })
      .where(and(scope, eq(packets.delivery, expected)));
  const secret = deps.config.session.secret;
  const claim = await connection(async (tx) => {
    const [packet] = await tx
      .select(proposalPacketSummary)
      .from(packets)
      .where(scope)
      .for('update');
    if (!packet) return null;
    if (packet.delivery === 'processing') {
      await set(tx, 'unknown', 'processing');
      return null;
    }
    if (packet.delivery !== 'queued') return null;
    if (!emailConfigured(deps.config)) {
      await set(tx, 'not_connected', 'queued');
      return null;
    }
    const [profile, recipient, owner] = await Promise.all([
      companyPricing(tx, orgId),
      proposalPacketRecipient(tx, packet, packet.recipientId),
      authorizedSender(tx, orgId, packet.createdByUserId),
    ]);
    const authorized = verifiedProposalRecipient(recipient, packet, secret);
    const token = proposalPacketToken(secret, packet);
    if (
      !owner ||
      !authorized?.email ||
      packet.validUntil < profile.effectiveOn ||
      proposalPacketTokenHash(token) !== packet.tokenHash
    ) {
      await set(tx, 'failed', 'queued');
      return null;
    }
    await set(tx, 'processing', 'queued');
    return {
      packet,
      email: authorized.email,
      url: proposalPacketUrl(deps.config.appOrigin, packet.projectId, token),
    };
  });
  if (!claim) return;
  const { packet, email, url } = claim;
  const subject = 'Project proposal ' + packet.number;
  const text = `A project proposal is ready for your review.\n\nOpen your private link: ${url}\n\nValid through ${packet.validUntil}.`;
  const idempotencyKey = 'project-estimate-proposal-' + packet.id;
  let final: ProposalPacket['delivery'];
  try {
    if (deps.mailer.available) {
      await deps.mailer.send(
        { orgId, userId: packet.createdByUserId },
        {
          mailbox: null,
          to: email,
          subject,
          text,
          attachments: [],
          idempotencyKey,
        },
      );
    } else {
      await deps.mail.send({ to: email, subject, text, idempotencyKey });
    }
    final = 'confirmed';
  } catch (error) {
    if (
      error instanceof MailerError &&
      ['not_connected', 'unavailable', 'reconnect_required', 'invalid_request'].includes(error.code)
    ) {
      final = 'failed';
    } else {
      final = 'unknown';
    }
  }
  await connection(async (tx) => {
    await set(tx, final, 'processing');
  });
}

export async function notifyAcceptedProjectProposal(
  tx: Tx,
  orgId: string,
  eventId: string,
  event: Event,
) {
  const [packet] = await tx
    .select({ sender: packets.createdByUserId, number: packets.number })
    .from(packets)
    .where(and(packetScope(orgId, event), isNotNull(packets.acceptedAt)));
  if (!packet) return;
  const recipient = await authorizedSender(tx, orgId, packet.sender);
  if (!recipient) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient,
    title: 'Project proposal accepted',
    body: packet.number,
    category: 'system',
    channels: ['in_app'],
    link: '/enterprise/projects/' + event.projectId + '/estimate',
    dedupeKey: 'estimating.proposal_accepted:' + event.packetId,
    correlationId: eventId,
  });
}
