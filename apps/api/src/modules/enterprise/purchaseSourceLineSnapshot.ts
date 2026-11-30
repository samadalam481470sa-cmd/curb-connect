import { type BidComparisonDetails, PurchaseAwardSource } from '@fieldline/contracts';
import { dec, PricingDecimal } from '@fieldline/pricing';
import type { z } from 'zod';
import { problem } from '../../http/problem';

type Quote = {
  id: string;
  amountMinor: number;
  comparisonDetails: z.infer<typeof BidComparisonDetails> | null;
};
type Award = {
  id: string;
  approvalId: string;
  costCode: string;
};

export function purchaseSourceLineSnapshot(quote: Quote, award: Award) {
  const source = quote.comparisonDetails;
  if (!source || source.sourceCurrency !== 'USD' || source.taxMinor === null) {
    throw problem(
      'conflict',
      'The winning quote needs complete USD line pricing and a recorded tax amount.',
    );
  }
  let base = dec(0);
  const lines = source.baseLines.map((line) => {
    if (line.quantity === null || line.unitPriceMinor === null) {
      throw problem(
        'conflict',
        'Complete the winning quote quantity and unit price for ' + line.scopeCode + '.',
      );
    }
    const round = dec(line.quantity)
      .times(line.unitPriceMinor)
      .toDecimalPlaces(0, PricingDecimal.ROUND_HALF_UP);
    base = base.plus(round);
    return {
      scopeCode: line.scopeCode,
      label: line.label,
      quantity: line.quantity,
      unit: line.unit,
      unitPriceMinor: String(line.unitPriceMinor),
      extendedMinor: round.toFixed(0),
      costCode: award.costCode,
    };
  });
  const total = base.plus(source.taxMinor);
  if (!base.eq(source.sourceBaseMinor) || !total.eq(quote.amountMinor)) {
    throw problem(
      'conflict',
      'The awarded lines and tax must reconcile to the approved order total.',
    );
  }
  return PurchaseAwardSource.parse({
    awardId: award.id,
    quoteRevisionId: quote.id,
    approvalId: award.approvalId,
    currency: 'USD',
    lines,
    baseMinor: base.toFixed(0),
    taxMinor: String(source.taxMinor),
    totalMinor: total.toFixed(0),
  });
}
