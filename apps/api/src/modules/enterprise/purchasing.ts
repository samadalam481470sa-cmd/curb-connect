import { and, asc, desc, eq, or } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  EnterprisePurchaseCostCode,
  EnterprisePurchaseAwardConversion,
  EnterprisePurchaseOrder,
  EnterprisePurchaseOrderWrite,
  EnterprisePurchaseOrderLookup,
  EnterprisePurchasingPage,
} from '@fieldline/contracts';
import { enterpriseBidQuotes as quotes } from '../../db/schema/enterpriseBidding';
import { enterpriseBidApprovedAwards as approvedAwards } from '../../db/schema/enterpriseBidAward';
import {
  enterprisePurchaseCostCodes as costCodes,
  enterprisePurchaseOrders as orders,
} from '../../db/schema/enterprisePurchasing';
import type { Tx } from '../../db/runtime';
import { requireOrg, tenantTx } from '../../http/context';
import { beforeCursor, decodeCursor, msTrunc, pageResult } from '../../http/pagination';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { audit, checkEnabled, checkProject } from './access';
import { getPackage } from './bidding';
import { queueDraftPurchaseAdvisory } from './financeVarianceAlerts';
import { auditRequest } from '../../services/audit';
import {
  activePurchaseCommitment,
  orderHasCurrentCostCode,
  projectPurchaseCommitments,
} from './purchaseCommitmentData';
import purchaseCommitments, { enqueuePurchaseCommitment } from './purchaseCommitments';
import purchaseVariances from './purchaseVariances';
import { assertPurchaseVarianceCleared } from './purchaseVarianceData';
import { purchaseSourceLineSnapshot } from './purchaseSourceLineSnapshot';
import purchaseDeliveryAddresses, {
  resolvePurchaseDeliveryAddress,
} from './purchaseDeliveryAddresses';

const ProjectParams = z.object({ projectId: z.uuid() });
const BidParams = ProjectParams.extend({ packageId: z.uuid() });
const OrderParams = ProjectParams.extend({ orderId: z.uuid() });
const projectPath = '/enterprise/projects/:projectId';
const ordersPath = projectPath + '/purchase-orders';
const bidPath = projectPath + '/bid-packages/:packageId/purchase-order';
const orderPath = ordersPath + '/:orderId';
const read = { permission: 'supplier_order:read' } as const;
const write = {
  permission: 'org:settings_update',
  rateLimit: { max: 30, timeWindow: '1 minute' },
} as const;

function orderScope(orgId: string, projectId: string) {
  return and(eq(orders.orgId, orgId), eq(orders.projectId, projectId));
}

function codeScope(orgId: string, projectId: string) {
  return and(eq(costCodes.orgId, orgId), eq(costCodes.projectId, projectId));
}

type Order = typeof orders.$inferSelect;
function orderDto(order: Order) {
  const { deliveryAddressId, awardSource, ...fields } = order;
  return {
    ...fields,
    ...(deliveryAddressId ? { deliveryAddressId } : {}),
    ...(awardSource ? { awardSource } : {}),
    createdAt: order.createdAt.toISOString(),
    issuedAt: order.issuedAt?.toISOString() ?? null,
  };
}

async function lockOrder(tx: Tx, orgId: string, projectId: string, orderId: string) {
  const [order] = await tx
    .select()
    .from(orders)
    .where(and(orderScope(orgId, projectId), eq(orders.id, orderId)))
    .for('update');
  if (!order) throw problem('not_found');
  return order;
}

async function requireCostCode(tx: Tx, orgId: string, projectId: string, code: string) {
  const [mapping] = await tx
    .select({ code: costCodes.code })
    .from(costCodes)
    .where(and(codeScope(orgId, projectId), eq(costCodes.code, code)));
  if (!mapping)
    throw problem('validation_failed', 'Choose a purchase cost code configured for this project.');
}

