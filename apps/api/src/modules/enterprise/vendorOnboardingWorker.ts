import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { withPlatform, type Tx } from '../../db/runtime';
import { enterpriseVendorOnboardingInvites as invites } from '../../db/schema/enterpriseVendorOnboarding';
import type { WorkerDeps } from '../../jobs/tasks';
import { emailConfigured } from '../../services/networkNotify';
import { authorizedRfqSender, sendPrivateRfqMail } from './rfqDeliveryWorker';
import {
  activeOnboardingOrganization,
  onboardingToken,
  onboardingTokenHash,
  type OnboardingInvite,
} from './vendorOnboardingData';

export const VendorOnboardingEvent = z.object({ invitationId: z.uuid() });
type Status = OnboardingInvite['delivery'];

export async function deliverVendorOnboarding(
  deps: WorkerDeps,
  orgId: string,
  { invitationId }: z.infer<typeof VendorOnboardingEvent>,
) {
  const scope = and(eq(invites.orgId, orgId), eq(invites.id, invitationId));
  const inOrg = <T>(fn: (tx: Tx) => Promise<T>) =>
    withPlatform(deps.platformDb, 'worker.task', null, fn, { orgId, userId: null });
  const transition = (tx: Tx, expected: Status, delivery: Status) =>
    tx
      .update(invites)
      .set({ delivery, updatedAt: new Date() })
      .where(and(scope, eq(invites.delivery, expected)));
  const claim = await inOrg(async (tx) => {
    const [row] = await tx.select().from(invites).where(scope).for('update');
    if (!row) return null;
    if (row.delivery === 'processing') {
      await transition(tx, 'processing', 'unknown');
      return null;
    }
    if (row.delivery !== 'queued') return null;
    const token = onboardingToken(deps.config.session.secret, row);
    if (
      row.expiresAt <= new Date() ||
      onboardingTokenHash(token) !== row.tokenHash ||
      !(await activeOnboardingOrganization(tx, orgId)) ||
      !(await authorizedRfqSender(tx, orgId, row.invitedByUserId))
    ) {
      await transition(tx, 'queued', 'failed');
      return null;
    }
    if (!emailConfigured(deps.config)) {
      await transition(tx, 'queued', 'not_connected');
      return null;
    }
    await transition(tx, 'queued', 'processing');
    return { row, token };
  });
  if (!claim) return;
  const link = new URL('/portal/vendor/onboarding/' + invitationId, deps.config.appOrigin);
  link.hash = 'invite=' + claim.token;
  const status = await sendPrivateRfqMail(deps, {
    orgId,
    userId: claim.row.invitedByUserId,
    to: claim.row.contactEmail,
    subject: 'Vendor onboarding invitation',
    text:
      'Open your private vendor onboarding invitation:\n\n' +
      link.toString() +
      '\n\nThis link expires at ' +
      claim.row.expiresAt.toISOString() +
      '.',
    idempotencyKey: 'enterprise-vendor-onboarding-' + invitationId,
  });
  await inOrg(async (tx) => {
    await transition(tx, 'processing', status);
  });
}
