import { z } from 'zod';

export const SetVendorBiddingInvitationPolicy = z.strictObject({
  enabled: z.boolean(),
  reason: z.string().trim().min(5).max(500),
  clientRequestId: z.uuid(),
});

export const VendorBiddingInvitationPolicyRevision = z.object({
  id: z.uuid(),
  revision: z.number().int().positive(),
  enabled: z.boolean(),
  reason: z.string(),
  recordedAt: z.iso.datetime(),
});

export const VendorBiddingInvitationPolicy = z.object({
  enabled: z.boolean(),
  inherited: z.boolean(),
  revision: z.number().int().nonnegative(),
  queuedInvitations: z.number().int().nonnegative(),
  processingInvitations: z.number().int().nonnegative(),
  revisions: z.array(VendorBiddingInvitationPolicyRevision),
});
