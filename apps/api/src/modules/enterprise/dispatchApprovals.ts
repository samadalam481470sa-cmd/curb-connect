import {
  DecideDispatchApproval,
  DispatchApproval,
  DispatchApprovalPolicies,
  DispatchApprovalPolicy,
  DispatchApprovalPolicyChange,
  DispatchChecklistOption,
  DispatchChecklistSnapshot,
  DispatchQuantityBasis,
  RequestDispatchApproval,
} from '@fieldline/contracts';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import {
  dispatchApprovalDecisions as decisions,
  dispatchApprovalPolicies as policies,
  dispatchApprovalRequests as approvals,
  dispatchDraftRevisions as drafts,
} from '../../db/schema/enterpriseDispatch';
import { enterprisePurchaseOrders } from '../../db/schema/enterprisePurchasing';
import { checklistTemplates } from '../../db/schema/projectManagement';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { audit, checkEnabled, checkProject } from './access';
import { authorizedDispatchProject, currentDispatchApprovalBasis } from './dispatchDrafts';
import { dispatchPreview, renderDispatchPreview } from './dispatchPreview';
import { lockRfqVendors } from './rfqVendors';
import { lockVendorAssignmentProject } from './vendorAssignmentData';
import { lockVendorOnboardingRecord } from './vendorOnboardingData';

const path =
  '/enterprise/projects/:projectId/dispatch-drafts/:draftId/revisions/:draftRevision/approval';
const policyPath = '/enterprise/dispatch-approval-policy';
const params = z.object({
  projectId: z.uuid(),
  draftId: z.uuid(),
  draftRevision: z.coerce.number().int().positive(),
});
const reviewer = { permission: 'vendor_assignment:manage' } as const;
const policyAccess = { permission: 'org:settings_update' } as const;
const cache = 'private, no-store';
type Actor = ReturnType<typeof requireOrg>;
type Scope = z.infer<typeof params> & { orgId: string };
type Decision = typeof decisions.$inferSelect;
type Frozen = typeof approvals.$inferSelect;
type Draft = typeof drafts.$inferSelect;
const tags = ['enterprise'];

function policyHistory(tx: Tx, orgId: string) {
  return tx
    .select()
    .from(policies)
    .where(eq(policies.orgId, orgId))
    .orderBy(desc(policies.revision));
}

function policyDto(row: typeof policies.$inferSelect) {
  return DispatchApprovalPolicy.parse({
    revision: row.revision,
    separateSpendAboveMinor: row.separateSpendAboveMinor,
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
  });
}

async function completionQuantityBasis(tx: Tx, draft: Draft) {
  const order = draft.snapshot.purchaseOrder;
  const [issued] = await tx
    .select({ award: enterprisePurchaseOrders.awardSource })
    .from(enterprisePurchaseOrders)
    .where(
      and(
        eq(enterprisePurchaseOrders.orgId, draft.orgId),
        eq(enterprisePurchaseOrders.projectId, draft.projectId),
        eq(enterprisePurchaseOrders.id, order.id),
        eq(enterprisePurchaseOrders.revision, order.revision),
        eq(enterprisePurchaseOrders.status, 'issued'),
      ),
    );
  if (!issued?.award || issued.award.totalMinor !== String(order.amountMinor)) return null;
  const basis = DispatchQuantityBasis.safeParse({
    purchaseOrderId: order.id,
    purchaseOrderRevision: order.revision,
    awardId: issued.award.awardId,
    lines: issued.award.lines.map(({ scopeCode, label, unit, quantity }) => ({
      scopeCode,
      label,
      unit,
      quantity,
    })),
  });
  return basis.success ? basis.data : null;
}

function scopeFilters(scope: Scope) {
  return {
    draft: and(
      eq(drafts.orgId, scope.orgId),
      eq(drafts.projectId, scope.projectId),
      eq(drafts.draftId, scope.draftId),
    ),
    approval: and(
      eq(approvals.orgId, scope.orgId),
      eq(approvals.projectId, scope.projectId),
      eq(approvals.draftId, scope.draftId),
      eq(approvals.draftRevision, scope.draftRevision),
    ),
    decision: and(
      eq(decisions.orgId, scope.orgId),
      eq(decisions.projectId, scope.projectId),
      eq(decisions.draftId, scope.draftId),
      eq(decisions.draftRevision, scope.draftRevision),
    ),
  };
}

