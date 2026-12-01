import {
  AssignVendorProject,
  SetVendorAssignmentPolicy,
  VendorAssignmentPolicy,
  VendorAssignmentWorkspace,
  VendorProjectAssignment,
} from '@fieldline/contracts';
import { and, asc, count, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { users } from '../../db/schema/auth';
import { enterpriseBidScopeTemplates as templates } from '../../db/schema/enterpriseReviewedRfq';
import {
  vendorProjectAssignmentPolicies as policies,
  vendorProjectAssignments as assignments,
} from '../../db/schema/enterpriseVendorAssignments';
import { memberships } from '../../db/schema/team';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { notify } from '../../services/notifications';
import { audit, checkEnabled, checkProject } from './access';
import { companyPricing } from './salesEstimateSources';
import {
  assignmentDto,
  assignmentPolicyDto,
  assignmentPolicyHistory,
  eligibleVendorAssignments,
} from './vendorAssignmentData';
import { lockVendorOnboardingRecord, onboardingTokenHash } from './vendorOnboardingData';
import { vendorServiceRegions } from './vendorServiceRegions';

const root = '/enterprise/projects/:projectId/vendor-assignments';
const params = z.object({ projectId: z.uuid() });
const config = { permission: 'vendor_assignment:manage' } as const;
const settingsConfig = { permission: 'org:settings_update' } as const;
const cache = 'private, no-store';
const tags = ['enterprise'];

function projectLock(tx: Tx, projectId: string) {
  return tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${'enterprise-vendor-assignment:' + projectId}, 0))`,
  );
}

function canManageProject(
  actor: ReturnType<typeof requireOrg>,
  policy?: typeof policies.$inferSelect,
) {
  return (
    actor.permissions.has('org:settings_update') ||
    policy?.managerMembershipId === actor.membershipId
  );
}

const vendorAssignments: FastifyPluginAsyncZod = async (app) => {
  app.get(
    root,
    {
      config,
      schema: { tags, params, response: { 200: VendorAssignmentWorkspace } },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const { orgId } = actor;
      const { projectId } = request.params;
      const workspace = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId);
        const history = await assignmentPolicyHistory(tx, orgId, projectId).limit(200);
        const [latest] = history;
        if (!canManageProject(actor, latest)) throw problem('not_found');
        const assigned = await tx
          .select()
          .from(assignments)
          .where(and(eq(assignments.orgId, orgId), eq(assignments.projectId, projectId)))
          .orderBy(desc(assignments.assignedAt), desc(assignments.id))
          .limit(200);
        const { effectiveOn } = await companyPricing(tx, orgId);
        const canAssign = Boolean(
          latest?.acceptingAssignments && assigned.length < latest.capacity,
        );
        const applicants =
          latest && canAssign
            ? await eligibleVendorAssignments(tx, orgId, latest.marketRegion, effectiveOn)
            : [];
        const managers = actor.permissions.has('org:settings_update')
          ? await tx
              .select({ id: memberships.id, name: users.displayName })
              .from(memberships)
              .innerJoin(users, eq(users.id, memberships.userId))
              .where(
                and(
                  eq(memberships.orgId, orgId),
                  eq(memberships.status, 'active'),
                  eq(users.status, 'active'),
                ),
              )
              .orderBy(asc(users.displayName), asc(memberships.id))
              .limit(200)
          : [];
        return {
          policy: latest ? assignmentPolicyDto(latest) : null,
          history: history.map(assignmentPolicyDto),
          assigned: assigned.map(assignmentDto),
          applicants,
          canAssign,
          managers,
          regions: vendorServiceRegions.map(({ code, name }) => ({ code, name })),
        };
      });
      return reply.header('cache-control', cache).send(workspace);
    },
  );

  app.put(
    root + '/policy',
    {
      config: settingsConfig,
      schema: {
        tags,
        params,
        body: SetVendorAssignmentPolicy,
        response: { 200: VendorAssignmentPolicy, 201: VendorAssignmentPolicy },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { projectId } = request.params;
      const revision = parseIfMatch(request);
      const body = request.body;
      const hash = onboardingTokenHash(JSON.stringify([revision, body]));
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId);
        await projectLock(tx, projectId);
        const [prior] = await tx
          .select()
          .from(policies)
          .where(
            and(
              eq(policies.orgId, orgId),
              eq(policies.projectId, projectId),
              eq(policies.clientRequestId, body.clientRequestId),
            ),
          );
        if (prior) {
          if (prior.recordedByUserId !== userId || prior.requestHash !== hash)
            throw problem('conflict', 'This request already set a different assignment policy.');
          return { row: prior, created: false };
        }
        const [latest] = await assignmentPolicyHistory(tx, orgId, projectId).limit(1);
        assertRevision(latest?.revision ?? 0, revision);
        if (!vendorServiceRegions.some(({ code }) => code === body.marketRegion))
          throw problem('validation_failed', 'Choose a supported service region.');
        if (body.managerMembershipId) {
          const [person] = await tx
            .select({ id: memberships.id })
            .from(memberships)
            .where(
              and(
                eq(memberships.orgId, orgId),
                eq(memberships.id, body.managerMembershipId),
                eq(memberships.status, 'active'),
              ),
            );
          if (!person)
            throw problem('validation_failed', 'Choose an active project manager in this company.');
        }
        const [row] = await tx
          .insert(policies)
          .values({
            ...body,
            orgId,
            projectId,
            revision: revision + 1,
            recordedByUserId: userId,
            requestHash: hash,
          })
          .returning();
        if (!row) throw problem('internal');
        await audit(
          tx,
          orgId,
          userId,
          'vendor_assignment_policy',
          row.id,
          'vendor.assignment_policy_set',
          latest ? assignmentPolicyDto(latest) : null,
          assignmentPolicyDto(row),
        );
        return { row, created: true };
      });
      setEtag(reply, result.row.revision);
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(assignmentPolicyDto(result.row));
    },
  );

  app.post(
    root,
    {
      config: { ...config, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags,
        params,
        body: AssignVendorProject,
        response: { 200: VendorProjectAssignment, 201: VendorProjectAssignment },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const { orgId, userId } = actor;
      const { projectId } = request.params;
      const {
        vendorId,
        tradeId,
        policyRevision,
        qualificationDecisionId,
        scopeGrant,
        assignmentReason,
        clientRequestId,
      } = request.body;
      if (request.body.projectId !== projectId) throw problem('not_found');
      const hash = onboardingTokenHash(JSON.stringify(request.body));
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        const project = await checkProject(tx, orgId, projectId);
        await lockVendorOnboardingRecord(tx, vendorId);
        await projectLock(tx, projectId);
        const [policy] = await assignmentPolicyHistory(tx, orgId, projectId).limit(1);
        if (!canManageProject(actor, policy)) throw problem('not_found');
        const projectScope = and(
          eq(assignments.orgId, orgId),
          eq(assignments.projectId, projectId),
        );
        const [prior] = await tx
          .select()
          .from(assignments)
          .where(and(projectScope, eq(assignments.clientRequestId, clientRequestId)));
        if (prior) {
          if (prior.assignedByUserId !== userId || prior.requestHash !== hash)
            throw problem('conflict', 'This request already recorded a different assignment.');
          return { row: prior, created: false };
        }
        if (!policy || !policy.acceptingAssignments)
          throw problem('conflict', 'Vendor assignments are paused for this project.');
        assertRevision(policy.revision, policyRevision);
        const { effectiveOn } = await companyPricing(tx, orgId);
        const [applicant] = await eligibleVendorAssignments(
          tx,
          orgId,
          policy.marketRegion,
          effectiveOn,
          vendorId,
        );
        if (!applicant || !applicant.trades.some(({ id }) => id === tradeId))
          throw problem(
            'validation_failed',
            'Choose a currently qualified vendor for this trade and region.',
          );
        if (applicant.qualificationDecisionId !== qualificationDecisionId)
          throw problem('precondition_failed', 'Review the current vendor qualification.');
        const [trade] = await tx
          .select()
          .from(templates)
          .where(and(eq(templates.orgId, orgId), eq(templates.tradeId, tradeId)))
          .orderBy(desc(templates.revision))
          .limit(1);
        if (!trade) throw problem('validation_failed', 'Choose a current approved trade scope.');
        const [conflict] = await tx
          .select({ id: assignments.id })
          .from(assignments)
          .where(
            and(projectScope, eq(assignments.vendorId, vendorId), eq(assignments.tradeId, tradeId)),
          );
        if (conflict)
          throw problem('conflict', 'This vendor already has this project trade assignment.');
        const [used] = await tx.select({ occupied: count() }).from(assignments).where(projectScope);
        if ((used?.occupied ?? 0) >= policy.capacity)
          throw problem('conflict', 'The project has reached its vendor assignment capacity.');
        const [row] = await tx
          .insert(assignments)
          .values({
            orgId,
            projectId,
            vendorId,
            tradeId,
            scopeGrant,
            policyId: policy.id,
            qualificationDecisionId,
            projectName: project.name,
            vendorLegalName: applicant.legalName,
            tradeName: trade.trade,
            approvedTradeScope: scopeGrant === 'trade_scope' ? trade.scope : null,
            approvedTradeRevision: trade.revision,
            assignmentReason,
            assignedByUserId: userId,
            requestHash: hash,
            clientRequestId,
          })
          .returning();
        if (!row) throw problem('internal');
        await audit(
          tx,
          orgId,
          userId,
          'vendor_project_assignment',
          row.id,
          'vendor.project_assigned',
          null,
          {
            projectId,
            vendorId,
            scopeGrant,
            policyId: policy.id,
            qualificationDecisionId,
          },
        );
        await enqueue(tx, {
          orgId,
          task: 'vendor.project_assigned',
          aggregateType: 'vendor_project_assignment',
          aggregateId: row.id,
          payload: { assignmentId: row.id },
          correlationId: request.id,
          jobKey: 'vendor.project_assigned:' + row.id,
        });
        return { row, created: true };
      });
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(assignmentDto(result.row));
    },
  );
};

export const VendorAssignmentEvent = z.object({ assignmentId: z.uuid() });

export async function notifyVendorAssignment(
  tx: Tx,
  orgId: string,
  eventId: string,
  { assignmentId }: z.infer<typeof VendorAssignmentEvent>,
) {
  const [person] = await tx
    .select({ id: memberships.id })
    .from(assignments)
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, assignments.assignedByUserId),
        eq(memberships.status, 'active'),
      ),
    )
    .where(and(eq(assignments.orgId, orgId), eq(assignments.id, assignmentId)));
  if (!person) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: person.id,
    title: 'Vendor project assignment recorded',
    category: 'system',
    link: '/enterprise/bids',
    dedupeKey: 'vendor.project_assigned:' + assignmentId,
    channels: ['in_app'],
    correlationId: eventId,
  });
}

export default vendorAssignments;
