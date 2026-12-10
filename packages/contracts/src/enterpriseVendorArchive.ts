import { z } from 'zod';

const id = z.uuid();
const reviewKey = z.string().regex(/^[a-f0-9]{64}$/);
export const VendorArchiveReviewRecord = z.object({
  id,
  kind: z.enum(['assignment', 'ap_invoice', 'purchase_order']),
  label: z.string(),
  state: z.string(),
  revision: z.number().int().positive().nullable(),
});
export const VendorArchive = z.object({
  id,
  vendorId: id,
  reason: z.string(),
  reviewKey,
  reviewedRecords: z.array(VendorArchiveReviewRecord),
  archivedAt: z.iso.datetime(),
});
export const VendorArchiveWorkspace = z.object({
  reviewKey,
  reviewRecords: z.array(VendorArchiveReviewRecord),
  archive: VendorArchive.nullable(),
});
export const ArchiveVendor = z.strictObject({
  vendorId: id,
  reviewKey,
  reviewedOpenWork: z.boolean(),
  reason: z.string().trim().min(5).max(500),
  clientRequestId: id,
});
