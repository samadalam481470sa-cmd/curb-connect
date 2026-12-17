import {
  DispatchIssuePreview,
  DispatchIssueReceipt,
  IssueDispatchWorkOrder,
  ProjectDispatchSchedule,
  ResendDispatchWorkOrder,
} from '@fieldline/contracts';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import {
  dispatchOfferBatches as batches,
  dispatchCrewReservations as reservations,
  dispatchOfferDeliveries as deliveries,
  dispatchOfferGrants as grants,
  dispatchOfferResponses as responses,
} from '../../db/schema/enterpriseDispatchOffer';
import { platformTx, requireOrg } from '../../http/context';
import { readIdempotencyKey, requestFingerprint } from '../../http/idempotency';
import { problem } from '../../http/problem';
import { enqueue } from '../../jobs/outbox';
import { lockRfqVendors } from './rfqVendors';
import { audit } from './access';
import {
  lockDispatchForIssue,
  readIssuableDispatch,
  readIssuedDispatchPacket,
} from './dispatchApprovals';
import { authorizedDispatchProject } from './dispatchDrafts';
import { activeDispatchOffer } from './dispatchOfferData';
import { dispatchOfferRecipients, maskDispatchEmail } from './dispatchOfferRecipients';

const path =
  '/enterprise/projects/:projectId/dispatch-drafts/:draftId/revisions/:draftRevision/issue';
const params = z.object({
  projectId: z.uuid(),
  draftId: z.uuid(),
  draftRevision: z.coerce.number().int().positive(),
});
const config = {
  permission: 'vendor_assignment:manage',
  rateLimit: { max: 30, timeWindow: '1 minute' },
} as const;
const tags = ['enterprise'];
const cache = 'private, no-store';
export const dispatchTemplateRevision = 1;
type Scope = z.infer<typeof params> & { orgId: string };
type Offer = typeof batches.$inferSelect;

function batchScope(scope: Scope) {
  return and(eq(batches.orgId, scope.orgId), eq(batches.projectId, scope.projectId));
}

async function exactBatch(tx: Tx, scope: Scope) {
  const [row] = await tx
    .select()
    .from(batches)
    .where(
      and(
        batchScope(scope),
        eq(batches.draftId, scope.draftId),
        eq(batches.draftRevision, scope.draftRevision),
      ),
    );
  return row;
}

async function receipt(tx: Tx, batch: Offer) {
  const [row] = await tx
    .select({ grant: grants, delivery: deliveries })
    .from(grants)
    .innerJoin(
      deliveries,
      and(
        eq(deliveries.orgId, grants.orgId),
        eq(deliveries.projectId, grants.projectId),
        eq(deliveries.grantId, grants.id),
      ),
    )
    .where(
      and(
        eq(grants.orgId, batch.orgId),
        eq(grants.projectId, batch.projectId),
        eq(grants.batchId, batch.id),
      ),
    )
    .orderBy(desc(deliveries.attempt))
    .limit(1);
  if (!row) throw problem('internal');
  const [response] = await tx
    .select()
    .from(responses)
    .where(
      and(
        eq(responses.orgId, batch.orgId),
        eq(responses.projectId, batch.projectId),
        eq(responses.grantId, row.grant.id),
      ),
    );
  const schedule = response
    ? (
        await tx
          .select()
          .from(reservations)
          .where(
            and(
              eq(reservations.orgId, batch.orgId),
              eq(reservations.projectId, batch.projectId),
              eq(reservations.responseId, response.id),
            ),
          )
          .orderBy(desc(reservations.scheduleRevision))
          .limit(1)
      )[0]
    : undefined;
  return DispatchIssueReceipt.parse({
    batchId: batch.id,
    draftId: batch.draftId,
    draftRevision: batch.draftRevision,
    purchaseOrderId: batch.purchaseOrderId,
    issuedAt: batch.issuedAt.toISOString(),
    expiresAt: batch.expiresAt.toISOString(),
    delivery: row.delivery.status,
    attempt: row.delivery.attempt,
    contractorSchedule: schedule
      ? {
          crewName: schedule.crewName,
          startsAt: schedule.startsAt.toISOString(),
          endsAt: schedule.endsAt.toISOString(),
        }
      : null,

    contractorResponse: response
      ? {
          id: response.id,
          offerId: row.grant.id,
          draftId: batch.draftId,
          draftRevision: batch.draftRevision,
          decision: response.decision,
          reason: response.reason,
          recordedAt: response.recordedAt.toISOString(),
        }
      : null,

    recipient: {
      connectionId: batch.connectionId,
      companyName: row.grant.recipientCompanyName,
      maskedEmail: maskDispatchEmail(row.grant.recipientEmail),
    },
  });
}