const enterprisePurchasingModule: FastifyPluginAsyncZod = async (app) => {
  await app.register(purchaseCommitments);
  await app.register(purchaseVariances);
  await app.register(purchaseDeliveryAddresses);

  app.get(
    ordersPath,
    {
      config: read,
      schema: {
        tags: ['enterprise'],
        params: ProjectParams,
        querystring: z.object({
          cursor: z.string().max(256).optional(),
          costCode: EnterprisePurchaseCostCode.shape.code.optional(),
        }),
        response: { 200: EnterprisePurchasingPage },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const { projectId } = request.params;
      const { costCode } = request.query;
      const cursor = decodeCursor(request.query.cursor);
      return tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId);
        const scope = orderScope(orgId, projectId);
        const limit = 30;
        const rows = await tx
          .select()
          .from(orders)
          .where(
            and(
              scope,
              costCode
                ? or(
                    and(eq(orders.status, 'draft'), eq(orders.costCode, costCode)),
                    and(
                      eq(orders.status, 'issued'),
                      orderHasCurrentCostCode({ orgId, projectId }, costCode),
                    ),
                  )
                : undefined,
              beforeCursor(orders.createdAt, orders.id, cursor),
            ),
          )
          .orderBy(desc(msTrunc(orders.createdAt)), desc(orders.id))
          .limit(limit + 1);
        const mappings = await tx
          .select({ code: costCodes.code, label: costCodes.label })
          .from(costCodes)
          .where(codeScope(orgId, projectId))
          .orderBy(asc(costCodes.code));
        const commitments = await projectPurchaseCommitments(tx, { orgId, projectId });
        return {
          ...pageResult(rows, limit, (row) => ({ at: row.createdAt, id: row.id }), orderDto),
          costCodes: mappings,
          commitments: commitments.rows,
          committedTotalMinor: commitments.totalMinor,
        };
      });
    },
  );

  app.post(
    projectPath + '/purchase-cost-codes',
    {
      config: write,
      schema: {
        tags: ['enterprise'],
        params: ProjectParams,
        body: EnterprisePurchaseCostCode.strict(),
        response: { 200: EnterprisePurchaseCostCode, 201: EnterprisePurchaseCostCode },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { projectId } = request.params;
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId);
        const [created] = await tx
          .insert(costCodes)
          .values({ ...request.body, orgId, projectId })
          .onConflictDoNothing()
          .returning();
        if (created) {
          await audit(
            tx,
            orgId,
            userId,
            'project',
            projectId,
            'purchase_cost_code.created',
            null,
            created,
          );
          return { row: created, created: true };
        }
        const [prior] = await tx
          .select()
          .from(costCodes)
          .where(and(codeScope(orgId, projectId), eq(costCodes.code, request.body.code)));
        if (!prior || prior.label !== request.body.label)
          throw problem('conflict', 'This project already uses that purchase cost code.');
        return { row: prior, created: false };
      });
      return reply.code(result.created ? 201 : 200).send(result.row);
    },
  );

  app.get(
    bidPath,
    {
      config: read,
      schema: {
        tags: ['enterprise'],
        params: BidParams,
        response: { 200: EnterprisePurchaseOrderLookup },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const { projectId, packageId } = request.params;
      const order = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId, 'share');
        await getPackage(tx, orgId, projectId, packageId);
        const [row] = await tx
          .select()
          .from(orders)
          .where(and(orderScope(orgId, projectId), eq(orders.bidPackageId, packageId)));
        return row ? orderDto(row) : null;
      });
      if (order) setEtag(reply, order.revision);
      return { order };
    },
  );

  app.post(
    bidPath,
    {
      config: write,
      schema: {
        tags: ['enterprise'],
        params: BidParams,
        body: EnterprisePurchaseAwardConversion,
        response: { 200: EnterprisePurchaseOrder, 201: EnterprisePurchaseOrder },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { projectId, packageId } = request.params;
      const revision = parseIfMatch(request);
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId, 'share');
        const pack = await getPackage(tx, orgId, projectId, packageId, true);
        const [prior] = await tx
          .select()
          .from(orders)
          .where(and(orderScope(orgId, projectId), eq(orders.bidPackageId, packageId)));
        if (prior) return { row: prior, created: false };

        assertRevision(pack.revision, revision);
        if (pack.status !== 'awarded' || !pack.awardedQuoteId)
          throw problem('conflict', 'Confirm a bid award before creating a purchase order.');
        await requireCostCode(tx, orgId, projectId, request.body.costCode);
        const [quote] = await tx
          .select()
          .from(quotes)
          .where(
            and(
              eq(quotes.orgId, orgId),
              eq(quotes.projectId, projectId),
              eq(quotes.packageId, packageId),
              eq(quotes.id, pack.awardedQuoteId),
            ),
          );
        if (!quote) throw problem('conflict', 'The awarded quote is unavailable.');
        const awardId = request.body.awardId;
        let awardSource;
        if (awardId || quote.comparisonDetails) {
          const [approved] = await tx
            .select()
            .from(approvedAwards)
            .where(
              and(
                eq(approvedAwards.orgId, orgId),
                eq(approvedAwards.projectId, projectId),
                eq(approvedAwards.packageId, packageId),
                eq(approvedAwards.quoteId, quote.id),
                eq(approvedAwards.packageRevision, pack.revision),
                awardId ? eq(approvedAwards.id, awardId) : undefined,
              ),
            );
          const currency = quote.comparisonDetails?.sourceCurrency ?? 'USD';
          if (!awardId && (currency !== 'USD' || approved?.selectedAlternates.length)) {
            throw problem('validation_failed', 'Choose the approved award for the exact lines and adjustments.');
          }
          if (awardId) {
            if (!approved) throw problem('not_found');
            if (approved.budget.costCode !== request.body.costCode)
              throw problem('validation_failed', 'Use the cost code approved for the awarded scope.');
            awardSource = purchaseSourceLineSnapshot(quote, {
              id: approved.id,
              approvalId: approved.approvalId,
              costCode: approved.budget.costCode,
              fxConversion: approved.fxConversion,
              selectedAlternates: approved.selectedAlternates,
            });
          }
        }
        const address = await resolvePurchaseDeliveryAddress(
          tx,
          { orgId, projectId },
          request.body,
        );
        const [row] = await tx
          .insert(orders)
          .values({
            costCode: request.body.costCode,
            requestedDeliveryOn: request.body.requestedDeliveryOn,
            ...address,
            orgId,
            projectId,
            bidPackageId: packageId,
            quoteId: quote.id,
            awardRevision: pack.revision,
            awardSource,
            title: pack.title,
            scope: pack.scope,
            vendorName: quote.vendorName,
            amountMinor: awardSource ? Number(awardSource.totalMinor) : quote.amountMinor,
            quoteValidThrough: quote.validThrough,
            createdByUserId: userId,
          })
          .returning();
        if (!row) throw new Error('Purchase order insertion failed.');
        await audit(
          tx,
          orgId,
          userId,
          'purchase_order',
          row.id,
          'purchase_order.drafted',
          null,
          row,
        );
        await queueDraftPurchaseAdvisory(tx, row, request.id);
        if (row.deliveryAddressId) {
          await enqueue(tx, {
            orgId,
            task: 'purchase.delivery_linked',
            aggregateType: 'purchase_order',
            aggregateId: row.id,
            payload: { projectId, orderId: row.id, deliveryAddressId: row.deliveryAddressId },
            correlationId: request.id,
            jobKey: 'purchase.delivery_linked:' + row.id,
          });
        }
        return { row, created: true };
      });
      setEtag(reply, result.row.revision);
      return reply.code(result.created ? 201 : 200).send(orderDto(result.row));
    },
  );

  app.patch(
    orderPath,
    {
      config: write,
      schema: {
        tags: ['enterprise'],
        params: OrderParams,
        body: EnterprisePurchaseOrderWrite,
        response: { 200: EnterprisePurchaseOrder },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { projectId, orderId } = request.params;
      const revision = parseIfMatch(request);
      const order = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId, 'share');
        const prior = await lockOrder(tx, orgId, projectId, orderId);
        assertRevision(prior.revision, revision);
        if (prior.status !== 'draft') throw problem('conflict', 'Issued orders cannot be edited.');
        if (prior.awardSource && prior.costCode !== request.body.costCode)
          throw problem('conflict', 'Keep the cost code approved for the original awarded lines.');
        await requireCostCode(tx, orgId, projectId, request.body.costCode);
        const address = await resolvePurchaseDeliveryAddress(
          tx,
          { orgId, projectId },
          request.body,
          prior,
        );
        const [updated] = await tx
          .update(orders)
          .set({
            costCode: request.body.costCode,
            requestedDeliveryOn: request.body.requestedDeliveryOn,
            ...address,
            revision: prior.revision + 1,
          })
          .where(and(orderScope(orgId, projectId), eq(orders.id, orderId)))
          .returning();
        if (!updated) throw problem('not_found');
        await audit(
          tx,
          orgId,
          userId,
          'purchase_order',
          orderId,
          'purchase_order.updated',
          prior,
          updated,
        );
        await queueDraftPurchaseAdvisory(tx, updated, request.id);
        return orderDto(updated);
      });
      setEtag(reply, order.revision);
      return order;
    },
  );

  app.post(
    orderPath + '/issue',
    {
      config: write,
      schema: {
        tags: ['enterprise'],
        params: OrderParams,
        response: { 200: EnterprisePurchaseOrder },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { projectId, orderId } = request.params;
      const revision = parseIfMatch(request);
      const order = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId, true);
        const prior = await lockOrder(tx, orgId, projectId, orderId);
        if (prior.status === 'issued' && prior.revision === revision + 1) return orderDto(prior);
        assertRevision(prior.revision, revision);
        if (prior.status === 'issued') return orderDto(prior);
        await assertPurchaseVarianceCleared(tx, prior);

        const pack = await getPackage(tx, orgId, projectId, prior.bidPackageId);
        if (
          pack.status !== 'awarded' ||
          pack.awardedQuoteId !== prior.quoteId ||
          pack.revision !== prior.awardRevision
        )
          throw problem('conflict', 'The order no longer matches the confirmed bid award.');
        const [updated] = await tx
          .update(orders)
          .set({
            status: 'issued',
            revision: prior.revision + 1,
            issuedByUserId: userId,
            issuedAt: new Date(),
          })
          .where(and(orderScope(orgId, projectId), eq(orders.id, orderId)))
          .returning();
        if (!updated) throw problem('not_found');
        await audit(
          tx,
          orgId,
          userId,
          'purchase_order',
          orderId,
          'purchase_order.issued',
          prior,
          updated,
        );
        const scope = { orgId, projectId, orderId };
        const commitment = await activePurchaseCommitment(tx, scope);
        if (!commitment) throw problem('internal');
        const { id: revisionId, totalMinor, reason } = commitment.proposal;
        await auditRequest(request, tx, {
          orgId,
          resourceType: 'enterprise_purchase_commitment',
          resourceId: revisionId,
          action: 'cost.commitment_created',
          reason,
          before: null,
          after: {
            projectId,
            orderId,
            revisionId,
            totalMinor,
            costCode: updated.costCode,
            activatedVersion: 1,
          },
        });
        await enqueuePurchaseCommitment(tx, scope, revisionId, request.id, userId);
        return orderDto(updated);
      });
      setEtag(reply, order.revision);
      return order;
    },
  );
};

export default enterprisePurchasingModule;
