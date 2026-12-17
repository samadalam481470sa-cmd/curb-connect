import type { DispatchQuantityBasis, RecordDispatchCompletionReview } from '@fieldline/contracts';
import Decimal from 'decimal.js';
import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { dispatchAcceptedQuantities as quantities } from '../../db/schema/enterpriseDispatchOffer';
import { problem } from '../../http/problem';

export type QuantityBasis = z.infer<typeof DispatchQuantityBasis>;
type Decision = Extract<z.infer<typeof RecordDispatchCompletionReview>, { step: 'decision' }>;
type Scope = { orgId: string; projectId: string };

const canonical = (value: string) => new Decimal(value).toFixed();

export async function remainingDispatchQuantities(tx: Tx, scope: Scope, basis: QuantityBasis) {
  const accepted = await tx
    .select({
      scopeCode: quantities.scopeCode,
      quantity: sql<string>`sum(${quantities.quantity})::text`,
    })
    .from(quantities)
    .where(
      and(
        eq(quantities.orgId, scope.orgId),
        eq(quantities.projectId, scope.projectId),
        eq(quantities.purchaseOrderId, basis.purchaseOrderId),
      ),
    )
    .groupBy(quantities.scopeCode);
  const byCode = new Map(accepted.map(({ scopeCode, quantity }) => [scopeCode, quantity]));
  return basis.lines.map((line) => ({
    ...line,
    remainingQuantity: Decimal.max(
      new Decimal(line.quantity).minus(byCode.get(line.scopeCode) ?? '0'),
      0,
    ).toFixed(),
  }));
}

export async function reviewAcceptedQuantities(
  tx: Tx,
  scope: Scope,
  basis: QuantityBasis | null,
  input: Decision,
) {
  if (input.outcome !== 'accepted' && input.outcome !== 'partially_accepted') return [];
  if (!basis) {
    if (input.outcome === 'partially_accepted')
      throw problem('conflict', 'This work order has no approved measured scope.');
    return [];
  }
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${'dispatch-quantity:' + basis.purchaseOrderId}, 0))`,
  );
  const lines = await remainingDispatchQuantities(tx, scope, basis);
  const requested = new Map(
    input.quantities?.map(({ scopeCode, quantity }) => [scopeCode, canonical(quantity)]),
  );
  if ([...requested.keys()].some((code) => !lines.some(({ scopeCode }) => scopeCode === code)))
    throw problem('validation_failed', 'Enter quantities for the approved scope lines.');
  const measured = lines.map(({ scopeCode, unit, remainingQuantity }) => {
    const quantity =
      input.outcome === 'accepted' ? remainingQuantity : (requested.get(scopeCode) ?? '0');
    if (new Decimal(quantity).gt(remainingQuantity))
      throw problem('validation_failed', 'An accepted quantity exceeds its approved remainder.');
    return { scopeCode, unit, quantity };
  });
  if (input.outcome === 'partially_accepted') {
    if (measured.every(({ quantity }) => quantity === '0'))
      throw problem('validation_failed', 'Record at least one positive accepted quantity.');
    if (measured.every(({ quantity }, index) => quantity === lines[index]?.remainingQuantity))
      throw problem(
        'validation_failed',
        'Full acceptance is required when no measured scope remains.',
      );
  }
  return measured
    .filter(({ quantity }) => quantity !== '0')
    .map((line) => ({
      ...scope,
      ...line,
      purchaseOrderId: basis.purchaseOrderId,
      purchaseOrderRevision: basis.purchaseOrderRevision,
    }));
}

export function samePartialQuantities(
  stored: { scopeCode: string; quantity: string }[],
  requested: Decision['quantities'],
) {
  const nonzero = (requested ?? [])
    .map(({ scopeCode, quantity }) => [scopeCode, canonical(quantity)] as const)
    .filter(([, quantity]) => quantity !== '0');
  const received = new Map(nonzero);
  return (
    stored.length === received.size &&
    stored.every(({ scopeCode, quantity }) => received.get(scopeCode) === canonical(quantity))
  );
}
