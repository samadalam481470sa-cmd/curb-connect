import { createHash, randomUUID } from 'node:crypto';
import { RfqDeliveryList, SendReviewedRfq } from '@fieldline/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import {
  enterpriseReviewedRfqs as drafts,
  enterpriseReviewedRfqIssues as issues,
} from '../../db/schema/enterpriseReviewedRfq';
import {
  enterpriseRfqDeliveries as deliveries,
  enterpriseRfqDeliveryRequests as requests,
} from '../../db/schema/enterpriseRfqDelivery';
import { enterpriseRfqInvitations as invitations } from '../../db/schema/enterpriseRfqInvitations';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { audit, checkEnabled, checkProject } from './access';
import { getPackage } from './bidding';
import { effectiveRfqDeadline } from './rfqDeadlineData';
import {
  currentRfqGrant,
  deliveryDto,
  rfqAccessHash,
  rfqAccessToken,
  scopeWhere,
  type DeliveryScope,
} from './rfqDeliveryData';
import { activeRfqReminderPolicy, queueReviewedRfqReminders } from './rfqReminders';
import { lockRfqVendors } from './rfqVendors';
import { biddingInvitationsEnabled } from './vendorBiddingPolicyData';
import { archivedRfqRecipients } from './vendorArchiveData';
import { suspendedRfqRecipients } from './vendorSuspensionData';

const path = '/enterprise/projects/:projectId/reviewed-rfqs/:packageId/deliveries';
const params = z.object({ projectId: z.uuid(), packageId: z.uuid() });
const config = { permission: 'org:settings_update' } as const;
const headers = 'private, no-store';
const tags = ['enterprise'];

function ordered(rows: (typeof deliveries.$inferSelect)[]) {
  return rows.sort((left, right) => left.invitationId.localeCompare(right.invitationId));
}

function deliveriesInScope(tx: Tx, scope: DeliveryScope) {
  return tx.select().from(deliveries).where(scopeWhere(deliveries, scope));
}

