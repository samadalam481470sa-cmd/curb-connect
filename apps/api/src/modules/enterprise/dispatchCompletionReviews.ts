import {
  DispatchCompletionReviewItem,
  DispatchCompletionReviewQueue,
  RecordDispatchCompletionReview,
} from '@fieldline/contracts';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { dispatchApprovalRequests as approvals } from '../../db/schema/enterpriseDispatch';
import {
  dispatchAcceptedQuantities as quantities,
  dispatchCompletionCorrections as corrections,
  dispatchCompletionReviews as reviews,
  dispatchCompletionSubmissions as submissions,
  dispatchCrewReservations as reservations,
  dispatchFieldEvents as fieldEvents,
  dispatchOfferBatches as batches,
  dispatchOfferGrants as grants,
  dispatchOfferResponses as responses,
} from '../../db/schema/enterpriseDispatchOffer';
import { platformTx, requireOrg } from '../../http/context';
import { problem } from '../../http/problem';
import { audit } from './access';
import {
  remainingDispatchQuantities,
  reviewAcceptedQuantities,
  samePartialQuantities,
} from './dispatchAcceptedQuantities';
import { authorizedDispatchProject } from './dispatchDrafts';

const path = '/enterprise/projects/:projectId/dispatch-completions';
const projectParams = z.object({ projectId: z.uuid() });
const reviewParams = projectParams.extend({ submissionId: z.uuid() });
const config = {
  permission: 'vendor_assignment:manage',
  rateLimit: { max: 35, timeWindow: '1 minute' },
} as const;
const cache = 'private, no-store';
type Actor = ReturnType<typeof requireOrg>;
type Review = typeof reviews.$inferSelect;