function availableChecklists(tx: Tx, orgId: string, templateId?: string) {
  return tx
    .select({
      templateId: checklistTemplates.id,
      revision: checklistTemplates.revision,
      name: checklistTemplates.name,
      items: checklistTemplates.items,
    })
    .from(checklistTemplates)
    .where(
      and(
        eq(checklistTemplates.orgId, orgId),
        eq(checklistTemplates.active, true),
        templateId ? eq(checklistTemplates.id, templateId) : undefined,
      ),
    )
    .orderBy(asc(checklistTemplates.name), asc(checklistTemplates.id));
}

async function loadCompletionChecklist(
  tx: Tx,
  orgId: string,
  input: z.infer<typeof RequestDispatchApproval>['completionChecklist'],
) {
  if (!input) return null;
  const [template] = await availableChecklists(tx, orgId, input.templateId);
  if (!template) throw problem('not_found', 'Choose an active company checklist.');
  assertRevision(template.revision, input.revision);
  const items = z
    .array(
      z.object({
        label: z.string().trim().min(1).max(300),
        required: z.boolean(),
      }),
    )
    .min(1)
    .max(100)
    .safeParse(template.items);
  if (!items.success) throw problem('conflict', 'This checklist has no usable items.');
  return DispatchChecklistSnapshot.parse({
    ...template,
    items: items.data.map((item, index) => ({ ...item, itemNumber: index + 1 })),
  });
}

async function readDraft(tx: Tx, scope: Scope) {
  const [draft] = await tx
    .select()
    .from(drafts)
    .where(and(scopeFilters(scope).draft, eq(drafts.revision, scope.draftRevision)));
  if (!draft) throw problem('not_found');
  return draft;
}

async function readFrozen(tx: Tx, scope: Scope) {
  const [frozen] = await tx.select().from(approvals).where(scopeFilters(scope).approval);
  return frozen;
}

async function readDecisions(tx: Tx, scope: Scope) {
  return tx
    .select()
    .from(decisions)
    .where(scopeFilters(scope).decision)
    .orderBy(asc(decisions.decidedAt));
}

async function lockForReview(tx: Tx, scope: Scope, draft: Draft) {
  await lockVendorOnboardingRecord(tx, draft.snapshot.assignment.vendorId);
  await lockRfqVendors(tx, scope.orgId);
  await lockVendorAssignmentProject(tx, scope.projectId);
  await checkProject(tx, scope.orgId, scope.projectId, true);
}

async function assertHead(tx: Tx, scope: Scope) {
  const [current] = await tx
    .select({ revision: drafts.revision })
    .from(drafts)
    .where(scopeFilters(scope).draft)
    .orderBy(desc(drafts.revision))
    .limit(1);
  if (current?.revision !== scope.draftRevision)
    throw problem('conflict', 'This draft was superseded. Open the latest revision.');
}

function state(frozen: Frozen, history: Decision[]) {
  if (history.some(({ outcome }) => outcome === 'returned')) return 'returned' as const;
  if (!history.some(({ step }) => step === 'work_order')) return 'pending_work_order' as const;
  if (frozen.requiresSpendApproval && !history.some(({ step }) => step === 'spend'))
    return 'pending_spend' as const;
  return 'approved' as const;
}

function canDecide(actor: Actor, draft: Draft, frozen: Frozen, history: Decision[]) {
  const status = state(frozen, history);
  return (
    (status === 'pending_work_order' || status === 'pending_spend') &&
    actor.permissions.has('enterprise_budget:approve') &&
    (status !== 'pending_spend' || actor.permissions.has('enterprise_budget:approve_overrun')) &&
    actor.userId !== draft.createdByUserId &&
    actor.userId !== frozen.requestedByUserId &&
    history.every(({ decidedByUserId }) => decidedByUserId !== actor.userId)
  );
}

