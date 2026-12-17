import {
  DispatchFieldAction,
  DispatchFieldJournal,
  RecordDispatchFieldAction,
} from '@fieldline/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import {
  dispatchCrewReservations as reservations,
  dispatchCompletionReviews as completionReviews,
  dispatchCompletionSubmissions as completions,
  dispatchFieldEvents as events,
} from '../../db/schema/enterpriseDispatchOffer';
import { platformTx, requireOrg } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { audit } from '../enterprise/access';
import { fieldReservations } from './dispatchFieldAccess';

const path = '/portal/vendor/dispatch-field/:reservationId/actions';
const params = z.object({ reservationId: z.uuid() });
const config = { permission: 'crew:read', rateLimit: { max: 45, timeWindow: '1 minute' } } as const;
const cache = 'private, no-store';
type Actor = ReturnType<typeof requireOrg>;
type Reservation = Awaited<ReturnType<typeof fieldReservations>>[number];

async function assignedWork(tx: Tx, actor: Actor, reservationId: string) {
  const [row] = await fieldReservations(tx, actor, eq(reservations.id, reservationId));
  if (!row) throw problem('not_found', 'This assignment is unavailable for your crew.');
  return row;
}

function journal(tx: Tx, orgId: string, reservation: Reservation) {
  return tx
    .select()
    .from(events)
    .where(
      and(
        eq(events.orgId, reservation.builderOrgId),
        eq(events.projectId, reservation.projectId),
        eq(events.contractorOrgId, orgId),
        eq(events.reservationId, reservation.reservationId),
      ),
    )
    .orderBy(desc(events.revision));
}

function entry(row: typeof events.$inferSelect) {
  return DispatchFieldAction.parse({
    ...row,
    deviceRecordedAt: row.deviceRecordedAt.toISOString(),
    recordedAt: row.recordedAt.toISOString(),
  });
}

const dispatchFieldExecution: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    { config, schema: { params, tags: ['portal'], response: { 200: DispatchFieldJournal } } },
    async (request, reply) => {
      const actor = requireOrg(request);
      const { reservationId } = request.params;
      const rows = await platformTx(
        request,
        'portal.dispatch_field_execution',
        async (tx) => {
          const reservation = await assignedWork(tx, actor, reservationId);
          return journal(tx, actor.orgId, reservation).limit(100);
        },
        actor,
      );
      const revision = rows[0]?.revision ?? 0;
      setEtag(reply, revision);
      return reply.header('cache-control', cache).send({
        revision,
        status: rows[0]?.status ?? 'not_started',
        items: rows.map(entry),
      });
    },
  );

  app.post(
    path,
    {
      config,
      schema: {
        params,
        tags: ['portal'],
        body: RecordDispatchFieldAction,
        response: { 200: DispatchFieldAction, 201: DispatchFieldAction },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const { reservationId } = request.params;
      const expected = parseIfMatch(request);
      const { action, clientRequestId, actorUserId, contractorOrgId } = request.body;
      if (actorUserId !== actor.userId || contractorOrgId !== actor.orgId)
        throw problem('forbidden', 'This field action belongs to a different signed-in workspace.');

      const note = request.body.action !== 'start' ? request.body.note : null;
      const deviceRecordedAt = new Date(request.body.deviceRecordedAt);
      const { row, created } = await platformTx(
        request,
        'portal.dispatch_field_execution',
        async (tx) => {
          await assignedWork(tx, actor, reservationId);
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${'dispatch-field:' + reservationId}, 0))`,
          );
          const reservation = await assignedWork(tx, actor, reservationId);
          const [replayed] = await tx
            .select()
            .from(events)
            .where(
              and(
                eq(events.contractorOrgId, actor.orgId),
                eq(events.actorUserId, actor.userId),
                eq(events.clientRequestId, clientRequestId),
              ),
            );
          if (replayed) {
            if (
              replayed.reservationId !== reservationId ||
              replayed.revision !== expected + 1 ||
              replayed.action !== action ||
              replayed.note !== note ||
              replayed.deviceRecordedAt.getTime() !== deviceRecordedAt.getTime()
            )
              throw problem('conflict', 'This request already recorded a different field action.');
            return { row: replayed, created: false };
          }
          const [accepted] = await tx
            .select({ id: completionReviews.id })
            .from(completions)
            .innerJoin(
              completionReviews,
              and(
                eq(completionReviews.orgId, completions.orgId),
                eq(completionReviews.projectId, completions.projectId),
                eq(completionReviews.submissionId, completions.id),
                eq(completionReviews.outcome, 'accepted'),
              ),
            )
            .where(
              and(
                eq(completions.orgId, reservation.builderOrgId),
                eq(completions.projectId, reservation.projectId),
                eq(completions.reservationId, reservationId),
                eq(completions.contractorOrgId, actor.orgId),
              ),
            )
            .limit(1);
          if (accepted) throw problem('conflict', 'The builder accepted this work order.');
          const [prior] = await journal(tx, actor.orgId, reservation).limit(1);
          assertRevision(prior?.revision ?? 0, expected);
          if (action === 'start' && prior)
            throw problem('conflict', 'The work order has already started.');
          if (action !== 'start' && !prior)
            throw problem('conflict', 'Start the work order first.');
          if (action === 'block' && prior?.status === 'blocked')
            throw problem('conflict', 'The work order already has an open blocker.');
          if (action === 'resolve_blocker' && prior?.status !== 'blocked')
            throw problem('conflict', 'This work order has no open blocker.');
          const status =
            action === 'block' || (action === 'add_note' && prior?.status === 'blocked')
              ? 'blocked'
              : 'in_progress';
          const [saved] = await tx
            .insert(events)
            .values({
              orgId: reservation.builderOrgId,
              projectId: reservation.projectId,
              reservationId,
              contractorOrgId: actor.orgId,
              revision: expected + 1,
              action,
              status,
              note,
              actorUserId: actor.userId,
              clientRequestId,
              deviceRecordedAt,
            })
            .onConflictDoNothing()
            .returning();
          if (!saved)
            throw problem('conflict', 'This request identifier already recorded a field action.');
          await audit(
            tx,
            reservation.builderOrgId,
            actor.userId,
            'dispatch_draft',
            reservation.manifest.draftId,
            'dispatch.field_action_recorded',
            null,
            {
              draftRevision: reservation.manifest.revision,
              fieldRevision: saved.revision,
              action,
            },
          );
          return { row: saved, created: true };
        },
        actor,
      );
      setEtag(reply, row.revision);
      return reply
        .code(created ? 201 : 200)
        .header('cache-control', cache)
        .send(entry(row));
    },
  );
};

export default dispatchFieldExecution;
