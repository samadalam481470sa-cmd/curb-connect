import { z } from 'zod';

export const SendReviewedRfq = z.strictObject({
  invitationIds: z.array(z.uuid()).min(1).max(50),
  clientRequestId: z.uuid(),
});

export const RfqDeliveryState = z.enum([
  'queued',
  'processing',
  'confirmed',
  'failed',
  'unknown',
  'not_connected',
]);

export const RfqDeliveryReceipt = z.object({
  id: z.uuid(),
  invitationId: z.uuid(),
  issueId: z.uuid(),
  delivery: RfqDeliveryState,
  updatedAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
});

export const RfqDeliveryList = z.object({ items: z.array(RfqDeliveryReceipt) });

export const RfqVendorAccess = z.strictObject({
  token: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
});

export const RfqVendorPacket = z.object({
  reference: z.uuid(),
  issuedAt: z.iso.datetime(),
  dueAt: z.iso.datetime(),
  respondingOpen: z.boolean(),
  allowAlternates: z.boolean(),
  siteVisitRequired: z.boolean(),
  siteVisitWaived: z.boolean(),
  title: z.string(),
  trade: z.string(),
  scope: z.string(),
  documents: z.array(
    z.object({
      versionId: z.uuid(),
      category: z.enum(['plans', 'specifications']),
      title: z.string(),
      filename: z.string(),
      version: z.number().int().positive(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  ),
});

export const RfqOutcomeNotification = z.union([RfqDeliveryState, z.literal('not_requested')]);

export const RfqVendorOutcome = z.object({
  title: z.string(),
  outcome: z.enum(['selected', 'declined']),
  responseRevision: z.number().int().positive(),
  awardedAt: z.iso.datetime(),
});

export const RfqReminderStatus = z.union([RfqDeliveryState, z.literal('skipped')]);
export const RfqReminder = z.object({
  id: z.uuid(),
  invitationId: z.uuid(),
  dueAt: z.iso.datetime(),
  scheduledAt: z.iso.datetime(),
  timezone: z.string(),
  status: RfqReminderStatus,
  updatedAt: z.iso.datetime(),
});
export const RfqReminderList = z.object({ items: z.array(RfqReminder) });

export const ChangeRfqReminderPolicy = z.strictObject({
  enabled: z.boolean(),
  reason: z.string().trim().min(3).max(700),
  expectedRevision: z.number().int().nonnegative(),
  clientRequestId: z.uuid(),
});
export const RfqReminderPolicyRevision = z.object({
  id: z.uuid(),
  revision: z.number().int().positive(),
  enabled: z.boolean(),
  reason: z.string(),
  recordedAt: z.iso.datetime(),
});
export const RfqReminderPolicy = z.object({
  revision: z.number().int().nonnegative(),
  enabled: z.boolean(),
  collecting: z.boolean(),
  history: z.array(RfqReminderPolicyRevision),
});
