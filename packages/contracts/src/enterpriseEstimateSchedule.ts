import { z } from 'zod';
import { EnterpriseEstimateUnit } from './enterpriseEstimates';
import { EnterpriseScheduleDate } from './enterpriseSchedule';

const id = z.uuid();
const task = z.object({
  key: id,
  title: z.string(),
  phase: z.string(),
  predecessorKey: id.nullable(),
  lagDays: z.number().int().nonnegative(),
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().nonnegative(),
});
export const EstimateScheduleChoices = z.object({
  items: z.array(
    z.object({
      id,
      label: z.string(),
      tasks: z.array(task),
      createdAt: z.iso.datetime(),
    }),
  ),
});

const mapping = z.strictObject({
  taskKey: id,
  estimateLineIds: z
    .array(id)
    .min(1)
    .max(50)
    .refine(
      (values) => values.length === new Set(values).size,
      'Select each estimate line once per task.',
    ),
});

export const GenerateEstimateSchedule = z.strictObject({
  templateRevisionId: id,
  plannedStart: EnterpriseScheduleDate,
  mappings: z
    .array(mapping)
    .min(1)
    .max(500)
    .refine(
      (values) => values.length === new Set(values.map((value) => value.taskKey)).size,
      'Map each schedule task once.',
    ),
  clientRequestId: id,
});

export const EstimateScheduleDraft = z.object({
  id,
  estimateRevisionId: id,
  estimateVersion: z.number().int().positive(),
  templateRevisionId: id,
  plannedStart: EnterpriseScheduleDate,
  templateName: z.string(),
  status: z.enum(['draft', 'published']),
  revision: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  publishedAt: z.iso.datetime().nullable(),
  publicationReason: z.string().nullable(),
  tasks: z.array(
    task.extend({
      startOn: EnterpriseScheduleDate,
      endOn: EnterpriseScheduleDate,
      durationDays: z.number().int().positive(),
      sources: z
        .array(
          z.object({
            estimateLineId: id,
            description: z.string(),
            unit: EnterpriseEstimateUnit,
            quantity: z.string().nullable(),
            extendedPriceMinor: z.string().nullable(),
          }),
        )
        .min(1),
    }),
  ),
});
export const EstimateScheduleDrafts = z.object({ items: z.array(EstimateScheduleDraft) });
export const PublishEstimateSchedule = z.strictObject({
  reason: z.string().trim().min(3).max(1000),
  clientRequestId: id,
});
