import { createHash } from 'node:crypto';
import {
  ApproveProjectEstimateProposal,
  ProjectEstimatePricingCalculation,
  ProjectProposalApproval,
  ProjectProposalApprovalStatus,
  ProjectProposalCustomerScope,
} from '@fieldline/contracts';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { projectEstimateProposalApprovals as approvals } from '../../db/schema/enterpriseEstimateProposalApproval';
import { projectEstimatePricingCalculations as calculations } from '../../db/schema/enterpriseEstimatePricing';
import {
  enterpriseEstimateLines as lines,
  enterpriseEstimateRevisions as revisions,
} from '../../db/schema/enterpriseEstimates';
import { salesProposalTemplateRevisions as templates } from '../../db/schema/enterpriseSalesProposals';
import { organizations } from '../../db/schema/orgs';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { audit, checkEnabled, checkProject } from './access';
import { projectEstimateRecalculation } from './estimateRecalculation';
import { checkedRevision, lineScope } from './estimates';

const path = '/enterprise/projects/:projectId/estimates/:revisionId/proposal-approval';
const params = z.object({ projectId: z.uuid(), revisionId: z.uuid() });
const tags = ['enterprise'];
const cache = 'private, no-store';
type Scope = z.infer<typeof params> & { orgId: string };
type Revision = typeof revisions.$inferSelect;

