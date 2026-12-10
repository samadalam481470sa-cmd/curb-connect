import { and, desc, eq } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import { dispatchApprovalRequests as approvals } from '../../db/schema/enterpriseDispatch';
import {
  dispatchOfferBatches as batches,
  dispatchOfferGrants as grants,
} from '../../db/schema/enterpriseDispatchOffer';
import { dispatchOfferRecipients } from './dispatchOfferRecipients';

export async function activeDispatchOffer(
  tx: Tx,
  offerId: string,
  recipientOrgId: string,
  recipientUserId: string,
  now = new Date(),
) {
  const [row] = await tx
    .select({ grant: grants, batch: batches, approval: approvals })
    .from(grants)
    .innerJoin(
      batches,
      and(
        eq(grants.orgId, batches.orgId),
        eq(grants.projectId, batches.projectId),
        eq(grants.batchId, batches.id),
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
        eq(grants.id, offerId),
        eq(grants.recipientOrgId, recipientOrgId),
        eq(grants.recipientUserId, recipientUserId),
      ),
    );
  if (!row || row.batch.expiresAt <= now) return null;
  const { batch, grant } = row;
  const [current] = await tx
    .select({ id: batches.id })
    .from(batches)
    .where(
      and(
        eq(batches.orgId, batch.orgId),
        eq(batches.projectId, batch.projectId),
        eq(batches.draftId, batch.draftId),
      ),
    )
    .orderBy(desc(batches.draftRevision))
    .limit(1);
  if (current?.id !== batch.id) return null;
  const [recipient] = await dispatchOfferRecipients(
    tx,
    batch.orgId,
    grant.vendorId,
    batch.connectionId,
  );
  if (
    recipient?.userId !== grant.recipientUserId ||
    recipient.orgId !== grant.recipientOrgId ||
    recipient.email !== grant.recipientEmail
  )
    return null;
  return row;
}
