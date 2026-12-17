import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { dispatchCrewReservations as reservations } from '../../db/schema/enterpriseDispatchOffer';
import { crewMembers } from '../../db/schema/jobs';
import { memberships } from '../../db/schema/team';
import { notify } from '../../services/notifications';

export const DispatchCrewConfirmedEvent = z.object({ reservationId: z.uuid() });

export async function notifyDispatchCrew(
  tx: Tx,
  orgId: string,
  eventId: string,
  { reservationId }: z.infer<typeof DispatchCrewConfirmedEvent>,
) {
  const crew = await tx
    .selectDistinct({
      memberId: memberships.id,
      crewName: reservations.crewName,
      startsAt: reservations.startsAt,
      endsAt: reservations.endsAt,
    })
    .from(reservations)
    .innerJoin(
      crewMembers,
      and(
        eq(crewMembers.orgId, reservations.contractorOrgId),
        eq(crewMembers.crewId, reservations.crewId),
        eq(crewMembers.active, true),
      ),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, crewMembers.orgId),
        eq(memberships.id, crewMembers.membershipId),
        eq(memberships.status, 'active'),
      ),
    )
    .where(and(eq(reservations.contractorOrgId, orgId), eq(reservations.id, reservationId)));

  for (const member of crew) {
    await notify(tx, {
      orgId,
      recipientMembershipId: member.memberId,
      category: 'system',
      link: '/portal/vendor/dispatch-field',
      title: 'Your crew has a confirmed work order',
      body:
        member.crewName +
        ' · ' +
        member.startsAt.toISOString() +
        ' to ' +
        member.endsAt.toISOString(),
      dedupeKey: 'dispatch.crew_confirmed:' + reservationId + ':' + member.memberId,
      channels: ['in_app'],
      correlationId: eventId,
    });
  }
}
