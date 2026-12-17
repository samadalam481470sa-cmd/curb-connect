import { DispatchOfferInbox } from '@fieldline/contracts';
import { and, desc, eq, gt, notExists } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { dispatchApprovalRequests as approvals } from '../../db/schema/enterpriseDispatch';
import {
  dispatchOfferBatches as batches,
  dispatchOfferGrants as grants,
  dispatchOfferResponses as responses,
} from '../../db/schema/enterpriseDispatchOffer';
import { platformTx, requireOrg } from '../../http/context';
import { dispatchOfferRecipients } from '../enterprise/dispatchOfferRecipients';

const newer = alias(batches, 'newer_dispatch_offer');

const dispatchInbox: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/portal/vendor/dispatch',
    {
      config: { auth: 'user', rateLimit: { max: 25, timeWindow: '1 minute' } },
      schema: { tags: ['portal'], response: { 200: DispatchOfferInbox } },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const items = await platformTx(
        request,
        'portal.dispatch_offer',
        async (tx) => {
          const rows = await tx
            .select({
              offerId: grants.id,
              builderOrgId: batches.orgId,
              connectionId: batches.connectionId,
              vendorId: grants.vendorId,
              recipientEmail: grants.recipientEmail,
              manifest: approvals.recipientManifest,
              status: responses.decision,
            })
            .from(grants)
            .innerJoin(
              batches,
              and(
                eq(grants.orgId, batches.orgId),
                eq(grants.projectId, batches.projectId),
                eq(grants.batchId, batches.id),
              ),
            )
            .innerJoin(
              approvals,
              and(
                eq(approvals.orgId, batches.orgId),
                eq(approvals.projectId, batches.projectId),
                eq(approvals.draftId, batches.draftId),
                eq(approvals.draftRevision, batches.draftRevision),
              ),
            )
            .leftJoin(
              responses,
              and(
                eq(responses.orgId, grants.orgId),
                eq(responses.projectId, grants.projectId),
                eq(responses.grantId, grants.id),
              ),
            )
            .where(
              and(
                eq(grants.recipientOrgId, actor.orgId),
                eq(grants.recipientUserId, actor.userId),
                gt(batches.expiresAt, new Date()),
                notExists(
                  tx
                    .select({ id: newer.id })
                    .from(newer)
                    .where(
                      and(
                        eq(newer.orgId, batches.orgId),
                        eq(newer.projectId, batches.projectId),
                        eq(newer.draftId, batches.draftId),
                        gt(newer.draftRevision, batches.draftRevision),
                      ),
                    ),
                ),
              ),
            )
            .orderBy(desc(batches.issuedAt), desc(grants.id))
            .limit(50);
          const candidates = new Map<string, Awaited<ReturnType<typeof dispatchOfferRecipients>>>();
          const visible = [];
          for (const row of rows) {
            const key = row.builderOrgId + '/' + row.vendorId + '/' + row.connectionId;
            let recipients = candidates.get(key);
            if (!recipients) {
              recipients = await dispatchOfferRecipients(
                tx,
                row.builderOrgId,
                row.vendorId,
                row.connectionId,
              );
              candidates.set(key, recipients);
            }
            if (
              !recipients.some(
                ({ orgId, userId, email }) =>
                  orgId === actor.orgId && userId === actor.userId && email === row.recipientEmail,
              )
            )
              continue;
            const {
              draftId,
              revision,
              builderName,
              projectName,
              tradeName,
              requestedStartAt,
              requestedEndAt,
            } = row.manifest;
            visible.push({
              offerId: row.offerId,
              draftId,
              revision,
              builderName,
              projectName,
              tradeName,
              requestedStartAt,
              requestedEndAt,
              status: row.status ?? ('awaiting_response' as const),
            });
          }
          return visible;
        },
        actor,
      );
      return reply.header('cache-control', 'private, no-store').send({ items });
    },
  );
};
export default dispatchInbox;
