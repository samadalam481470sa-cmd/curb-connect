import { z } from 'zod';
import { RfqVendorAccess } from './enterpriseRfqDelivery';

const message = z.string().trim().min(3).max(4000);
const privateQuestion = z.strictObject({
  visibility: z.literal('private'),
  invitationId: z.uuid(),
  responseId: z.uuid().nullable(),
  question: message,
  clientRequestId: z.uuid(),
});
const sharedQuestion = z.strictObject({
  visibility: z.literal('all'),
  question: message,
  reviewReason: z.string().trim().min(3).max(700),
  confirmedVendorNeutral: z.literal(true),
  clientRequestId: z.uuid(),
});
export const RequestRfqClarification = z.discriminatedUnion('visibility', [
  privateQuestion,
  sharedQuestion,
]);
export const ReplyToRfqClarification = z.strictObject({
  message,
  clientRequestId: z.uuid(),
  expectedRevision: z.number().int().positive(),
});
export const AskPrivateRfqQuestion = z.strictObject({
  ...RfqVendorAccess.shape,
  clientRequestId: z.uuid(),
  question: message,
  responseId: z.uuid().nullable().default(null),
});
export const RfqVendorClarificationReply = ReplyToRfqClarification.extend(RfqVendorAccess.shape);
export const RfqClarificationMessage = z.object({
  id: z.uuid(),
  revision: z.number().int().min(2),
  author: z.enum(['buyer', 'vendor']),
  message,
  createdAt: z.iso.datetime(),
});
export const RfqClarificationThread = z.object({
  id: z.uuid(),
  visibility: z.enum(['private', 'all']),
  askedBy: z.enum(['buyer', 'vendor']),
  question: message,
  revision: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  replies: z.array(RfqClarificationMessage),
});
export const BuyerRfqClarification = RfqClarificationThread.extend({
  invitationId: z.uuid().nullable(),
  vendorName: z.string().nullable(),
  responseId: z.uuid().nullable(),
  reviewReason: z.string().nullable(),
});
export const RfqClarificationList = z.object({ items: z.array(RfqClarificationThread) });
export const BuyerRfqClarificationList = z.object({ items: z.array(BuyerRfqClarification) });
