import { z } from 'zod';

export const ExtendRfqDeadline = z.strictObject({
  dueAt: z.iso.datetime({ offset: true }),
  reason: z.string().trim().min(5).max(700),
  expectedRevision: z.number().int().nonnegative(),
  clientRequestId: z.uuid(),
});

export const RfqDeadlineExtension = z.object({
  id: z.uuid(),
  revision: z.number().int().positive(),
  previousDueAt: z.iso.datetime(),
  dueAt: z.iso.datetime(),
  reason: z.string(),
  recordedAt: z.iso.datetime(),
});

export const RfqDeadline = z.object({
  originalDueAt: z.iso.datetime(),
  dueAt: z.iso.datetime(),
  revision: z.number().int().nonnegative(),
  collecting: z.boolean(),
  extensions: z.array(RfqDeadlineExtension),
});
