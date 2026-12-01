import { z } from 'zod';

export const PrepareVendorResponseReview = z.strictObject({
  expectedPackageRevision: z.number().int().positive(),
  clientRequestId: z.uuid(),
});
export const VendorResponseReviewReceipt = z.object({
  responseId: z.uuid(),
  quoteId: z.uuid(),
  packageRevision: z.number().int().positive(),
  preparedAt: z.iso.datetime(),
});
