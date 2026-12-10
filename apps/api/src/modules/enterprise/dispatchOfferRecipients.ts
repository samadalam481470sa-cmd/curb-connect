import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Tx } from '../../db/runtime';
import { users } from '../../db/schema/auth';
import { enterpriseVendorOnboardingInvites as vendors } from '../../db/schema/enterpriseVendorOnboarding';
import { companyConnections } from '../../db/schema/network';
import { organizations } from '../../db/schema/orgs';
import { memberships } from '../../db/schema/team';

const source = alias(companyConnections, 'dispatch_builder_connection');
const mirror = alias(companyConnections, 'dispatch_contractor_connection');

export function dispatchOfferRecipients(
  tx: Tx,
  orgId: string,
  vendorId: string,
  connectionId?: string,
) {
  return tx
    .select({
      connectionId: source.id,
      orgId: source.partnerOrgId,
      userId: users.id,
      email: vendors.contactEmail,
      companyName: organizations.displayName,
    })
    .from(vendors)
    .innerJoin(source, and(eq(source.orgId, vendors.orgId), eq(source.status, 'active')))
    .innerJoin(
      mirror,
      and(
        eq(mirror.orgId, source.partnerOrgId),
        eq(mirror.partnerOrgId, source.orgId),
        eq(mirror.pairKey, source.pairKey),
        eq(mirror.status, 'active'),
      ),
    )
    .innerJoin(
      organizations,
      and(eq(organizations.id, source.partnerOrgId), eq(organizations.status, 'active')),
    )
    .innerJoin(
      users,
      and(
        eq(users.id, vendors.claimedByUserId),
        eq(users.status, 'active'),
        isNotNull(users.emailVerifiedAt),
        sql`lower(${users.email}) = ${vendors.contactEmail}`,
      ),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, source.partnerOrgId),
        eq(memberships.userId, users.id),
        eq(memberships.status, 'active'),
        eq(memberships.role, 'owner'),
      ),
    )
    .where(
      and(
        eq(vendors.orgId, orgId),
        eq(vendors.id, vendorId),
        sql`'projects' = any(${source.scopes})`,
        sql`'projects' = any(${mirror.scopes})`,
        connectionId ? eq(source.id, connectionId) : undefined,
      ),
    )
    .orderBy(asc(organizations.displayName), asc(source.id))
    .limit(50);
}

export function maskDispatchEmail(email: string) {
  const [local, domain] = email.split('@');
  return Array.from(local ?? '')[0] + '•••@' + domain;
}
