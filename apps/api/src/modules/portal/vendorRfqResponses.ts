import { createHash } from 'node:crypto';
import {
  RFQ_ATTACHMENT_LIMIT,
  RFQ_ATTACHMENT_MAX_BYTES,
  RfqResponse,
  RfqResponseList,
  RfqVendorAccess,
  SubmitRfqResponse,
} from '@fieldline/contracts';
import { dec, PricingDecimal } from '@fieldline/pricing';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { fileTypeFromBuffer } from 'file-type';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import {
  enterpriseRfqResponseAttachments as attachments,
  enterpriseRfqResponses as responses,
} from '../../db/schema/enterpriseRfqResponses';
import { platformTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { auditRequest } from '../../services/audit';
import { safeFileName } from '../../storage';
import { getPackage } from '../enterprise/bidding';
import { ClamdJobsitePhotoScanner } from '../enterprise/jobsitePhotoScanner';
import type { Delivery } from '../enterprise/rfqDeliveryData';
import { quoteSiteVisitConfirmation } from '../enterprise/rfqSiteVisitWaivers';
import { lockRfqVendors } from '../enterprise/rfqVendors';
import { companyPricing } from '../enterprise/salesEstimateSources';
import { NoopScanner, type MalwareScanner } from '../media/processing';
import { openVendorRfqPacket } from './vendorReviewedRfqs';

const path = '/portal/vendor/rfqs/:deliveryId/responses';
const operation = 'portal.vendor_reviewed_rfq';
const params = z.object({ deliveryId: z.uuid() });
const cache = 'private, no-store';
const tags = ['portal'];
const options = { auth: 'none', rateLimit: { max: 20, timeWindow: '1 minute' } } as const;
const bodyLimit = 4 * RFQ_ATTACHMENT_LIMIT * Math.ceil(RFQ_ATTACHMENT_MAX_BYTES / 3) + 64 * 1024;
type Submission = z.infer<typeof SubmitRfqResponse>;
type ResponseRow = typeof responses.$inferSelect;
export type RfqResponseDocument = Pick<
  typeof attachments.$inferSelect,
  'id' | 'responseId' | 'filename' | 'bytes' | 'sha256Hex'
>;
type ResponseScope = Pick<Delivery, 'orgId' | 'projectId' | 'packageId' | 'invitationId'>;

function scopeWhere(table: typeof responses | typeof attachments, scope: ResponseScope) {
  return and(
    eq(table.orgId, scope.orgId),
    eq(table.projectId, scope.projectId),
    eq(table.packageId, scope.packageId),
    eq(table.invitationId, scope.invitationId),
  );
}
export function rfqResponseDto(row: ResponseRow, files: RfqResponseDocument[]) {
  const {
    id,
    revision,
    receivedAt,
    siteVisitConfirmation,
    currency,
    lines,
    alternates,
    subtotalMinor,
    taxMinor,
    totalMinor,
    leadTimeDays,
    validUntil,
    inclusions,
    exclusions,
  } = row;
  return RfqResponse.parse({
    id,
    revision,
    currency,
    lines,
    alternates,
    subtotalMinor,
    taxMinor,
    totalMinor,
    leadTimeDays,
    validUntil,
    inclusions,
    exclusions,
    receivedAt: receivedAt.toISOString(),
    ...(siteVisitConfirmation && { siteVisitConfirmation }),
    attachments: files
      .filter((file) => file.responseId === row.id)
      .map(({ id, filename, bytes, sha256Hex }) => ({ id, filename, bytes, sha256: sha256Hex })),
  });
}
function fileList(tx: Tx, grant: ResponseScope, ids: string[]) {
  return tx
    .select({
      id: attachments.id,
      filename: attachments.filename,
      bytes: attachments.bytes,
      sha256Hex: attachments.sha256Hex,
      responseId: attachments.responseId,
    })
    .from(attachments)
    .where(and(scopeWhere(attachments, grant), inArray(attachments.responseId, ids)))
    .orderBy(asc(attachments.position));
}

function submissionPrice({ lines, taxMinor }: Submission) {
  const subtotal = lines.reduce(
    (sum, line) =>
      sum.add(
        dec(line.quantity)
          .times(line.unitPriceMinor)
          .toDecimalPlaces(0, PricingDecimal.ROUND_HALF_UP),
      ),
    dec(0),
  );
  const total = subtotal.add(taxMinor);
  if (!subtotal.gt(0) || total.gt(1_000_000_000_000))
    throw problem(
      'validation_failed',
      'Quoted line prices and tax must calculate a positive supported total.',
    );
  return { subtotalMinor: subtotal.toNumber(), totalMinor: total.toNumber() };
}

function attachmentInputs(files: Submission['attachments']) {
  return files.map((file, position) => {
    const pdfBytes = Buffer.from(file.contentBase64, 'base64');
    if (!pdfBytes.length || pdfBytes.length > RFQ_ATTACHMENT_MAX_BYTES)
      throw problem('payload_too_large', 'Each quote attachment must be 2 MiB or smaller.');
    return {
      position,
      filename: safeFileName(file.filename),
      bytes: pdfBytes.length,
      sha256Hex: createHash('sha256').update(pdfBytes).digest('hex'),
      pdfBytes,
    };
  });
}

async function scanFiles(scanner: MalwareScanner, files: ReturnType<typeof attachmentInputs>) {
  for (const file of files) {
    const type = await fileTypeFromBuffer(file.pdfBytes).catch(() => undefined);
    if (type?.mime !== 'application/pdf')
      throw problem('unsupported_media_type', 'Upload a PDF quote attachment.');
    const scan = await scanner.scan(file.pdfBytes).catch(() => 'failed' as const);
    if (scan === 'infected')
      throw problem('media_rejected', 'The attachment was rejected by the scanner.');
    if (scan !== 'clean')
      throw problem('dependency_unavailable', 'The attachment scanner is unavailable. Try again.');
  }
}

const vendorRfqResponses: FastifyPluginAsyncZod = async (app) => {
  const secret = app.config.session.secret;
  const endpoint = app.config.jobsitePhotoScanner;
  const scanner =
    endpoint && app.scanner instanceof NoopScanner
      ? new ClamdJobsitePhotoScanner(endpoint)
      : app.scanner;
  app.post(
    path + '/history',
    {
      config: options,
      schema: { params, tags, body: RfqVendorAccess, response: { 200: RfqResponseList } },
    },
    async (request, reply) => {
      const items = await platformTx(request, operation, async (tx) => {
        const { delivery } = await openVendorRfqPacket(
          tx,
          request.params.deliveryId,
          request.body.token,
          secret,
          true,
        );
        const found = await tx
          .select()
          .from(responses)
          .where(scopeWhere(responses, delivery))
          .orderBy(desc(responses.revision))
          .limit(100);
        const files = found.length
          ? await fileList(
              tx,
              delivery,
              found.map(({ id }) => id),
            )
          : [];
        return found.map((row) => rfqResponseDto(row, files));
      });
      return reply.header('cache-control', cache).send({ items });
    },
  );

  app.post(
    path,
    {
      config: options,
      schema: {
        params,
        tags,
        body: SubmitRfqResponse,
        response: { 200: RfqResponse, 201: RfqResponse },
      },
      bodyLimit,
    },
    async (request, reply) => {
      const {
        token,
        clientRequestId,
        expectedRevision,
        attachments: uploaded,
        alternates = [],
        siteVisitAttended = false,
        ...quote
      } = request.body;
      const { deliveryId } = request.params;
      const files = attachmentInputs(uploaded);
      const amounts = submissionPrice(request.body);
      const requestHash = createHash('sha256')
        .update(
          JSON.stringify([
            expectedRevision,
            {
              ...quote,
              ...(alternates.length && { alternates }),
              ...(siteVisitAttended && { siteVisitAttended }),
            },
            files.map(({ filename, sha256Hex }) => [filename, sha256Hex]),
          ]),
        )
        .digest('hex');
      async function existing(tx: Tx, scope: ResponseScope) {
        const [prior] = await tx
          .select()
          .from(responses)
          .where(and(scopeWhere(responses, scope), eq(responses.clientRequestId, clientRequestId)));
        if (!prior) return null;
        if (prior.requestHash !== requestHash)
          throw problem('conflict', 'This request already saved a different quote.');
        return rfqResponseDto(prior, await fileList(tx, scope, [prior.id]));
      }
      const first = await platformTx(request, operation, async (tx) => {
        const { delivery, draft, respondingOpen } = await openVendorRfqPacket(
          tx,
          deliveryId,
          token,
          secret,
          true,
        );
        const prior = await existing(tx, delivery);
        if (!prior && !respondingOpen)
          throw problem(
            'conflict',
            'The RFQ deadline passed. Ask the buyer to record an extension before submitting.',
          );
        if (!prior && alternates.length && !draft.allowAlternates)
          throw problem('conflict', 'The issued RFQ does not allow alternate quotes.');
        if (!prior) await quoteSiteVisitConfirmation(tx, delivery, draft.siteVisitRequired, siteVisitAttended);
        return { delivery, prior };
      });
      if (first.prior) {
        setEtag(reply, first.prior.revision);
        return reply.header('cache-control', cache).code(200).send(first.prior);
      }
      await scanFiles(scanner, files);

      const saved = await platformTx(request, operation, async (tx) => {
        const { orgId, projectId, packageId, invitationId } = first.delivery;
        await getPackage(tx, orgId, projectId, packageId, true);
        await lockRfqVendors(tx, orgId);
        const { delivery, draft, respondingOpen } = await openVendorRfqPacket(
          tx,
          deliveryId,
          token,
          secret,
          true,
        );
        const scope = { orgId, projectId, packageId, invitationId };
        const prior = await existing(tx, scope);
        if (prior) return { created: false, value: prior };
        if (!respondingOpen)
          throw problem(
            'conflict',
            'The RFQ deadline passed. Ask the buyer to record an extension before submitting.',
          );
        if (alternates.length && !draft.allowAlternates)
          throw problem('conflict', 'The issued RFQ does not allow alternate quotes.');
        const siteVisitConfirmation = await quoteSiteVisitConfirmation(
          tx, scope, draft.siteVisitRequired, siteVisitAttended,
        );
        const [current] = await tx
          .select({ revision: responses.revision })
          .from(responses)
          .where(scopeWhere(responses, scope))
          .orderBy(desc(responses.revision))
          .limit(1);
        assertRevision(current?.revision ?? 0, expectedRevision);
        const company = await companyPricing(tx, orgId);
        if (quote.validUntil < company.effectiveOn)
          throw problem('validation_failed', 'Choose a quote validity date on or after today.');
        const [response] = await tx
          .insert(responses)
          .values({
            ...scope,
            ...quote,
            alternates,
            siteVisitConfirmation,
            ...amounts,
            deliveryId: delivery.id,
            clientRequestId,
            requestHash,
            revision: expectedRevision + 1,
          })
          .returning();
        if (!response) throw problem('internal');
        const savedFiles = files.length
          ? await tx
              .insert(attachments)
              .values(
                files.map((file) => ({
                  ...scope,
                  ...file,
                  responseId: response.id,
                })),
              )
              .returning({
                id: attachments.id,
                responseId: attachments.responseId,
                filename: attachments.filename,
                bytes: attachments.bytes,
                sha256Hex: attachments.sha256Hex,
              })
          : [];
        await auditRequest(request, tx, {
          orgId,
          actorType: 'portal',
          action: 'bid.vendor_response_received',
          resourceType: 'bid_rfq_response',
          resourceId: response.id,
          after: { projectId, packageId, invitationId, revision: response.revision },
        });
        await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
        await enqueue(tx, {
          orgId,
          task: 'bid.vendor_response_received',
          aggregateType: 'bid_rfq_response',
          aggregateId: response.id,
          payload: { projectId, packageId, responseId: response.id },
          correlationId: request.id,
          jobKey: 'bid.vendor_response_received:' + response.id,
        });
        return { created: true, value: rfqResponseDto(response, savedFiles) };
      });
      setEtag(reply, saved.value.revision);
      return reply
        .header('cache-control', cache)
        .code(saved.created ? 201 : 200)
        .send(saved.value);
    },
  );

  app.post(
    path + '/attachments/:attachmentId',
    {
      config: options,
      schema: { tags, params: params.extend({ attachmentId: z.uuid() }), body: RfqVendorAccess },
    },
    async (request, reply) => {
      const file = await platformTx(request, operation, async (tx) => {
        const { delivery } = await openVendorRfqPacket(
          tx,
          request.params.deliveryId,
          request.body.token,
          secret,
          true,
        );
        const [row] = await tx
          .select()
          .from(attachments)
          .where(
            and(scopeWhere(attachments, delivery), eq(attachments.id, request.params.attachmentId)),
          );
        if (!row) throw problem('not_found');
        return row;
      });
      if (createHash('sha256').update(file.pdfBytes).digest('hex') !== file.sha256Hex)
        throw problem('dependency_unavailable', 'The verified attachment is unavailable.');
      return reply
        .header('cache-control', cache)
        .header('x-content-type-options', 'nosniff')
        .header('content-disposition', 'attachment; filename="' + safeFileName(file.filename) + '"')
        .type('application/pdf')
        .send(file.pdfBytes);
    },
  );
};
export default vendorRfqResponses;
