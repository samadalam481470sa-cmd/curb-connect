import {
  DecideDispatchOffer,
  DispatchOfferDetail,
  DispatchOfferOutcome,
  DispatchOfferResponse,
} from '@fieldline/contracts';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { dispatchOfferResponses as responses } from '../../db/schema/enterpriseDispatchOffer';
import { platformTx, requireOrg } from '../../http/context';
import { problem } from '../../http/problem';
import { audit } from '../enterprise/access';
import { lockRfqVendors } from '../enterprise/rfqVendors';
import { activeDispatchOffer, dispatchOfferOutcome } from '../enterprise/dispatchOfferData';

const path = '/portal/vendor/dispatch/:offerId';
const params = z.object({ offerId: z.uuid() });
const config = { auth: 'user', rateLimit: { max: 25, timeWindow: '1 minute' } } as const;
const tags = ['portal'];

type ActiveOffer = NonNullable<Awaited<ReturnType<typeof activeDispatchOffer>>>;

async function offerResponse(tx: Tx, { grant }: ActiveOffer) {
  const [response] = await tx
    .select()
    .from(responses)
    .where(
      and(
        eq(responses.orgId, grant.orgId),
        eq(responses.projectId, grant.projectId),
        eq(responses.grantId, grant.id),
        eq(responses.recipientOrgId, grant.recipientOrgId),
        eq(responses.recipientUserId, grant.recipientUserId),
      ),
    );
  return response;
}

function responseDto({ batch, grant }: ActiveOffer, row: typeof responses.$inferSelect) {
  return DispatchOfferResponse.parse({
    id: row.id,
    offerId: grant.id,
    draftId: batch.draftId,
    draftRevision: batch.draftRevision,
    decision: row.decision,
    reason: row.reason,
    recordedAt: row.recordedAt.toISOString(),
  });
}

const dispatchOffers: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    { config, schema: { tags, params, response: { 200: DispatchOfferDetail } } },
    async (request, reply) => {
      const { offerId } = request.params;
      const actor = requireOrg(request);
      const offer = await platformTx(
        request,
        'portal.dispatch_offer',
        async (tx) => {
          const packet = await activeDispatchOffer(tx, offerId, actor.orgId, actor.userId);
          if (!packet) throw problem('not_found', 'This work-order offer is unavailable.');
          const response = await offerResponse(tx, packet);
          return DispatchOfferDetail.parse({
            ...packet.approval.recipientManifest,
            offerId,
            expiresAt: packet.batch.expiresAt.toISOString(),
            response: response ? responseDto(packet, response) : null,
          });
        },
        actor,
      );
      return reply.header('cache-control', 'private, no-store').send(offer);
    },
  );

  app.get(
    path + '/outcome',
    {
      config,
      schema: { tags, params, response: { 200: DispatchOfferOutcome } },
    },
    async (request, reply) => {
      const { offerId } = request.params;
      const actor = requireOrg(request);
      const result = await platformTx(
        request,
        'portal.dispatch_offer',
        (tx) => dispatchOfferOutcome(tx, offerId, actor.orgId, actor.userId),
        actor,
      );
      if (!result) throw problem('not_found', 'This work-order offer is unavailable.');
      return reply.header('cache-control', 'private, no-store').send(result);
    },
  );
  app.get(
    path + '/work-order.pdf',
    { config, schema: { tags, params } },
    async (request, reply) => {
      const { offerId } = request.params;
      const actor = requireOrg(request);
      const offer = await platformTx(
        request,
        'portal.dispatch_offer',
        (tx) => activeDispatchOffer(tx, offerId, actor.orgId, actor.userId),
        actor,
      );
      if (!offer) throw problem('not_found', 'This work-order offer is unavailable.');
      return reply
        .header('cache-control', 'private, no-store')
        .header('x-content-type-options', 'nosniff')
        .header('x-content-sha256', offer.approval.pdfSha256)
        .header(
          'content-disposition',
          `inline; filename="work-order-${offer.batch.draftId}-r${offer.batch.draftRevision}.pdf"`,
        )
        .type('application/pdf')
        .send(offer.approval.pdfBytes);
    },
  );
  app.post(
    path + '/response',
    {
      config,
      schema: {
        tags,
        params,
        body: DecideDispatchOffer,
        response: { 200: DispatchOfferResponse, 201: DispatchOfferResponse },
      },
    },
    async (request, reply) => {
      const { offerId } = request.params;
      const actor = requireOrg(request);
      const command = request.body;
      const result = await platformTx(
        request,
        'portal.dispatch_offer',
        async (tx) => {
          const identify = () => activeDispatchOffer(tx, offerId, actor.orgId, actor.userId);
          const initial = await identify();
          if (!initial) throw problem('not_found', 'This work-order offer is unavailable.');
          await lockRfqVendors(tx, initial.batch.orgId);
          const offer = await identify();
          if (!offer) throw problem('not_found', 'This work-order offer is unavailable.');
          const { grant, batch } = offer;
          const prior = await offerResponse(tx, offer);
          const accepted = command.decision === 'accepted';
          const reason = command.decision === 'accepted' ? null : command.reason;
          if (prior) {
            if (
              prior.clientRequestId !== command.clientRequestId ||
              prior.decision !== command.decision ||
              prior.reason !== reason
            )
              throw problem(
                'conflict',
                'This work-order revision already has a recorded response.',
              );
            return { response: responseDto(offer, prior), created: false };
          }
          const [saved] = await tx
            .insert(responses)
            .values({
              orgId: grant.orgId,
              projectId: grant.projectId,
              grantId: grant.id,
              recipientOrgId: actor.orgId,
              recipientUserId: actor.userId,
              decision: command.decision,
              reason,
              acknowledgedScope: accepted,
              acknowledgedSchedule: accepted,
              acknowledgedCompensation: accepted,
              clientRequestId: command.clientRequestId,
            })
            .onConflictDoNothing()
            .returning();
          if (!saved)
            throw problem('conflict', 'The request identifier has already recorded a response.');
          await audit(
            tx,
            grant.orgId,
            actor.userId,
            'dispatch_draft',
            batch.draftId,
            'dispatch.offer_responded',
            null,
            { batchId: batch.id, revision: batch.draftRevision, decision: command.decision },
          );
          return { response: responseDto(offer, saved), created: true };
        },
        actor,
      );
      return reply
        .code(result.created ? 201 : 200)
        .header('cache-control', 'private, no-store')
        .send(result.response);
    },
  );
};
export default dispatchOffers;
