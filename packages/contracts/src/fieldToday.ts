// Field "Things to Do Today" + "Late Tasks" contracts. The field home reads open
// schedule tasks across every job (GET /pm/field-tasks, delta-synced for offline
// use) and splits them into today's work and late work. Day boundaries are
// America/Chicago — the timezone the crews work in — never the device's UTC date.
// Late means the task's end date is before today and the task is not complete.
// Nothing here invents dates or progress: classification uses only the entered
// start/end dates and status.
import { z } from 'zod';
import { UuidSchema } from './common';

export const FIELD_TIMEZONE = 'America/Chicago' as const;

export const FieldTaskStatusSchema = z.enum(['not_started', 'in_progress', 'complete', 'on_hold']);

export const FieldTaskSchema = z.object({
  id: UuidSchema,
  jobId: UuidSchema,
  jobNumber: z.string(),
  jobTitle: z.string(),
  title: z.string(),
  startsOn: z.string(),
  endsOn: z.string(),
  status: FieldTaskStatusSchema,
  progressPercent: z.number().int().min(0).max(100),
  crewId: UuidSchema.nullable(),
  crewName: z.string().nullable(),
  costCode: z.string().nullable(),
  assigneeDisplayName: z.string().nullable(),
  notes: z.string().nullable(),
  revision: z.number().int(),
  updatedAt: z.string(),
  // Split-visit fields (see scheduleVisits.ts). Optional so task copies saved
  // on a device before this shipped still parse; the server always sends them.
  trade: z.string().nullable().optional(),
  visitType: z.string().nullable().optional(),
  visitSequence: z.number().int().min(1).nullable().optional(),
  readinessStatus: z.enum(['ready', 'not_ready']).optional(),
  notReadyReason: z.string().nullable().optional(),
  blockedByVisitId: UuidSchema.nullable().optional(),
  blockedByVisitLabel: z.string().nullable().optional(),
  latePhase: z.boolean().optional(),
});
export type FieldTask = z.infer<typeof FieldTaskSchema>;

export const FieldTasksResponseSchema = z.object({
  items: z.array(FieldTaskSchema),
  deletedIds: z.array(z.string()).default([]),
  serverTime: z.string(),
  /** Today's date in America/Chicago when the server answered (YYYY-MM-DD). */
  todayDate: z.string(),
  timezone: z.literal(FIELD_TIMEZONE),
});
export type FieldTasksResponse = z.infer<typeof FieldTasksResponseSchema>;

/** Today's calendar date in America/Chicago for the given instant (YYYY-MM-DD). */
export function chicagoDateString(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: FIELD_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export interface FieldTaskBuckets {
  /** Tasks whose window includes today and are not complete. */
  today: FieldTask[];
  /** Tasks past their end date and not complete. */
  late: FieldTask[];
}

const byEndThenTitle = (a: FieldTask, b: FieldTask) =>
  a.endsOn.localeCompare(b.endsOn) || a.title.localeCompare(b.title);

/**
 * Split open tasks into today's work and late work for one Chicago date.
 * Complete tasks appear in neither bucket. Future tasks appear in neither
 * bucket either — the field home shows today and late only.
 */
export function classifyFieldTasks(tasks: readonly FieldTask[], todayIso: string): FieldTaskBuckets {
  const today: FieldTask[] = [];
  const late: FieldTask[] = [];
  for (const task of tasks) {
    if (task.status === 'complete') continue;
    if (task.endsOn < todayIso) late.push(task);
    else if (task.startsOn <= todayIso) today.push(task);
  }
  today.sort(byEndThenTitle);
  late.sort(byEndThenTitle);
  return { today, late };
}

export interface FieldTaskJobGroup {
  jobId: string;
  jobNumber: string;
  jobTitle: string;
  tasks: FieldTask[];
}

/** Group tasks by job, jobs ordered by number then title, tasks kept in input order. */
export function groupFieldTasksByJob(tasks: readonly FieldTask[]): FieldTaskJobGroup[] {
  const groups = new Map<string, FieldTaskJobGroup>();
  for (const task of tasks) {
    const group = groups.get(task.jobId) ?? {
      jobId: task.jobId,
      jobNumber: task.jobNumber,
      jobTitle: task.jobTitle,
      tasks: [],
    };
    group.tasks.push(task);
    groups.set(task.jobId, group);
  }
  return [...groups.values()].sort(
    (a, b) => a.jobNumber.localeCompare(b.jobNumber) || a.jobTitle.localeCompare(b.jobTitle),
  );
}