const rfqDelivery: FastifyPluginAsyncZod = async (app) => {
  const secret = app.config.session.secret;
  app.get(
    path,
    { config, schema: { params, tags, response: { 200: RfqDeliveryList } } },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const items = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        const [draft] = await tx
          .select({ id: drafts.packageId })
          .from(drafts)
          .where(scopeWhere(drafts, scope));
        if (!draft) throw problem('not_found');
        return ordered(await deliveriesInScope(tx, scope)).map(deliveryDto);
      });
      return reply.header('cache-control', headers).send({ items });
    },
  );

  app.post(
    path,
    {
      config: { ...config, rateLimit: { max: 25, timeWindow: '1 minute' } },
      schema: {
        params,
        tags,
        body: SendReviewedRfq,
        response: { 200: RfqDeliveryList, 201: RfqDeliveryList },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const { projectId, packageId } = scope;
      const expected = parseIfMatch(request);
      const { clientRequestId } = request.body;
      const ids = [...new Set(request.body.invitationIds)].sort();
      const requestHash = createHash('sha256')
        .update(JSON.stringify([expected, ids]))
        .digest('hex');
      const saved = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId, 'share');
        const pack = await getPackage(tx, orgId, projectId, packageId, true);
        const [draft] = await tx.select().from(drafts).where(scopeWhere(drafts, scope));
        if (!draft) throw problem('not_found');
        const [prior] = await tx
          .select()
          .from(requests)
          .where(
            and(
              eq(requests.orgId, orgId),
              eq(requests.projectId, projectId),
              eq(requests.packageId, packageId),
              eq(requests.clientRequestId, clientRequestId),
            ),
          );
        const previous = await deliveriesInScope(tx, scope);
        if (prior) {
          if (prior.createdByUserId !== userId || prior.requestHash !== requestHash)
            throw problem('conflict', 'This request already queued a different delivery.');
          return {
            created: false,
            rows: previous.filter((row) => prior.deliveryIds.includes(row.id)),
          };
        }
        assertRevision(pack.revision, expected);
        const deadline = await effectiveRfqDeadline(tx, scope, {
          dueAt: draft.dueAt,
          dueOn: pack.dueOn,
        });
        if (pack.status !== 'collecting' || deadline.dueAt.getTime() <= Date.now())
          throw problem('conflict', 'This RFQ is closed for delivery.');
        const [issue] = await tx.select().from(issues).where(scopeWhere(issues, scope));
        if (!issue) throw problem('conflict', 'Review and freeze the RFQ issue before sending.');
        const selected = await tx
          .select()
          .from(invitations)
          .where(and(scopeWhere(invitations, scope), inArray(invitations.id, ids)));
        if (selected.length !== ids.length)
          throw problem('validation_failed', 'Choose invitations from this reviewed RFQ.');

        await lockRfqVendors(tx, orgId);
        if (!(await biddingInvitationsEnabled(tx, orgId)))
          throw problem('conflict', 'This company has paused bidding invitations.');
        const grantScope = {
          ...deadline,
          tradeId: draft.tradeId,
          open: true,
          now: Date.now(),
        };
        const suspended = await suspendedRfqRecipients(tx, orgId);
        const archived = await archivedRfqRecipients(tx, orgId);
        const qualified = await Promise.all(
          selected.map(async (invitation) => ({
            invitation,
            current: suspended.has(invitation.recipientEmail.toLowerCase()) || archived.has(invitation.recipientEmail.toLowerCase()) ? null :
              await currentRfqGrant(tx, grantScope, invitation),
          })),
        );
        const errors = qualified.flatMap(({ invitation, current }) =>
          current
            ? []
            : [
                {
                  path: 'invitationIds',
                  code: 'invitation_ineligible',
                  message:
                    invitation.vendorName +
                    ': review the current qualification and approved recipient.',
                },
              ],
        );
        if (errors.length)
          throw problem(
            'validation_failed',
            'Review the ineligible recipients before sending the RFQ.',
            { errors },
          );

        const priorByInvitation = new Map(previous.map((row) => [row.invitationId, row]));
        const toQueue = ids
          .filter((id) => !priorByInvitation.has(id))
          .map((invitationId) => {
            const source = { ...scope, id: randomUUID(), invitationId, issueId: issue.id };
            return {
              ...source,
              createdByUserId: userId,
              tokenHash: rfqAccessHash(rfqAccessToken(secret, source)),
            };
          });
        const inserted = toQueue.length
          ? await tx.insert(deliveries).values(toQueue).returning()
          : [];
        const rows = [...previous.filter((row) => ids.includes(row.invitationId)), ...inserted];
        await tx
          .insert(requests)
          .values({
            ...scope,
            clientRequestId,
            requestHash,
            createdByUserId: userId,
            deliveryIds: rows.map(({ id }) => id),
          });
        for (const row of inserted) {
          await audit(
            tx,
            orgId,
            userId,
            'bid_package',
            packageId,
            'bid.rfq_delivery_queued',
            null,
            {
              deliveryId: row.id,
              issueId: row.issueId,
              invitationId: row.invitationId,
            },
          );
          await enqueue(tx, {
            orgId,
            task: 'bid.rfq_delivery_queued',
            aggregateType: 'bid_package',
            aggregateId: packageId,
            payload: { projectId, packageId, deliveryId: row.id },
            jobKey: 'bid.rfq_delivery_queued:' + row.id,
          });
        }
        if (inserted.length && await activeRfqReminderPolicy(tx, scope, draft.autoRemind)) {
          await queueReviewedRfqReminders(tx, scope, deadline.dueAt,
            inserted.map(({ invitationId }) => invitationId), request.id);
        }
        return { created: inserted.length > 0, rows };
      });
      return reply
        .header('cache-control', headers)
        .code(saved.created ? 201 : 200)
        .send({ items: ordered(saved.rows).map(deliveryDto) });
    },
  );
};

export default rfqDelivery;
