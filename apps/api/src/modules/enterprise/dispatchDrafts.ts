import { randomUUID } from 'node:crypto';
import {
  DispatchDraft,
  DispatchDraftList,
  DispatchDraftOptions,
  DispatchDraftSnapshot,
  DispatchWorkOrderPreview,
  SaveDispatchDraft,
} from '@fieldline/contracts';
import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { users } from '../../db/schema/auth';
import { dispatchDraftRevisions as drafts } from '../../db/schema/enterpriseDispatch';
import {
  enterpriseDocumentReviews as planReviews,
  enterpriseDocumentSets as sets,
  enterpriseDocumentVersions as versions,
} from '../../db/schema/enterpriseDocuments';
import { enterprisePurchaseOrders as orders } from '../../db/schema/enterprisePurchasing';
import { enterpriseRfqInvitations as invitations } from '../../db/schema/enterpriseRfqInvitations';
import { enterpriseRfqReviewSources as sources } from '../../db/schema/enterpriseRfqReviewSources';
import { vendorProjectAssignments as assignments } from '../../db/schema/enterpriseVendorAssignments';
import { enterpriseVendorOnboardingInvites as vendors } from '../../db/schema/enterpriseVendorOnboarding';
import { landHouses, landLots } from '../../db/schema/landManagement';
import { organizations } from '../../db/schema/orgs';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { audit, checkEnabled, checkProject } from './access';
import { dispatchPreview, renderDispatchPreview } from './dispatchPreview';
import { activePurchaseCommitment } from './purchaseCommitmentData';
import { loadPurchaseVarianceBudget } from './purchaseVarianceData';
import { lockRfqVendors } from './rfqVendors';
import { companyPricing } from './salesEstimateSources';
import {
  assignmentPolicyHistory,
  eligibleVendorAssignments,
  lockVendorAssignmentProject,
} from './vendorAssignmentData';
import { lockVendorOnboardingRecord, onboardingTokenHash } from './vendorOnboardingData';

const path = '/enterprise/projects/:projectId/dispatch-drafts';
const params = z.object({ projectId: z.uuid() });
const config = { permission: 'vendor_assignment:manage' } as const;
const cache = 'private, no-store';
const tags = ['enterprise'];
const previewParams = params.extend({
  draftId: z.uuid(),
  revision: z.coerce.number().int().positive(),
});
const previewQuery = z.object({ includeCompensation: z.enum(['true', 'false']).default('true') });
type Scope = { orgId: string; projectId: string };

