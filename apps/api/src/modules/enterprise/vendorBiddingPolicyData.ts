import { desc, eq } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import { vendorBiddingInvitationPolicies as policies } from '../../db/schema/enterpriseVendorBiddingPolicy';

export function biddingInvitationPolicyHistory(tx: Tx, orgId: string) {
  return tx
    .select()
    .from(policies)
    .where(eq(policies.orgId, orgId))
    .orderBy(desc(policies.revision));
}

export async function biddingInvitationsEnabled(tx: Tx, orgId: string) {
  const [latest] = await biddingInvitationPolicyHistory(tx, orgId).limit(1);
  return latest?.enabled ?? true;
}
