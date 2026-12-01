import { z } from 'zod';

const ids = (limit: number) =>
  z
    .array(z.uuid())
    .min(1)
    .max(limit)
    .refine((values) => new Set(values).size === values.length, 'Choose each item once.');
const scopeText = z.string().trim().min(3).max(8000);
export const PublishRfqScopeTemplate = z.strictObject({
  tradeId: z.uuid().nullable(),
  trade: z.string().trim().min(2).max(100),
  name: z.string().trim().min(2).max(180),
  scope: scopeText,
  reason: z.string().trim().min(3).max(700),
  clientRequestId: z.uuid(),
});
export const PublishedRfqScopeTemplate = PublishRfqScopeTemplate.omit({
  reason: true,
  clientRequestId: true,
}).extend({
  id: z.uuid(),
  tradeId: z.uuid(),
  revision: z.number().int().positive(),
  approvedAt: z.iso.datetime(),
});
export const PrepareReviewedRfq = z.strictObject({
  title: z.string().trim().min(2).max(180),
  tradeId: z.uuid(),
  templateRevisionId: z.uuid(),
  scope: scopeText,
  planRevisionIds: ids(30),
  costCodeIds: ids(30),
  dueAt: z.iso.datetime({ offset: true }),
  allowAlternates: z.boolean().optional(),
  siteVisitRequired: z.boolean().optional(),
  autoRemind: z.boolean().optional(),
  clientRequestId: z.uuid(),
});
export const ReviewedRfqDocument = z.object({
  versionId: z.uuid(),
  documentSetId: z.uuid(),
  category: z.enum(['plans', 'specifications']),
  version: z.number().int().positive(),
  title: z.string(),
  filename: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const ReviewedRfqCostCode = z.object({ id: z.uuid(), code: z.string(), label: z.string() });
export const ReviewedRfqDraft = z.object({
  packageId: z.uuid(),
  title: z.string(),
  tradeId: z.uuid(),
  trade: z.string(),
  templateRevisionId: z.uuid(),
  templateName: z.string(),
  templateRevision: z.number().int().positive(),
  templateScope: z.string(),
  scope: z.string(),
  dueAt: z.iso.datetime(),
  allowAlternates: z.boolean(),
  siteVisitRequired: z.boolean(),
  autoRemind: z.boolean(),
  documents: z.array(ReviewedRfqDocument),
  costCodes: z.array(ReviewedRfqCostCode),
  preparedAt: z.iso.datetime(),
  issue: z
    .object({
      id: z.uuid(),
      issuedAt: z.iso.datetime(),
      reason: z.string(),
      packageRevision: z.number().int().positive(),
    })
    .nullable(),
  packageRevision: z.number().int().positive(),
});
export const IssueReviewedRfq = z.strictObject({
  reason: z.string().trim().min(3).max(700),
  clientRequestId: z.uuid(),
});
export const ReviewedRfqOptions = z.object({
  templates: z.array(PublishedRfqScopeTemplate),
  documents: z.array(ReviewedRfqDocument),
  costCodes: z.array(ReviewedRfqCostCode),
});

export const ApproveRfqSiteVisitWaiver = z.strictObject({
  invitationId: z.uuid(),
  packageRevision: z.number().int().positive(),
  reason: z.string().trim().min(3).max(700),
  clientRequestId: z.uuid(),
});

export const RfqSiteVisitWaiver = ApproveRfqSiteVisitWaiver.omit({ clientRequestId: true }).extend({
  id: z.uuid(),
  approvedAt: z.iso.datetime(),
});
export const RfqSiteVisitWaiverList = z.object({ items: z.array(RfqSiteVisitWaiver) });
