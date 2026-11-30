import { createHash } from 'node:crypto';
import type {
  ProjectEstimatePricingCalculation,
  ProjectEstimatePricingChanges,
  ProjectEstimatePricingInput,
} from '@fieldline/contracts';
import { dec, PricingDecimal } from '@fieldline/pricing';
import type { z } from 'zod';
import { problem } from '../../http/problem';

type Input = z.infer<typeof ProjectEstimatePricingInput>;
type Calculation = z.infer<typeof ProjectEstimatePricingCalculation>;
type CalculatedLine = Calculation['lines'][number];
type RoundEntry = Calculation['rounding'][number];
type EstimateLine = Pick<CalculatedLine, 'id' | 'ordinal' | 'description' | 'unit'> & {
  quantity: string | null;
  unitPriceMinor: number | null;
};

function normalizedPricing(input: Input): Input {
  const pricingMode = input.pricingMode;
  const tax = input.tax;
  return {
    overheadPercent: dec(input.overheadPercent).toFixed(),
    pricingMode:
      pricingMode.kind === 'cost_only'
        ? pricingMode
        : { ...pricingMode, percent: dec(pricingMode.percent).toFixed() },
    tax: tax.kind === 'no_tax' ? tax : { ...tax, percent: dec(tax.percent).toFixed() },
  };
}

export function projectEstimateRecalculation(
  estimate: { id: string; currency: string },
  input: Input,
  sourceLines: EstimateLine[],
): Calculation {
  if (!sourceLines.length) throw problem('validation_failed', 'Add a priced estimate line.');
  const missing = sourceLines.find(
    ({ quantity, unitPriceMinor }) => quantity === null || unitPriceMinor === null,
  );
  if (missing) {
    throw problem(
      'validation_failed',
      'Finish the quantity and unit price for ' + missing.description + '.',
    );
  }

  const pricing = normalizedPricing(input);
  const rounding: RoundEntry[] = [];
  function round(
    operation: RoundEntry['operation'],
    exact: PricingDecimal,
    lineId: string | null = null,
  ) {
    const rounded = exact.toDecimalPlaces(0, PricingDecimal.ROUND_HALF_UP);
    if (!rounded.eq(exact))
      rounding.push({
        operation,
        lineId,
        exactMinor: exact.toFixed(),
        roundedMinor: rounded.toFixed(0),
      });
    return rounded;
  }

  let direct = dec(0);
  const lines = [...sourceLines]
    .sort((a, b) => a.ordinal - b.ordinal)
    .map((source) => {
      const quantity = dec(source.quantity!);
      const rate = dec(source.unitPriceMinor!);
      const exact = quantity.times(rate);
      const extension = round('line_extension', exact, source.id);
      direct = direct.plus(extension);
      return {
        id: source.id,
        ordinal: source.ordinal,
        description: source.description,
        quantity: quantity.toFixed(),
        unit: source.unit,
        unitPriceMinor: rate.toFixed(0),
        exactExtensionMinor: exact.toFixed(),
        extensionMinor: extension.toFixed(0),
      };
    });
  const overhead = round('overhead', direct.times(dec(pricing.overheadPercent).div(100)));
  const basis = direct.plus(overhead);
  let subtotal = basis;
  const mode = pricing.pricingMode;
  if (mode.kind === 'markup') {
    subtotal = round('sell_subtotal', basis.times(dec(mode.percent).div(100).plus(1)));
  } else if (mode.kind === 'target_margin') {
    subtotal = round('sell_subtotal', basis.div(dec(1).minus(dec(mode.percent).div(100))));
  }
  const tax =
    pricing.tax.kind === 'no_tax'
      ? dec(0)
      : round('tax', subtotal.times(dec(pricing.tax.percent).div(100)));
  const calculation = {
    formulaVersion: 1 as const,
    currency: estimate.currency,
    pricing,
    lines,
    rounding,
    totals: {
      directMinor: direct.toFixed(0),
      overheadMinor: overhead.toFixed(0),
      costBasisMinor: basis.toFixed(0),
      markupMinor: subtotal.minus(basis).toFixed(0),
      subtotalMinor: subtotal.toFixed(0),
      taxMinor: tax.toFixed(0),
      totalMinor: subtotal.plus(tax).toFixed(0),
      grossMarginPercent: subtotal.isZero()
        ? null
        : subtotal.minus(basis).div(subtotal).times(100).toDecimalPlaces(4).toFixed(),
    },
  };
  return {
    ...calculation,
    fingerprint: createHash('sha256')
      .update(JSON.stringify([estimate.id, calculation]))
      .digest('hex'),
  };
}

export function projectEstimatePricingChanges(
  before: CalculatedLine[],
  after: CalculatedLine[],
): z.infer<typeof ProjectEstimatePricingChanges> {
  const previous = new Map(before.map((line) => [line.id, line]));
  const changes: z.infer<typeof ProjectEstimatePricingChanges> = [];
  for (const line of after) {
    const prior = previous.get(line.id) ?? null;
    previous.delete(line.id);
    if (!prior || JSON.stringify(prior) !== JSON.stringify(line)) {
      changes.push({
        lineId: line.id,
        change: prior ? 'edited' : 'added',
        before: prior,
        after: line,
      });
    }
  }
  for (const prior of previous.values()) {
    changes.push({ lineId: prior.id, change: 'removed', before: prior, after: null });
  }
  return changes;
}
