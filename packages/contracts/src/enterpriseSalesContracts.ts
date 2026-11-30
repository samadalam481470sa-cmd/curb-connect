import { z } from 'zod';
import { CurrencyCodeSchema } from './common';

const id = z.uuid();
const revision = z.number().int().positive();
const clause = z.string().trim().min(3).max(2000);
const reason = z.string().trim().min(3).max(1000);
const signer = z.object({ id, name: z.string() });
export const ApproveSalesLegalTemplate = z.strictObject({
  name: z.string().trim().min(3).max(180),
  jurisdiction: z.string().trim().min(2).max(160),
  terms: z.array(clause).min(1).max(20),
  approvalReason: reason,
  clientRequestId: id,
});
export const SalesLegalTemplate = ApproveSalesLegalTemplate.omit({ clientRequestId: true }).extend({
  id,
  revision,
  approvedAt: z.iso.datetime(),
});
export const SalesLegalTemplates = z.object({ items: z.array(SalesLegalTemplate) });
export const PrepareSalesContract = z.strictObject({
  proposalId: id,
  acceptedProposalVersionId: id,
  signerIds: z
    .array(id)
    .min(1)
    .max(8)
    .refine((ids) => new Set(ids).size === ids.length, 'Choose each signer once.'),
  templateRevisionId: id,
  clientRequestId: id,
});
export const SalesContractPacket = z.object({
  id,
  number: z.string(),
  revision,
  opportunityId: id,
  proposalId: id,
  acceptedProposalVersionId: id,
  templateRevisionId: id,
  totalMinor: z.number().int().nonnegative(),
  currency: CurrencyCodeSchema,
  signers: z.array(signer),
  preparedAt: z.iso.datetime(),
  status: z.literal('draft'),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const SalesContractPreparation = z.object({
  opportunityId: id,
  opportunityName: z.string(),
  proposal: z
    .object({
      id,
      versionId: id,
      number: z.string(),
      totalMinor: z.number().int().nonnegative(),
      currency: CurrencyCodeSchema,
    })
    .nullable(),
  proposalContactId: id.nullable(),
  eligibleSigners: z.array(signer),
  approvedTemplates: z.array(SalesLegalTemplate),
  current: SalesContractPacket.nullable(),
});

export const SalesContractPacketPage = z.object({
  items: z.array(SalesContractPacket.extend({ opportunityName: z.string() })),
  nextCursor: z.string().nullable(),
});
