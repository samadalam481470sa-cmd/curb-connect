import { BidFxRateSource } from '@fieldline/contracts';
import { dec, PricingDecimal } from '@fieldline/pricing';
import { and, asc, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import { enterpriseBidFxRates as rates } from '../../db/schema/enterpriseBidFx';

export function bidFxSource(row: typeof rates.$inferSelect) {
  return BidFxRateSource.parse({ ...row, rate: dec(row.rate).toFixed() });
}

export function lockBidExchangeRates(tx: Tx, orgId: string) {
  const lock = 'enterprise-bid-fx:' + orgId;
  return tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lock}, 0))`);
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

export function convertBidMinor(amount: number, rate: ReturnType<typeof bidFxSource>) {
  const places = (currency: string) =>
    new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  const precision = places(rate.targetCurrency) - places(rate.sourceCurrency);
  const converted = dec(amount)
    .times(rate.rate)
    .times(dec(10).pow(precision))
    .toDecimalPlaces(0, PricingDecimal.ROUND_HALF_UP);
  return converted.abs().greaterThan(Number.MAX_SAFE_INTEGER) ? null : converted.toNumber();
}
