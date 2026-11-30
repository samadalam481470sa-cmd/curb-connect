import { createHash, randomUUID } from 'node:crypto';
import {
  RetryTakeoffImageSource,
  TAKEOFF_IMAGE_MAX_BYTES,
  TakeoffImageSource,
  TakeoffImageSources,
  UploadTakeoffImageSource,
} from '@fieldline/contracts';
import { and, desc, eq } from 'drizzle-orm';
import { fileTypeFromBuffer } from 'file-type';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import {
  enterpriseTakeoffRasterSources as sources,
  enterpriseTakeoffRasterSourceRequests as uploads,
} from '../../db/schema/enterpriseTakeoffRaster';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { safeFileName } from '../../storage';
import { audit, checkEnabled, checkProject } from './access';

const path = '/enterprise/projects/:projectId/takeoff/image-sources';
const params = z.object({ projectId: z.uuid() });
const sourceParams = params.extend({ sourceId: z.uuid() });
const config = {
  permission: 'estimate:write',
  rateLimit: { max: 25, timeWindow: '1 minute' },
} as const;
const tags = ['enterprise'];
const cache = 'private, no-store';
type Row = typeof sources.$inferSelect;
type Scope = { orgId: string; projectId: string };

function scope(where: Scope) {
  return and(eq(sources.orgId, where.orgId), eq(sources.projectId, where.projectId));
}

function dto(row: Row): z.infer<typeof TakeoffImageSource> {
  return TakeoffImageSource.parse({ ...row, createdAt: row.createdAt.toISOString() });
}

async function queue(tx: Tx, row: Row, correlationId: string) {
  await enqueue(tx, {
    orgId: row.orgId,
    task: 'takeoff.image_source_process',
    aggregateType: 'takeoff_image_source',
    aggregateId: row.id,
    payload: { projectId: row.projectId, sourceId: row.id, queuedRevision: row.revision },
    correlationId,
    jobKey: 'takeoff.image_source_process:' + row.id + ':' + row.revision,
  });
}

