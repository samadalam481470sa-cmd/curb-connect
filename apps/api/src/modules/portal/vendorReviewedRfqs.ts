import { RfqVendorAccess, RfqVendorPacket } from '@fieldline/contracts';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseDocumentVersions as documents } from '../../db/schema/enterpriseDocuments';
import { enterpriseRfqDeliveries as deliveries } from '../../db/schema/enterpriseRfqDelivery';
import { platformTx } from '../../http/context';
import { problem } from '../../http/problem';
import { safeFileName } from '../../storage';
import { readVerifiedEnterpriseDocument } from '../enterprise/documentStorage';
import { readRfqDeliveryScope, rfqAccessHash, rfqAccessToken } from '../enterprise/rfqDeliveryData';

const root = '/portal/vendor/rfqs/:deliveryId';
const params = z.object({ deliveryId: z.uuid() });
const documentParams = params.extend({ versionId: z.uuid() });
const options = { auth: 'none', rateLimit: { max: 25, timeWindow: '1 minute' } } as const;
const operation = 'portal.vendor_reviewed_rfq';
const tags = ['portal'];
const cache = 'private, no-store';

export async function openVendorRfqPacket(
  tx: Tx,
  deliveryId: string,
  token: string,
  secret: string,
  allowPastDeadline = false,
) {
  const tokenHash = rfqAccessHash(token);
  const [delivery] = await tx
    .select()
    .from(deliveries)
    .where(and(eq(deliveries.id, deliveryId), eq(deliveries.tokenHash, tokenHash)));
  if (!delivery || rfqAccessHash(rfqAccessToken(secret, delivery)) !== tokenHash)
    throw problem('not_found');
  const grant = await readRfqDeliveryScope(tx, delivery, allowPastDeadline);
  if (!grant) throw problem('not_found');
  return { delivery, ...grant };
}

const vendorReviewedRfqs: FastifyPluginAsyncZod = async (app) => {
  const secret = app.config.session.secret;
  app.post(
    root,
    {
      config: options,
      schema: { tags, params, body: RfqVendorAccess, response: { 200: RfqVendorPacket } },
    },
    async (request, reply) => {
      const packet = await platformTx(request, operation, async (tx) => {
        const { delivery, draft, issuedAt, dueAt, respondingOpen } = await openVendorRfqPacket(
          tx,
          request.params.deliveryId,
          request.body.token,
          secret,
          true,
        );
        return {
          reference: delivery.id,
          issuedAt: issuedAt.toISOString(),
          dueAt: dueAt.toISOString(),
          respondingOpen,
          title: draft.title,
          trade: draft.trade,
          scope: draft.scope,
          documents: draft.documents,
        };
      });
      return reply.header('cache-control', cache).send(packet);
    },
  );

  app.post(
    root + '/documents/:versionId',
    {
      config: options,
      schema: { tags, params: documentParams, body: RfqVendorAccess },
    },
    async (request, reply) => {
      const record = await platformTx(request, operation, async (tx) => {
        const { delivery, draft } = await openVendorRfqPacket(
          tx,
          request.params.deliveryId,
          request.body.token,
          secret,
        );
        const pinned = draft.documents.find((doc) => doc.versionId === request.params.versionId);
        if (!pinned) throw problem('not_found');
        const [version] = await tx
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.orgId, delivery.orgId),
              eq(documents.projectId, delivery.projectId),
              eq(documents.id, pinned.versionId),
              eq(documents.documentSetId, pinned.documentSetId),
              eq(documents.scanStatus, 'clean'),
              eq(documents.sha256Hex, pinned.sha256),
            ),
          );
        if (!version) throw problem('not_found');
        return version;
      });
      const bytes = await readVerifiedEnterpriseDocument(app.storage, record.orgId, record);
      return reply
        .header('cache-control', cache)
        .header(
          'content-disposition',
          'attachment; filename="' + safeFileName(record.filename) + '"',
        )
        .type('application/pdf')
        .send(bytes);
    },
  );
};

export default vendorReviewedRfqs;
