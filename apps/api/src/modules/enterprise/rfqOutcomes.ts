import { and, desc, eq } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import { enterpriseRfqOutcomes as outcomes } from '../../db/schema/enterpriseRfqOutcomes';
import { enterpriseRfqResponses as responses } from '../../db/schema/enterpriseRfqResponses';
import { enterpriseRfqReviewSources as sources } from '../../db/schema/enterpriseRfqReviewSources';
import { scopeWhere, type DeliveryScope } from './rfqDeliveryData';
import { lockRfqVendors } from './rfqVendors';

export async function freezeVendorRfqOutcomes(tx: Tx, scope: DeliveryScope, quoteId: string) {
  await lockRfqVendors(tx, scope.orgId);
  const [winner] = await tx
    .select({ responseId: sources.responseId })
    .from(sources)
    .where(and(scopeWhere(sources, scope), eq(sources.quoteId, quoteId)));
  const submitted = await tx
    .selectDistinctOn([responses.invitationId], {
      responseId: responses.id,
      invitationId: responses.invitationId,
    })
    .from(responses)
    .where(scopeWhere(responses, scope))
    .orderBy(responses.invitationId, desc(responses.revision));
  if (!submitted.length) return;
  await tx.insert(outcomes).values(
    submitted.map((response): typeof outcomes.$inferInsert => ({
      ...scope,
      ...response,
      outcome: winner?.responseId === response.responseId ? 'selected' : 'declined',
    })),
  );
}
