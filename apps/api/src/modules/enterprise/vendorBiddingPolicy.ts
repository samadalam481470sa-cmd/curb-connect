import {
  SetVendorBiddingInvitationPolicy,
  VendorBiddingInvitationPolicy,
  VendorBiddingInvitationPolicyRevision,
} from '@fieldline/contracts';
import { and, count, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { enterpriseRfqDeliveries as deliveries } from '../../db/schema/enterpriseRfqDelivery';
import { vendorBiddingInvitationPolicies as policies } from '../../db/schema/enterpriseVendorBiddingPolicy';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { audit, checkEnabled } from './access';
import { lockRfqVendors } from './rfqVendors';
import { biddingInvitationPolicyHistory } from './vendorBiddingPolicyData';
import { onboardingTokenHash } from './vendorOnboardingData';

const path = '/enterprise/vendors/bidding-invitation-policy';
const config = { permission: 'org:settings_update' } as const;
const cache = 'private, no-store';
const tags = ['enterprise'];

function policyDto(row: typeof policies.$inferSelect) {
  return VendorBiddingInvitationPolicyRevision.parse({
    ...row,
    recordedAt: row.recordedAt.toISOString(),
  });
}

const vendorBiddingPolicy: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    {
      config,
      schema: { tags, response: { 200: VendorBiddingInvitationPolicy } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        const revisions = await biddingInvitationPolicyHistory(tx, orgId).limit(100);
        const [latest] = revisions;
        const live = await tx
          .select({ state: deliveries.delivery, total: count() })
          .from(deliveries)
          .where(
            and(
              eq(deliveries.orgId, orgId),
              inArray(deliveries.delivery, ['queued', 'processing']),
            ),
          )
          .groupBy(deliveries.delivery);
        return {
          enabled: latest?.enabled ?? true,
          revision: latest?.revision ?? 0,
          inherited: !latest,
          queuedInvitations: live.find(({ state }) => state === 'queued')?.total ?? 0,
          processingInvitations: live.find(({ state }) => state === 'processing')?.total ?? 0,
          revisions: revisions.map(policyDto),
        };
      });
      setEtag(reply, result.revision);
      return reply.header('cache-control', cache).send(result);
    },
  );

  app.put(
    path,
    {
      config: { ...config, rateLimit: { max: 15, timeWindow: '1 minute' } },
      schema: {
        tags,
        body: SetVendorBiddingInvitationPolicy,
        response: {
          200: VendorBiddingInvitationPolicyRevision,
          201: VendorBiddingInvitationPolicyRevision,
        },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const expected = parseIfMatch(request);
      const { enabled, reason, clientRequestId } = request.body;
      const hash = onboardingTokenHash(JSON.stringify([expected, enabled, reason]));
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await lockRfqVendors(tx, orgId);
        const [prior] = await tx
          .select()
          .from(policies)
          .where(and(eq(policies.orgId, orgId), eq(policies.clientRequestId, clientRequestId)));
        if (prior) {
          if (prior.recordedByUserId !== userId || prior.requestHash !== hash)
            throw problem(
              'conflict',
              'This request already recorded a different bidding invitation policy.',
            );
          return { row: prior, created: false };
        }
        const [latest] = await biddingInvitationPolicyHistory(tx, orgId).limit(1);
        assertRevision(latest?.revision ?? 0, expected);
        if ((latest?.enabled ?? true) === enabled)
          throw problem('validation_failed', 'Choose a different bidding invitation policy.');
        const [row] = await tx
          .insert(policies)
          .values({
            orgId,
            enabled,
            reason,
            revision: expected + 1,
            clientRequestId,
            requestHash: hash,
            recordedByUserId: userId,
          })
          .returning();
        if (!row) throw problem('internal');
        await audit(
          tx,
          orgId,
          userId,
          'vendor_bidding_invitation_policy',
          row.id,
          'vendor.bidding_invitation_policy_set',
          { enabled: latest?.enabled ?? true },
          policyDto(row),
        );
        return { row, created: true };
      });
      setEtag(reply, result.row.revision);
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(policyDto(result.row));
    },
  );
};

export default vendorBiddingPolicy;
