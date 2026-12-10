import { SuspendEnterpriseVendor, VendorSuspension } from '@fieldline/contracts';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import {
  vendorProjectAssignmentPolicies as policies,
  vendorProjectAssignments as assignments,
} from '../../db/schema/enterpriseVendorAssignments';
import { vendorSuspensions as suspensions } from '../../db/schema/enterpriseVendorLifecycle';
import { enterpriseVendorOnboardingProfileRevisions as profiles } from '../../db/schema/enterpriseVendorOnboarding';
import { enterpriseVendorQualificationDecisions as qualifications } from '../../db/schema/enterpriseVendorQualification';
import { memberships } from '../../db/schema/team';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { notify } from '../../services/notifications';
import { audit, checkEnabled } from './access';
import { lockRfqVendors } from './rfqVendors';
import { archivedVendor } from './vendorArchiveData';
import { lockVendorOnboardingRecord, onboardingTokenHash } from './vendorOnboardingData';
import { suspendedVendor, suspensionDto } from './vendorSuspensionData';

const vendorSuspensions: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/enterprise/vendors/onboarding/:vendorId/suspensions',
    {
      config: {
        permission: 'vendor_compliance:review',
        rateLimit: { max: 15, timeWindow: '1 minute' },
      },
      schema: {
        tags: ['enterprise'],
        params: z.object({ vendorId: z.uuid() }),
        body: SuspendEnterpriseVendor,
        response: { 200: VendorSuspension, 201: VendorSuspension },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { vendorId, reviewAt, clientRequestId, ...details } = request.body;
      if (vendorId !== request.params.vendorId) throw problem('not_found');
      const revision = parseIfMatch(request);
      const hash = onboardingTokenHash(JSON.stringify([revision, details, reviewAt]));
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await lockVendorOnboardingRecord(tx, vendorId);
        await lockRfqVendors(tx, orgId);
        const [qualification] = await tx
          .select()
          .from(qualifications)
          .where(and(eq(qualifications.orgId, orgId), eq(qualifications.vendorId, vendorId)))
          .orderBy(desc(qualifications.revision))
          .limit(1);
        if (!qualification) throw problem('not_found');
        const prior = await suspendedVendor(tx, orgId, vendorId);
        if (prior) {
          if (
            prior.clientRequestId === clientRequestId &&
            prior.suspendedByUserId === userId &&
            prior.requestHash === hash
          )
            return { row: prior, created: false };
          throw problem('conflict', 'This vendor already has a suspension.');
        }
        if (await archivedVendor(tx, orgId, vendorId))
          throw problem('conflict', 'This vendor has been archived.');
        assertRevision(qualification.revision, revision);
        const [latestProfile] = await tx
          .select({ id: profiles.id })
          .from(profiles)
          .where(and(eq(profiles.orgId, orgId), eq(profiles.vendorId, vendorId)))
          .orderBy(desc(profiles.revision))
          .limit(1);
        if (
          qualification.decision !== 'approved' ||
          latestProfile?.id !== qualification.qualificationRevisionId
        )
          throw problem('conflict', 'Choose a currently approved vendor.');
        if (reviewAt && Date.parse(reviewAt) <= Date.now())
          throw problem('validation_failed', 'Enter a future review date.');
        const [row] = await tx
          .insert(suspensions)
          .values({
            orgId,
            vendorId,
            qualificationDecisionId: qualification.id,
            ...details,
            reviewAt: reviewAt ? new Date(reviewAt) : null,
            suspendedByUserId: userId,
            clientRequestId,
            requestHash: hash,
          })
          .returning();
        if (!row) throw problem('internal');
        await audit(
          tx,
          orgId,
          userId,
          'vendor_onboarding',
          vendorId,
          'vendor.suspended',
          { qualificationDecisionId: qualification.id },
          { suspensionId: row.id, reasonCode: row.reasonCode, reviewAt },
        );
        await enqueue(tx, {
          orgId,
          task: 'vendor.suspended',
          aggregateType: 'vendor_onboarding',
          aggregateId: vendorId,
          payload: { suspensionId: row.id },
          correlationId: request.id,
          jobKey: 'vendor.suspended:' + row.id,
        });
        return { row, created: true };
      });
      return reply
        .header('cache-control', 'private, no-store')
        .code(result.created ? 201 : 200)
        .send(suspensionDto(result.row));
    },
  );
};

export const VendorSuspensionEvent = z.object({ suspensionId: z.uuid() });

export async function notifyVendorSuspension(
  tx: Tx,
  orgId: string,
  eventId: string,
  { suspensionId }: z.infer<typeof VendorSuspensionEvent>,
) {
  const [saved] = await tx
    .select({ vendorId: suspensions.vendorId })
    .from(suspensions)
    .where(and(eq(suspensions.orgId, orgId), eq(suspensions.id, suspensionId)));
  if (!saved) return;
  const projectPolicies = tx
    .selectDistinctOn([policies.projectId])
    .from(policies)
    .where(eq(policies.orgId, orgId))
    .orderBy(policies.projectId, desc(policies.revision))
    .as('suspension_manager_policy');
  const projectAssignments = await tx
    .selectDistinct({
      projectId: assignments.projectId,
      managerId: projectPolicies.managerMembershipId,
      assigningUserId: assignments.assignedByUserId,
    })
    .from(assignments)
    .innerJoin(projectPolicies, eq(projectPolicies.projectId, assignments.projectId))
    .where(and(eq(assignments.orgId, orgId), eq(assignments.vendorId, saved.vendorId)));
  if (!projectAssignments.length) return;
  const managerIds = projectAssignments.flatMap(({ managerId }) => (managerId ? [managerId] : []));
  const assigningIds = projectAssignments.map(({ assigningUserId }) => assigningUserId);
  const recipients = await tx
    .select({ id: memberships.id, userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.status, 'active'),
        or(
          managerIds.length ? inArray(memberships.id, managerIds) : undefined,
          inArray(memberships.userId, assigningIds),
        ),
      ),
    );
  for (const row of projectAssignments) {
    const recipient =
      recipients.find(({ id }) => id === row.managerId) ??
      recipients.find(({ userId }) => userId === row.assigningUserId);
    if (!recipient) continue;
    await notify(tx, {
      orgId,
      recipientMembershipId: recipient.id,
      title: 'A vendor on your project was suspended',
      category: 'system',
      link: '/enterprise/bids',
      dedupeKey: ['vendor.suspended', suspensionId, row.projectId, recipient.id].join(':'),
      channels: ['in_app'],
      correlationId: eventId,
    });
  }
}

export default vendorSuspensions;
