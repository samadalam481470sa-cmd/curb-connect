import { createHash, randomUUID } from 'node:crypto';
import {
  type AcceptedEstimateBudgetSources,
  ConvertEstimateToProjectBudget,
  EstimateBudgetConversionOptions,
  EstimateBudgetConversionReceipt,
  ProjectEstimatePricingCalculation,
} from '@fieldline/contracts';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { projectEstimateBudgetConversions as conversions } from '../../db/schema/enterpriseEstimateBudgetConversion';
import { projectEstimatePricingCalculations as calculations } from '../../db/schema/enterpriseEstimatePricing';
import { projectEstimateProposalApprovals as proposalApprovals } from '../../db/schema/enterpriseEstimateProposalApproval';
import { projectEstimateProposalPackets as packets } from '../../db/schema/enterpriseEstimateProposalIssue';
import {
  financeBudgetBaselines as baselines,
  financeBudgetLines as lines,
  financeBudgetApprovals as approvals,
} from '../../db/schema/enterpriseFinance';
import { enterprisePurchaseCostCodes as costCodes } from '../../db/schema/enterprisePurchasing';
import { tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { auditRequest } from '../../services/audit';
import { requireBudgetProject } from './budgetAccess';
import { checkedRevision } from './estimates';
import { companyPricing } from './salesEstimateSources';

const path = '/enterprise/projects/:projectId/estimates/:revisionId/budget-conversion';
const params = z.object({ projectId: z.uuid(), revisionId: z.uuid() });
const config = {
  permission: 'enterprise_budget:approve',
  rateLimit: { max: 35, timeWindow: '1 minute' },
} as const;
const tags = ['enterprise'];
const cache = 'private, no-store';
const maximumBudgetLineMinor = 1_000_000_000_000n;

type Scope = z.infer<typeof params> & { orgId: string };
type Preview = z.infer<typeof AcceptedEstimateBudgetSources>;
type Input = z.infer<typeof ConvertEstimateToProjectBudget>;
type Receipt = z.infer<typeof EstimateBudgetConversionReceipt>;
type CostCode = Pick<typeof costCodes.$inferSelect, 'id' | 'code' | 'label'>;

function projectCostCodes(tx: Tx, scope: Scope) {
  return tx
    .select({ id: costCodes.id, code: costCodes.code, label: costCodes.label })
    .from(costCodes)
    .where(and(eq(costCodes.orgId, scope.orgId), eq(costCodes.projectId, scope.projectId)))
    .orderBy(asc(costCodes.code), asc(costCodes.id));
}

async function acceptedSource(tx: Tx, scope: Scope): Promise<Preview | null> {
  const [source] = await tx
    .select({
      id: packets.id,
      number: packets.number,
      acceptedAt: packets.acceptedAt,
      calculation: calculations.calculation,
    })
    .from(packets)
    .innerJoin(
      proposalApprovals,
      and(
        eq(proposalApprovals.id, packets.approvalId),
        eq(proposalApprovals.orgId, packets.orgId),
        eq(proposalApprovals.projectId, packets.projectId),
        eq(proposalApprovals.estimateRevisionId, packets.estimateRevisionId),
        eq(proposalApprovals.estimateVersion, packets.estimateVersion),
      ),
    )
    .innerJoin(
      calculations,
      and(
        eq(calculations.id, proposalApprovals.pricingCalculationId),
        eq(calculations.orgId, packets.orgId),
        eq(calculations.projectId, packets.projectId),
        eq(calculations.estimateRevisionId, packets.estimateRevisionId),
      ),
    )
    .where(
      and(
        eq(packets.orgId, scope.orgId),
        eq(packets.projectId, scope.projectId),
        eq(packets.estimateRevisionId, scope.revisionId),
        isNotNull(packets.acceptedAt),
      ),
    );
  if (!source?.acceptedAt) return null;
  const cost = ProjectEstimatePricingCalculation.parse(source.calculation);
  return {
    proposalId: source.id,
    proposalNumber: source.number,
    acceptedAt: source.acceptedAt.toISOString(),
    currency: cost.currency,
    overheadMinor: cost.totals.overheadMinor,
    lines: cost.lines.map(({ id, description, extensionMinor }) => ({
      id,
      description,
      amountMinor: extensionMinor,
    })),
  };
}

async function currentBudget(tx: Tx, scope: Scope) {
  const [row] = await tx
    .select({ id: baselines.id })
    .from(baselines)
    .where(and(eq(baselines.orgId, scope.orgId), eq(baselines.projectId, scope.projectId)));
  return row;
}

async function priorConversion(tx: Tx, scope: Scope) {
  const [row] = await tx
    .select()
    .from(conversions)
    .where(and(eq(conversions.orgId, scope.orgId), eq(conversions.projectId, scope.projectId)));
  return row;
}

function convertLines(source: Preview, input: Input, choices: CostCode[]): Receipt['lines'] {
  const codes = new Map(choices.map((code) => [code.id, code]));
  const destinations = new Map(
    input.mappings.map(({ estimateLineId, costCodeId }) => [estimateLineId, costCodeId]),
  );
  if (
    destinations.size !== source.lines.length ||
    source.lines.some(({ id }) => !destinations.has(id))
  )
    throw problem(
      'validation_failed',
      'Map all lines from the accepted estimate to this project’s cost codes.',
    );
  const groups = new Map<
    string,
    { costCode: CostCode; total: bigint; overhead: bigint; estimateLineIds: string[] }
  >();
  function group(id: string) {
    const existing = groups.get(id);
    if (existing) return existing;
    const code = codes.get(id);
    if (!code) throw problem('validation_failed', 'Choose cost codes from this project.');
    const added = { costCode: code, total: 0n, overhead: 0n, estimateLineIds: [] as string[] };
    groups.set(id, added);
    return added;
  }
  for (const line of source.lines) {
    const target = group(destinations.get(line.id)!);
    target.total += BigInt(line.amountMinor);
    target.estimateLineIds.push(line.id);
  }
  const overhead = BigInt(source.overheadMinor);
  if (overhead !== 0n) {
    if (!input.overheadCostCodeId)
      throw problem('validation_failed', 'Choose a cost code for the reviewed overhead.');
    const target = group(input.overheadCostCodeId);
    target.total += overhead;
    target.overhead = overhead;
  } else if (input.overheadCostCodeId) {
    throw problem('validation_failed', 'The accepted estimate has no overhead to map.');
  }
  return [...groups.values()]
    .sort((a, b) => a.costCode.code.localeCompare(b.costCode.code))
    .map((entry) => {
      if (entry.total > maximumBudgetLineMinor)
        throw problem(
          'validation_failed',
          'A mapped cost code exceeds the supported baseline amount.',
        );
      return {
        costCodeId: entry.costCode.id,
        code: entry.costCode.code,
        label: entry.costCode.label,
        amountMinor: entry.total.toString(),
        sourceEstimateLineIds: entry.estimateLineIds,
        overheadMinor: entry.overhead.toString(),
      };
    });
}

const estimateBudgetConversion: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    { config, schema: { tags, params, response: { 200: EstimateBudgetConversionOptions } } },
    async (request, reply) => {
      const { projectId, revisionId } = request.params;
      const result = await tenantTx(request, async (tx) => {
        const { org } = await requireBudgetProject(request, tx, projectId);
        const scope = { orgId: org.orgId, projectId, revisionId };
        const { revision } = await checkedRevision(tx, scope, revisionId, 'share');
        const [accepted, existing, previous] = await Promise.all([
          acceptedSource(tx, scope),
          currentBudget(tx, scope),
          priorConversion(tx, scope),
        ]);
        return {
          estimateVersion: revision.revision,
          accepted,
          receipt:
            previous?.estimateRevisionId === revisionId
              ? EstimateBudgetConversionReceipt.parse(previous.receipt)
              : null,
          existingBudget: Boolean(existing),
          costCodes: accepted && !existing ? await projectCostCodes(tx, scope) : [],
        };
      });
      return reply.header('cache-control', cache).send(result);
    },
  );
  app.post(
    path,
    {
      config,
      schema: {
        tags,
        params,
        body: ConvertEstimateToProjectBudget,
        response: { 200: EstimateBudgetConversionReceipt, 201: EstimateBudgetConversionReceipt },
      },
    },
    async (request, reply) => {
      const { projectId, revisionId } = request.params;
      const input = request.body;
      const expected = parseIfMatch(request);
      const hash = createHash('sha256')
        .update(
          JSON.stringify([
            expected,
            revisionId,
            {
              ...input,
              mappings: [...input.mappings].sort((a, b) =>
                a.estimateLineId.localeCompare(b.estimateLineId),
              ),
            },
          ]),
        )
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        const { org } = await requireBudgetProject(request, tx, projectId, true);
        const { orgId, userId } = org;
        const scope = { orgId, projectId, revisionId };
        const { revision } = await checkedRevision(tx, scope, revisionId, 'share');
        const previous = await priorConversion(tx, scope);
        if (previous?.clientRequestId === input.clientRequestId) {
          if (previous.createdByUserId !== userId || previous.requestHash !== hash)
            throw problem(
              'conflict',
              'This request already converted a different estimate or cost mapping.',
            );
          return {
            created: false,
            receipt: EstimateBudgetConversionReceipt.parse(previous.receipt),
          };
        }
        assertRevision(revision.revision, expected);
        if (previous || (await currentBudget(tx, scope)))
          throw problem('conflict', 'This project already has a budget baseline.');
        const source = await acceptedSource(tx, scope);
        if (!source || source.proposalId !== input.proposalId)
          throw problem(
            'precondition_failed',
            'Choose the issued project proposal with verified acceptance.',
          );
        const profile = await companyPricing(tx, orgId);
        if (source.currency !== profile.currency)
          throw problem(
            'validation_failed',
            'Use an accepted estimate in the project company currency.',
          );
        const mapped = convertLines(source, input, await projectCostCodes(tx, scope));
        const budgetRevision = mapped.length + 2;
        const ledger = {
          orgId,
          projectId,
          requestHash: hash,
          clientRequestId: input.clientRequestId,
        };
        const [budget] = await tx
          .insert(baselines)
          .values({
            ...ledger,
            currency: source.currency,
            effectiveOn: profile.effectiveOn,
            createdByUserId: userId,
            revision: budgetRevision,
          })
          .returning({ id: baselines.id });
        if (!budget) throw problem('internal');
        await tx.insert(lines).values(
          mapped.map((item, index) => ({
            ...ledger,
            clientRequestId: randomUUID(),
            budgetId: budget.id,
            costCodeId: item.costCodeId,
            description: ('Estimate · ' + item.label).slice(0, 200),
            amountMinor: Number(item.amountMinor),
            unit: 'lump_sum' as const,
            revision: index + 2,
            phase: 'Estimate',
            fundingSource: 'Accepted project estimate',
            createdByUserId: userId,
          })),
        );
        const total = mapped.reduce((sum, line) => sum + BigInt(line.amountMinor), 0n);
        const [approved] = await tx
          .insert(approvals)
          .values({
            ...ledger,
            budgetId: budget.id,
            revision: budgetRevision,
            amountMinor: total,
            reason: input.reason,
            approvedByUserId: userId,
          })
          .returning({ at: approvals.createdAt });
        if (!approved) throw problem('internal');
        const receipt: Receipt = {
          id: randomUUID(),
          budgetId: budget.id,
          proposalId: source.proposalId,
          estimateRevisionId: revisionId,
          budgetRevision,
          currency: source.currency,
          totalMinor: total.toString(),
          approvedAt: approved.at.toISOString(),
          lines: mapped,
        };
        await tx
          .insert(conversions)
          .values({
            ...ledger,
            id: receipt.id,
            estimateRevisionId: revisionId,
            proposalId: source.proposalId,
            budgetId: budget.id,
            receipt,
            createdByUserId: userId,
          });
        await auditRequest(request, tx, {
          orgId,
          action: 'budget.estimate_converted',
          resourceType: 'enterprise_budget_baseline',
          resourceId: budget.id,
          reason: input.reason,
          after: receipt,
        });
        await enqueue(tx, {
          orgId,
          task: 'budget.estimate_converted',
          aggregateType: 'enterprise_budget_baseline',
          aggregateId: budget.id,
          payload: { projectId, conversionId: receipt.id, budgetId: budget.id },
          correlationId: request.id,
          jobKey: 'budget.estimate_converted:' + receipt.id,
        });
        return { created: true, receipt };
      });
      setEtag(reply, result.receipt.budgetRevision);
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(result.receipt);
    },
  );
};

export default estimateBudgetConversion;
