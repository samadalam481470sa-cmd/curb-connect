import {
  ConfirmDispatchCrew,
  DispatchCrewReservation,
  DispatchCrewSchedule,
} from '@fieldline/contracts';
import { and, asc, desc, eq, gt, lt, ne, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import {
  dispatchCrewReservations as reservations,
  dispatchOfferGrants as grants,
  dispatchOfferResponses as responses,
} from '../../db/schema/enterpriseDispatchOffer';
import { crews, schedules } from '../../db/schema/jobs';
import { platformTx, requireOrg } from '../../http/context';
import { problem } from '../../http/problem';
import { enqueue } from '../../jobs/outbox';
import { audit } from '../enterprise/access';
import { activeDispatchOffer } from '../enterprise/dispatchOfferData';
import { lockRfqVendors } from '../enterprise/rfqVendors';

const path = '/portal/vendor/dispatch/:offerId/crew-schedule';
const params = z.object({ offerId: z.uuid() });
const config = {
  permission: 'schedule:write',
  rateLimit: { max: 30, timeWindow: '1 minute' },
} as const;
const cache = 'private, no-store';
type Actor = ReturnType<typeof requireOrg>;

async function acceptedDispatch(tx: Tx, offerId: string, actor: Actor) {
  const [recipient] = await tx
    .select({ userId: grants.recipientUserId })
    .from(grants)
    .where(and(eq(grants.id, offerId), eq(grants.recipientOrgId, actor.orgId)));
  const offer =
    recipient && (await activeDispatchOffer(tx, offerId, actor.orgId, recipient.userId));
  if (!offer) throw problem('not_found', 'This work-order offer is unavailable.');
  const { grant } = offer;
  const [response] = await tx
    .select()
    .from(responses)
    .where(
      and(
        eq(responses.orgId, grant.orgId),
        eq(responses.projectId, grant.projectId),
        eq(responses.grantId, grant.id),
        eq(responses.recipientOrgId, actor.orgId),
        eq(responses.recipientUserId, grant.recipientUserId),
        eq(responses.decision, 'accepted'),
      ),
    );
  if (!response) throw problem('conflict', 'Accept the work order before confirming a crew.');
  const manifest = offer.approval.recipientManifest;
  return {
    offer,
    response,
    startsAt: new Date(manifest.requestedStartAt),
    endsAt: new Date(manifest.requestedEndAt),
  };
}

function reservationDto(row: typeof reservations.$inferSelect) {
  return DispatchCrewReservation.parse({
    ...row,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    confirmedAt: row.confirmedAt.toISOString(),
  });
}

function responseReservations(
  tx: Tx,
  response: Awaited<ReturnType<typeof acceptedDispatch>>['response'],
) {
  return tx
    .select()
    .from(reservations)
    .where(
      and(
        eq(reservations.orgId, response.orgId),
        eq(reservations.projectId, response.projectId),
        eq(reservations.responseId, response.id),
        eq(reservations.contractorOrgId, response.recipientOrgId),
      ),
    )
    .orderBy(desc(reservations.scheduleRevision));
}

async function crewIntervals(tx: Tx, orgId: string, startsAt: Date, endsAt: Date, crewId?: string) {
  const common = {
    crewId: reservations.crewId,
    startsAt: reservations.startsAt,
    endsAt: reservations.endsAt,
  };
  const dispatch = await tx
    .select(common)
    .from(reservations)
    .where(
      and(
        eq(reservations.contractorOrgId, orgId),
        crewId ? eq(reservations.crewId, crewId) : undefined,
        lt(reservations.startsAt, endsAt),
        gt(reservations.endsAt, startsAt),
      ),
    );
  const internal = await tx
    .select({
      crewId: schedules.crewId,
      startsAt: schedules.startsAt,
      endsAt: schedules.endsAt,
    })
    .from(schedules)
    .where(
      and(
        eq(schedules.orgId, orgId),
        crewId ? eq(schedules.crewId, crewId) : undefined,
        ne(schedules.status, 'cancelled'),
        lt(schedules.startsAt, endsAt),
        gt(schedules.endsAt, startsAt),
      ),
    );
  return [...dispatch, ...internal].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

const dispatchCrew: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    { config, schema: { params, response: { 200: DispatchCrewSchedule } } },
    async (request, reply) => {
      const actor = requireOrg(request);
      const workspace = await platformTx(
        request,
        'portal.dispatch_offer',
        async (tx) => {
          const { response, startsAt, endsAt } = await acceptedDispatch(
            tx,
            request.params.offerId,
            actor,
          );
          const [existing] = await responseReservations(tx, response).limit(1);
          const [available, conflicts] = await Promise.all([
            tx
              .select({ id: crews.id, name: crews.name })
              .from(crews)
              .where(and(eq(crews.orgId, actor.orgId), eq(crews.active, true)))
              .orderBy(asc(crews.name), asc(crews.id)),
            crewIntervals(tx, actor.orgId, startsAt, endsAt),
          ]);
          return {
            startsAt: startsAt.toISOString(),
            endsAt: endsAt.toISOString(),
            reservation: existing ? reservationDto(existing) : null,
            crews: available.map((crew) => ({
              ...crew,
              conflicts: conflicts
                .filter(({ crewId }) => crewId === crew.id)
                .filter(
                  ({ startsAt, endsAt }) =>
                    !existing ||
                    crew.id !== existing.crewId ||
                    startsAt.getTime() !== existing.startsAt.getTime() ||
                    endsAt.getTime() !== existing.endsAt.getTime(),
                )
                .map((slot) => ({
                  startsAt: slot.startsAt.toISOString(),
                  endsAt: slot.endsAt.toISOString(),
                })),
            })),
          };
        },
        actor,
      );
      return reply.header('cache-control', cache).send(workspace);
    },
  );

  app.post(
    path,
    {
      config,
      schema: {
        params,
        body: ConfirmDispatchCrew,
        response: { 200: DispatchCrewReservation, 201: DispatchCrewReservation },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const { offerId } = request.params;
      const { crewId, notes, clientRequestId } = request.body;
      const result = await platformTx(
        request,
        'portal.dispatch_offer',
        async (tx) => {
          const initial = await acceptedDispatch(tx, offerId, actor);
          await lockRfqVendors(tx, initial.response.orgId);
          const { offer, response, startsAt, endsAt } = await acceptedDispatch(tx, offerId, actor);
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${'fieldline-crew:' + actor.orgId + ':' + crewId}, 0))`,
          );
          const [prior] = await responseReservations(tx, response).limit(1);
          if (prior) {
            if (
              prior.clientRequestId !== clientRequestId ||
              prior.crewId !== crewId ||
              prior.notes !== notes
            )
              throw problem('conflict', 'This work order already has a confirmed crew.');
            return { data: reservationDto(prior), created: false };
          }
          const [crew] = await tx
            .select({ id: crews.id, name: crews.name })
            .from(crews)
            .where(and(eq(crews.orgId, actor.orgId), eq(crews.id, crewId), eq(crews.active, true)));
          if (!crew) throw problem('not_found', 'Choose an active crew in your company.');
          const [conflict] = await crewIntervals(tx, actor.orgId, startsAt, endsAt, crewId);
          if (conflict)
            throw problem(
              'conflict',
              `Crew is booked from ${conflict.startsAt.toISOString()} to ${conflict.endsAt.toISOString()}.`,
            );
          const [record] = await tx
            .insert(reservations)
            .values({
              orgId: response.orgId,
              projectId: response.projectId,
              responseId: response.id,
              contractorOrgId: actor.orgId,
              crewId: crew.id,
              crewName: crew.name,
              scheduleRevision: 1,
              startsAt,
              endsAt,
              notes,
              clientRequestId,
              confirmedByUserId: actor.userId,
            })
            .onConflictDoNothing()
            .returning();
          if (!record) throw problem('conflict', 'This request already reserved a crew.');
          await audit(
            tx,
            response.orgId,
            actor.userId,
            'dispatch_draft',
            offer.batch.draftId,
            'dispatch.crew_confirmed',
            null,
            { revision: offer.batch.draftRevision, reservationId: record.id },
          );
          await enqueue(tx, {
            orgId: actor.orgId,
            task: 'dispatch.crew_confirmed',
            aggregateType: 'dispatch_crew_reservation',
            aggregateId: record.id,
            payload: { reservationId: record.id },
            correlationId: request.id,
          });
          return { data: reservationDto(record), created: true };
        },
        actor,
      );
      return reply
        .code(result.created ? 201 : 200)
        .header('cache-control', cache)
        .send(result.data);
    },
  );
};
export default dispatchCrew;
