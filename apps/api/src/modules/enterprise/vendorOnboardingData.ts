import { createHash, createHmac } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import { enterpriseSettings } from '../../db/schema/enterprise';
import { enterpriseVendorOnboardingInvites } from '../../db/schema/enterpriseVendorOnboarding';
import { organizations } from '../../db/schema/orgs';

export type OnboardingInvite = typeof enterpriseVendorOnboardingInvites.$inferSelect;

export function onboardingToken(secret: string, invite: Pick<OnboardingInvite, 'orgId' | 'id'>) {
  return createHmac('sha256', secret)
    .update(JSON.stringify(['enterprise-vendor-onboarding', invite.orgId, invite.id]))
    .digest('base64url');
}

export function onboardingTokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export async function activeOnboardingOrganization(tx: Tx, orgId: string) {
  const [org] = await tx
    .select({ name: organizations.displayName })
    .from(organizations)
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, orgId), eq(enterpriseSettings.enabled, true)),
    )
    .where(and(eq(organizations.id, orgId), eq(organizations.status, 'active')));
  return org?.name;
}
