import { VendorSuspension } from '@fieldline/contracts';
import { and, eq, exists, notExists, sql, type SQLWrapper } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import { vendorSuspensions as suspensions } from '../../db/schema/enterpriseVendorLifecycle';
import { enterpriseVendorOnboardingInvites as invites } from '../../db/schema/enterpriseVendorOnboarding';

export function suspensionDto(row: typeof suspensions.$inferSelect) {
  return VendorSuspension.parse({
    ...row,
    reviewAt: row.reviewAt?.toISOString() ?? null,
    suspendedAt: row.suspendedAt.toISOString(),
  });
}

export async function suspendedVendor(tx: Tx, orgId: string, vendorId: string) {
  const [row] = await tx
    .select()
    .from(suspensions)
    .where(and(eq(suspensions.orgId, orgId), eq(suspensions.vendorId, vendorId)));
  return row;
}

function rfqSuspensions(tx: Tx, orgId: string, recipient?: SQLWrapper) {
  return tx
    .select({ email: invites.contactEmail })
    .from(suspensions)
    .innerJoin(
      invites,
      and(eq(invites.orgId, suspensions.orgId), eq(invites.id, suspensions.vendorId)),
    )
    .where(
      and(
        eq(suspensions.orgId, orgId),
        recipient ? eq(invites.contactEmail, sql`lower(${recipient})`) : undefined,
      ),
    );
}

export async function suspendedRfqRecipients(tx: Tx, orgId: string) {
  const rows = await rfqSuspensions(tx, orgId);
  return new Set(rows.map(({ email }) => email));
}

export function rfqRecipientSuspension(tx: Tx, orgId: string, recipient: SQLWrapper) {
  return sql<boolean>`${exists(rfqSuspensions(tx, orgId, recipient))}`;
}

export function noVendorSuspension(tx: Tx, orgId: string, vendorId: SQLWrapper) {
  return notExists(
    tx
      .select({ id: suspensions.id })
      .from(suspensions)
      .where(and(eq(suspensions.orgId, orgId), eq(suspensions.vendorId, vendorId))),
  );
}