function sha256(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function approvalScope({ orgId, projectId, revisionId }: Scope) {
  return and(
    eq(approvals.orgId, orgId),
    eq(approvals.projectId, projectId),
    eq(approvals.estimateRevisionId, revisionId),
  );
}

export function proposalApprovalDto(row: typeof approvals.$inferSelect) {
  return ProjectProposalApproval.parse({
    ...row,
    scope: ProjectProposalCustomerScope.parse(row.scope),
    approvedAt: row.approvedAt.toISOString(),
  });
}

export async function currentProjectEstimateProposalApproval(
  tx: Tx,
  scope: Scope,
  revision: Revision,
) {
  if (revision.status !== 'approved' || !(await isNewest(tx, revision))) return null;
  const [row] = await tx
    .select()
    .from(approvals)
    .where(and(approvalScope(scope), eq(approvals.estimateVersion, revision.revision)));
  return row ?? null;
}

async function isNewest(tx: Tx, revision: Revision) {
  const [newer] = await tx
    .select({ id: revisions.id })
    .from(revisions)
    .where(
      and(
        eq(revisions.orgId, revision.orgId),
        eq(revisions.projectId, revision.projectId),
        eq(revisions.estimateId, revision.estimateId),
        gt(revisions.revisionNumber, revision.revisionNumber),
      ),
    )
    .limit(1);
  return !newer;
}

async function currentPricing(tx: Tx, scope: Scope, revision: Revision) {
  if (revision.status !== 'approved' || !(await isNewest(tx, revision))) return null;
  const [row] = await tx
    .select()
    .from(calculations)
    .where(
      and(
        eq(calculations.orgId, scope.orgId),
        eq(calculations.projectId, scope.projectId),
        eq(calculations.estimateRevisionId, scope.revisionId),
        eq(calculations.savedEstimateVersion, revision.revision - 1),
      ),
    );
  if (!row) return null;
  const calculation = ProjectEstimatePricingCalculation.parse(row.calculation);
  if (!Number.isSafeInteger(Number(calculation.totals.totalMinor))) return null;
  return { row, calculation };
}

function currentTemplates(tx: Tx, orgId: string) {
  const newest = tx
    .selectDistinctOn([sql`lower(${templates.name})`], {
      id: templates.id,
      name: templates.name,
      revision: templates.revision,
    })
    .from(templates)
    .where(eq(templates.orgId, orgId))
    .orderBy(sql`lower(${templates.name})`, desc(templates.revision))
    .as('active_project_proposal_templates');
  return tx.select().from(newest).orderBy(newest.name).limit(100);
}

const estimateProposalApprovals: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    {
      config: { permission: 'estimate:read' },
      schema: { tags, params, response: { 200: ProjectProposalApprovalStatus } },
    },
    async (request, reply) => {
      const { orgId, permissions } = requireOrg(request);
      if (!permissions.has('estimate:approve') && !permissions.has('enterprise_sales:intake'))
        throw problem('forbidden');
      const scope = { orgId, ...request.params };
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        const { revision } = await checkedRevision(tx, scope, scope.revisionId, 'share');
        const [pricing, approved, choices] = await Promise.all([
          currentPricing(tx, scope, revision),
          currentProjectEstimateProposalApproval(tx, scope, revision),
          permissions.has('estimate:approve') ? currentTemplates(tx, orgId) : [],
        ]);
        return {
          estimateVersion: revision.revision,
          pricing: pricing
            ? {
                id: pricing.row.id,
                currency: pricing.calculation.currency,
                totalMinor: Number(pricing.calculation.totals.totalMinor),
              }
            : null,
          approved: approved ? proposalApprovalDto(approved) : null,
          templates: choices,
        };
      });
      return reply.header('cache-control', cache).send(result);
    },
  );

  app.post(
    path,
    {
      config: { permission: 'estimate:approve', rateLimit: { max: 25, timeWindow: '1 minute' } },
      schema: {
        tags,
        params,
        body: ApproveProjectEstimateProposal,
        response: { 200: ProjectProposalApproval, 201: ProjectProposalApproval },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const expected = parseIfMatch(request);
      const input = request.body;
      const requestHash = sha256([expected, input]);
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, true);
        const { revision } = await checkedRevision(tx, scope, scope.revisionId, 'update');
        const [prior] = await tx
          .select()
          .from(approvals)
          .where(and(approvalScope(scope), eq(approvals.clientRequestId, input.clientRequestId)));
        if (prior) {
          if (prior.approvedByUserId !== userId || prior.requestHash !== requestHash)
            throw problem('conflict', 'This request already approved a different proposal scope.');
          return { created: false, row: prior };
        }
        assertRevision(revision.revision, expected);
        const pricing = await currentPricing(tx, scope, revision);
        if (!pricing || pricing.row.id !== input.pricingCalculationId)
          throw problem(
            'precondition_failed',
            'Use the current reviewed pricing and approve the estimate quantities first.',
          );
        if (await currentProjectEstimateProposalApproval(tx, scope, revision))
          throw problem(
            'conflict',
            'This estimate already has approved proposal scope. Create an estimate revision to change it.',
          );
        const currentLines = await tx
          .select()
          .from(lines)
          .where(lineScope(scope, scope.revisionId));
        const checked = projectEstimateRecalculation(
          revision,
          pricing.calculation.pricing,
          currentLines,
        );
        if (checked.fingerprint !== pricing.calculation.fingerprint)
          throw problem('precondition_failed', 'Review pricing for the current estimate lines.');
        const [template] = await tx
          .select()
          .from(templates)
          .where(and(eq(templates.orgId, orgId), eq(templates.id, input.templateRevisionId)));
        if (!template) throw problem('not_found');
        const templateGuard = 'proposal-template:' + orgId + ':' + template.name.toLowerCase();
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${templateGuard}, 0))`);
        const [newerTemplate] = await tx
          .select({ id: templates.id })
          .from(templates)
          .where(
            and(
              eq(templates.orgId, orgId),
              sql`lower(${templates.name}) = lower(${template.name})`,
              gt(templates.revision, template.revision),
            ),
          )
          .limit(1);
        if (newerTemplate)
          throw problem('precondition_failed', 'Choose the current approved proposal terms.');
        const [company] = await tx
          .select({ name: organizations.displayName })
          .from(organizations)
          .where(eq(organizations.id, orgId));
        if (!company) throw problem('not_found');
        const allowances = input.allowances.reduce(
          (sum, entry) => sum + BigInt(entry.amountMinor),
          0n,
        );
        const subtotal = BigInt(checked.totals.subtotalMinor);
        if (allowances > subtotal)
          throw problem(
            'validation_failed',
            'Included allowances cannot exceed the reviewed subtotal.',
          );
        const candidate = ProjectProposalCustomerScope.safeParse({
          title: input.title,
          inclusions: input.inclusions,
          exclusions: input.exclusions,
          allowances: input.allowances,
          currency: checked.currency,
          companyName: company.name,
          scopeMinor: Number(subtotal - allowances),
          taxMinor: Number(checked.totals.taxMinor),
          totalMinor: Number(checked.totals.totalMinor),
          terms: template.terms,
          paymentTerms: template.paymentTerms,
          taxTreatment: template.taxTreatment,
        });
        if (!candidate.success)
          throw problem(
            'validation_failed',
            'The reviewed totals cannot be represented in a proposal.',
          );
        const [row] = await tx
          .insert(approvals)
          .values({
            orgId,
            projectId: scope.projectId,
            estimateRevisionId: scope.revisionId,
            estimateVersion: expected,
            pricingCalculationId: pricing.row.id,
            templateRevisionId: template.id,
            scope: candidate.data,
            scopeSha256: sha256(candidate.data),
            approvalReason: input.approvalReason,
            approvedByUserId: userId,
            clientRequestId: input.clientRequestId,
            requestHash,
          })
          .returning();
        if (!row) throw problem('internal');
        await audit(
          tx,
          orgId,
          userId,
          'project_estimate_proposal_approval',
          row.id,
          'estimating.proposal_scope_approved',
          null,
          {
            estimateRevisionId: scope.revisionId,
            estimateVersion: expected,
            pricingCalculationId: pricing.row.id,
            templateRevisionId: template.id,
            scopeSha256: row.scopeSha256,
          },
        );
        await enqueue(tx, {
          orgId,
          task: 'estimating.proposal_scope_approved',
          aggregateType: 'project_estimate_proposal_approval',
          aggregateId: row.id,
          payload: { approvalId: row.id, projectId: scope.projectId },
          correlationId: request.id,
          jobKey: 'estimating.proposal_scope_approved:' + row.id,
        });
        return { created: true, row };
      });
      setEtag(reply, result.row.estimateVersion);
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(proposalApprovalDto(result.row));
    },
  );
};

export default estimateProposalApprovals;
