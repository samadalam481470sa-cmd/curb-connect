// Document engagement tracking (KonstructIQ-inspired, Field Pro's own design): tokenized
// customer view links for invoices, proposals and estimates record when the customer opened
// the document, clicked through from email, and signed it (typed-name attestation). An open
// counts only when it was actually recorded by a view-link visit — email open pixels are
// blocked by many mail clients, so an unrecorded open is never claimed.
import { z } from 'zod';
import {
  CurrencyCodeSchema,
  IsoDateSchema,
  IsoDateTimeSchema,
  MinorUnitsSchema,
  ResourceMetaSchema,
  UuidSchema,
} from './common';

export const ENGAGEMENT_SUBJECT_TYPES = ['invoice', 'proposal', 'estimate'] as const;
export const EngagementSubjectTypeSchema = z.enum(ENGAGEMENT_SUBJECT_TYPES);
export type EngagementSubjectType = z.infer<typeof EngagementSubjectTypeSchema>;

/**
 * What the contractor sees about customer engagement with one document. Null timestamps mean
 * "not recorded" — the UI must say so plainly, never imply the customer saw it.
 */
export const DocumentEngagementSummarySchema = z.object({
  subjectType: EngagementSubjectTypeSchema,
  subjectId: UuidSchema,
  /** Proposal version the link points at; null for invoices and estimates. */
  subjectVersionId: UuidSchema.nullable(),
  firstOpenedAt: IsoDateTimeSchema.nullable(),
  lastOpenedAt: IsoDateTimeSchema.nullable(),
  openCount: z.number().int().nonnegative(),
  firstClickedAt: IsoDateTimeSchema.nullable(),
  lastClickedAt: IsoDateTimeSchema.nullable(),
  clickCount: z.number().int().nonnegative(),
  signedAt: IsoDateTimeSchema.nullable(),
  signerName: z.string().nullable(),
  linkExpiresAt: IsoDateTimeSchema,
  linkRevoked: z.boolean(),
});
export type DocumentEngagementSummary = z.infer<typeof DocumentEngagementSummarySchema>;

/** Returned once when a view link is created or re-issued; the URL carries the secret token. */
export const DocumentViewLinkSchema = z.object({
  engagement: DocumentEngagementSummarySchema,
  url: z.string(),
});
export type DocumentViewLink = z.infer<typeof DocumentViewLinkSchema>;

/** Typed-name signature attestation (same pattern as change orders; no e-sign provider). */
export const TypedSignatureInputSchema = z.object({
  signerName: z.string().trim().min(2).max(200),
  typedSignature: z.string().trim().min(2).max(200),
  consent: z.literal(true),
});
export type TypedSignatureInput = z.infer<typeof TypedSignatureInputSchema>;

/** What the customer's public document page receives after opening a view link. */
export const PublicDocumentSchema = z.object({
  company: z.object({ name: z.string() }),
  subjectType: EngagementSubjectTypeSchema,
  number: z.string(),
  title: z.string(),
  status: z.string(),
  currency: CurrencyCodeSchema,
  totalMinor: MinorUnitsSchema,
  amountPaidMinor: MinorUnitsSchema.nullable(),
  issuedOn: IsoDateSchema.nullable(),
  dueOn: IsoDateSchema.nullable(),
  expiresOn: IsoDateSchema.nullable(),
  recipientName: z.string().nullable(),
  lines: z.array(
    z.object({
      description: z.string(),
      quantity: z.string(),
      unitPriceMinor: MinorUnitsSchema,
      amountMinor: MinorUnitsSchema,
    }),
  ),
  /** Proposal packages/add-ons the customer can see (empty for invoices and estimates). */
  options: z.array(
    z.object({
      id: UuidSchema,
      kind: z.enum(['package', 'add_on']),
      label: z.string(),
      description: z.string().nullable(),
      amountMinor: MinorUnitsSchema,
      isDefault: z.boolean(),
    }),
  ),
  memo: z.string().nullable(),
  /** True while this document can still be signed from the link. */
  signable: z.boolean(),
  signedAt: IsoDateTimeSchema.nullable(),
  signerName: z.string().nullable(),
  expiresAt: IsoDateTimeSchema,
});
export type PublicDocument = z.infer<typeof PublicDocumentSchema>;

// ================================================================ milestone payments

export const MILESTONE_PAYMENT_STATUSES = [
  'planned',
  'due',
  'invoiced',
  'paid',
  'waived',
] as const;
export const MilestonePaymentStatusSchema = z.enum(MILESTONE_PAYMENT_STATUSES);
export type MilestonePaymentStatus = z.infer<typeof MilestonePaymentStatusSchema>;

/**
 * One payment tied to a schedule milestone on a job. Amounts and due dates are
 * contractor-entered; null means not entered yet (shown as "Insufficient data", never $0).
 */
export const MilestonePaymentSchema = ResourceMetaSchema.extend({
  jobId: UuidSchema,
  scheduleTaskId: UuidSchema.nullable(),
  /** Schedule task title at read time; null when unlinked or the task is gone. */
  milestoneTitle: z.string().nullable(),
  title: z.string(),
  amountMinor: MinorUnitsSchema.nullable(),
  currency: CurrencyCodeSchema,
  dueOn: IsoDateSchema.nullable(),
  status: MilestonePaymentStatusSchema,
  drawRequestId: UuidSchema.nullable(),
  progressApplicationId: UuidSchema.nullable(),
  invoiceId: UuidSchema.nullable(),
  paidAt: IsoDateTimeSchema.nullable(),
  note: z.string().nullable(),
  sortOrder: z.number().int(),
});
export type MilestonePayment = z.infer<typeof MilestonePaymentSchema>;

export const MilestonePaymentListSchema = z.object({
  items: z.array(MilestonePaymentSchema),
  /** Sum of entered amounts only; null when no amount has been entered (never invented). */
  enteredTotalMinor: MinorUnitsSchema.nullable(),
  paidTotalMinor: MinorUnitsSchema.nullable(),
  currency: CurrencyCodeSchema,
});
export type MilestonePaymentList = z.infer<typeof MilestonePaymentListSchema>;

export const CreateMilestonePaymentRequestSchema = z.object({
  scheduleTaskId: UuidSchema.nullable().optional(),
  title: z.string().trim().min(1).max(200),
  amountMinor: MinorUnitsSchema.nonnegative().nullable().optional(),
  dueOn: IsoDateSchema.nullable().optional(),
  drawRequestId: UuidSchema.nullable().optional(),
  progressApplicationId: UuidSchema.nullable().optional(),
  invoiceId: UuidSchema.nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});
export type CreateMilestonePaymentRequest = z.infer<typeof CreateMilestonePaymentRequestSchema>;

export const UpdateMilestonePaymentRequestSchema = z.object({
  scheduleTaskId: UuidSchema.nullable().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  amountMinor: MinorUnitsSchema.nonnegative().nullable().optional(),
  dueOn: IsoDateSchema.nullable().optional(),
  status: MilestonePaymentStatusSchema.optional(),
  drawRequestId: UuidSchema.nullable().optional(),
  progressApplicationId: UuidSchema.nullable().optional(),
  invoiceId: UuidSchema.nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
  sortOrder: z.number().int().min(0).max(10000).optional(),
});
export type UpdateMilestonePaymentRequest = z.infer<typeof UpdateMilestonePaymentRequestSchema>;