export async function authorizedDispatchProject(
  tx: Tx,
  actor: ReturnType<typeof requireOrg>,
  projectId: string,
) {
  await checkEnabled(tx, actor.orgId);
  const project = await checkProject(tx, actor.orgId, projectId);
  const [policy] = await assignmentPolicyHistory(tx, actor.orgId, projectId).limit(1);
  if (
    !policy ||
    (!actor.permissions.has('org:settings_update') &&
      policy.managerMembershipId !== actor.membershipId)
  )
    throw problem('not_found');
  return { policy, project };
}
function projectAssignments(tx: Tx, { orgId, projectId }: Scope, assignmentId?: string) {
  return tx
    .select({
      id: assignments.id,
      vendorId: assignments.vendorId,
      vendorName: assignments.vendorLegalName,
      tradeName: assignments.tradeName,
      scope: sql<string>`${assignments.approvedTradeScope}`,
      scopeRevision: assignments.approvedTradeRevision,
    })
    .from(assignments)
    .where(
      and(
        eq(assignments.orgId, orgId),
        eq(assignments.projectId, projectId),
        eq(assignments.scopeGrant, 'trade_scope'),
        isNotNull(assignments.approvedTradeScope),
        assignmentId ? eq(assignments.id, assignmentId) : undefined,
      ),
    );
}
function issuedOrders(tx: Tx, { orgId, projectId }: Scope, orderId?: string) {
  return tx
    .select({
      id: orders.id,
      vendorId: invitations.vendorId,
      title: orders.title,
      revision: orders.revision,
      amountMinor: orders.amountMinor,
      address: orders.deliveryAddress,
    })
    .from(orders)
    .innerJoin(
      sources,
      and(
        eq(sources.orgId, orders.orgId),
        eq(sources.projectId, orders.projectId),
        eq(sources.packageId, orders.bidPackageId),
        eq(sources.quoteId, orders.quoteId),
      ),
    )
    .innerJoin(
      invitations,
      and(
        eq(invitations.orgId, sources.orgId),
        eq(invitations.projectId, sources.projectId),
        eq(invitations.packageId, sources.packageId),
        eq(invitations.id, sources.invitationId),
      ),
    )
    .where(
      and(
        eq(orders.orgId, orgId),
        eq(orders.projectId, projectId),
        eq(orders.status, 'issued'),
        orderId ? eq(orders.id, orderId) : undefined,
      ),
    );
}
function recordedLots(tx: Tx, orgId: string, lotId?: string) {
  return tx
    .select({
      id: landLots.id,
      lotNumber: landLots.lotNumber,
      address: sql<string>`${landHouses.addressLine}`,
    })
    .from(landLots)
    .innerJoin(
      landHouses,
      and(eq(landHouses.orgId, landLots.orgId), eq(landHouses.lotId, landLots.id)),
    )
    .where(
      and(
        eq(landLots.orgId, orgId),
        isNotNull(landHouses.addressLine),
        sql`length(trim(${landHouses.addressLine})) >= 5`,
        lotId ? eq(landLots.id, lotId) : undefined,
      ),
    );
}
function approvedPlans(tx: Tx, { orgId, projectId }: Scope, ids?: string[]) {
  return tx
    .select({
      id: versions.id,
      filename: versions.filename,
      revision: versions.version,
      sha256: versions.sha256Hex,
    })
    .from(versions)
    .innerJoin(
      sets,
      and(
        eq(sets.orgId, versions.orgId),
        eq(sets.projectId, versions.projectId),
        eq(sets.id, versions.documentSetId),
      ),
    )
    .innerJoin(
      planReviews,
      and(
        eq(planReviews.orgId, versions.orgId),
        eq(planReviews.projectId, versions.projectId),
        eq(planReviews.versionId, versions.id),
      ),
    )
    .where(
      and(
        eq(versions.orgId, orgId),
        eq(versions.projectId, projectId),
        eq(sets.category, 'plans'),
        eq(versions.scanStatus, 'clean'),
        eq(planReviews.decision, 'approved'),
        ids ? inArray(versions.id, ids) : undefined,
      ),
    );
}
async function approvedBudget(tx: Tx, scope: Scope) {
  const budget = await loadPurchaseVarianceBudget(tx, scope);
  if (!budget) return null;
  return {
    version: budget.budgetVersion,
    allocationMinor: budget.allocationMinor.toString(),
    committedMinor: budget.committedMinor,
    remainingMinor: (budget.allocationMinor - BigInt(budget.committedMinor)).toString(),
  };
}