async function queueDispatchDelivery(
  tx: Tx,
  batch: Offer,
  input: {
    grantId: string;
    attempt: number;
    userId: string;
    requestKey: string;
    reason?: string;
    correlationId: string;
  },
) {
  const { orgId, projectId } = batch;
  const [delivery] = await tx
    .insert(deliveries)
    .values({
      orgId,
      projectId,
      grantId: input.grantId,
      attempt: input.attempt,
      status: 'queued',
      queuedByUserId: input.userId,
      requestKey: input.requestKey,
      reason: input.reason,
    })
    .returning({ id: deliveries.id });
  if (!delivery) throw problem('internal');
  await enqueue(tx, {
    orgId,
    task: 'dispatch.offer_queued',
    aggregateType: 'dispatch_work_order',
    aggregateId: batch.id,
    payload: { projectId, deliveryId: delivery.id },
    correlationId: input.correlationId,
    jobKey: 'dispatch-offer:' + delivery.id,
  });
}

const dispatchIssues: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/enterprise/projects/:projectId/dispatch-schedule',
    {
      config,
      schema: {
        params: params.pick({ projectId: true }),
        tags,
        response: { 200: ProjectDispatchSchedule },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const { projectId } = request.params;
      const items = await platformTx(
        request,
        'enterprise.dispatch_issue',
        async (tx) => {
          await authorizedDispatchProject(tx, actor, projectId);
          const confirmed = await tx
            .select({
              reservationId: reservations.id,
              draftId: batches.draftId,
              draftRevision: batches.draftRevision,
              scheduleRevision: reservations.scheduleRevision,
              crewName: reservations.crewName,
              startsAt: reservations.startsAt,
              endsAt: reservations.endsAt,
            })
            .from(reservations)
            .innerJoin(
              responses,
              and(
                eq(reservations.orgId, responses.orgId),
                eq(reservations.projectId, responses.projectId),
                eq(reservations.responseId, responses.id),
              ),
            )
            .innerJoin(
              grants,
              and(
                eq(responses.orgId, grants.orgId),
                eq(responses.projectId, grants.projectId),
                eq(responses.grantId, grants.id),
              ),
            )
            .innerJoin(
              batches,
              and(
                eq(grants.orgId, batches.orgId),
                eq(grants.projectId, batches.projectId),
                eq(grants.batchId, batches.id),
              ),
            )
            .where(and(eq(reservations.orgId, actor.orgId), eq(reservations.projectId, projectId)))
            .orderBy(asc(reservations.startsAt), asc(reservations.id));
          return confirmed.map((row) => ({
            ...row,
            startsAt: row.startsAt.toISOString(),
            endsAt: row.endsAt.toISOString(),
          }));
        },
        actor,
      );
      return reply.header('cache-control', cache).send({ items });
    },
  );
  app.get(
    path,
    { config, schema: { tags, params, response: { 200: DispatchIssuePreview } } },
    async (request, reply) => {
      const actor = requireOrg(request);
      const scope = { ...request.params, orgId: actor.orgId };
      const preview = await platformTx(
        request,
        'enterprise.dispatch_issue',
        async (tx) => {
          await authorizedDispatchProject(tx, actor, scope.projectId);
          const batch = await exactBatch(tx, scope);
          const { draft, frozen } = batch
            ? await readIssuedDispatchPacket(tx, actor, scope)
            : await readIssuableDispatch(tx, actor, scope);
          const available = batch
            ? []
            : await dispatchOfferRecipients(tx, actor.orgId, draft.snapshot.assignment.vendorId);
          const manifest = frozen.recipientManifest;
          return {
            draftId: draft.draftId,
            draftRevision: draft.revision,
            templateRevision: dispatchTemplateRevision,
            purchaseOrderId: manifest.purchaseOrderId,
            projectName: manifest.projectName,
            vendorName: manifest.vendorName,
            address: manifest.address,
            requestedStartAt: manifest.requestedStartAt,
            requestedEndAt: manifest.requestedEndAt,
            files: manifest.attachments.map(
              ({ filename, revision }) => filename + ' · Revision ' + revision,
            ),
            recipients: available
              .filter(({ email }) => email === manifest.recipientEmail)
              .map(({ connectionId, companyName, email }) => ({
                connectionId,
                companyName,
                maskedEmail: maskDispatchEmail(email),
              })),
            receipt: batch ? await receipt(tx, batch) : null,
          };
        },
        actor,
      );
      return reply.header('cache-control', cache).send(preview);
    },
  );

  app.post(
    path,
    {
      config,
      schema: {
        tags,
        params,
        body: IssueDispatchWorkOrder,
        response: { 200: DispatchIssueReceipt, 201: DispatchIssueReceipt },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const scope = { ...request.params, orgId: actor.orgId };
      const requestKey = readIdempotencyKey(request, true)!;
      const command = request.body;
      const requestHash = requestFingerprint('POST', path, [scope, command]);
      const result = await platformTx(
        request,
        'enterprise.dispatch_issue',
        async (tx) => {
          await authorizedDispatchProject(tx, actor, scope.projectId);
          // Read a confirmed replay before revalidating a packet that may have expired or been replaced.
          const previous = async () => {
            const [row] = await tx
              .select()
              .from(batches)
              .where(and(batchScope(scope), eq(batches.requestKey, requestKey)));
            if (!row) return null;
            if (row.requestHash !== requestHash || row.issuedByUserId !== actor.userId)
              throw problem('conflict', 'This request key already issued a different dispatch.');
            return { response: await receipt(tx, row), created: false };
          };
          const replay = await previous();
          if (replay) return replay;
          await lockDispatchForIssue(tx, actor, scope);
          const concurrent = await previous();
          if (concurrent) return concurrent;
          const { draft, frozen } = await readIssuableDispatch(tx, actor, scope);
          if (command.templateRevision !== dispatchTemplateRevision)
            throw problem('conflict', 'The dispatch message template has changed.');
          if (await exactBatch(tx, scope))
            throw problem('conflict', 'This work-order revision was already issued.');
          const now = new Date();
          const startsAt = Date.parse(draft.snapshot.requestedStartAt);
          if (startsAt <= now.getTime())
            throw problem('conflict', 'Choose a new work window before issuing an offer.');
          const [latest] = await tx
            .select()
            .from(batches)
            .where(and(batchScope(scope), eq(batches.purchaseOrderId, draft.purchaseOrderId)))
            .orderBy(desc(batches.draftRevision))
            .limit(1);
          if (latest && latest.draftId !== draft.draftId)
            throw problem(
              'conflict',
              'Open the work order already issued for this purchase order.',
            );
          if (latest && (await receipt(tx, latest)).contractorResponse?.decision === 'accepted')
            throw problem(
              'conflict',
              'The contractor accepted the current work order. Use a separate agreed change.',
            );
          const [recipient] = await dispatchOfferRecipients(
            tx,
            actor.orgId,
            draft.snapshot.assignment.vendorId,
            command.connectionId,
          );
          if (!recipient || recipient.email !== frozen.recipientManifest.recipientEmail)
            throw problem(
              'conflict',
              'Verify the contractor owner and active project connection before sending.',
            );
          const [batch] = await tx
            .insert(batches)
            .values({
              ...scope,
              purchaseOrderId: draft.purchaseOrderId,
              connectionId: recipient.connectionId,
              templateRevision: dispatchTemplateRevision,
              issuedByUserId: actor.userId,
              issuedAt: now,
              expiresAt: new Date(Math.min(startsAt, now.getTime() + 7 * 86_400_000)),
              requestKey,
              requestHash,
            })
            .returning();
          if (!batch) throw problem('internal');
          const [grant] = await tx
            .insert(grants)
            .values({
              orgId: scope.orgId,
              projectId: scope.projectId,
              batchId: batch.id,
              vendorId: draft.snapshot.assignment.vendorId,
              recipientOrgId: recipient.orgId,
              recipientUserId: recipient.userId,
              recipientEmail: recipient.email,
              recipientCompanyName: recipient.companyName,
              purpose: 'work_order',
            })
            .returning();
          if (!grant) throw problem('internal');
          await queueDispatchDelivery(tx, batch, {
            grantId: grant.id,
            attempt: 1,
            userId: actor.userId,
            requestKey,
            correlationId: request.id,
          });
          await audit(
            tx,
            scope.orgId,
            actor.userId,
            'dispatch_draft',
            scope.draftId,
            'dispatch.offer_issued',
            null,
            {
              batchId: batch.id,
              revision: scope.draftRevision,
              purchaseOrderId: draft.purchaseOrderId,
            },
          );
          return { response: await receipt(tx, batch), created: true };
        },
        actor,
      );
      return reply
        .code(result.created ? 201 : 200)
        .header('cache-control', cache)
        .send(result.response);
    },
  );
  app.post(
    path + '/delivery-attempts',
    {
      config,
      schema: {
        tags,
        params,
        body: ResendDispatchWorkOrder,
        response: { 200: DispatchIssueReceipt, 201: DispatchIssueReceipt },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const scope = { ...request.params, orgId: actor.orgId };
      const requestKey = readIdempotencyKey(request, true)!;
      const { reason } = request.body;
      const result = await platformTx(
        request,
        'enterprise.dispatch_issue',
        async (tx) => {
          await authorizedDispatchProject(tx, actor, scope.projectId);
          await lockRfqVendors(tx, actor.orgId);
          await authorizedDispatchProject(tx, actor, scope.projectId);
          const batch = await exactBatch(tx, scope);
          if (!batch) throw problem('not_found');
          const [grant] = await tx
            .select()
            .from(grants)
            .where(
              and(
                eq(grants.orgId, scope.orgId),
                eq(grants.projectId, scope.projectId),
                eq(grants.batchId, batch.id),
              ),
            );
          if (!grant) throw problem('not_found');
          const [replay] = await tx
            .select()
            .from(deliveries)
            .where(
              and(
                eq(deliveries.orgId, scope.orgId),
                eq(deliveries.projectId, scope.projectId),
                eq(deliveries.grantId, grant.id),
                eq(deliveries.requestKey, requestKey),
              ),
            );
          if (replay) {
            if (replay.queuedByUserId !== actor.userId || replay.reason !== reason)
              throw problem('conflict', 'This request key was used for a different delivery.');
            return { response: await receipt(tx, batch), created: false };
          }
          const current = await receipt(tx, batch);
          if (current.delivery === 'queued' || current.delivery === 'processing')
            throw problem('conflict', 'Wait for the existing delivery attempt to end.');
          if (
            !(await activeDispatchOffer(tx, grant.id, grant.recipientOrgId, grant.recipientUserId))
          )
            throw problem(
              'conflict',
              'The contractor offer is expired, superseded or disconnected.',
            );
          await queueDispatchDelivery(tx, batch, {
            grantId: grant.id,
            attempt: current.attempt + 1,
            userId: actor.userId,
            requestKey,
            reason,
            correlationId: request.id,
          });
          await audit(
            tx,
            scope.orgId,
            actor.userId,
            'dispatch_draft',
            scope.draftId,
            'dispatch.offer_resent',
            null,
            { batchId: batch.id, attempt: current.attempt + 1, reason },
          );
          return { response: await receipt(tx, batch), created: true };
        },
        actor,
      );
      return reply
        .code(result.created ? 201 : 200)
        .header('cache-control', cache)
        .send(result.response);
    },
  );
};
export default dispatchIssues;
