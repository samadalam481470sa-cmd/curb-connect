import { DispatchFieldToday } from '@fieldline/contracts';
import { and, asc, eq, gt, lt, notExists, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { dispatchApprovalRequests as approvals } from '../../db/schema/enterpriseDispatch';
import {
  dispatchCrewReservations as reservations,
  dispatchOfferBatches as batches,
  dispatchOfferGrants as grants,
  dispatchOfferResponses as responses,
} from '../../db/schema/enterpriseDispatchOffer';
import { crewMembers as members } from '../../db/schema/jobs';
import { organizations } from '../../db/schema/orgs';
import { platformTx, requireOrg } from '../../http/context';
import { problem } from '../../http/problem';
import { dispatchOfferRecipients } from '../enterprise/dispatchOfferRecipients';

const laterReservation = alias(reservations, 'later_dispatch_crew_reservation');

const dispatchFieldToday: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/portal/vendor/dispatch-field/today',
    {
      config: { permission: 'crew:read', rateLimit: { max: 40, timeWindow: '1 minute' } },
      schema: {
        querystring: z.object({ date: z.iso.date().optional() }),
        tags: ['portal'],
        response: { 200: DispatchFieldToday },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const result = await platformTx(
        request,
        'portal.dispatch_field_today',
        async (tx) => {
          const timezone = sql`case when exists (
        select 1 from pg_catalog.pg_timezone_names where name = ${organizations.timezone}
      ) then ${organizations.timezone} else 'UTC' end`;
          const date = sql`coalesce(${request.query.date ?? null}::date, (now() at time zone (${timezone}))::date)`;
          const [window] = await tx
            .select({
              date: sql<string>`(${date})::text`,
              startsAt: sql<string>`((${date})::timestamp at time zone (${timezone}))::text`,
              endsAt: sql<string>`(((${date}) + 1)::timestamp at time zone (${timezone}))::text`,
            })
            .from(organizations)
            .where(eq(organizations.id, actor.orgId));
          if (!window) throw problem('not_found');
          const rows = await tx
            .selectDistinct({
              reservationId: reservations.id,
              startsAt: reservations.startsAt,
              endsAt: reservations.endsAt,
              crewName: reservations.crewName,
              builderOrgId: grants.orgId,
              connectionId: batches.connectionId,
              vendorId: grants.vendorId,
              recipientUserId: grants.recipientUserId,
              recipientEmail: grants.recipientEmail,
              manifest: approvals.recipientManifest,
            })
            .from(reservations)
            .innerJoin(
              members,
              and(
                eq(members.orgId, reservations.contractorOrgId),
                eq(members.crewId, reservations.crewId),
                eq(members.membershipId, actor.membershipId),
                eq(members.active, true),
              ),
            )
            .innerJoin(
              responses,
              and(
                eq(responses.orgId, reservations.orgId),
                eq(responses.projectId, reservations.projectId),
                eq(responses.id, reservations.responseId),
                eq(responses.decision, 'accepted'),
              ),
            )
            .innerJoin(
              grants,
              and(
                eq(grants.orgId, responses.orgId),
                eq(grants.projectId, responses.projectId),
                eq(grants.id, responses.grantId),
                eq(grants.recipientOrgId, actor.orgId),
                eq(grants.recipientUserId, responses.recipientUserId),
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
                eq(reservations.contractorOrgId, actor.orgId),
                lt(reservations.startsAt, new Date(window.endsAt)),
                gt(reservations.endsAt, new Date(window.startsAt)),
                notExists(
                  tx
                    .select({ id: laterReservation.id })
                    .from(laterReservation)
                    .where(
                      and(
                        eq(laterReservation.orgId, reservations.orgId),
                        eq(laterReservation.projectId, reservations.projectId),
                        eq(laterReservation.responseId, reservations.responseId),
                        gt(laterReservation.scheduleRevision, reservations.scheduleRevision),
                      ),
                    ),
                ),
              ),
            )
            .orderBy(asc(reservations.startsAt), asc(reservations.id))
            .limit(100);
          const items = [];
          for (const row of rows) {
            const [recipient] = await dispatchOfferRecipients(
              tx,
              row.builderOrgId,
              row.vendorId,
              row.connectionId,
            );
            if (
              recipient?.orgId !== actor.orgId ||
              recipient.userId !== row.recipientUserId ||
              recipient.email !== row.recipientEmail
            )
              continue;
            const {
              draftId,
              revision,
              builderName,
              projectName,
              tradeName,
              address,
              siteContact,
              scope,
              safetyInstructions,
            } = row.manifest;
            items.push({
              reservationId: row.reservationId,
              draftId,
              draftRevision: revision,
              crewName: row.crewName,
              startsAt: row.startsAt.toISOString(),
              endsAt: row.endsAt.toISOString(),
              builderName,
              projectName,
              tradeName,
              address,
              siteContact,
              scope,
              safetyInstructions,
            });
          }
          return { date: window.date, items };
        },
        actor,
      );
      return reply.header('cache-control', 'private, no-store').send(result);
    },
  );
};

export default dispatchFieldToday;
