import {
  DispatchCompletionSubmission,
  DispatchCompletionWorkspace,
  SubmitDispatchCompletion,
} from '@fieldline/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import {
  dispatchCompletionSubmissions as submissions,
  dispatchCompletionReviews as reviews,
  dispatchCrewReservations as reservations,
  dispatchFieldEvents as events,
} from '../../db/schema/enterpriseDispatchOffer';
import { platformTx, requireOrg } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { audit } from '../enterprise/access';
import { fieldReservations } from './dispatchFieldAccess';
import { completionPhotos } from './dispatchCompletionPhotos';

const path = '/portal/vendor/dispatch-field/:reservationId/completion';
const params = z.object({ reservationId: z.uuid() });
const config = { permission: 'crew:read', rateLimit: { max: 30, timeWindow: '1 minute' } } as const;
const cache = 'private, no-store';
type Actor = ReturnType<typeof requireOrg>;

function record(row: typeof submissions.$inferSelect) {
  return DispatchCompletionSubmission.parse({
    ...row,
    deviceRecordedAt: row.deviceRecordedAt.toISOString(),
    submittedAt: row.submittedAt.toISOString(),
  });
}

async function completionState(tx: Tx, actor: Actor, reservationId: string) {
  const [work] = await fieldReservations(tx, actor, eq(reservations.id, reservationId));
  if (!work) throw problem('not_found', 'This assignment is unavailable for your crew.');

  const [current] = await tx
    .select()
    .from(events)
    .where(
      and(
        eq(events.orgId, work.builderOrgId),
        eq(events.projectId, work.projectId),
        eq(events.reservationId, reservationId),
        eq(events.contractorOrgId, actor.orgId),
      ),
    )
    .orderBy(desc(events.revision))
    .limit(1);
  const [submitted] = await tx
    .select()
    .from(submissions)
    .where(
      and(
        eq(submissions.orgId, work.builderOrgId),
        eq(submissions.projectId, work.projectId),
        eq(submissions.reservationId, reservationId),
        eq(submissions.contractorOrgId, actor.orgId),
      ),
    )
    .orderBy(desc(submissions.revision))
    .limit(1);
  const review = submitted
    ? await tx
        .select()
        .from(reviews)
        .where(
          and(
            eq(reviews.orgId, work.builderOrgId),
            eq(reviews.projectId, work.projectId),
            eq(reviews.submissionId, submitted.id),
          ),
        )
    : [];
  const decision = review.find(({ step }) => step === 'decision');
  const inspection = review.find(({ step }) => step === 'inspection');
  const reopen = review.find(({ step }) => step === 'reopen');
  const reviewStatus = reopen
    ? ('reopened' as const)
    : decision?.outcome === 'accepted' ||
        decision?.outcome === 'partially_accepted' ||
        decision?.outcome === 'rejected' ||
        decision?.outcome === 'correction_requested'
      ? decision.outcome
      : inspection?.outcome === 'passed'
        ? ('inspection_passed' as const)
        : inspection?.outcome === 'failed'
          ? ('inspection_failed' as const)
          : submitted
            ? ('submitted' as const)
            : null;
  const currentRevision = current?.revision ?? 0;
  const canSubmit =
    current?.status === 'in_progress' &&
    (!submitted || (Boolean(reopen) && currentRevision > submitted.fieldRevision));
  const correctionFindings =
    reopen?.findings ??
    (decision?.outcome === 'rejected' ||
    decision?.outcome === 'correction_requested' ||
    decision?.outcome === 'partially_accepted'
      ? decision.findings
      : inspection?.outcome === 'failed'
        ? inspection.findings
        : null);
  return { work, current, submitted, reviewStatus, canSubmit, correctionFindings };
}

