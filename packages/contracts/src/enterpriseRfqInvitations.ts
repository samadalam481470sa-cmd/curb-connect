import { z } from 'zod';

export const ProcurementRegion = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}-[A-Z0-9]{1,3}$/, 'Use a country and subdivision code such as US-TX.');

const uniqueRegions = z
  .array(ProcurementRegion)
  .min(1)
  .max(20)
  .refine((regions) => new Set(regions).size === regions.length, 'Enter each region once.');

export const ApproveRfqVendor = z
  .strictObject({
    vendorId: z.uuid().nullable(),
    name: z.string().trim().min(2).max(180),
    recipientEmail: z.email().max(254).trim().toLowerCase(),
    tradeIds: z
      .array(z.uuid())
      .min(1)
      .max(30)
      .refine((trades) => new Set(trades).size === trades.length, 'Choose each trade once.'),
    regions: uniqueRegions,
    insuranceValidThrough: z.iso.date().nullable(),
    insuranceReviewReference: z.string().trim().max(300),
    invitationConsent: z.boolean(),
    consentReference: z.string().trim().max(300),
    approvalReason: z.string().trim().min(3).max(700),
    clientRequestId: z.uuid(),
  })
  .superRefine((vendor, ctx) => {
    if (vendor.insuranceValidThrough && !vendor.insuranceReviewReference)
      ctx.addIssue({
        code: 'custom',
        path: ['insuranceReviewReference'],
        message: 'Enter the insurance review reference.',
      });
    if (vendor.invitationConsent && !vendor.consentReference)
      ctx.addIssue({
        code: 'custom',
        path: ['consentReference'],
        message: 'Record the source of invitation consent.',
      });
  });

export const ApprovedRfqVendor = z.object({
  vendorId: z.uuid(),
  profileId: z.uuid(),
  revision: z.number().int().positive(),
  name: z.string(),
  recipientEmail: z.email(),
  tradeIds: z.array(z.uuid()),
  regions: z.array(ProcurementRegion),
  insuranceValidThrough: z.iso.date().nullable(),
  insuranceReviewReference: z.string(),
  invitationConsent: z.boolean(),
  consentReference: z.string(),
  reviewedAt: z.iso.datetime(),
});

export const RfqVendorEligibilityReason = z.enum([
  'trade_mismatch',
  'region_mismatch',
  'insurance_missing',
  'insurance_expires_before_due',
  'consent_missing',
  'vendor_suspended',
  'vendor_archived',
  'invitations_disabled',
  'deadline_passed',
  'package_closed',
]);

export const RfqVendorCandidate = ApprovedRfqVendor.extend({
  eligibilityReasons: z.array(RfqVendorEligibilityReason),
  invitationId: z.uuid().nullable(),
});

export const InviteReviewedRfqVendors = z.strictObject({
  region: ProcurementRegion,
  vendorIds: z.array(z.uuid()).min(1).max(50),
  clientRequestId: z.uuid(),
});

export const RfqInvitation = z.object({
  id: z.uuid(),
  vendorId: z.uuid(),
  profileRevision: z.number().int().positive(),
  name: z.string(),
  recipientEmail: z.email(),
  region: ProcurementRegion,
  createdAt: z.iso.datetime(),
});

export const RfqInvitationList = z.object({
  region: ProcurementRegion.nullable(),
  candidates: z.array(RfqVendorCandidate),
  invitations: z.array(RfqInvitation),
});
