import { and, asc, desc, eq, exists, isNotNull, sql } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import { users } from '../../db/schema/auth';
import { enterpriseSettings } from '../../db/schema/enterprise';
import {
  enterpriseVendorOnboardingInvites as invites,
  enterpriseVendorOnboardingProfileRevisions as profiles,
} from '../../db/schema/enterpriseVendorOnboarding';
import { enterpriseVendorQualificationDecisions as decisions } from '../../db/schema/enterpriseVendorQualification';
import { organizations } from '../../db/schema/orgs';
import { problem } from '../../http/problem';
import {
  activeOnboardingOrganization,
  lockVendorOnboardingRecord,
  verifyOnboardingOwner,
} from '../enterprise/vendorOnboardingData';

function approvedVendor(tx: Tx) {
  return exists(
    tx
      .select({ id: decisions.id })
      .from(decisions)
      .where(
        and(
          eq(decisions.vendorId, invites.id),
          eq(decisions.orgId, invites.orgId),
          eq(decisions.decision, 'approved'),
        ),
      ),
  );
}

export function establishedVendorDirectory(tx: Tx, userId: string) {
  const names = tx
    .selectDistinctOn([profiles.vendorId], {
      vendorId: profiles.vendorId,
      orgId: profiles.orgId,
      legalName: profiles.legalName,
    })
    .from(profiles)
    .where(eq(profiles.submittedByUserId, userId))
    .orderBy(profiles.vendorId, desc(profiles.revision))
    .as('own_vendor_names');
  const name = sql<string>`coalesce(${names.legalName}, ${invites.legalName})`;
  return tx
    .select({ id: invites.id, legalName: name, company: organizations.displayName })
    .from(invites)
    .leftJoin(names, and(eq(names.orgId, invites.orgId), eq(names.vendorId, invites.id)))
    .innerJoin(
      users,
      and(
        eq(users.id, userId),
        eq(users.status, 'active'),
        isNotNull(users.emailVerifiedAt),
        sql`lower(${users.email}) = ${invites.contactEmail}`,
      ),
    )
    .innerJoin(
      organizations,
      and(eq(organizations.id, invites.orgId), eq(organizations.status, 'active')),
    )
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, invites.orgId), eq(enterpriseSettings.enabled, true)),
    )
    .where(and(eq(invites.claimedByUserId, userId), approvedVendor(tx)))
    .orderBy(asc(organizations.displayName), asc(name), asc(invites.id))
    .limit(300);
}

export async function readEstablishedVendor(
  tx: Tx,
  invitationId: string,
  userId: string,
  lock: boolean,
) {
  const select = () =>
    tx
      .select()
      .from(invites)
      .where(
        and(eq(invites.id, invitationId), eq(invites.claimedByUserId, userId), approvedVendor(tx)),
      );
  let [row] = await select();
  if (row && lock) {
    await lockVendorOnboardingRecord(tx, invitationId);
    [row] = await select();
  }
  if (!row || !(await activeOnboardingOrganization(tx, row.orgId))) throw problem('not_found');
  await verifyOnboardingOwner(tx, row, userId);
  return row;
}
