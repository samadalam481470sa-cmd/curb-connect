import { DispatchFieldToday } from '@fieldline/contracts';
import { and, eq, gt, lt, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { dispatchCrewReservations as reservations } from '../../db/schema/enterpriseDispatchOffer';
import { organizations } from '../../db/schema/orgs';
import { platformTx, requireOrg } from '../../http/context';
import { problem } from '../../http/problem';
import { fieldReservations } from './dispatchFieldAccess';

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
          const rows = await fieldReservations(
            tx,
            actor,
            and(
              lt(reservations.startsAt, new Date(window.endsAt)),
              gt(reservations.endsAt, new Date(window.startsAt)),
            )!,
          );
          const items = [];
          for (const row of rows) {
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
          return {
            date: window.date,
            userId: actor.userId,
            orgId: actor.orgId,
            expiresAt: new Date(
              Math.min(Date.now() + 4 * 60 * 60 * 1000, Date.parse(window.endsAt)),
            ).toISOString(),
            items,
          };
        },
        actor,
      );
      return reply.header('cache-control', 'private, no-store').send(result);
    },
  );
};

export default dispatchFieldToday;
