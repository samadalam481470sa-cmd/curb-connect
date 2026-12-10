import { z } from 'zod';

const uuid = z.uuid();
export const VendorPerformanceQuery = z
  .object({
    start: z.iso.date(),
    end: z.iso.date(),
    projectIds: z.preprocess(
      (value) => (typeof value === 'string' ? [value] : value),
      z.array(uuid).max(50).optional(),
    ),
    cursor: uuid.optional(),
  })
  .refine(
    ({ start, end }) => {
      const days = (Date.parse(end) - Date.parse(start)) / 86_400_000;
      return days >= 0 && days <= 366;
    },
    { path: ['end'], message: 'Choose an end date within 366 days after the start date.' },
  );

export const VendorPerformance = z.object({
  start: z.iso.date(),
  end: z.iso.date(),
  asOf: z.iso.datetime(),
  nextCursor: uuid.nullable(),
  response: z.object({
    invited: z.number().int().nonnegative(),
    responded: z.number().int().nonnegative(),
    responseRate: z.number().min(0).max(100).nullable(),
    meanResponseMinutes: z.number().int().nonnegative().nullable(),
    facts: z.array(
      z.object({
        deliveryId: uuid,
        projectId: uuid,
        projectName: z.string(),
        packageId: uuid,
        title: z.string(),
        issuedRevision: z.number().int().positive(),
        sentAt: z.iso.datetime(),
        respondedAt: z.iso.datetime().nullable(),
        responseId: uuid.nullable(),
      }),
    ),
  }),
});
