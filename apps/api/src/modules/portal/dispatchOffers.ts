import { DispatchOfferDetail } from '@fieldline/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { platformTx, requireOrg } from '../../http/context';
import { problem } from '../../http/problem';
import { activeDispatchOffer } from '../enterprise/dispatchOfferData';

const path = '/portal/vendor/dispatch/:offerId';
const params = z.object({ offerId: z.uuid() });
const config = { auth: 'user', rateLimit: { max: 25, timeWindow: '1 minute' } } as const;
const tags = ['portal'];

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
        (tx) => activeDispatchOffer(tx, offerId, actor.orgId, actor.userId),
        actor,
      );
      if (!offer) throw problem('not_found', 'This work-order offer is unavailable.');
      return reply.header('cache-control', 'private, no-store').send(
        DispatchOfferDetail.parse({
          ...offer.approval.recipientManifest,
          offerId,
          expiresAt: offer.batch.expiresAt.toISOString(),
        }),
      );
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
};
export default dispatchOffers;
