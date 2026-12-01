import { z } from 'zod';
import { CurrencyCodeSchema } from './common';

const rate = z
  .string()
  .regex(/^\d{1,8}(?:\.\d{1,12})?$/)
  .refine((value) => /[1-9]/.test(value));
const pair = {
  sourceCurrency: CurrencyCodeSchema,
  targetCurrency: CurrencyCodeSchema,
};
export const RecordBidFxRate = z
  .strictObject({
    ...pair,
    effectiveOn: z.iso.date(),
    rate,
    sourceReference: z.string().trim().min(4).max(300),
    approvalReason: z.string().trim().min(5).max(700),
    expectedRevision: z.number().int().nonnegative(),
    clientRequestId: z.uuid(),
  })
  .refine(({ sourceCurrency, targetCurrency }) => sourceCurrency !== targetCurrency, {
    message: 'Choose two different currencies.',
    path: ['targetCurrency'],
  });
export const BidFxRateSource = z.object({
  id: z.uuid(),
  ...pair,
  effectiveOn: z.iso.date(),
  revision: z.number().int().positive(),
  rate,
  sourceReference: z.string(),
});
export const BidFxRate = BidFxRateSource.extend({
  approvalReason: z.string(),
  recordedAt: z.iso.datetime(),
});
export const BidFxRateList = z.object({ items: z.array(BidFxRate) });
