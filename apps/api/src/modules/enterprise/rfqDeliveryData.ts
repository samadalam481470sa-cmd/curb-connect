import { createHash, createHmac } from 'node:crypto';
import { RfqDeliveryReceipt } from '@fieldline/contracts';
import { and, eq } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { Tx } from '../../db/runtime';
import { enterpriseSettings } from '../../db/schema/enterprise';
import { enterpriseBidPackages as packages } from '../../db/schema/enterpriseBidding';
import {
  enterpriseReviewedRfqs as drafts,
  enterpriseReviewedRfqIssues as issues,
} from '../../db/schema/enterpriseReviewedRfq';
import type { enterpriseRfqDeliveries as deliveries } from '../../db/schema/enterpriseRfqDelivery';
import { enterpriseRfqInvitations as invitations } from '../../db/schema/enterpriseRfqInvitations';
import { organizations } from '../../db/schema/orgs';
import { effectiveRfqDeadline } from './rfqDeadlineData';
import { rfqVendorEligibilityReasons, type RfqQualificationContext } from './rfqInvitations';
import { latestRfqVendorProfiles } from './rfqVendors';
import { rfqRecipientArchive } from './vendorArchiveData';
import { rfqRecipientSuspension } from './vendorSuspensionData';

export type Delivery = typeof deliveries.$inferSelect;
export type Invitation = typeof invitations.$inferSelect;
export type DeliveryScope = Pick<Delivery, 'orgId' | 'projectId' | 'packageId'>;
export type TokenScope = DeliveryScope & Pick<Delivery, 'id' | 'issueId' | 'invitationId'>;

type ScopedRfqTable = {
  orgId: AnyPgColumn<{ data: string }>;
  projectId: AnyPgColumn<{ data: string }>;
  packageId: AnyPgColumn<{ data: string }>;
};

export function scopeWhere(
  table: ScopedRfqTable | typeof packages,
  scope: DeliveryScope,
) {
  return and(
    eq(table.orgId, scope.orgId),
    eq(table.projectId, scope.projectId),
    eq('packageId' in table ? table.packageId : table.id, scope.packageId),
  );
}

export function deliveryDto({
  id,
  invitationId,
  issueId,
  delivery,
  createdAt,
  updatedAt,
}: Delivery) {
  return RfqDeliveryReceipt.parse({
    id,
    invitationId,
    issueId,
    delivery,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  });
}

export function rfqAccessToken(secret: string, source: TokenScope) {
  return createHmac('sha256', secret)
    .update(
      JSON.stringify([
        'enterprise-rfq-v1',
        source.orgId,
        source.projectId,
        source.packageId,
        source.issueId,
        source.invitationId,
        source.id,
      ]),
    )
    .digest('base64url');
}

export function rfqAccessHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export function rfqAccessUrl(origin: string, deliveryId: string, token: string) {
  const url = new URL('/portal/vendor/rfqs/' + deliveryId, origin);
  url.hash = 'rfq=' + token;
  return url.toString();
}

export async function currentRfqGrant(
  tx: Tx,
  context: RfqQualificationContext,
  invitation: Invitation,
  allowPastDeadline = false,
) {
  const [latest] = await latestRfqVendorProfiles(tx, invitation.orgId, [invitation.vendorId]);
  if (!latest || latest.recipientEmail !== invitation.recipientEmail) return null;
  const reasons = rfqVendorEligibilityReasons(latest, context, invitation.region);
  if (reasons.some((reason) => !allowPastDeadline || reason !== 'deadline_passed')) return null;
  return latest;
}

export async function readRfqDeliveryScope(
  tx: Tx,
  delivery: Delivery,
  allowPastDeadline = false,
  allowAwarded = false,
) {
  const scope = delivery;
  const [row] = await tx
    .select({
      draft: drafts,
      issuedAt: issues.issuedAt,
      invitation: invitations,
      suspended: rfqRecipientSuspension(tx, scope.orgId, invitations.recipientEmail),
      archived: rfqRecipientArchive(tx, scope.orgId, invitations.recipientEmail),
      dueOn: packages.dueOn,
      open: packages.status,
      organization: organizations.displayName,
    })
    .from(drafts)
    .innerJoin(
      organizations,
      and(eq(organizations.id, scope.orgId), eq(organizations.status, 'active')),
    )
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, scope.orgId), eq(enterpriseSettings.enabled, true)),
    )
    .innerJoin(packages, scopeWhere(packages, scope))
    .innerJoin(
      invitations,
      and(scopeWhere(invitations, scope), eq(invitations.id, delivery.invitationId)),
    )
    .innerJoin(issues, and(scopeWhere(issues, scope), eq(issues.id, delivery.issueId)))
    .where(scopeWhere(drafts, scope));
  if (!row) return null;
  const { draft, dueOn, open, invitation } = row;
  const deadline = await effectiveRfqDeadline(tx, scope, { dueAt: draft.dueAt, dueOn });
  const target = {
    ...deadline,
    tradeId: draft.tradeId,
    open: open === 'collecting' || (allowAwarded && open === 'awarded'),
    now: Date.now(),
  };
  if (!(await currentRfqGrant(tx, target, invitation, allowPastDeadline))) return null;
  const { suspended } = row;
  return { ...row, ...deadline, suspended,
    respondingOpen: !suspended && !row.archived && open === 'collecting' && deadline.dueAt.getTime() > target.now };
}
