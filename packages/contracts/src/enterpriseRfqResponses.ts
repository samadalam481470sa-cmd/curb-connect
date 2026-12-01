import { z } from 'zod';
import { CurrencyCodeSchema } from './common';
import { BidComparisonAlternate, BidComparisonLine } from './enterpriseBidComparison';
import { RfqOutcomeNotification } from './enterpriseRfqDelivery';

export const RFQ_ATTACHMENT_MAX_BYTES = 2 * 1024 * 1024;
export const RFQ_ATTACHMENT_LIMIT = 3;

const price = z.number().int().min(0).max(1_000_000_000_000);
const responseLine = BidComparisonLine.extend({
  quantity: BidComparisonLine.shape.quantity.unwrap(),
  unitPriceMinor: price,
});
const alternates = z
  .array(BidComparisonAlternate)
  .max(30)
  .refine(
    (items) => new Set(items.map(({ scopeCode }) => scopeCode)).size === items.length,
    'Use a distinct alternate code for each entry.',
  );
const textItems = z.array(z.string().trim().min(1).max(400)).max(30);
const AttachmentInput = z.strictObject({
  filename: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/\.pdf$/i, 'Upload a PDF.'),
  contentBase64: z
    .base64()
    .min(4)
    .max(4 * Math.ceil(RFQ_ATTACHMENT_MAX_BYTES / 3)),
});

export const SubmitRfqResponse = z.strictObject({
  token: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  clientRequestId: z.uuid(),
  expectedRevision: z.number().int().nonnegative(),
  currency: CurrencyCodeSchema,
  lines: z
    .array(responseLine)
    .min(1)
    .max(60)
    .refine(
      (lines) => new Set(lines.map(({ scopeCode }) => scopeCode)).size === lines.length,
      'Use a distinct scope code for each line.',
    ),
  taxMinor: price,
  leadTimeDays: z.number().int().min(0).max(3650),
  validUntil: z.iso.date(),
  inclusions: textItems,
  exclusions: textItems,
  alternates: alternates.optional(),
  siteVisitAttended: z.boolean().optional(),
  attachments: z.array(AttachmentInput).max(RFQ_ATTACHMENT_LIMIT),
});

export const RfqResponseAttachment = z.object({
  id: z.uuid(),
  filename: z.string(),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

export const RfqResponse = SubmitRfqResponse.omit({
  token: true,
  clientRequestId: true,
  expectedRevision: true,
  attachments: true,
  siteVisitAttended: true,
}).extend({
  id: z.uuid(),
  revision: z.number().int().positive(),
  receivedAt: z.iso.datetime(),
  subtotalMinor: price,
  alternates: alternates.default([]),
  totalMinor: price,
  siteVisitConfirmation: z.enum(['attended', 'waived']).nullable().optional(),
  attachments: z.array(RfqResponseAttachment),
});
export const RfqResponseList = z.object({ items: z.array(RfqResponse) });

export const ProjectRfqResponse = RfqResponse.extend({
  vendorName: z.string(),
  invitationId: z.uuid(),
  preparedQuoteId: z.uuid().nullable().optional(),
  awardOutcome: z.object({
    decision: z.enum(['selected', 'declined']),
    notification: RfqOutcomeNotification,
    updatedAt: z.iso.datetime().nullable(),
  }).optional(),
});
export const ProjectRfqResponseList = z.object({ items: z.array(ProjectRfqResponse) });
