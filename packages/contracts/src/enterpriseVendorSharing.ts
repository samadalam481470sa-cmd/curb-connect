import { z } from 'zod';

const id = z.uuid();
export const VendorSharingField = z.enum(['legal_name', 'trades', 'service_regions']);
const fields = z
  .array(VendorSharingField)
  .max(3)
  .refine((items) => new Set(items).size === items.length, 'Choose each field only once.');
export const SetVendorProfileSharing = z.strictObject({
  fields,
  reason: z.string().trim().min(5).max(500),
  clientRequestId: id,
});
export const VendorProfileSharingReceipt = z.object({
  id,
  revision: z.number().int().positive(),
  fields,
  reason: z.string(),
  recordedAt: z.iso.datetime(),
});
export const VendorProfileSharingWorkspace = z.object({
  items: z.array(
    z.object({
      connectionId: id,
      companyName: z.string(),
      partnerName: z.string(),
      effectiveFields: fields,
      receipt: VendorProfileSharingReceipt.nullable(),
      history: z.array(VendorProfileSharingReceipt),
    }),
  ),
});
export const SharedPartnerVendorProfiles = z.object({
  items: z.array(
    z.object({
      id,
      sharedAt: z.iso.datetime(),
      legalName: z.string().optional(),
      trades: z.array(z.string()).optional(),
      serviceRegions: z.array(z.string()).optional(),
    }),
  ),
});
