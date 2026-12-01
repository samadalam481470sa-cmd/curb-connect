import { z } from 'zod';
import { RfqDeliveryState } from './enterpriseRfqDelivery';

const trade = z.object({ id: z.uuid(), name: z.string() });
const id = z.uuid();
export const InviteEnterpriseVendor = z.strictObject({
  legalName: z.string().trim().min(2).max(180),
  contactEmail: z.email().max(254),
  verificationReference: z.string().trim().min(5).max(300),
  tradeIds: z
    .array(id)
    .min(1)
    .max(30)
    .refine((ids) => new Set(ids).size === ids.length, 'Choose each trade once.'),
  clientRequestId: id,
});
export const VendorOnboardingInvitation = z.object({
  id,
  legalName: z.string(),
  contactEmail: z.email(),
  verificationReference: z.string(),
  trades: z.array(trade),
  invitedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  status: z.enum(['invited', 'expired']),
  profileRevision: z.number().int().positive().nullable().default(null),
  delivery: RfqDeliveryState,
  updatedAt: z.iso.datetime(),
});
export const VendorOnboardingInvitationList = z.object({
  items: z.array(VendorOnboardingInvitation),
});

export const VendorOnboardingAccess = z.strictObject({
  token: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
});
export const VendorOnboardingPacket = z.object({
  legalName: z.string(),
  invitedBy: z.string(),
  trades: z.array(trade),
  expiresAt: z.iso.datetime(),
});

const uniqueIds = z
  .array(z.uuid())
  .min(1)
  .max(30)
  .refine((ids) => new Set(ids).size === ids.length, 'Choose each option once.');
const VendorServiceRegion = z.object({ id, code: z.string(), name: z.string() });
export const VendorProfileContact = z.strictObject({
  name: z.string().trim().min(2).max(120),
  email: z.email().max(254),
  phone: z.string().trim().min(7).max(40).nullable().default(null),
  primary: z.boolean(),
});
export const SubmitVendorOnboardingProfile = VendorOnboardingAccess.extend({
  vendorId: id,
  legalName: z.string().trim().min(2).max(180),
  dba: z.string().trim().min(2).max(180).nullable().default(null),
  contacts: z
    .array(VendorProfileContact)
    .min(1)
    .max(20)
    .refine(
      (contacts) => contacts.filter(({ primary }) => primary).length === 1,
      'Identify one primary contact.',
    )
    .refine(
      (contacts) =>
        new Set(contacts.map(({ email }) => email.toLowerCase())).size === contacts.length,
      'Enter each email once.',
    ),
  tradeIds: uniqueIds,
  regionIds: uniqueIds,
  clientRequestId: id,
});
export const VendorOnboardingProfile = z.object({
  id,
  vendorId: id,
  revision: z.number().int().positive(),
  legalName: z.string(),
  dba: z.string().nullable(),
  contacts: z.array(VendorProfileContact),
  trades: z.array(trade),
  regions: z.array(VendorServiceRegion),
  submittedAt: z.iso.datetime(),
  status: z.literal('submitted'),
});
export const VendorOnboardingProfileWorkspace = z.object({
  vendorId: id,
  legalName: z.string(),
  verifiedEmail: z.email(),
  trades: z.array(trade),
  regions: z.array(VendorServiceRegion),
  profile: VendorOnboardingProfile.nullable(),
});
