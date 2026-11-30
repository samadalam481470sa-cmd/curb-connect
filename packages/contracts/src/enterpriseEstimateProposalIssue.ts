import { z } from 'zod';
import { CurrencyCodeSchema } from './common';
import { ProjectProposalCustomerScope } from './enterpriseEstimateProposalApproval';

export const IssueProjectEstimateProposal = z.strictObject({
  approvalId: z.uuid(),
  recipientId: z.uuid(),
  validUntil: z.iso.date(),
  clientRequestId: z.uuid(),
});
const minor = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const ProjectProposalDeliveryState = z.enum([
  'not_connected',
  'queued',
  'processing',
  'confirmed',
  'failed',
  'unknown',
]);
export const ProjectProposalPacket = z.object({
  id: z.uuid(),
  approvalId: z.uuid(),
  number: z.string(),
  estimateVersion: z.number().int().positive(),
  recipientName: z.string(),
  validUntil: z.iso.date(),
  totalMinor: minor,
  currency: CurrencyCodeSchema,
  pdfSha256: digest,
  issuedAt: z.iso.datetime(),
  acceptedAt: z.iso.datetime().nullable(),
  delivery: ProjectProposalDeliveryState,
  deliveryUpdatedAt: z.iso.datetime(),
  accessUrl: z.url().nullable(),
});
export const ProjectProposalIssueOptions = z.object({
  companyDate: z.iso.date(),
  estimateVersion: z.number().int().positive(),
  approvalId: z.uuid().nullable(),
  recipients: z.array(z.object({ id: z.uuid(), name: z.string() })),
  packet: ProjectProposalPacket.nullable(),
});
export const ProjectProposalGuestAccess = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export const AcceptProjectEstimateProposal = ProjectProposalGuestAccess.extend({
  pdfSha256: digest,
  confirm: z.literal(true),
  clientRequestId: z.uuid(),
});
export const GuestProjectEstimateProposal = z.object({
  number: z.string(),
  recipientName: z.string(),
  scope: ProjectProposalCustomerScope,
  pdfSha256: digest,
  validUntil: z.iso.date(),
  acceptedAt: z.iso.datetime().nullable(),
});
