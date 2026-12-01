import {
  ApproveRfqSiteVisitWaiver,
  RfqSiteVisitWaiver,
  RfqSiteVisitWaiverList,
} from '@fieldline/contracts';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseReviewedRfqs as drafts, enterpriseReviewedRfqIssues as issues } from '../../db/schema/enterpriseReviewedRfq';
import { enterpriseRfqInvitations as invitations } from '../../db/schema/enterpriseRfqInvitations';
import { enterpriseRfqSiteVisitWaivers as waivers } from '../../db/schema/enterpriseRfqSiteVisitWaivers';
import { memberships } from '../../db/schema/team';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { notify } from '../../services/notifications';
import { audit, checkEnabled, checkProject } from './access';
import { getPackage } from './bidding';
import { effectiveRfqDeadline } from './rfqDeadlineData';
import { lockRfqVendors } from './rfqVendors';
import { currentRfqGrant, scopeWhere, type DeliveryScope } from './rfqDeliveryData';

const path = '/enterprise/projects/:projectId/reviewed-rfqs/:packageId/site-visit-waivers';
const params = z.object({ projectId: z.uuid(), packageId: z.uuid() });
const config = { permission: 'org:settings_update', rateLimit: { max: 25, timeWindow: '1 minute' } } as const;

function waiverDto({ id, invitationId, packageRevision, reason, approvedAt }: typeof waivers.$inferSelect) {
  return RfqSiteVisitWaiver.parse({
    id, invitationId, packageRevision, reason, approvedAt: approvedAt.toISOString(),
  });
}

export async function hasRfqSiteVisitWaiver(
  tx: Tx,
  scope: DeliveryScope & { invitationId: string },
) {
  const [row] = await tx
    .select({ id: waivers.id })
    .from(waivers)
    .where(and(scopeWhere(waivers, scope), eq(waivers.invitationId, scope.invitationId)));
  return Boolean(row);
}

export async function quoteSiteVisitConfirmation(
  tx: Tx,
  scope: DeliveryScope & { invitationId: string },
  required: boolean,
  attended: boolean,
) {
  if (!required) return null;
  if (attended) return 'attended' as const;
  if (await hasRfqSiteVisitWaiver(tx, scope)) return 'waived' as const;
  throw problem('conflict', 'Acknowledge the required site visit or ask the buyer for a waiver before submitting.');
}

const rfqSiteVisitWaivers: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    { config, schema: { tags: ['enterprise'], params, response: { 200: RfqSiteVisitWaiverList } } },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const items = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        await getPackage(tx, orgId, scope.projectId, scope.packageId);
        const rows = await tx.select().from(waivers)
          .where(scopeWhere(waivers, scope))
          .orderBy(asc(waivers.approvedAt));
        return rows.map(waiverDto);
      });
      return reply.header('cache-control', 'private, no-store').send({ items });
    },
  );

  app.post(
    path,
    {
      config,
      schema: {
        tags: ['enterprise'],
        params,
        body: ApproveRfqSiteVisitWaiver,
        response: { 200: RfqSiteVisitWaiver, 201: RfqSiteVisitWaiver },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const input = request.body;
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        const pack = await getPackage(tx, orgId, scope.projectId, scope.packageId, true);
        const [prior] = await tx.select().from(waivers)
          .where(and(scopeWhere(waivers, scope), eq(waivers.clientRequestId, input.clientRequestId)));
        if (prior) {
          if (
            prior.approvedByUserId !== userId || prior.invitationId !== input.invitationId ||
            prior.packageRevision !== input.packageRevision || prior.reason !== input.reason
          ) throw problem('conflict', 'This request already recorded a different waiver.');
          return { row: prior, created: false };
        }
        assertRevision(pack.revision, input.packageRevision);
        if (pack.status !== 'collecting') throw problem('conflict', 'The RFQ has a final decision.');
        const [issued] = await tx
          .select({ draft: drafts })
          .from(drafts)
          .innerJoin(issues, scopeWhere(issues, scope))
          .where(scopeWhere(drafts, scope));
        if (!issued?.draft.siteVisitRequired)
          throw problem('conflict', 'Issue a reviewed RFQ with a required site visit first.');
        await lockRfqVendors(tx, orgId);
        const [invitation] = await tx
          .select()
          .from(invitations)
          .where(and(scopeWhere(invitations, scope), eq(invitations.id, input.invitationId)));
        if (!invitation) throw problem('not_found');
        const deadline = await effectiveRfqDeadline(tx, scope, {
          dueAt: issued.draft.dueAt,
          dueOn: pack.dueOn,
        });
        const active = await currentRfqGrant(tx, {
          ...deadline,
          tradeId: issued.draft.tradeId,
          open: true,
          now: Date.now(),
        }, invitation);
        if (!active) throw problem('conflict', 'Confirm the current qualified recipient and RFQ deadline.');

        if (await hasRfqSiteVisitWaiver(tx, { ...scope, invitationId: invitation.id }))
          throw problem('conflict', 'This invitation already has an approved site visit waiver.');
        const [row] = await tx.insert(waivers).values({
          ...scope, ...input, approvedByUserId: userId,
        }).returning();
        if (!row) throw problem('internal');
        await audit(tx, orgId, userId, 'bid_package', scope.packageId, 'bid.rfq_site_visit_waived', null, waiverDto(row));
        await enqueue(tx, {
          orgId,
          task: 'bid.rfq_site_visit_waived',
          aggregateType: 'bid_package',
          aggregateId: scope.packageId,
          payload: { projectId: scope.projectId, packageId: scope.packageId, waiverId: row.id },
          correlationId: request.id,
          jobKey: 'bid.rfq_site_visit_waived:' + row.id,
        });
        return { row, created: true };
      });
      return reply.header('cache-control', 'private, no-store')
        .code(result.created ? 201 : 200).send(waiverDto(result.row));
    },
  );
};

export default rfqSiteVisitWaivers;

export const RfqSiteVisitEvent = params.extend({ waiverId: z.uuid() });

export async function notifyRfqSiteVisitWaiver(
  tx: Tx,
  orgId: string,
  eventId: string,
  { waiverId, ...scope }: z.infer<typeof RfqSiteVisitEvent>,
) {
  const [recipient] = await tx
    .select({ id: memberships.id })
    .from(waivers)
    .innerJoin(memberships, and(
      eq(memberships.orgId, orgId),
      eq(memberships.userId, waivers.approvedByUserId),
      eq(memberships.status, 'active'),
    ))
    .where(and(scopeWhere(waivers, { ...scope, orgId }), eq(waivers.id, waiverId)));
  if (!recipient) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient.id,
    title: 'RFQ site visit waiver recorded',
    category: 'system',
    link: '/enterprise/bids',
    dedupeKey: 'bid.rfq_site_visit_waived:' + waiverId,
    channels: ['in_app'],
    correlationId: eventId,
  });
}
