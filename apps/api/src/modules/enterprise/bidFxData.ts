import { BidFxRateSource } from '@fieldline/contracts';
import { dec } from '@fieldline/pricing';
import { and, asc, desc, eq, inArray, lte } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import { enterpriseBidFxRates as rates } from '../../db/schema/enterpriseBidFx';

export function bidFxSource(row: typeof rates.$inferSelect) {
  return BidFxRateSource.parse({ ...row, rate: dec(row.rate).toFixed() });
}

export async function loadBidFxRates(
  tx: Tx,
  orgId: string,
  sourceCurrencies: string[],
  targetCurrency: string,
  asOf: string,
) {
  const pairs = [...new Set(sourceCurrencies.filter((currency) => currency !== targetCurrency))];
  if (!pairs.length) return new Map<string, ReturnType<typeof bidFxSource>>();
  const found = await tx
    .selectDistinctOn([rates.sourceCurrency])
    .from(rates)
    .where(
      and(
        eq(rates.orgId, orgId),
        eq(rates.targetCurrency, targetCurrency),
        inArray(rates.sourceCurrency, pairs),
        lte(rates.effectiveOn, asOf),
      ),
    )
    .orderBy(asc(rates.sourceCurrency), desc(rates.effectiveOn), desc(rates.revision));
  return new Map(found.map((row) => [row.sourceCurrency, bidFxSource(row)]));
}