export async function currentDispatchApprovalBasis(
  tx: Tx,
  row: typeof drafts.$inferSelect,
  marketRegion: string,
) {
  const { orgId, projectId, snapshot } = row;
  const scope = { orgId, projectId };
  const { assignment, purchaseOrder, lot, plans, recipientEmail } = snapshot;
  await tx
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.orgId, orgId),
        eq(orders.projectId, projectId),
        eq(orders.id, purchaseOrder.id),
      ),
    )
    .for('share');
  const [order] = await issuedOrders(tx, scope, purchaseOrder.id);
  if (
    !order ||
    order.vendorId !== assignment.vendorId ||
    order.revision !== purchaseOrder.revision ||
    order.amountMinor !== purchaseOrder.amountMinor
  ) {
    throw problem('conflict', 'The exact issued purchase order has changed. Save a new draft.');
  }
  const authority = await activePurchaseCommitment(tx, { ...scope, orderId: purchaseOrder.id });
  const budget = await approvedBudget(tx, scope);
  if (
    !authority ||
    authority.proposal.totalMinor !== purchaseOrder.amountMinor ||
    !budget ||
    BigInt(budget.remainingMinor) < 0n
  ) {
    throw problem('conflict', 'The work order needs a matching approved commitment and budget.');
  }

  const [calendar] = await tx
    .select({
      currency: organizations.currency,
      workThrough: sql<string>`(${snapshot.requestedEndAt}::timestamptz at time zone case when exists (
        select 1 from pg_catalog.pg_timezone_names where name = ${organizations.timezone}
      ) then ${organizations.timezone} else 'UTC' end)::date::text`,
    })
    .from(organizations)
    .where(eq(organizations.id, orgId));
  if (!calendar || calendar.currency !== snapshot.currency || calendar.currency !== 'USD')
    throw problem('conflict', 'The work order currency no longer matches approved purchasing.');
  const [qualification] = await eligibleVendorAssignments(
    tx,
    orgId,
    marketRegion,
    calendar.workThrough,
    assignment.vendorId,
  );
  const [currentAssignment] = await projectAssignments(tx, scope, assignment.id);
  const [property] = await recordedLots(tx, orgId, lot.id);
  const cleanPlans = await approvedPlans(
    tx,
    scope,
    plans.map(({ id }) => id),
  );
  const cleanById = new Map(cleanPlans.map((plan) => [plan.id, plan]));
  const recipient = await verifiedRecipient(tx, orgId, assignment.vendorId);
  if (
    !qualification ||
    !currentAssignment ||
    currentAssignment.scope !== assignment.scope ||
    currentAssignment.scopeRevision !== assignment.scopeRevision ||
    !property ||
    property.address !== lot.address ||
    order.address.trim().toLowerCase() !== lot.address.trim().toLowerCase() ||
    recipient?.email !== recipientEmail ||
    !plans.every(({ id, sha256, revision }) => {
      const plan = cleanById.get(id);
      return plan?.sha256 === sha256 && plan.revision === revision;
    })
  ) {
    throw problem(
      'conflict',
      'Recheck the qualification, site, contact and plan revisions in a new draft.',
    );
  }
  return budget;
}

async function verifiedRecipient(tx: Tx, orgId: string, vendorId: string) {
  const [recipient] = await tx
    .select({ email: vendors.contactEmail })
    .from(vendors)
    .innerJoin(
      users,
      and(
        eq(users.id, vendors.claimedByUserId),
        eq(users.status, 'active'),
        isNotNull(users.emailVerifiedAt),
        sql`lower(${users.email}) = ${vendors.contactEmail}`,
      ),
    )
    .where(and(eq(vendors.orgId, orgId), eq(vendors.id, vendorId)));
  return recipient;
}

