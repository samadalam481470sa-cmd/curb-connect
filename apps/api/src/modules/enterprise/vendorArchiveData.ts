import { and, eq, exists, notExists, sql, type SQLWrapper } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import { vendorArchives as archives } from '../../db/schema/enterpriseVendorArchive';
import { enterpriseVendorOnboardingInvites as invites } from '../../db/schema/enterpriseVendorOnboarding';

export async function archivedVendor(tx: Tx, orgId: string, vendorId: string) {
  const [row] = await tx
    .select()
    .from(archives)
    .where(and(eq(archives.orgId, orgId), eq(archives.vendorId, vendorId)));
  return row;
}

export function noVendorArchive(tx: Tx, orgId: string | SQLWrapper, vendorId: SQLWrapper) {
  return notExists(
    tx
      .select({ id: archives.id })
      .from(archives)
      .where(and(eq(archives.orgId, orgId), eq(archives.vendorId, vendorId))),
  );
}

function rfqArchives(tx: Tx, orgId: string, recipient?: SQLWrapper) {
  return tx
    .select({ email: invites.contactEmail })
    .from(archives)
    .innerJoin(invites, and(eq(invites.orgId, archives.orgId), eq(invites.id, archives.vendorId)))
    .where(
      and(
        eq(archives.orgId, orgId),
        recipient ? eq(invites.contactEmail, sql`lower(${recipient})`) : undefined,
      ),
    );
}

export async function archivedRfqRecipients(tx: Tx, orgId: string) {
  return new Set((await rfqArchives(tx, orgId)).map(({ email }) => email));
}

export function rfqRecipientArchive(tx: Tx, orgId: string, recipient: SQLWrapper) {
  return sql<boolean>`${exists(rfqArchives(tx, orgId, recipient))}`;
}
