import { z } from 'zod';
import { VendorOnboardingAccess } from './enterpriseVendorOnboarding';

export const VENDOR_COMPLIANCE_MAX_BYTES = 4 * 1024 * 1024;
export const VendorCredentialType = z.enum(['insurance', 'license', 'w9', 'safety']);
export const VendorCredentialFileType = z.enum(['application/pdf', 'image/png', 'image/jpeg']);
const id = z.uuid();

export const VendorCredentialAccess = VendorOnboardingAccess.extend({
  token: VendorOnboardingAccess.shape.token.nullable().default(null),
});
export const EstablishedVendorDirectory = z.object({
  items: z.array(z.object({ id, legalName: z.string(), company: z.string() })),
});
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const StageVendorCredentialUpload = VendorCredentialAccess.extend({
  filename: z.string().min(1).max(180),
  contentBase64: z
    .string()
    .min(4)
    .max(4 * Math.ceil(VENDOR_COMPLIANCE_MAX_BYTES / 3)),
  clientRequestId: id,
});
export const VendorCredentialUpload = z.object({
  id,
  filename: z.string(),
  contentType: VendorCredentialFileType,
  bytes: z.number().int().positive(),
  sha256,
  scannedAt: z.iso.datetime(),
});
export const SubmitVendorCredential = VendorCredentialAccess.extend({
  vendorId: id,
  uploadId: id,
  documentType: VendorCredentialType,
  expiresOn: z.iso.date().nullable().default(null),
  clientRequestId: id,
});
export const RenewVendorCredential = SubmitVendorCredential.extend({
  credentialId: id.nullable().default(null),
  expiresOn: z.iso.date(),
});
export const VendorCredentialReceipt = z.object({
  id,
  vendorId: id,
  documentType: VendorCredentialType,
  revision: z.number().int().positive(),
  expiresOn: z.iso.date().nullable(),
  renewal: z.boolean().default(false),
  renewalOfId: id.nullable().default(null),
  file: VendorCredentialUpload,
  createdAt: z.iso.datetime(),
  status: z.literal('awaiting_review'),
});
export const VendorCredentialList = z.object({ items: z.array(VendorCredentialReceipt) });