function record(row: typeof drafts.$inferSelect) {
  return DispatchDraft.parse({ ...row, createdAt: row.createdAt.toISOString(), status: 'draft' });
}
async function store(
  request: FastifyRequest,
  projectId: string,
  body: z.infer<typeof SaveDispatchDraft>,
  draftId?: string,
) {
  const actor = requireOrg(request);
  const { orgId, userId } = actor;
  const scope = { orgId, projectId };
  const expected = draftId ? parseIfMatch(request) : 0;
  const planRevisionIds = body.planRevisionIds.toSorted();
  const hash = onboardingTokenHash(
    JSON.stringify([draftId ?? null, expected, { ...body, planRevisionIds }]),
  );
  return tenantTx(request, async (tx) => {
    await authorizedDispatchProject(tx, actor, projectId);
    const [assignment] = await projectAssignments(tx, scope, body.assignmentId);
    if (!assignment)
      throw problem('not_found', 'The project needs an approved vendor trade assignment.');
    await lockVendorOnboardingRecord(tx, assignment.vendorId);
    await lockRfqVendors(tx, orgId);
    await lockVendorAssignmentProject(tx, projectId);
    const { policy, project } = await authorizedDispatchProject(tx, actor, projectId);
    const [prior] = await tx
      .select()
      .from(drafts)
      .where(
        and(
          eq(drafts.orgId, orgId),
          eq(drafts.projectId, projectId),
          eq(drafts.clientRequestId, body.clientRequestId),
        ),
      );
    if (prior) {
      if (prior.createdByUserId !== userId || prior.requestHash !== hash)
        throw problem('conflict', 'This request already saved different dispatch details.');
      return { row: prior, created: false };
    }
    if (draftId) {
      const [current] = await tx
        .select()
        .from(drafts)
        .where(
          and(
            eq(drafts.orgId, orgId),
            eq(drafts.projectId, projectId),
            eq(drafts.draftId, draftId),
          ),
        )
        .orderBy(desc(drafts.revision))
        .limit(1);
      if (!current) throw problem('not_found');
      assertRevision(current.revision, expected);
    }
    const [calendar] = await tx
      .select({
        currency: organizations.currency,
        builderName: organizations.displayName,
        workThrough: sql<string>`(${body.requestedEndAt}::timestamptz at time zone case when exists (
        select 1 from pg_catalog.pg_timezone_names where name = ${organizations.timezone}
      ) then ${organizations.timezone} else 'UTC' end)::date::text`,
      })
      .from(organizations)
      .where(eq(organizations.id, orgId));
    if (!calendar) throw problem('not_found');
    const [qualified] = await eligibleVendorAssignments(
      tx,
      orgId,
      policy.marketRegion,
      calendar.workThrough,
      assignment.vendorId,
    );
    if (!qualified)
      throw problem('conflict', 'Vendor qualification must cover the requested end date.');
    const [purchaseOrder] = await issuedOrders(tx, scope, body.purchaseOrderId);
    if (!purchaseOrder || purchaseOrder.vendorId !== assignment.vendorId)
      throw problem('not_found', 'Choose an issued purchase order for this project and vendor.');
    assertRevision(purchaseOrder.revision, body.purchaseOrderRevision);
    const [lot] = await recordedLots(tx, orgId, body.lotId);
    if (!lot || lot.address.trim().toLowerCase() !== purchaseOrder.address.trim().toLowerCase())
      throw problem('conflict', 'The recorded lot address must match the issued purchase order.');
    const plans = await approvedPlans(tx, scope, planRevisionIds).orderBy(asc(versions.id));
    if (plans.length !== planRevisionIds.length)
      throw problem(
        'validation_failed',
        'Choose exact approved and scanned plans from this project.',
      );
    const recipient = await verifiedRecipient(tx, orgId, assignment.vendorId);
    if (!recipient)
      throw problem(
        'conflict',
        'Verify the claimed vendor contact before saving dispatch details.',
      );
    const snapshot = DispatchDraftSnapshot.parse({
      builderName: calendar.builderName,
      projectName: project.name,
      assignment,
      purchaseOrder,
      lot,
      plans,
      recipientEmail: recipient.email,
      budget: await approvedBudget(tx, scope),
      currency: calendar.currency,
      requestedStartAt: new Date(body.requestedStartAt).toISOString(),
      requestedEndAt: new Date(body.requestedEndAt).toISOString(),
      siteContact: body.siteContact,
      safetyInstructions: body.safetyInstructions,
    });
    const [row] = await tx
      .insert(drafts)
      .values({
        orgId,
        projectId,
        draftId: draftId ?? randomUUID(),
        revision: expected + 1,
        assignmentId: assignment.id,
        purchaseOrderId: purchaseOrder.id,
        lotId: lot.id,
        snapshot,
        createdByUserId: userId,
        clientRequestId: body.clientRequestId,
        requestHash: hash,
      })
      .returning();
    if (!row) throw problem('internal');
    await audit(tx, orgId, userId, 'dispatch_draft', row.draftId, 'dispatch.draft_saved', null, {
      revision: row.revision,
      purchaseOrderId: purchaseOrder.id,
      assignmentId: assignment.id,
      planRevisionIds,
    });
    return { row, created: true };
  });
}

async function workOrderPreview(
  request: FastifyRequest,
  input: z.infer<typeof previewParams>,
  includeCompensation: boolean,
) {
  const actor = requireOrg(request);
  const { projectId, draftId, revision } = input;
  return tenantTx(request, async (tx) => {
    await authorizedDispatchProject(tx, actor, projectId);
    const [row] = await tx
      .select()
      .from(drafts)
      .where(
        and(
          eq(drafts.orgId, actor.orgId),
          eq(drafts.projectId, projectId),
          eq(drafts.draftId, draftId),
          eq(drafts.revision, revision),
        ),
      );
    if (!row) throw problem('not_found');
    return {
      preview: dispatchPreview(row, includeCompensation),
      createdAt: row.createdAt.toISOString(),
    };
  });
}

