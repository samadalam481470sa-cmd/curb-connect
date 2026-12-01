// Tables owned by the Schedule Quality Report (constructability
// check) in the `projectManagement` module: contractor-entered SOP
// sequence rules. The report itself is computed read-only from stored
// schedule tasks, dependency links and RFIs — nothing about a report
// run is stored, and running one never changes dates, logic, task
// status, or RFI state.
//
//   * schedule_sop_rules: one rule reads "before work must finish
//     before after work starts" (plus an entered gap in days). Each
//     side matches tasks by entered labels only — trade, visit type,
//     and/or title text the contractor typed. A side with every
//     matcher null is refused at the API; a rule whose side matches
//     no tasks on a job is reported as matching nothing, never
//     silently treated as passed or failed.
import { boolean, integer, jsonb, text } from 'drizzle-orm/pg-core';
import type { SopRuleSide } from '@fieldline/contracts';
import { revisionColumn } from './_columns';
import { tenantTable } from './_tenant';

export const scheduleSopRules = tenantTable(
  'schedule_sop_rules',
  {
    name: text('name').notNull(),
    /** Matchers for the work that must finish first (entered labels). */
    beforeSide: jsonb('before_side').$type<SopRuleSide>().notNull(),
    /** Matchers for the work that must wait (entered labels). */
    afterSide: jsonb('after_side').$type<SopRuleSide>().notNull(),
    /** Whole days after "before" ends before "after" may start. 0 = next day. */
    minGapDays: integer('min_gap_days').notNull().default(0),
    active: boolean('active').notNull().default(true),
    note: text('note'),
    revision: revisionColumn(),
  },
  (_t, h) => [h.idx('orgId', 'active')],
);