const dispatchCompletion: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    {
      config,
      schema: { params, tags: ['portal'], response: { 200: DispatchCompletionWorkspace } },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const workspace = await platformTx(
        request,
        'portal.dispatch_field_execution',
        async (tx) => {
          const { work, current, submitted, reviewStatus, canSubmit, correctionFindings } =
            await completionState(tx, actor, request.params.reservationId);
          return {
            checklist: work.checklist,
            availablePhotos: canSubmit
              ? await completionPhotos(tx, work, current?.revision ?? 0)
              : [],
            fieldRevision: current?.revision ?? 0,
            canSubmit,
            submission: submitted ? record(submitted) : null,
            reviewStatus,
            correctionFindings,
          };
        },
        actor,
      );
      setEtag(reply, workspace.fieldRevision);
      return reply.header('cache-control', cache).send(workspace);
    },
  );

  app.post(
    path,
    {
      config,
      schema: {
        params,
        tags: ['portal'],
        body: SubmitDispatchCompletion,
        response: { 200: DispatchCompletionSubmission, 201: DispatchCompletionSubmission },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const { reservationId } = request.params;
      const input = request.body;
      if (actor.userId !== input.actorUserId || actor.orgId !== input.contractorOrgId)
        throw problem('forbidden', 'This completion belongs to a different signed-in workspace.');
      const expected = parseIfMatch(request);
      const deviceRecordedAt = new Date(input.deviceRecordedAt);
      const { row, created } = await platformTx(
        request,
        'portal.dispatch_field_execution',
        async (tx) => {
          const [assigned] = await fieldReservations(tx, actor, eq(reservations.id, reservationId));
          if (!assigned)
            throw problem('not_found', 'This assignment is unavailable for your crew.');
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${'dispatch-field:' + reservationId}, 0))`,
          );
          const { work, current, submitted, canSubmit } = await completionState(
            tx,
            actor,
            reservationId,
          );
          const picked = new Map(input.answers.map(({ itemNumber, done }) => [itemNumber, done]));
          const source = work.checklist?.items ?? [];
          if (
            input.answers.some(
              ({ itemNumber }) => !source.some((item) => item.itemNumber === itemNumber),
            )
          )
            throw problem('validation_failed', 'Use the checklist approved for this work order.');
          const answers = source.map((item) => ({
            ...item,
            done: picked.get(item.itemNumber) ?? false,
          }));
          if (answers.some(({ required, done }) => required && !done))
            throw problem(
              'validation_failed',
              'Complete all required checklist items before submitting.',
            );
          const [replayed] = await tx
            .select()
            .from(submissions)
            .where(
              and(
                eq(submissions.contractorOrgId, actor.orgId),
                eq(submissions.submittedByUserId, actor.userId),
                eq(submissions.clientRequestId, input.clientRequestId),
              ),
            );
          if (replayed) {
            const sameAnswers =
              replayed.answers.length === answers.length &&
              replayed.answers.every(
                (answer, index) =>
                  answer.itemNumber === answers[index]?.itemNumber &&
                  answer.done === answers[index]?.done,
              );
            const samePhotos =
              replayed.photos.length === input.photoIds.length &&
              replayed.photos.every(({ id }) => input.photoIds.includes(id));
            if (
              replayed.orgId !== work.builderOrgId ||
              replayed.projectId !== work.projectId ||
              replayed.reservationId !== reservationId ||
              replayed.fieldRevision !== expected ||
              replayed.summary !== input.summary ||
              replayed.deviceRecordedAt.getTime() !== deviceRecordedAt.getTime() ||
              !sameAnswers ||
              !samePhotos
            )
              throw problem('conflict', 'This request already recorded a different completion.');
            return { row: replayed, created: false };
          }
          assertRevision(current?.revision ?? 0, expected);
          if (!current || !canSubmit)
            throw problem(
              'conflict',
              submitted
                ? 'Submit a revised completion after reopening and recording the corrected work.'
                : 'Start the work order and resolve blockers before submitting.',
            );
          const photos = await completionPhotos(tx, work, current.revision, input.photoIds);
          if (photos.length !== input.photoIds.length)
            throw problem('validation_failed', 'Attach only scanned photos from this work order.');
          const [saved] = await tx
            .insert(submissions)
            .values({
              orgId: work.builderOrgId,
              projectId: work.projectId,
              reservationId,
              contractorOrgId: actor.orgId,
              revision: (submitted?.revision ?? 0) + 1,
              fieldRevision: current.revision,
              summary: input.summary,
              answers,
              photos,
              submittedByUserId: actor.userId,
              clientRequestId: input.clientRequestId,
              deviceRecordedAt,
            })
            .onConflictDoNothing()
            .returning();
          if (!saved)
            throw problem('conflict', 'This request identifier already submitted a completion.');
          await audit(
            tx,
            work.builderOrgId,
            actor.userId,
            'dispatch_draft',
            work.manifest.draftId,
            'dispatch.completion_submitted',
            null,
            {
              draftRevision: work.manifest.revision,
              fieldRevision: current.revision,
              completionId: saved.id,
            },
          );
          return { row: saved, created: true };
        },
        actor,
      );
      return reply
        .code(created ? 201 : 200)
        .header('cache-control', cache)
        .send(record(row));
    },
  );
};
export default dispatchCompletion;