const dispatchDrafts: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path + '/:draftId/revisions/:revision/preview',
    {
      config,
      schema: {
        tags,
        params: previewParams,
        querystring: previewQuery,
        response: { 200: DispatchWorkOrderPreview },
      },
    },
    async (request, reply) => {
      const { preview } = await workOrderPreview(
        request,
        request.params,
        request.query.includeCompensation === 'true',
      );
      return reply.header('cache-control', cache).send(preview);
    },
  );
  app.get(
    path + '/:draftId/revisions/:revision/preview.pdf',
    {
      config: { ...config, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { tags, params: previewParams, querystring: previewQuery },
    },
    async (request, reply) => {
      const { preview, createdAt } = await workOrderPreview(
        request,
        request.params,
        request.query.includeCompensation === 'true',
      );
      const { draftId, revision } = preview;
      const pdf = await renderDispatchPreview(preview, createdAt);
      return reply
        .header('cache-control', cache)
        .header('x-content-type-options', 'nosniff')
        .header('content-disposition', `inline; filename="work-order-${draftId}-r${revision}.pdf"`)
        .header('x-content-sha256', pdf.sha256)
        .type('application/pdf')
        .send(pdf.buffer);
    },
  );

  app.get(
    path + '/options',
    { config, schema: { tags, params, response: { 200: DispatchDraftOptions } } },
    async (request, reply) => {
      const actor = requireOrg(request);
      const scope = { orgId: actor.orgId, projectId: request.params.projectId };
      const result = await tenantTx(request, async (tx) => {
        const { policy } = await authorizedDispatchProject(tx, actor, scope.projectId);
        const { effectiveOn, currency } = await companyPricing(tx, scope.orgId);
        const approved = await eligibleVendorAssignments(
          tx,
          scope.orgId,
          policy.marketRegion,
          effectiveOn,
        );
        const active = new Set(approved.map(({ id }) => id));
        const assigned = (
          await projectAssignments(tx, scope).orderBy(asc(assignments.vendorLegalName)).limit(150)
        ).filter(({ vendorId }) => active.has(vendorId));
        const purchaseOrders = (
          await issuedOrders(tx, scope).orderBy(desc(orders.createdAt)).limit(150)
        ).filter(({ vendorId }) => active.has(vendorId));
        const approvedAddresses = new Set(
          purchaseOrders.map(({ address }) => address.trim().toLowerCase()),
        );
        const lots = (await recordedLots(tx, scope.orgId).orderBy(asc(landLots.lotNumber))).filter(
          ({ address }) => approvedAddresses.has(address.trim().toLowerCase()),
        );
        return {
          currency,
          budget: await approvedBudget(tx, scope),
          assignments: assigned,
          purchaseOrders,
          lots,
          plans: await approvedPlans(tx, scope).orderBy(asc(versions.filename)).limit(150),
        };
      });
      return reply.header('cache-control', cache).send(result);
    },
  );
  app.get(
    path,
    { config, schema: { tags, params, response: { 200: DispatchDraftList } } },
    async (request, reply) => {
      const actor = requireOrg(request);
      const { projectId } = request.params;
      const items = await tenantTx(request, async (tx) => {
        await authorizedDispatchProject(tx, actor, projectId);
        const current = tx
          .selectDistinctOn([drafts.draftId])
          .from(drafts)
          .where(and(eq(drafts.orgId, actor.orgId), eq(drafts.projectId, projectId)))
          .orderBy(asc(drafts.draftId), desc(drafts.revision))
          .as('current_dispatch_drafts');
        return (
          await tx
            .select()
            .from(current)
            .orderBy(desc(current.createdAt), asc(current.draftId))
            .limit(100)
        ).map(record);
      });
      return reply.header('cache-control', cache).send({ items });
    },
  );
  for (const isRevision of [false, true]) {
    app.post(
      isRevision ? path + '/:draftId' : path,
      {
        config,
        schema: {
          tags,
          params: params.extend({ draftId: isRevision ? z.uuid() : z.undefined().optional() }),
          body: SaveDispatchDraft,
          response: { 200: DispatchDraft, 201: DispatchDraft },
        },
      },
      async (request, reply) => {
        const { row, created } = await store(
          request,
          request.params.projectId,
          request.body,
          request.params.draftId,
        );
        setEtag(reply, row.revision);
        return reply
          .header('cache-control', cache)
          .code(created ? 201 : 200)
          .send(record(row));
      },
    );
  }
};

export default dispatchDrafts;
