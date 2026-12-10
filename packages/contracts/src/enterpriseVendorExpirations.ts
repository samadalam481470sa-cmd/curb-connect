import { z } from 'zod';
import { VendorCredentialType } from './enterpriseVendorCompliance';

export const VendorExpirationRange = z.enum(['expired', '30', '60', '90', 'all']);
export const VendorExpirationsQuery = z.object({
  range: VendorExpirationRange.default('60'),
  cursor: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}\.[0-9a-f-]{36}$/)
    .optional(),
});
export const VendorExpirationsPage = z.object({
  effectiveOn: z.iso.date(),
  nextCursor: z.string().nullable(),
  items: z.array(
    z.object({
      vendorId: z.uuid(),
      legalName: z.string(),
      credentialId: z.uuid(),
      documentType: VendorCredentialType,
      revision: z.number().int().positive(),
      expiresOn: z.iso.date(),
      submittedAt: z.iso.datetime(),
      suspended: z.boolean(),
    }),
  ),
});
