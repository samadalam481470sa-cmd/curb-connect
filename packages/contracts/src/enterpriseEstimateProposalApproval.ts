import { z } from 'zod';
import { CurrencyCodeSchema } from './common';

const paragraph = z.string().trim().min(1).max(700);
const minor = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const ProjectProposalScope = z.strictObject({
  title: z.string().trim().min(1).max(180),
  inclusions: z.array(paragraph).min(1).max(20),
  exclusions: z.array(paragraph).max(20),
  allowances: z.array(z.strictObject({ label: paragraph, amountMinor: minor })).max(20),
});

export const ApproveProjectEstimateProposal = ProjectProposalScope.extend({
  pricingCalculationId: z.uuid(),
  templateRevisionId: z.uuid(),
  approvalReason: z.string().trim().min(3).max(700),
  clientRequestId: z.uuid(),
});

export const ProjectProposalCustomerScope = ProjectProposalScope.extend({
  companyName: z.string().min(1),
  currency: CurrencyCodeSchema,
  scopeMinor: minor,
  taxMinor: minor,
  totalMinor: minor,
  terms: z.array(z.string()),
  paymentTerms: z.array(z.string()),
  taxTreatment: z.string(),
});

export const ProjectProposalApproval = z.object({
  id: z.uuid(),
  estimateVersion: z.number().int().positive(),
  pricingCalculationId: z.uuid(),
  templateRevisionId: z.uuid(),
  scope: ProjectProposalCustomerScope,
  scopeSha256: hash,
  approvalReason: z.string(),
  approvedAt: z.iso.datetime(),
});

export const ProjectProposalApprovalStatus = z.object({
  estimateVersion: z.number().int().positive(),
  pricing: z.object({ id: z.uuid(), currency: CurrencyCodeSchema, totalMinor: minor }).nullable(),
  approved: ProjectProposalApproval.nullable(),
  templates: z.array(z.object({ id: z.uuid(), name: z.string(), revision: z.number().int() })),
});
