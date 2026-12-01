import type {
  BidComparisonDetails,
  BidComparisonUnit,
  BidFxRateSource,
  EnterpriseBidComparison,
} from '@fieldline/contracts';
import { dec, PricingDecimal } from '@fieldline/pricing';
import type { z } from 'zod';

type Details = z.infer<typeof BidComparisonDetails>;
type Comparison = z.infer<typeof EnterpriseBidComparison>;
type Response = Comparison['responses'][number];
type Risk = Response['risks'][number];
type Line = Response['lines'][number];
type Unit = z.infer<typeof BidComparisonUnit>;
type ExchangeRate = z.infer<typeof BidFxRateSource>;
type Group = { normalizedUnit: Line['normalizedUnit']; factor: string; divide?: boolean };
const groups: Record<Unit, Group> = {
  ea: { normalizedUnit: 'ea', factor: '1' },
  in: { normalizedUnit: 'ft', factor: '12', divide: true },
  ft: { normalizedUnit: 'ft', factor: '1' },
  yd: { normalizedUnit: 'ft', factor: '3' },
  m: { normalizedUnit: 'ft', factor: '0.3048', divide: true },
  sq_in: { normalizedUnit: 'sq_ft', factor: '144', divide: true },
  sq_ft: { normalizedUnit: 'sq_ft', factor: '1' },
  sq_yd: { normalizedUnit: 'sq_ft', factor: '9' },
  sq_m: { normalizedUnit: 'sq_ft', factor: '0.09290304', divide: true },
  cu_ft: { normalizedUnit: 'cu_ft', factor: '1' },
  cu_yd: { normalizedUnit: 'cu_ft', factor: '27' },
  cu_m: { normalizedUnit: 'cu_ft', factor: '0.028316846592', divide: true },
};
type Source = {
  id: string;
  vendorName: string;
  createdAt: Date;
  amountMinor: number;
  leadDays: number;
  validThrough: string;
  qualifications: string;
  comparisonDetails: Details | null;
};
function normalize(line: Details['baseLines'][number]): Line {
  const group = groups[line.unit];
  const measure = line.quantity === null ? null : dec(line.quantity);
  const normalized =
    measure === null
      ? null
      : group.divide
        ? measure.dividedBy(group.factor)
        : measure.times(group.factor);
  return {
    ...line,
    normalizedUnit: group.normalizedUnit,
    normalizedQuantity:
      normalized?.toDecimalPlaces(6, PricingDecimal.ROUND_HALF_UP).toFixed() ?? null,
    lineMinor:
      measure !== null && line.unitPriceMinor !== null
        ? measure
            .times(line.unitPriceMinor)
            .toDecimalPlaces(0, PricingDecimal.ROUND_HALF_UP)
            .toFixed(0)
        : null,
  };
}

function convertMinor(amount: number, rate: ExchangeRate) {
  const places = (currency: string) =>
    new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  const precision = places(rate.targetCurrency) - places(rate.sourceCurrency);
  const converted = dec(amount)
    .times(rate.rate)
    .times(dec(10).pow(precision))
    .toDecimalPlaces(0, PricingDecimal.ROUND_HALF_UP);
  return converted.greaterThan(Number.MAX_SAFE_INTEGER) ? null : converted.toNumber();
}

export function compareBidResponses(
  sources: Source[],
  normalizeCurrency: string,
  asOf: string,
  nonresponsive: ReadonlySet<string>,
  exchangeRates: ReadonlyMap<string, ExchangeRate> = new Map(),
): Response[] {
  const normalized = sources.map((source) => ({
    source,
    lines: source.comparisonDetails?.baseLines.map(normalize) ?? [],
  }));
  const scopes = new Map<string, { units: Set<string>; quantities: Set<string> }>();
  for (const { lines } of normalized) {
    for (const line of lines) {
      let scope = scopes.get(line.scopeCode);
      if (!scope) {
        scope = { units: new Set(), quantities: new Set() };
        scopes.set(line.scopeCode, scope);
      }
      scope.units.add(line.normalizedUnit);
      if (line.normalizedQuantity !== null) scope.quantities.add(line.normalizedQuantity);
    }
  }

  return normalized.map(({ source, lines }) => {
    const details = source.comparisonDetails;
    const risks: Risk[] = [];
    const sourceBase = details?.sourceBaseMinor ?? source.amountMinor;
    if (source.validThrough < asOf) risks.push({ code: 'expired' });
    if (nonresponsive.has(source.id)) risks.push({ code: 'nonresponsive' });
    if (!details) risks.push({ code: 'breakdown_missing' });
    const needsConversion = details && details.sourceCurrency !== normalizeCurrency;
    const conversion = needsConversion ? (exchangeRates.get(details.sourceCurrency) ?? null) : null;
    if (needsConversion && !conversion) risks.push({ code: 'currency_unavailable' });
    const convertedBase = conversion ? convertMinor(sourceBase, conversion) : sourceBase;
    const nativeTotal = details?.taxMinor != null ? sourceBase + details.taxMinor : null;
    const convertedTotal =
      nativeTotal !== null && conversion ? convertMinor(nativeTotal, conversion) : nativeTotal;
    if (conversion && (convertedBase === null || (nativeTotal !== null && convertedTotal === null)))
      risks.push({ code: 'currency_out_of_range' });
    if (details?.taxMinor === null) risks.push({ code: 'tax_missing' });
    if (details) {
      const selected = new Map(lines.map((line) => [line.scopeCode, line]));
      for (const [scopeCode, baseline] of scopes) {
        const line = selected.get(scopeCode);
        if (!line) {
          risks.push({ code: 'scope_missing', scopeCode });
          continue;
        }
        if (line.quantity === null) risks.push({ code: 'quantity_missing', scopeCode });
        if (line.unitPriceMinor === null) risks.push({ code: 'unit_price_missing', scopeCode });
        if (baseline.units.size > 1) risks.push({ code: 'scope_unit_mismatch', scopeCode });
        else if (baseline.quantities.size > 1) risks.push({ code: 'quantity_differs', scopeCode });
      }
      for (const alternate of details.alternates) {
        if (alternate.amountMinor === null)
          risks.push({ code: 'alternate_price_missing', scopeCode: alternate.scopeCode });
      }
      if (
        lines.every((line) => line.lineMinor !== null) &&
        lines.reduce((total, line) => total + BigInt(line.lineMinor!), 0n) !== BigInt(sourceBase)
      ) {
        risks.push({ code: 'base_mismatch' });
      }
    }
    const baseAvailable =
      details &&
      risks.every(({ code }) => code === 'tax_missing' || code === 'alternate_price_missing');
    return {
      responseRevisionId: source.id,
      vendorName: source.vendorName,
      receivedAt: source.createdAt.toISOString(),
      sourceCurrency: details?.sourceCurrency ?? null,
      sourceAmountMinor: sourceBase,
      comparableBaseMinor: baseAvailable ? convertedBase : null,
      ...(conversion && { conversion }),
      taxMinor: details?.taxMinor ?? null,
      quoteTotalWithTaxMinor: baseAvailable ? convertedTotal : null,
      leadDays: source.leadDays,
      validThrough: source.validThrough,
      qualifications: source.qualifications,
      lines,
      alternates: details?.alternates ?? [],
      exclusions: details?.exclusions ?? [],
      risks,
    };
  });
}
