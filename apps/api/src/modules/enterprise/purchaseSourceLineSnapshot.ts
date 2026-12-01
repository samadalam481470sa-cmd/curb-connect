import { type BidAwardFxConversion, type BidComparisonDetails, type SelectedBidAwardAlternate, PurchaseAwardSource } from '@fieldline/contracts';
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
  selectedAlternates?: SelectedBidAwardAlternate[];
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
  const selected = award.selectedAlternates ?? [];
  const awardedTotal = selected.reduce((sum, line) => sum.plus(line.amountMinor), total);
  if (awardedTotal.lt(1) || awardedTotal.gt(1_000_000_000_000)) {
    throw problem('conflict', 'The awarded total falls outside the supported purchase range.');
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
        conversion.sourceAmountMinor !== awardedTotal.toFixed(0))
      throw problem('conflict', 'The award exchange rate does not match the winning quote.');
    const toUsd = (sourceMinor: number) => {
      const amount = convertBidMinor(sourceMinor, conversion.rate);
      if (amount === null)
        throw problem('conflict', 'The converted line price exceeds the supported purchase range.');
      return amount;
    };
    const totalMinor = toUsd(awardedTotal.toNumber());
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
    const taxMinor = toUsd(total.toNumber()) - budgetRunning;
    sourceRunning = total.toNumber();
    let prior = budgetRunning + taxMinor;
    const alternateAdjustments = selected.map(({ scopeCode, label, amountMinor }) => {
      sourceRunning += amountMinor;
      const converted = toUsd(sourceRunning);
      const delta = converted - prior;
      if (!Number.isSafeInteger(delta))
        throw problem('conflict', 'The converted alternate exceeds the supported purchase range.');
      prior = converted;
      return {
        scopeCode, label, amountMinor: String(delta), sourceAmountMinor: String(amountMinor),
        costCode: award.costCode,
      };
    });
    return PurchaseAwardSource.parse({
      ...identity,
      ...(alternateAdjustments.length && { alternateAdjustments }),
      fxConversion: conversion,
      sourceTaxMinor: String(source.taxMinor),
      lines: convertedLines,
      baseMinor: String(budgetRunning),
      taxMinor: String(taxMinor),
      totalMinor: String(totalMinor),
    });
  }
  return PurchaseAwardSource.parse({
    ...identity,
    ...(selected.length && {
      alternateAdjustments: selected.map(({ scopeCode, label, amountMinor }) => ({
        scopeCode, label, amountMinor: String(amountMinor), costCode: award.costCode,
      })),
    }),
    lines,
    baseMinor: base.toFixed(0),
    taxMinor: String(source.taxMinor),
    totalMinor: awardedTotal.toFixed(0),
  });
}
