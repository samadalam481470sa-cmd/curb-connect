import { z } from 'zod';

const id = z.uuid();
export const VendorExpiryWarningLeadDays = [60, 30, 14, 7] as const;
export const VendorExpiryWarningStatus = z.enum(['queued', 'delivered', 'skipped']);
export const SetVendorExpiryWarningPolicy = z.strictObject({
  enabled: z.boolean(),
  reason: z.string().trim().min(5).max(500),
  clientRequestId: id,
});
export const VendorExpiryWarningPolicyRevision = z.object({
  id,
  revision: z.number().int().positive(),
  enabled: z.boolean(),
  reason: z.string(),
  recordedAt: z.iso.datetime(),
});
export const VendorExpiryWarningReceipt = z.object({
  id,
  vendorId: id,
  credentialId: id,
  expiresOn: z.iso.date(),
  leadDays: z.literal(VendorExpiryWarningLeadDays),
  scheduledAt: z.iso.datetime(),
  settledAt: z.iso.datetime().nullable(),
  status: VendorExpiryWarningStatus,
});
export const VendorExpiryWarningPolicy = z.object({
  enabled: z.boolean(),
  inherited: z.boolean(),
  revision: z.number().int().nonnegative(),
  scheduledCount: z.number().int().nonnegative(),
  revisions: z.array(VendorExpiryWarningPolicyRevision),
  warnings: z.array(VendorExpiryWarningReceipt),
});