const takeoffRasterSources: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    { config, schema: { tags, params, response: { 200: TakeoffImageSources } } },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const { projectId } = request.params;
      const rows = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId);
        return tx
          .select()
          .from(sources)
          .where(scope({ orgId, projectId }))
          .orderBy(desc(sources.createdAt), desc(sources.id))
          .limit(50);
      });
      return reply.header('cache-control', cache).send({ items: rows.map(dto) });
    },
  );
  app.post(
    path,
    {
      config,
      bodyLimit: 4 * Math.ceil(TAKEOFF_IMAGE_MAX_BYTES / 3) + 16 * 1024,
      schema: {
        tags,
        params,
        body: UploadTakeoffImageSource,
        response: { 200: TakeoffImageSource, 201: TakeoffImageSource },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { projectId } = request.params;
      const { storage } = app;
      const { title, contentBase64, clientRequestId } = request.body;
      const filename = safeFileName(request.body.filename);
      const bytes = Buffer.from(contentBase64, 'base64');
      if (bytes.length > Math.min(TAKEOFF_IMAGE_MAX_BYTES, app.config.storage.maxUploadBytes))
        throw problem('payload_too_large', 'Choose a plan image within the allowed upload size.');
      const sha256Hex = createHash('sha256').update(bytes).digest('hex');
      const requestHash = createHash('sha256')
        .update(JSON.stringify([title, filename, sha256Hex]))
        .digest('hex');
      const id = randomUUID();
      const storageKey = `orgs/${orgId}/enterprise/takeoff-source/${id}/original`;
      const project = { orgId, projectId };
      let stored = false;
      try {
        const result = await tenantTx(request, async (tx) => {
          await checkEnabled(tx, orgId);
          await checkProject(tx, orgId, projectId, true);
          const [prior] = await tx
            .select({ receipt: uploads, row: sources })
            .from(uploads)
            .innerJoin(
              sources,
              and(
                eq(sources.orgId, uploads.orgId),
                eq(sources.projectId, uploads.projectId),
                eq(sources.id, uploads.sourceId),
              ),
            )
            .where(
              and(
                eq(uploads.orgId, orgId),
                eq(uploads.projectId, projectId),
                eq(uploads.clientRequestId, clientRequestId),
              ),
            );
          if (prior) {
            if (
              prior.receipt.requestHash !== requestHash ||
              prior.receipt.createdByUserId !== userId
            )
              throw problem('conflict', 'This request already submitted a different image.');
            return { created: false, row: prior.row };
          }
          const requestData = { ...project, clientRequestId, requestHash, createdByUserId: userId };
          const [duplicate] = await tx
            .select()
            .from(sources)
            .where(and(scope(project), eq(sources.sha256Hex, sha256Hex)));
          if (duplicate) {
            await tx.insert(uploads).values({ ...requestData, sourceId: duplicate.id });
            return { created: false, row: duplicate };
          }
          const kind = await fileTypeFromBuffer(bytes).catch(() => undefined);
          if (kind?.mime !== 'image/png' && kind?.mime !== 'image/jpeg')
            throw problem('unsupported_media_type', 'Choose a PNG or JPEG plan image.');
          stored = true;
          await storage.put(storageKey, bytes, 'application/octet-stream');
          const [row] = await tx
            .insert(sources)
            .values({
              ...project,
              id,
              title,
              filename,
              mediaType: kind.mime,
              storageKey,
              byteSize: bytes.length,
              sha256Hex,
              state: 'queued',
              createdByUserId: userId,
            })
            .returning();
          if (!row) throw problem('internal');
          await tx.insert(uploads).values({ ...requestData, sourceId: row.id });
          await audit(
            tx,
            orgId,
            userId,
            'takeoff_image_source',
            id,
            'takeoff.image_source_queued',
            null,
            { mediaType: kind.mime, byteSize: bytes.length },
          );
          await queue(tx, row, request.id);
          return { created: true, row };
        });
        setEtag(reply, result.row.revision);
        return reply
          .header('cache-control', cache)
          .code(result.created ? 201 : 200)
          .send(dto(result.row));
      } catch (error) {
        if (stored) {
          try {
            const [registered] = await tenantTx(request, (tx) =>
              tx
                .select({ id: sources.id })
                .from(sources)
                .where(and(scope(project), eq(sources.id, id))),
            );
            if (!registered) await storage.delete(storageKey);
          } catch {
            request.log.warn(
              { sourceId: id },
              'Could not confirm cleanup of the unregistered plan image',
            );
          }
        }
        throw error;
      }
    },
  );
  app.post(
    path + '/:sourceId/retry',
    {
      config,
      schema: {
        tags,
        params: sourceParams,
        body: RetryTakeoffImageSource,
        response: { 200: TakeoffImageSource },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { projectId, sourceId } = request.params;
      const { clientRequestId } = request.body;
      const expected = parseIfMatch(request);
      const row = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId, true);
        const where = and(scope({ orgId, projectId }), eq(sources.id, sourceId));
        const [found] = await tx.select().from(sources).where(where).for('update');
        if (!found) throw problem('not_found');
        if (found.retryRequestId === clientRequestId) {
          if (found.retryByUserId !== userId || found.retryBaseRevision !== expected)
            throw problem(
              'conflict',
              'This retry request already belongs to another processing attempt.',
            );
          return found;
        }
        assertRevision(found.revision, expected);
        if (found.state !== 'failed')
          throw problem('conflict', 'Only an image with a processing failure can be retried.');
        const [queued] = await tx
          .update(sources)
          .set({
            state: 'queued',
            errorCode: null,
            retryRequestId: clientRequestId,
            retryByUserId: userId,
            retryBaseRevision: expected,
            revision: expected + 1,
          })
          .where(where)
          .returning();
        if (!queued) throw problem('internal');
        await audit(
          tx,
          orgId,
          userId,
          'takeoff_image_source',
          sourceId,
          'takeoff.image_source_retry_queued',
          { status: found.state, errorCode: found.errorCode },
          { revision: queued.revision },
        );
        await queue(tx, queued, request.id);
        return queued;
      });
      setEtag(reply, row.revision);
      return reply.header('cache-control', cache).send(dto(row));
    },
  );
};

export default takeoffRasterSources;
