import {
  RfqClarificationList,
  RfqClarificationThread,
  RfqVendorAccess,
  RfqVendorClarificationReply,
} from '@fieldline/contracts';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { enterpriseRfqClarifications as threads } from '../../db/schema/enterpriseRfqClarifications';
import { platformTx } from '../../http/context';
import { problem } from '../../http/problem';
import { enqueue } from '../../jobs/outbox';
import { auditRequest } from '../../services/audit';
import { getPackage } from '../enterprise/bidding';
import {
  addClarificationReply,
  clarificationDto,
  clarificationReplies,
  clarificationWhere,
} from '../enterprise/rfqClarificationData';
import { lockRfqVendors } from '../enterprise/rfqVendors';
import { openVendorRfqPacket } from './vendorReviewedRfqs';

const root = '/portal/vendor/rfqs/:deliveryId/clarifications';
const operation = 'portal.vendor_reviewed_rfq';
const params = z.object({ deliveryId: z.uuid() });
const cache = 'private, no-store';
const tags = ['portal'];
const config = { auth: 'none', rateLimit: { max: 25, timeWindow: '1 minute' } } as const;

const vendorRfqClarifications: FastifyPluginAsyncZod = async (app) => {
  const secret = app.config.session.secret;
  app.post(
    root,
    {
      config,
      schema: { tags, params, body: RfqVendorAccess, response: { 200: RfqClarificationList } },
    },
    async (request, reply) => {
      const items = await platformTx(request, operation, async (tx) => {
        const { delivery } = await openVendorRfqPacket(
          tx,
          request.params.deliveryId,
          request.body.token,
          secret,
        );
        const found = await tx
          .select()
          .from(threads)
          .where(
            and(
              clarificationWhere(threads, delivery),
              or(eq(threads.visibility, 'all'), eq(threads.invitationId, delivery.invitationId)),
            ),
          )
          .orderBy(desc(threads.createdAt), desc(threads.id))
          .limit(100);
        if (!found.length) return [];
        const messages = await clarificationReplies(
          tx,
          delivery,
          found.map(({ id }) => id),
        );
        return found.map((thread) =>
          clarificationDto(
            thread,
            messages.filter((item) => item.clarificationId === thread.id),
          ),
        );
      });
      return reply.header('cache-control', cache).send({ items });
    },
  );

  app.post(
    root + '/:threadId/replies',
    {
      config,
      schema: {
        tags,
        params: params.extend({ threadId: z.uuid() }),
        body: RfqVendorClarificationReply,
        response: { 200: RfqClarificationThread, 201: RfqClarificationThread },
      },
    },
    async (request, reply) => {
      const { token, ...input } = request.body;
      const { deliveryId, threadId } = request.params;
      const result = await platformTx(request, operation, async (tx) => {
        const initial = await openVendorRfqPacket(tx, deliveryId, token, secret);
        const { orgId, projectId, packageId } = initial.delivery;
        await getPackage(tx, orgId, projectId, packageId, true);
        await lockRfqVendors(tx, orgId);
        const { delivery } = await openVendorRfqPacket(tx, deliveryId, token, secret);
        const [thread] = await tx
          .select()
          .from(threads)
          .where(
            and(
              clarificationWhere(threads, delivery),
              eq(threads.id, threadId),
              eq(threads.invitationId, delivery.invitationId),
              eq(threads.visibility, 'private'),
            ),
          );
        if (!thread) throw problem('not_found');
        const saved = await addClarificationReply(tx, delivery, thread, input, {
          author: 'vendor',
          userId: null,
        });
        if (saved.created) {
          await auditRequest(request, tx, {
            orgId,
            actorType: 'portal',
            action: 'bid.rfq_clarification_replied',
            resourceType: 'bid_rfq_clarification',
            resourceId: threadId,
            after: { projectId, packageId, revision: saved.reply.revision },
          });
          await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
          await enqueue(tx, {
            orgId,
            task: 'bid.rfq_clarification_changed',
            aggregateType: 'bid_rfq_clarification',
            aggregateId: threadId,
            payload: {
              projectId,
              packageId,
              threadId,
              revision: saved.reply.revision,
              actor: 'vendor',
            },
            correlationId: request.id,
            jobKey: 'bid.rfq_clarification_changed:' + threadId + ':' + saved.reply.revision,
          });
        }
        return saved;
      });
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(result.thread);
    },
  );
};
export default vendorRfqClarifications;
