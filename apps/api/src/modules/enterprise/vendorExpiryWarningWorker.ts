import { canWithOverrides } from '@fieldline/contracts';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { withPlatform, type Tx } from '../../db/runtime';
import { vendorCredentialExpiryWarnings as warnings } from '../../db/schema/enterpriseVendorExpiry';
import { enterpriseVendorOnboardingProfileRevisions as profiles } from '../../db/schema/enterpriseVendorOnboarding';
import { memberships, permissionOverrides } from '../../db/schema/team';
import type { WorkerDeps } from '../../jobs/tasks';
import { notify } from '../../services/notifications';
import { companyPricing } from './salesEstimateSources';
import { archivedVendor } from './vendorArchiveData';
import { activeOnboardingOrganization } from './vendorOnboardingData';
import {
  currentVendorDecision,
  expiryWarningOrganizations,
  lockVendorExpiryPolicy,
  scheduleVendorExpiryWarnings,
  vendorExpiryWarningsEnabled,
} from './vendorExpiryWarningData';

export const VendorExpiryWarningEvent = z.object({ warningId: z.uuid() });

async function currentReviewer(tx: Tx, orgId: string, userId: string) {
  const action = 'vendor_compliance:review' as const;
  const [person] = await tx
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
  if (
    !person ||
    !canWithOverrides(
      person.role,
      action,
      person.effect
        ? [{ action, effect: person.effect, expiresAt: person.expiresAt?.toISOString() }]
        : [],
    )
  )
    return null;
  return person.id;
}

export async function deliverVendorExpiryWarning(
  tx: Tx,
  orgId: string,
  eventId: string,
  { warningId }: z.infer<typeof VendorExpiryWarningEvent>,
) {
  await lockVendorExpiryPolicy(tx, orgId);
  const scope = and(eq(warnings.orgId, orgId), eq(warnings.id, warningId));
  const [warning] = await tx.select().from(warnings).where(scope).for('update');
  if (!warning || warning.status !== 'queued') return;
  if (warning.scheduledAt.getTime() > Date.now())
    throw new Error('The compliance warning is scheduled for a later time.');
  const enabled = await vendorExpiryWarningsEnabled(tx, orgId);
  const company = await activeOnboardingOrganization(tx, orgId);
  const active = enabled && company && !(await archivedVendor(tx, orgId, warning.vendorId));
  const [decision] = active ? await currentVendorDecision(tx, orgId, warning.vendorId) : [];
  const [profile] = decision
    ? await tx
        .select({ id: profiles.id })
        .from(profiles)
        .where(and(eq(profiles.orgId, orgId), eq(profiles.vendorId, warning.vendorId)))
        .orderBy(desc(profiles.revision))
        .limit(1)
    : [];
  const credential =
    decision?.decision === 'approved' && decision.qualificationRevisionId === profile?.id
      ? decision.reviewedCredentials.find(
          (item) =>
            item.credentialId === warning.credentialId && item.expiresOn === warning.expiresOn,
        )
      : undefined;
  const current = credential && warning.expiresOn >= (await companyPricing(tx, orgId)).effectiveOn;
  const recipient =
    decision && current ? await currentReviewer(tx, orgId, decision.decidedByUserId) : null;
  if (recipient)
    await notify(tx, {
      orgId,
      recipientMembershipId: recipient,
      title: 'Vendor credential expires on ' + warning.expiresOn,
      category: 'system',
      link: '/enterprise/bids',
      dedupeKey: 'vendor.expiry_warning_due:' + warningId,
      channels: ['in_app'],
      correlationId: eventId,
    });
  await tx
    .update(warnings)
    .set({ status: recipient ? 'delivered' : 'skipped', settledAt: new Date() })
    .where(scope);
}

export async function reconcileVendorExpiryWarnings(deps: WorkerDeps) {
  const organizations = await withPlatform(
    deps.platformDb,
    'worker.task',
    null,
    expiryWarningOrganizations,
  );
  for (const { orgId } of organizations)
    await withPlatform(
      deps.platformDb,
      'worker.task',
      null,
      (tx) => scheduleVendorExpiryWarnings(tx, orgId),
      { orgId, userId: null },
    );
}
