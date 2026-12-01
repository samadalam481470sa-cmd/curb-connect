import {
  BidPurchasePolicy,
  BidPurchasePolicyRevision,
  ChangeBidPurchasePolicy,
} from '@fieldline/contracts';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseBidPurchasePolicies as policies } from '../../db/schema/enterpriseBidPurchasePolicy';
import { enterprisePurchaseDeliveryAddresses as addresses } from '../../db/schema/enterprisePurchasing';
import { memberships } from '../../db/schema/team';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { notify } from '../../services/notifications';
import { audit, checkEnabled } from './access';

const path = '/enterprise/bidding/automatic-purchase-drafts';
const access = { permission: 'org:settings_update' } as const;

export function lockBidPurchasePolicy(tx: Tx, orgId: string, shared = false) {
  const key = 'enterprise-bid-purchase-policy:' + orgId;
  return shared
    ? tx.execute(sql`select pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`)
    : tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

function revisions(tx: Tx, orgId: string) {
  return tx.select().from(policies).where(eq(policies.orgId, orgId)).orderBy(desc(policies.revision));
}

export async function enabledAutoPurchaseDrafts(tx: Tx, orgId: string) {
  const [latest] = await revisions(tx, orgId).limit(1);
  return latest?.enabled ?? true;
}

export async function automaticDraftOptions(tx: Tx, orgId: string, projectId: string) {
  const enabled = await enabledAutoPurchaseDrafts(tx, orgId);
  const saved = enabled ? await tx.select({ id: addresses.id, label: addresses.label, address: addresses.address })
    .from(addresses).where(and(eq(addresses.orgId, orgId), eq(addresses.projectId, projectId)))
    .orderBy(asc(addresses.label)).limit(100) : [];
  return { enabled, addresses: saved };
}

function dto(row: typeof policies.$inferSelect) {
  return BidPurchasePolicyRevision.parse({ ...row, recordedAt: row.recordedAt.toISOString() });
}

const bidPurchasePolicy: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path, { config: access, schema: { tags: ['enterprise'], response: { 200: BidPurchasePolicy } } },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const policy = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        const history = await revisions(tx, orgId).limit(100);
        return { enabled: history[0]?.enabled ?? true, revision: history[0]?.revision ?? 0, history: history.map(dto) };
      });
      return reply.header('cache-control', 'private, no-store').send(policy);
    },
  );

  app.put(
    path,
    {
      config: { ...access, rateLimit: { max: 15, timeWindow: '1 minute' } },
      schema: { tags: ['enterprise'], body: ChangeBidPurchasePolicy,
        response: { 200: BidPurchasePolicyRevision, 201: BidPurchasePolicyRevision } },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { expectedRevision, ...input } = request.body;
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await lockBidPurchasePolicy(tx, orgId);
        const [prior] = await tx.select().from(policies)
          .where(and(eq(policies.orgId, orgId), eq(policies.clientRequestId, input.clientRequestId)));
        if (prior) {
          if (prior.recordedByUserId !== userId || prior.revision !== expectedRevision + 1 ||
              prior.enabled !== input.enabled || prior.reason !== input.reason)
            throw problem('conflict', 'This request already saved a different automatic purchase policy.');
          return { created: false, row: prior };
        }
        const [current] = await revisions(tx, orgId).limit(1);
        assertRevision(current?.revision ?? 0, expectedRevision);
        const before = current?.enabled ?? true;
        if (before === input.enabled) throw problem('validation_failed', 'Choose a different automatic draft policy.');
        const [row] = await tx.insert(policies).values({
          orgId, ...input, revision: expectedRevision + 1, recordedByUserId: userId,
        }).returning();
        if (!row) throw problem('internal');
        await audit(tx, orgId, userId, 'bid_purchase_policy', row.id, 'bid.auto_purchase_policy_changed',
          { enabled: before }, dto(row));
        await enqueue(tx, {
          orgId,
          task: 'bid.auto_purchase_policy_changed',
          aggregateType: 'bid_purchase_policy',
          aggregateId: row.id,
          payload: { policyId: row.id },
          correlationId: request.id,
          jobKey: 'bid.auto_purchase_policy_changed:' + row.id,
        });
        return { created: true, row };
      });
      return reply.header('cache-control', 'private, no-store')
        .code(result.created ? 201 : 200).send(dto(result.row));
    },
  );
};

export default bidPurchasePolicy;

export const BidPurchasePolicyEvent = z.object({ policyId: z.uuid() });

export async function notifyBidPurchasePolicy(
  tx: Tx,
  orgId: string,
  eventId: string,
  { policyId }: z.infer<typeof BidPurchasePolicyEvent>,
) {
  const [recipient] = await tx
    .select({ id: memberships.id }).from(policies)
    .innerJoin(memberships, and(
      eq(memberships.orgId, orgId),
      eq(memberships.userId, policies.recordedByUserId),
      eq(memberships.status, 'active'),
    ))
    .where(and(eq(policies.orgId, orgId), eq(policies.id, policyId)));
  if (!recipient) return;
  await notify(tx, {
    orgId, recipientMembershipId: recipient.id, title: 'Automatic purchase draft policy recorded',
    category: 'system', link: '/enterprise/bids',
    dedupeKey: 'bid.auto_purchase_policy_changed:' + policyId, channels: ['in_app'], correlationId: eventId,
  });
}
