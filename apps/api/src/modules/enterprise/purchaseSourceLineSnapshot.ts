import { type BidAwardFxConversion, type BidComparisonDetails, PurchaseAwardSource } from '@fieldline/contracts';
import { dec, PricingDecimal } from '@fieldline/pricing';
import type { z } from 'zod';
import { problem } from '../../http/problem';
import { convertBidMinor } from './bidFxData';

type Quote = {
  id: string;
  amountMinor: number;
  comparisonDetails: z.infer<typeof BidComparisonDetails> | null;
};
type Award = {
  id: string;
  approvalId: string;
  costCode: string;
  fxConversion?: z.infer<typeof BidAwardFxConversion> | null;
};

export function purchaseSourceLineSnapshot(quote: Quote, award: Award) {
  const source = quote.comparisonDetails;
  const conversion = award.fxConversion;
  if (!source || source.taxMinor === null || (!conversion && source.sourceCurrency !== 'USD')) {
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
  const identity = {
    awardId: award.id,
    quoteRevisionId: quote.id,
    approvalId: award.approvalId,
    currency: 'USD',
  };
  if (conversion) {
    if (source.sourceCurrency !== conversion.rate.sourceCurrency ||
        conversion.rate.targetCurrency !== 'USD' ||
        conversion.sourceAmountMinor !== String(quote.amountMinor))
      throw problem('conflict', 'The award exchange rate does not match the winning quote.');
    const toUsd = (sourceMinor: number) => {
      const amount = convertBidMinor(sourceMinor, conversion.rate);
      if (amount === null)
        throw problem('conflict', 'The converted line price exceeds the supported purchase range.');
      return amount;
    };
    const totalMinor = toUsd(total.toNumber());
    if (String(totalMinor) !== conversion.budgetAmountMinor)
      throw problem('conflict', 'The converted winning quote does not reconcile to the approved award.');
    let sourceRunning = 0;
    let budgetRunning = 0;
    const convertedLines = lines.map((line) => {
      sourceRunning += Number(line.extendedMinor);
      const nextBudget = toUsd(sourceRunning);
      const extendedMinor = nextBudget - budgetRunning;
      budgetRunning = nextBudget;
      return {
        ...line,
        sourceUnitPriceMinor: line.unitPriceMinor,
        sourceExtendedMinor: line.extendedMinor,
        unitPriceMinor: String(toUsd(Number(line.unitPriceMinor))),
        extendedMinor: String(extendedMinor),
      };
    });
    return PurchaseAwardSource.parse({
      ...identity,
      fxConversion: conversion,
      sourceTaxMinor: String(source.taxMinor),
      lines: convertedLines,
      baseMinor: String(budgetRunning),
      taxMinor: String(totalMinor - budgetRunning),
      totalMinor: String(totalMinor),
    });
  }
  return PurchaseAwardSource.parse({
    ...identity,
    lines,
    baseMinor: base.toFixed(0),
    taxMinor: String(source.taxMinor),
    totalMinor: total.toFixed(0),
  });
}
