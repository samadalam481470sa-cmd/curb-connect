import {
  BuyerRfqClarification,
  BuyerRfqClarificationList,
  ReplyToRfqClarification,
  RequestRfqClarification,
} from '@fieldline/contracts';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseReviewedRfqs as drafts } from '../../db/schema/enterpriseReviewedRfq';
import { enterpriseRfqClarifications as threads } from '../../db/schema/enterpriseRfqClarifications';
import { enterpriseRfqDeliveries as deliveries } from '../../db/schema/enterpriseRfqDelivery';
import { enterpriseRfqInvitations as invitations } from '../../db/schema/enterpriseRfqInvitations';
import { enterpriseRfqResponses as responses } from '../../db/schema/enterpriseRfqResponses';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { enqueue } from '../../jobs/outbox';
import { audit, checkEnabled, checkProject } from './access';
import { getPackage } from './bidding';
import { effectiveRfqDeadline } from './rfqDeadlineData';
import {
  addClarificationReply,
  clarificationDto,
  clarificationHash,
  clarificationReplies,
  clarificationWhere,
} from './rfqClarificationData';
import { readRfqDeliveryScope, scopeWhere, type DeliveryScope } from './rfqDeliveryData';
import { lockRfqVendors } from './rfqVendors';

const root = '/enterprise/projects/:projectId/reviewed-rfqs/:packageId/clarifications';
const params = z.object({ projectId: z.uuid(), packageId: z.uuid() });
const config = { permission: 'org:settings_update' } as const;
const write = { ...config, rateLimit: { max: 24, timeWindow: '1 minute' } } as const;
const tags = ['enterprise'];
const cache = 'private, no-store';

async function checkedProject(tx: Tx, scope: DeliveryScope) {
  await checkEnabled(tx, scope.orgId);
  await checkProject(tx, scope.orgId, scope.projectId, 'share');
}

async function requireOpen(tx: Tx, scope: DeliveryScope) {
  await checkedProject(tx, scope);
  const pack = await getPackage(tx, scope.orgId, scope.projectId, scope.packageId, true);
  const [draft] = await tx
    .select({ dueAt: drafts.dueAt })
    .from(drafts)
    .where(scopeWhere(drafts, scope));
  if (!draft) throw problem('not_found');
  const deadline = await effectiveRfqDeadline(tx, scope, { dueAt: draft.dueAt, dueOn: pack.dueOn });
  if (pack.status !== 'collecting' || deadline.dueAt.getTime() <= Date.now())
    throw problem('conflict', 'The RFQ is closed for clarification.');
}

async function getParticipants(tx: Tx, scope: DeliveryScope) {
  const [known, grants] = await Promise.all([
    tx.select().from(invitations).where(scopeWhere(invitations, scope)),
    tx.select().from(deliveries).where(scopeWhere(deliveries, scope)),
  ]);
  return { known, grants };
}