function submissionsForProject(tx: Tx, orgId: string, projectId: string, submissionId?: string) {
  return tx
    .select({
      submission: submissions,
      manifest: approvals.recipientManifest,
      quantityBasis: approvals.completionQuantityBasis,
    })
    .from(submissions)
    .innerJoin(
      reservations,
      and(
        eq(reservations.orgId, submissions.orgId),
        eq(reservations.projectId, submissions.projectId),
        eq(reservations.id, submissions.reservationId),
      ),
    )
    .innerJoin(
      responses,
      and(
        eq(responses.orgId, reservations.orgId),
        eq(responses.projectId, reservations.projectId),
        eq(responses.id, reservations.responseId),
      ),
    )
    .innerJoin(
      grants,
      and(
        eq(grants.orgId, responses.orgId),
        eq(grants.projectId, responses.projectId),
        eq(grants.id, responses.grantId),
      ),
    )
    .innerJoin(
      batches,
      and(
        eq(batches.orgId, grants.orgId),
        eq(batches.projectId, grants.projectId),
        eq(batches.id, grants.batchId),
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
    .where(
      and(
        eq(submissions.orgId, orgId),
        eq(submissions.projectId, projectId),
        submissionId ? eq(submissions.id, submissionId) : undefined,
      ),
    )
    .orderBy(desc(submissions.submittedAt), desc(submissions.id));
}

type Packet = Awaited<ReturnType<typeof submissionsForProject>>[number];
type Submission = Packet['submission'];

function reviewHistory(tx: Tx, submission: Submission) {
  return tx
    .select()
    .from(reviews)
    .where(
      and(
        eq(reviews.orgId, submission.orgId),
        eq(reviews.projectId, submission.projectId),
        eq(reviews.submissionId, submission.id),
      ),
    )
    .orderBy(asc(reviews.recordedAt));
}

async function currentFieldRevision(tx: Tx, { orgId, projectId, reservationId }: Submission) {
  const [event] = await tx
    .select({ revision: fieldEvents.revision })
    .from(fieldEvents)
    .where(
      and(
        eq(fieldEvents.orgId, orgId),
        eq(fieldEvents.projectId, projectId),
        eq(fieldEvents.reservationId, reservationId),
      ),
    )
    .orderBy(desc(fieldEvents.revision))
    .limit(1);
  return event?.revision;
}

function acceptedQuantities(tx: Tx, submission: Submission, reviewId: string) {
  return tx
    .select({ scopeCode: quantities.scopeCode, quantity: quantities.quantity })
    .from(quantities)
    .where(
      and(
        eq(quantities.orgId, submission.orgId),
        eq(quantities.projectId, submission.projectId),
        eq(quantities.reviewId, reviewId),
      ),
    )
    .orderBy(asc(quantities.scopeCode));
}

function canReopen(history: Review[]) {
  if (history.some(({ step, outcome }) => step === 'reopen' || outcome === 'accepted'))
    return false;
  return history.some(
    ({ outcome }) =>
      outcome === 'failed' ||
      outcome === 'rejected' ||
      outcome === 'correction_requested' ||
      outcome === 'partially_accepted',
  );
}

async function reviewItem(
  tx: Tx,
  actor: Actor,
  { submission, manifest, quantityBasis }: Packet,
  history: Review[],
) {
  const inspection = history.find(({ step }) => step === 'inspection');
  const decision = history.find(({ step }) => step === 'decision');
  const reopened = history.some(({ step }) => step === 'reopen');
  const canDecide = actor.permissions.has('org:settings_update');
  const [correction] = await tx
    .select()
    .from(corrections)
    .where(
      and(
        eq(corrections.orgId, submission.orgId),
        eq(corrections.projectId, submission.projectId),
        eq(corrections.submissionId, submission.id),
      ),
    );
  return DispatchCompletionReviewItem.parse({
    submission: {
      ...submission,
      deviceRecordedAt: submission.deviceRecordedAt.toISOString(),
      submittedAt: submission.submittedAt.toISOString(),
    },
    draftId: manifest.draftId,
    draftRevision: manifest.revision,
    vendorName: manifest.vendorName,
    plans: manifest.attachments,
    status:
      (reopened ? 'reopened' : decision?.outcome) ??
      (inspection?.outcome === 'passed'
        ? 'inspection_passed'
        : inspection?.outcome === 'failed'
          ? 'inspection_failed'
          : 'submitted'),
    history: history.map((row) => ({ ...row, recordedAt: row.recordedAt.toISOString() })),
    correction: correction ? { ...correction, openedAt: correction.openedAt.toISOString() } : null,
    canInspect:
      !reopened &&
      !inspection &&
      !decision &&
      actor.permissions.has('enterprise_media:decide_evidence'),
    canReview: !reopened && !decision && canDecide,
    canReopen: canDecide && canReopen(history),
    quantityLines: quantityBasis
      ? await remainingDispatchQuantities(tx, submission, quantityBasis)
      : [],
    acceptedQuantities: decision ? await acceptedQuantities(tx, submission, decision.id) : [],
  });
}

const dispatchCompletionReviews: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    {
      config,
      schema: {
        params: projectParams,
        tags: ['enterprise'],
        response: { 200: DispatchCompletionReviewQueue },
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
          const packets = await submissionsForProject(tx, actor.orgId, projectId).limit(100);
          return Promise.all(
            packets.map(async (packet) =>
              reviewItem(tx, actor, packet, await reviewHistory(tx, packet.submission)),
            ),
          );
        },
        actor,
      );
      return reply.header('cache-control', cache).send({ items });
    },
  );

  app.post(
    path + '/:submissionId/reviews',
    {
      config,
      schema: {
        params: reviewParams,
        tags: ['enterprise'],
        body: RecordDispatchCompletionReview,
        response: { 200: DispatchCompletionReviewItem, 201: DispatchCompletionReviewItem },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const { projectId, submissionId } = request.params;
      const input = request.body;
      const permission =
        input.step === 'inspection' ? 'enterprise_media:decide_evidence' : 'org:settings_update';
      if (!actor.permissions.has(permission)) throw problem('forbidden');
      const result = await platformTx(
        request,
        'enterprise.dispatch_issue',
        async (tx) => {
          await authorizedDispatchProject(tx, actor, projectId);
          const [packet] = await submissionsForProject(tx, actor.orgId, projectId, submissionId);
          if (!packet) throw problem('not_found');
          const { submission } = packet;
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${'dispatch-field:' + submission.reservationId}, 0))`,
          );
          await authorizedDispatchProject(tx, actor, projectId);
          const history = await reviewHistory(tx, submission);
          const prior = history.find(({ step }) => step === input.step);
          if (prior) {
            if (
              prior.clientRequestId !== input.clientRequestId ||
              prior.reviewedByUserId !== actor.userId ||
              prior.outcome !== input.outcome ||
              prior.findings !== input.findings ||
              (input.step === 'decision' &&
                input.outcome === 'partially_accepted' &&
                !samePartialQuantities(
                  await acceptedQuantities(tx, submission, prior.id),
                  input.quantities,
                ))
            )
              throw problem('conflict', 'This step already has a recorded review.');
            return { item: await reviewItem(tx, actor, packet, history), created: false };
          }
          if (history.some(({ step }) => step === 'reopen'))
            throw problem('conflict', 'Review the next completion revision after reopening.');
          if (input.step === 'reopen' && !canReopen(history))
            throw problem(
              'conflict',
              'Only a failed, rejected or returned completion can be reopened.',
            );
          if (input.step === 'inspection' && history.some(({ step }) => step === 'decision'))
            throw problem('conflict', 'A decision already closed this submission.');
          const acceptance = input.outcome === 'accepted' || input.outcome === 'partially_accepted';
          if (
            acceptance &&
            !history.some(({ step, outcome }) => step === 'inspection' && outcome === 'passed')
          )
            throw problem('conflict', 'Pass the inspection before accepting completion.');
          if (
            (acceptance || input.outcome === 'passed') &&
            (await currentFieldRevision(tx, submission)) !== submission.fieldRevision
          )
            throw problem(
              'conflict',
              'The field journal changed after this completion was submitted.',
            );
          const measured =
            input.step === 'decision'
              ? await reviewAcceptedQuantities(tx, submission, packet.quantityBasis, input)
              : [];
          const [saved] = await tx
            .insert(reviews)
            .values({
              step: input.step,
              outcome: input.outcome,
              findings: input.findings,
              clientRequestId: input.clientRequestId,
              orgId: actor.orgId,
              projectId,
              submissionId,
              reviewedByUserId: actor.userId,
            })
            .onConflictDoNothing()
            .returning();
          if (!saved)
            throw problem('conflict', 'This request already reviewed a different submission.');
          if (measured.length)
            await tx
              .insert(quantities)
              .values(measured.map((row) => ({ ...row, reviewId: saved.id })));
          if (
            input.findings &&
            (input.outcome === 'failed' ||
              input.outcome === 'correction_requested' ||
              input.outcome === 'partially_accepted')
          ) {
            await tx
              .insert(corrections)
              .values({
                orgId: actor.orgId,
                projectId,
                submissionId,
                reservationId: submission.reservationId,
                reviewId: saved.id,
                findings: input.findings,
              })
              .onConflictDoNothing();
          }
          await audit(
            tx,
            actor.orgId,
            actor.userId,
            'dispatch_draft',
            packet.manifest.draftId,
            'dispatch.completion_reviewed',
            null,
            {
              submissionId,
              draftRevision: packet.manifest.revision,
              step: saved.step,
              outcome: saved.outcome,
            },
          );
          return { item: await reviewItem(tx, actor, packet, [...history, saved]), created: true };
        },
        actor,
      );
      return reply
        .code(result.created ? 201 : 200)
        .header('cache-control', cache)
        .send(result.item);
    },
  );
};
export default dispatchCompletionReviews;
