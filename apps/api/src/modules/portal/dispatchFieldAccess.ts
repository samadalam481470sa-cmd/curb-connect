import { and, asc, eq, gt, notExists, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Tx } from '../../db/runtime';
import { dispatchApprovalRequests as approvals } from '../../db/schema/enterpriseDispatch';
import {
  dispatchCrewReservations as reservations,
  dispatchOfferBatches as batches,
  dispatchOfferGrants as grants,
  dispatchOfferResponses as responses,
} from '../../db/schema/enterpriseDispatchOffer';
import { crewMembers as members } from '../../db/schema/jobs';
import { dispatchOfferRecipients } from '../enterprise/dispatchOfferRecipients';

const laterReservation = alias(reservations, 'later_dispatch_crew_reservation');

export async function fieldReservations(
  tx: Tx,
  actor: { orgId: string; membershipId: string },
  filter: SQL,
) {
  const rows = await tx
    .selectDistinct({
      reservationId: reservations.id,
      projectId: reservations.projectId,
      startsAt: reservations.startsAt,
      endsAt: reservations.endsAt,
      crewName: reservations.crewName,
      builderOrgId: grants.orgId,
      connectionId: batches.connectionId,
      vendorId: grants.vendorId,
      recipientUserId: grants.recipientUserId,
      recipientEmail: grants.recipientEmail,
      manifest: approvals.recipientManifest,
      checklist: approvals.completionChecklist,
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
        filter,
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
  const eligible = [];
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
    eligible.push(row);
  }
  return eligible;
}
