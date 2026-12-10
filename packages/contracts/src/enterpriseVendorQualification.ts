import { z } from 'zod';
import { VendorCredentialType } from './enterpriseVendorCompliance';
import { VendorSuspension } from './enterpriseVendorLifecycle';

export const VendorQualificationDecision = z.enum(['approved', 'rejected']);
export const VendorRiskDisposition = z.enum(['acceptable', 'conditions_met', 'unacceptable']);
export const RequiredVendorQualificationCredentials = ['insurance', 'license'] as const;
const id = z.uuid();
const reviewedCredential = z.object({
  credentialId: id,
  uploadId: id,
  type: VendorCredentialType,
  revision: z.number().int().positive(),
  expiresOn: z.iso.date().nullable(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const DecideVendorQualification = z.strictObject({
  vendorId: id,
  qualificationRevisionId: id,
  decision: VendorQualificationDecision,
  note: z.string().trim().min(5).max(1000),
  riskDisposition: VendorRiskDisposition,
  riskReviewReference: z.string().trim().min(5).max(500),
  credentialIds: z
    .array(id)
    .max(4)
    .refine((ids) => new Set(ids).size === ids.length, 'Choose each credential once.'),
  clientRequestId: id,
});
export const VendorQualificationReceipt = z.object({
  id,
  vendorId: id,
  qualificationRevisionId: id,
  revision: z.number().int().positive(),
  decision: VendorQualificationDecision,
  note: z.string(),
  riskDisposition: VendorRiskDisposition,
  riskReviewReference: z.string(),
  reviewedCredentials: z.array(reviewedCredential),
  nextReviewOn: z.iso.date().nullable(),
  decidedByUserId: id,
  decidedAt: z.iso.datetime(),
});
export const VendorQualificationWorkspace = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'review_due', 'suspended', 'archived']),
  suspension: VendorSuspension.nullable().default(null),
  revision: z.number().int().nonnegative(),
  effectiveOn: z.iso.date(),
  legalName: z.string(),
  profile: z
    .object({
      id,
      revision: z.number().int().positive(),
      trades: z.array(z.object({ id, name: z.string() })),
      regions: z.array(z.object({ id, name: z.string(), code: z.string() })),
    })
    .nullable(),
  credentials: z.array(reviewedCredential),
  requiredCredentials: z.array(VendorCredentialType),
  history: z.array(VendorQualificationReceipt),
});

export const EstablishedVendorProfileSummary = z.object({
  vendorId: id,
  company: z.string(),
  legalName: z.string(),
  revision: z.number().int().positive(),
  status: VendorQualificationWorkspace.shape.status,
  trades: z.array(z.object({ id, name: z.string() })),
  regions: z.array(z.object({ id, name: z.string(), code: z.string() })),
  submittedAt: z.iso.datetime(),
  nextReviewOn: z.iso.date().nullable(),
});

export const VendorQualificationDirectory = z.object({
  items: z.array(z.object({ id, legalName: z.string() })),
});

export const VendorDirectoryQuery = z.object({
  search: z.string().trim().min(1).max(120).optional(),
  status: VendorQualificationWorkspace.shape.status.optional(),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export const VendorDirectoryPage = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      legalName: z.string(),
      status: VendorQualificationWorkspace.shape.status,
      profileRevision: z.number().int().positive().nullable(),
      tradeNames: z.array(z.string()),
      regionCodes: z.array(z.string()),
      nextReviewOn: z.iso.date().nullable(),
    }),
  ),
  nextCursor: z.uuid().nullable(),
});
