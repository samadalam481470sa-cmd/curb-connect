import { and, desc, eq } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import { enterpriseRfqDeadlineExtensions as extensions } from '../../db/schema/enterpriseRfqDeadlines';

export type RfqDeadlineScope = { orgId: string; projectId: string; packageId: string };

export function rfqDeadlineExtensions(tx: Tx, scope: RfqDeadlineScope) {
  return tx
    .select()
    .from(extensions)
    .where(
      and(
        eq(extensions.orgId, scope.orgId),
        eq(extensions.projectId, scope.projectId),
        eq(extensions.packageId, scope.packageId),
      ),
    )
    .orderBy(desc(extensions.revision));
}

export async function effectiveRfqDeadline(
  tx: Tx,
  scope: RfqDeadlineScope,
  original: { dueAt: Date; dueOn: string },
) {
  const [latest] = await rfqDeadlineExtensions(tx, scope).limit(1);
  return latest ? { dueAt: latest.dueAt, dueOn: latest.dueOn } : original;
}
