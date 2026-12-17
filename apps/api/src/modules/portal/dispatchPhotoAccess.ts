import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { Tx } from '../../db/runtime';
import {
  dispatchCrewReservations as reservations,
  dispatchFieldEvents as events,
} from '../../db/schema/enterpriseDispatchOffer';
import { platformTx, requireOrg } from '../../http/context';
import { problem } from '../../http/problem';
import { checkMediaEnabled } from '../enterprise/jobsiteMediaAccess';
import { fieldReservations } from './dispatchFieldAccess';

export const dispatchPhotoPath = '/portal/vendor/dispatch-field/:reservationId/media';

export function dispatchPhotoTx<T>(request: FastifyRequest, operation: (tx: Tx) => Promise<T>) {
  return platformTx(request, 'portal.dispatch_field_execution', operation, requireOrg(request));
}

export async function requireDispatchPhotoScope(
  request: FastifyRequest,
  tx: Tx,
  reservationId: string,
) {
  const actor = requireOrg(request);
  const [work] = await fieldReservations(tx, actor, eq(reservations.id, reservationId));
  if (!work) throw problem('not_found');
  await checkMediaEnabled(tx, work.builderOrgId);
  await tx.execute(sql`select set_config('app.org_id', ${work.builderOrgId}, true)`);
  const [journal] = await tx
    .select({ revision: events.revision })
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
  return {
    org: { orgId: work.builderOrgId, userId: actor.userId },
    project: { id: work.projectId },
    dispatch: { reservationId, currentFieldRevision: journal?.revision ?? 0 },
  };
}
