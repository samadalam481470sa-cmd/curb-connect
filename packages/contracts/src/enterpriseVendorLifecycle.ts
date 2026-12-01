import { z } from 'zod';

const id = z.uuid();
export const VendorSuspensionReason = z.enum([
  'credential',
  'safety',
  'quality',
  'policy',
  'other',
]);
const submission = z.object({
  vendorId: id,
  reasonCode: VendorSuspensionReason,
  note: z.string().trim().min(5).max(1000),
  remediationPlan: z.string().trim().min(5).max(1000).nullable().default(null),
  reviewAt: z.iso.datetime().nullable().default(null),
});
export const SuspendEnterpriseVendor = submission.extend({ clientRequestId: id }).strict();
export const VendorSuspension = submission.extend({
  id,
  qualificationDecisionId: id,
  suspendedByUserId: id,
  suspendedAt: z.iso.datetime(),
});
