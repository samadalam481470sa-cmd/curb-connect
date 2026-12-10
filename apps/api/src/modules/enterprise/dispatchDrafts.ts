import { randomUUID } from 'node:crypto';
import {
  DispatchDraft,
  DispatchDraftList,
  DispatchDraftOptions,
  DispatchDraftSnapshot,
  DispatchWorkOrderPreview,
  SaveDispatchDraft,
} from '@fieldline/contracts';
import { formatMoney, renderToBuffer } from '@fieldline/pdf';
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
import { loadPurchaseVarianceBudget } from './purchaseVarianceData';
import { lockRfqVendors } from './rfqVendors';
import { companyPricing } from './salesEstimateSources';
import { assignmentPolicyHistory, eligibleVendorAssignments } from './vendorAssignmentData';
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

async function authorizedProject(tx: Tx, actor: ReturnType<typeof requireOrg>, projectId: string) {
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
    const { policy, project } = await authorizedProject(tx, actor, projectId);
    const [assignment] = await projectAssignments(tx, scope, body.assignmentId);
    if (!assignment)
      throw problem('not_found', 'The project needs an approved vendor trade assignment.');
    await lockVendorOnboardingRecord(tx, assignment.vendorId);
    await lockRfqVendors(tx, orgId);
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
      .where(and(eq(vendors.orgId, orgId), eq(vendors.id, assignment.vendorId)));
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
    await authorizedProject(tx, actor, projectId);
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
    const {
      projectName,
      builderName,
      assignment,
      lot,
      plans,
      purchaseOrder,
      recipientEmail,
      currency,
      requestedStartAt,
      requestedEndAt,
      siteContact,
      safetyInstructions,
    } = row.snapshot;
    const subject = ['Work order draft', draftId, assignment.tradeName, projectName]
      .join(' · ')
      .replace(/\s+/g, ' ');
    const compensation = includeCompensation
      ? { amountMinor: purchaseOrder.amountMinor, currency }
      : null;
    const body = [
      'Work order ' + draftId + ' · Revision ' + revision,
      builderName + ' · ' + projectName,
      'Site: Lot ' + lot.lotNumber + ' · ' + lot.address,
      'Requested window: ' + requestedStartAt + ' to ' + requestedEndAt,
      'Site contact: ' + siteContact.name + ' · ' + siteContact.phone,
      'Scope: ' + assignment.scope,
      ...(compensation ? ['Contractor compensation: ' + formatMoney(compensation)] : []),
      'Safety: ' + safetyInstructions,
      'Approved plan revisions: ' +
        plans.map(({ filename, revision }) => filename + ' r' + revision).join(', '),
    ].join('\n');
    const preview = DispatchWorkOrderPreview.parse({
      draftId,
      revision,
      projectName,
      builderName,
      recipientEmail,
      vendorName: assignment.vendorName,
      tradeName: assignment.tradeName,
      scope: assignment.scope,
      scopeRevision: assignment.scopeRevision,
      purchaseOrderId: purchaseOrder.id,
      purchaseOrderRevision: purchaseOrder.revision,
      lotNumber: lot.lotNumber,
      address: lot.address,
      requestedStartAt,
      requestedEndAt,
      siteContact,
      safetyInstructions,
      attachments: plans,
      compensation,
      subject,
      body,
    });
    return { preview, createdAt: row.createdAt.toISOString() };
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
      const {
        draftId,
        revision,
        builderName,
        recipientEmail: _recipient,
        subject: _subject,
        body: _body,
        ...packet
      } = preview;
      const pdf = await renderToBuffer({
        ...packet,
        kind: 'dispatch_work_order',
        meta: {
          documentId: draftId,
          revision,
          issuedAt: createdAt,
          organization: { name: builderName },
        },
      });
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
        const { policy } = await authorizedProject(tx, actor, scope.projectId);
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
        await authorizedProject(tx, actor, projectId);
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