function assertVendorNeutral(question: string, attendees: (typeof invitations.$inferSelect)[]) {
  const normalized = question.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
  const referencesMoney = /\p{Sc}\s*[0-9]|\b[0-9][\d.,]*\s*(?:usd|eur|gbp|cad|aud)\b/iu.test(
    normalized,
  );
  const referencesIdentity =
    /\b[^\s@]+@[^\s@]+\.[^\s@]+\b/.test(normalized) ||
    attendees.some(({ vendorName }) =>
      normalized.includes(vendorName.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')),
    );
  if (referencesMoney || referencesIdentity)
    throw problem(
      'validation_failed',
      'Remove vendor names, email addresses and quoted amounts from shared guidance.',
    );
}

const rfqClarifications: FastifyPluginAsyncZod = async (app) => {
  app.get(
    root,
    { config, schema: { tags, params, response: { 200: BuyerRfqClarificationList } } },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const items = await tenantTx(request, async (tx) => {
        await checkedProject(tx, scope);
        const [draft] = await tx
          .select({ id: drafts.packageId })
          .from(drafts)
          .where(scopeWhere(drafts, scope));
        if (!draft) throw problem('not_found');
        const found = await tx
          .select()
          .from(threads)
          .where(clarificationWhere(threads, scope))
          .orderBy(desc(threads.createdAt), desc(threads.id))
          .limit(100);
        if (!found.length) return [];
        const [names, messages] = await Promise.all([
          tx
            .select({ id: invitations.id, name: invitations.vendorName })
            .from(invitations)
            .where(scopeWhere(invitations, scope)),
          clarificationReplies(
            tx,
            scope,
            found.map(({ id }) => id),
          ),
        ]);
        const named = new Map(names.map(({ id, name }) => [id, name]));
        return found.map((thread) => ({
          ...clarificationDto(
            thread,
            messages.filter((message) => message.clarificationId === thread.id),
          ),
          invitationId: thread.invitationId,
          responseId: thread.responseId,
          reviewReason: thread.reviewReason,
          vendorName: thread.invitationId ? (named.get(thread.invitationId) ?? null) : null,
        }));
      });
      return reply.header('cache-control', cache).send({ items });
    },
  );

  app.post(
    root,
    {
      config: write,
      schema: {
        tags,
        params,
        body: RequestRfqClarification,
        response: { 200: BuyerRfqClarification, 201: BuyerRfqClarification },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const input = request.body;
      const requestHash = clarificationHash(input);
      const result = await tenantTx(request, async (tx) => {
        await requireOpen(tx, scope);
        const [prior] = await tx
          .select()
          .from(threads)
          .where(
            and(
              clarificationWhere(threads, scope),
              eq(threads.clientRequestId, input.clientRequestId),
            ),
          );
        const participants = await getParticipants(tx, scope);
        if (prior) {
          if (prior.requestHash !== requestHash || prior.createdByUserId !== userId)
            throw problem('conflict', 'This request already recorded a different clarification.');
          return {
            created: false,
            value: {
              ...clarificationDto(prior, await clarificationReplies(tx, scope, [prior.id])),
              invitationId: prior.invitationId,
              responseId: prior.responseId,
              reviewReason: prior.reviewReason,
              vendorName:
                participants.known.find(({ id }) => id === prior.invitationId)?.vendorName ?? null,
            },
          };
        }
        await lockRfqVendors(tx, orgId);
        let vendorName: string | null = null;
        if (input.visibility === 'private') {
          const delivery = participants.grants.find(
            ({ invitationId }) => invitationId === input.invitationId,
          );
          const scoped = delivery && (await readRfqDeliveryScope(tx, delivery));
          if (!scoped) throw problem('not_found');
          vendorName = scoped.invitation.vendorName;
          if (input.responseId) {
            const [response] = await tx
              .select({ id: responses.id })
              .from(responses)
              .where(
                and(
                  eq(responses.orgId, orgId),
                  eq(responses.projectId, scope.projectId),
                  eq(responses.packageId, scope.packageId),
                  eq(responses.invitationId, input.invitationId),
                  eq(responses.id, input.responseId),
                ),
              );
            if (!response) throw problem('not_found');
          }
        } else {
          assertVendorNeutral(input.question, participants.known);
          const active = await Promise.all(
            participants.grants.map((delivery) => readRfqDeliveryScope(tx, delivery)),
          );
          if (!active.some(Boolean))
            throw problem(
              'conflict',
              'Send the reviewed RFQ to an eligible recipient before publishing shared guidance.',
            );
        }
        const [thread] = await tx
          .insert(threads)
          .values({
            ...scope,
            visibility: input.visibility,
            question: input.question,
            invitationId: input.visibility === 'private' ? input.invitationId : null,
            responseId: input.visibility === 'private' ? input.responseId : null,
            reviewReason: input.visibility === 'all' ? input.reviewReason : null,
            clientRequestId: input.clientRequestId,
            createdByUserId: userId,
            requestHash,
          })
          .returning();
        if (!thread) throw problem('internal');
        await audit(
          tx,
          orgId,
          userId,
          'bid_rfq_clarification',
          thread.id,
          'bid.rfq_clarification_created',
          null,
          { projectId: scope.projectId, packageId: scope.packageId, visibility: thread.visibility },
        );
        await enqueue(tx, {
          orgId,
          task: 'bid.rfq_clarification_changed',
          aggregateType: 'bid_rfq_clarification',
          aggregateId: thread.id,
          payload: {
            projectId: scope.projectId,
            packageId: scope.packageId,
            threadId: thread.id,
            revision: 1,
            actor: 'buyer',
          },
          jobKey: 'bid.rfq_clarification_changed:' + thread.id + ':1',
        });
        return {
          created: true,
          value: {
            ...clarificationDto(thread, []),
            invitationId: thread.invitationId,
            responseId: thread.responseId,
            reviewReason: thread.reviewReason,
            vendorName,
          },
        };
      });
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(result.value);
    },
  );

  app.post(
    root + '/:threadId/replies',
    {
      config: write,
      schema: {
        tags,
        params: params.extend({ threadId: z.uuid() }),
        body: ReplyToRfqClarification,
        response: { 200: BuyerRfqClarification, 201: BuyerRfqClarification },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { projectId, packageId, threadId } = request.params;
      const scope = { orgId, projectId, packageId };
      const result = await tenantTx(request, async (tx) => {
        await requireOpen(tx, scope);
        const [thread] = await tx
          .select()
          .from(threads)
          .where(and(clarificationWhere(threads, scope), eq(threads.id, threadId)));
        if (!thread) throw problem('not_found');
        if (thread.visibility !== 'private' || !thread.invitationId)
          throw problem(
            'validation_failed',
            'Publish a new reviewed shared clarification for all vendors.',
          );
        await lockRfqVendors(tx, orgId);
        const [grant] = await tx
          .select()
          .from(deliveries)
          .where(
            and(scopeWhere(deliveries, scope), eq(deliveries.invitationId, thread.invitationId)),
          );
        const participant = grant && (await readRfqDeliveryScope(tx, grant));
        if (!participant) throw problem('not_found');
        const saved = await addClarificationReply(tx, scope, thread, request.body, {
          author: 'buyer',
          userId,
        });
        if (saved.created) {
          await audit(
            tx,
            orgId,
            userId,
            'bid_rfq_clarification',
            threadId,
            'bid.rfq_clarification_replied',
            null,
            { projectId, packageId, revision: saved.reply.revision },
          );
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
              actor: 'buyer',
            },
            jobKey: 'bid.rfq_clarification_changed:' + threadId + ':' + saved.reply.revision,
          });
        }
        return {
          created: saved.created,
          value: {
            ...saved.thread,
            invitationId: thread.invitationId,
            responseId: thread.responseId,
            reviewReason: null,
            vendorName: participant.invitation.vendorName,
          },
        };
      });
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(result.value);
    },
  );
};
export default rfqClarifications;