function dto(actor: Actor, draft: Draft, frozen: Frozen, history: Decision[]) {
  return DispatchApproval.parse({
    ...frozen,
    status: state(frozen, history),
    budget: frozen.budgetSnapshot,
    includeCompensation: frozen.recipientManifest.compensation !== null,
    amountMinor: draft.snapshot.purchaseOrder.amountMinor,
    currency: draft.snapshot.currency,
    scope: frozen.recipientManifest.scope,
    requestedStartAt: frozen.recipientManifest.requestedStartAt,
    requestedEndAt: frozen.recipientManifest.requestedEndAt,
    requestedAt: frozen.requestedAt.toISOString(),
    canDecide: canDecide(actor, draft, frozen, history),
    decisions: history.map((record) => ({ ...record, decidedAt: record.decidedAt.toISOString() })),
  });
}

export async function lockDispatchForIssue(tx: Tx, actor: Actor, scope: Scope) {
  await authorizedDispatchProject(tx, actor, scope.projectId);
  await lockForReview(tx, scope, await readDraft(tx, scope));
}

export async function readIssuedDispatchPacket(tx: Tx, actor: Actor, scope: Scope) {
  await authorizedDispatchProject(tx, actor, scope.projectId);
  const draft = await readDraft(tx, scope);
  const frozen = await readFrozen(tx, scope);
  if (!frozen) throw problem('not_found');
  return { draft, frozen };
}

export async function readIssuableDispatch(tx: Tx, actor: Actor, scope: Scope) {
  const { policy } = await authorizedDispatchProject(tx, actor, scope.projectId);
  const draft = await readDraft(tx, scope);
  const frozen = await readFrozen(tx, scope);
  if (!frozen || state(frozen, await readDecisions(tx, scope)) !== 'approved')
    throw problem('conflict', 'Approve the exact work-order revision before issuing it.');
  await assertHead(tx, scope);
  const [rule] = await policyHistory(tx, actor.orgId).limit(1);
  const budget = await currentDispatchApprovalBasis(tx, draft, policy.marketRegion);
  if (
    rule?.revision !== frozen.policyRevision ||
    budget.version !== frozen.budgetSnapshot.version ||
    budget.committedMinor !== frozen.budgetSnapshot.committedMinor ||
    budget.allocationMinor !== frozen.budgetSnapshot.allocationMinor
  )
    throw problem('conflict', 'Work-order or budget authority changed. Return to approval.');
  return { draft, frozen };
}

