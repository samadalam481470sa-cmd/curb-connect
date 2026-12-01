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
