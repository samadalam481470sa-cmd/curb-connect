import {
  VendorAssignmentPolicy,
  VendorGrantedProject,
  VendorProjectAssignment,
} from '@fieldline/contracts';
import { and, asc, desc, eq, gte, sql } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import {
  vendorProjectAssignmentPolicies as policies,
  type vendorProjectAssignments as assignments,
} from '../../db/schema/enterpriseVendorAssignments';
import { enterpriseVendorOnboardingProfileRevisions as profiles } from '../../db/schema/enterpriseVendorOnboarding';
import { enterpriseVendorQualificationDecisions as qualifications } from '../../db/schema/enterpriseVendorQualification';
import { noVendorArchive } from './vendorArchiveData';
import { noVendorSuspension } from './vendorSuspensionData';

export function assignmentPolicyDto(row: typeof policies.$inferSelect) {
  return VendorAssignmentPolicy.parse({
    id: row.id,
    revision: row.revision,
    marketRegion: row.marketRegion,
    acceptingAssignments: row.acceptingAssignments,
    capacity: row.capacity,
    managerMembershipId: row.managerMembershipId,
    reason: row.reason,
    recordedAt: row.recordedAt.toISOString(),
  });
}

export function assignmentDto(row: typeof assignments.$inferSelect) {
  return VendorProjectAssignment.parse({ ...row, assignedAt: row.assignedAt.toISOString() });
}

export function grantedProjectDto(row: typeof assignments.$inferSelect) {
  return VendorGrantedProject.parse({ ...row, assignedAt: row.assignedAt.toISOString() });
}

export function lockVendorAssignmentProject(tx: Tx, projectId: string) {
  return tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${'enterprise-vendor-assignment:' + projectId}, 0))`,
  );
}

export function assignmentPolicyHistory(tx: Tx, orgId: string, projectId: string) {
  return tx
    .select()
    .from(policies)
    .where(and(eq(policies.orgId, orgId), eq(policies.projectId, projectId)))
    .orderBy(desc(policies.revision));
}

export async function eligibleVendorAssignments(
  tx: Tx,
  orgId: string,
  marketRegion: string,
  effectiveOn: string,
  vendorId?: string,
) {
  const currentQualification = tx
    .selectDistinctOn([qualifications.vendorId])
    .from(qualifications)
    .where(
      and(
        eq(qualifications.orgId, orgId),
        vendorId ? eq(qualifications.vendorId, vendorId) : undefined,
      ),
    )
    .orderBy(qualifications.vendorId, desc(qualifications.revision))
    .as('vendor_current_qualification');
  const currentProfile = tx
    .selectDistinctOn([profiles.vendorId])
    .from(profiles)
    .where(and(eq(profiles.orgId, orgId), vendorId ? eq(profiles.vendorId, vendorId) : undefined))
    .orderBy(profiles.vendorId, desc(profiles.revision))
    .as('vendor_current_profile');
  const rows = await tx
    .select({
      id: currentProfile.vendorId,
      legalName: currentProfile.legalName,
      qualificationDecisionId: currentQualification.id,
      trades: currentProfile.trades,
      regions: currentProfile.regions,
    })
    .from(currentProfile)
    .innerJoin(
      currentQualification,
      and(
        eq(currentQualification.orgId, currentProfile.orgId),
        eq(currentQualification.vendorId, currentProfile.vendorId),
        eq(currentQualification.qualificationRevisionId, currentProfile.id),
      ),
    )
    .where(
      and(
        eq(currentQualification.decision, 'approved'),
        gte(currentQualification.nextReviewOn, effectiveOn),
        noVendorSuspension(tx, orgId, currentProfile.vendorId),
        noVendorArchive(tx, orgId, currentProfile.vendorId),
      ),
    )
    .orderBy(asc(currentProfile.legalName), asc(currentProfile.vendorId));
  return rows.filter(({ regions }) => regions.some(({ code }) => code === marketRegion));
}