const dispatchApprovals: FastifyPluginAsyncZod = async (app) => {
  app.get(
    policyPath,
    { config: policyAccess, schema: { tags, response: { 200: DispatchApprovalPolicies } } },
    async (request, reply) => {
      const actor = requireOrg(request);
      const revisions = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, actor.orgId);
        return policyHistory(tx, actor.orgId);
      });
      setEtag(reply, revisions[0]?.revision ?? 0);
      return reply.header('cache-control', cache).send({ revisions: revisions.map(policyDto) });
    },
  );

  app.put(
    policyPath,
    {
      config: policyAccess,
      schema: {
        tags,
        body: DispatchApprovalPolicyChange,
        response: { 200: DispatchApprovalPolicy, 201: DispatchApprovalPolicy },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const expected = parseIfMatch(request);
      const { row, created } = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, actor.orgId);
        await lockRfqVendors(tx, actor.orgId);
        const [prior] = await policyHistory(tx, actor.orgId).limit(1);
        if (
          prior?.revision === expected + 1 &&
          prior.createdByUserId === actor.userId &&
          prior.reason === request.body.reason &&
          prior.separateSpendAboveMinor === request.body.separateSpendAboveMinor
        ) {
          return { row: prior, created: false };
        }
        assertRevision(prior?.revision ?? 0, expected);
        const [row] = await tx
          .insert(policies)
          .values({
            ...request.body,
            orgId: actor.orgId,
            revision: expected + 1,
            createdByUserId: actor.userId,
          })
          .returning();
        if (!row) throw problem('internal');
        await audit(
          tx,
          actor.orgId,
          actor.userId,
          'dispatch_approval_policy',
          actor.orgId,
          'dispatch.approval_policy_changed',
          prior ? policyDto(prior) : null,
          policyDto(row),
        );
        return { row, created: true };
      });
      setEtag(reply, row.revision);
      return reply
        .code(created ? 201 : 200)
        .header('cache-control', cache)
        .send(policyDto(row));
    },
  );

  app.get(
    path,
    {
      config: reviewer,
      schema: {
        tags,
        params,
        response: {
          200: z.object({
            approval: DispatchApproval.nullable(),
            checklists: z.array(DispatchChecklistOption),
          }),
        },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const scope = { ...request.params, orgId: actor.orgId };
      const workspace = await tenantTx(request, async (tx) => {
        await authorizedDispatchProject(tx, actor, scope.projectId);
        const draft = await readDraft(tx, scope);
        const frozen = await readFrozen(tx, scope);
        const checklists = frozen ? [] : await availableChecklists(tx, actor.orgId).limit(100);
        return {
          approval: frozen ? dto(actor, draft, frozen, await readDecisions(tx, scope)) : null,
          checklists: checklists.map((item) => DispatchChecklistOption.parse(item)),
        };
      });
      return reply.header('cache-control', cache).send(workspace);
    },
  );

  app.post(
    path,
    {
      config: reviewer,
      schema: {
        tags,
        params,
        body: RequestDispatchApproval,
        response: { 200: DispatchApproval, 201: DispatchApproval },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const scope = { ...request.params, orgId: actor.orgId };
      const input = request.body;
      const result = await tenantTx(request, async (tx) => {
        await authorizedDispatchProject(tx, actor, scope.projectId);
        const draft = await readDraft(tx, scope);
        await lockForReview(tx, scope, draft);
        const { policy } = await authorizedDispatchProject(tx, actor, scope.projectId);
        const existing = await readFrozen(tx, scope);
        if (existing) {
          if (
            existing.clientRequestId !== input.clientRequestId ||
            existing.requestedByUserId !== actor.userId ||
            (existing.recipientManifest.compensation !== null) !== input.includeCompensation ||
            existing.completionChecklist?.templateId !== input.completionChecklist?.templateId ||
            existing.completionChecklist?.revision !== input.completionChecklist?.revision
          ) {
            throw problem(
              'conflict',
              'This revision already has a request. Open its saved review.',
            );
          }
          return {
            approval: dto(actor, draft, existing, await readDecisions(tx, scope)),
            created: false,
          };
        }
        const [collision] = await tx
          .select({ draftId: approvals.draftId })
          .from(approvals)
          .where(
            and(
              eq(approvals.orgId, scope.orgId),
              eq(approvals.projectId, scope.projectId),
              eq(approvals.clientRequestId, input.clientRequestId),
            ),
          );
        if (collision) throw problem('conflict', 'This request identifier was already used.');
        await assertHead(tx, scope);
        const [rule] = await policyHistory(tx, actor.orgId).limit(1);
        if (!rule)
          throw problem('conflict', 'Set the organization work-order approval policy first.');
        const budgetSnapshot = await currentDispatchApprovalBasis(tx, draft, policy.marketRegion);
        const completionChecklist = await loadCompletionChecklist(
          tx,
          actor.orgId,
          input.completionChecklist,
        );
        const recipientManifest = dispatchPreview(draft, input.includeCompensation);
        const pdf = await renderDispatchPreview(recipientManifest, draft.createdAt.toISOString());
        if (pdf.buffer.length > 4 * 1024 * 1024)
          throw problem(
            'validation_failed',
            'The rendered work order exceeds the approval file limit.',
          );
        const [frozen] = await tx
          .insert(approvals)
          .values({
            ...scope,
            policyRevision: rule.revision,
            requiresSpendApproval:
              draft.snapshot.purchaseOrder.amountMinor > rule.separateSpendAboveMinor,
            budgetSnapshot,
            completionChecklist,
            completionQuantityBasis: await completionQuantityBasis(tx, draft),
            recipientManifest,
            pdfSha256: pdf.sha256,
            pdfBytes: pdf.buffer,
            requestedByUserId: actor.userId,
            clientRequestId: input.clientRequestId,
          })
          .returning();
        if (!frozen) throw problem('internal');
        const approval = dto(actor, draft, frozen, []);
        await audit(
          tx,
          actor.orgId,
          actor.userId,
          'dispatch_draft',
          scope.draftId,
          'dispatch.approval_requested',
          null,
          { revision: scope.draftRevision, policyRevision: rule.revision, artifact: pdf.sha256 },
        );
        return { approval, created: true };
      });
      return reply
        .code(result.created ? 201 : 200)
        .header('cache-control', cache)
        .send(result.approval);
    },
  );

  app.get(
    path + '/artifact.pdf',
    { config: reviewer, schema: { tags, params } },
    async (request, reply) => {
      const actor = requireOrg(request);
      const scope = { ...request.params, orgId: actor.orgId };
      const frozen = await tenantTx(request, async (tx) => {
        await authorizedDispatchProject(tx, actor, scope.projectId);
        const row = await readFrozen(tx, scope);
        if (!row) throw problem('not_found');
        return row;
      });
      return reply
        .header('cache-control', cache)
        .header('x-content-type-options', 'nosniff')
        .header(
          'content-disposition',
          `inline; filename="work-order-${scope.draftId}-r${scope.draftRevision}.pdf"`,
        )
        .header('x-content-sha256', frozen.pdfSha256)
        .type('application/pdf')
        .send(frozen.pdfBytes);
    },
  );

  app.post(
    path + '/decisions',
    {
      config: reviewer,
      schema: {
        tags,
        params,
        body: DecideDispatchApproval,
        response: { 200: DispatchApproval, 201: DispatchApproval },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const scope = { ...request.params, orgId: actor.orgId };
      const input = request.body;
      const result = await tenantTx(request, async (tx) => {
        await authorizedDispatchProject(tx, actor, scope.projectId);
        const draft = await readDraft(tx, scope);
        await lockForReview(tx, scope, draft);
        const { policy } = await authorizedDispatchProject(tx, actor, scope.projectId);
        const frozen = await readFrozen(tx, scope);
        if (!frozen) throw problem('not_found');
        const history = await readDecisions(tx, scope);
        const [replay] = await tx
          .select()
          .from(decisions)
          .where(
            and(
              eq(decisions.orgId, scope.orgId),
              eq(decisions.projectId, scope.projectId),
              eq(decisions.clientRequestId, input.clientRequestId),
            ),
          );
        if (replay) {
          if (
            replay.draftId !== scope.draftId ||
            replay.draftRevision !== scope.draftRevision ||
            replay.decidedByUserId !== actor.userId ||
            replay.step !== input.step ||
            replay.outcome !== input.outcome ||
            replay.reason !== input.reason
          ) {
            throw problem(
              'conflict',
              'This request identifier already recorded a different decision.',
            );
          }
          return { approval: dto(actor, draft, frozen, history), created: false };
        }
        if (!canDecide(actor, draft, frozen, history)) throw problem('forbidden');
        await assertHead(tx, scope);
        const status = state(frozen, history);
        if (input.step !== (status === 'pending_spend' ? 'spend' : 'work_order'))
          throw problem('conflict', 'The active review step has changed.');
        if (input.outcome === 'approved') {
          const [rule] = await policyHistory(tx, actor.orgId).limit(1);
          if (rule?.revision !== frozen.policyRevision)
            throw problem(
              'conflict',
              'The approval policy changed. Return this revision for correction.',
            );
          const budget = await currentDispatchApprovalBasis(tx, draft, policy.marketRegion);
          if (
            budget.version !== frozen.budgetSnapshot.version ||
            budget.committedMinor !== frozen.budgetSnapshot.committedMinor ||
            budget.allocationMinor !== frozen.budgetSnapshot.allocationMinor
          )
            throw problem(
              'conflict',
              'Budget authority changed. Return this revision for a new review.',
            );
        }
        const [record] = await tx
          .insert(decisions)
          .values({ ...scope, ...input, decidedByUserId: actor.userId })
          .returning();
        if (!record) throw problem('internal');
        const approval = dto(actor, draft, frozen, [...history, record]);
        await audit(
          tx,
          actor.orgId,
          actor.userId,
          'dispatch_draft',
          scope.draftId,
          'dispatch.approval_decided',
          { status },
          {
            revision: scope.draftRevision,
            step: record.step,
            outcome: record.outcome,
            status: approval.status,
          },
        );
        return { approval, created: true };
      });
      return reply
        .code(result.created ? 201 : 200)
        .header('cache-control', cache)
        .send(result.approval);
    },
  );
};

export default dispatchApprovals;
