// Schedule Quality Report contracts (constructability check): a
// read-only check over a job's stored schedule tasks, dependency
// links, split-visit phases and RFIs, plus contractor-entered SOP
// sequence rules stored per company.
//
// Honesty rules, same as the rest of Field Pro:
// - Every check is listed by name with what it tests. There are no
//   hidden rules: the built-in catalog below is the whole list, and
//   SOP rules apply only when the contractor entered them.
// - Every finding cites the stored tasks and dates it came from.
// - The check annotates only. It never changes dates, logic, task
//   status, or RFI state.
// - The summary is counts computed from the findings. No score is
//   shown, so no formula can be misread.
// - RFI matching labels its confidence; low-confidence matches stay
//   unmatched and are listed as unmatched.
import { z } from 'zod';
import { IsoDateSchema, IsoDateTimeSchema, UuidSchema } from './common';

// ---------------------------------------------------------------- checks

export const ConstructabilitySeveritySchema = z.enum(['hard', 'soft']);
export type ConstructabilitySeverity = z.infer<typeof ConstructabilitySeveritySchema>;

export const CONSTRUCTABILITY_SEVERITY_LABELS: Record<ConstructabilitySeverity, string> = {
  hard: 'Hard violation',
  soft: 'Soft flag',
};

export const ConstructabilityCheckIdSchema = z.enum([
  'dependency_overlap',
  'schedule_cycle',
  'phase_started_out_of_sequence',
  'sop_rule_violation',
  'phase_date_order',
  'rough_before_finish',
  'pour_before_inspection',
  'missing_sequence_link',
  'overdue_incomplete',
  'not_ready',
]);
export type ConstructabilityCheckId = z.infer<typeof ConstructabilityCheckIdSchema>;

export interface ConstructabilityCheckInfo {
  id: ConstructabilityCheckId;
  name: string;
  severity: ConstructabilitySeverity;
  /** What the check tests, in plain words. Shown in the report. */
  tests: string;
}

/**
 * The complete built-in check catalog. If a rule is not listed here
 * (or in the company's entered SOP rules), the report does not apply
 * it. Keyword lists for the label-order checks are part of the
 * catalog text so the matching is visible, never hidden.
 */
export const CONSTRUCTABILITY_CHECKS: readonly ConstructabilityCheckInfo[] = [
  {
    id: 'dependency_overlap',
    name: 'Successor starts before predecessor finishes',
    severity: 'hard',
    tests:
      'For every finish-to-start link (the predecessor on the task, plus dependency rows with their entered lag), the successor must start after the predecessor ends plus the lag. A successor that starts on or before that day is a hard violation.',
  },
  {
    id: 'schedule_cycle',
    name: 'Schedule cycle',
    severity: 'hard',
    tests:
      'The dependency graph must not loop back on itself. Tasks stuck in a cycle can never be ordered, so the critical path cannot be computed.',
  },
  {
    id: 'phase_started_out_of_sequence',
    name: 'Later phase started before earlier phase complete',
    severity: 'hard',
    tests:
      'A split-visit phase with a higher sequence number must not be in progress or complete while an earlier phase of the same trade on this job is still incomplete.',
  },
  {
    id: 'sop_rule_violation',
    name: 'Company SOP rule violated',
    severity: 'hard',
    tests:
      'Each active SOP rule your company entered ("before" work must finish before "after" work starts, plus any entered gap days) is tested against the tasks its entered matchers select. Only rules you entered are applied.',
  },
  {
    id: 'phase_date_order',
    name: 'Later phase dated before earlier phase ends',
    severity: 'soft',
    tests:
      'A split-visit phase with a higher sequence number is planned to start on or before the day an earlier phase of the same trade ends. The work has not started yet, so this is a planning flag, not a broken sequence.',
  },
  {
    id: 'rough_before_finish',
    name: 'Finish work dated before rough work ends',
    severity: 'soft',
    tests:
      'Tasks whose entered visit type or title contains a finish word (finish, final, trim, punch) must not start before same-trade tasks whose entered visit type or title contains a rough word (rough) end. Only entered labels are matched.',
  },
  {
    id: 'pour_before_inspection',
    name: 'Pour dated before inspection ends',
    severity: 'soft',
    tests:
      'Tasks whose entered visit type or title contains "pour" must not start before tasks whose entered visit type or title contains "inspection" or "inspect" end on this job. Only entered labels are matched.',
  },
  {
    id: 'missing_sequence_link',
    name: 'Sequenced phase has no predecessor link',
    severity: 'soft',
    tests:
      'A visit with sequence number 2 or higher should link to the earlier phase it follows (predecessor on the task or a dependency row). Without a link, date moves will not carry the sequence with them.',
  },
  {
    id: 'overdue_incomplete',
    name: 'Past its end date and not complete',
    severity: 'soft',
    tests:
      'A task whose entered end date is before today and whose status is not complete. Includes late split-visit phases.',
  },
  {
    id: 'not_ready',
    name: 'Marked not ready',
    severity: 'soft',
    tests:
      'A visit the crew marked not ready, shown with the entered reason so the report explains why that work cannot proceed as scheduled.',
  },
] as const;

/** Entered-label keywords for the rough/finish order check. Visible on purpose. */
export const ROUGH_KEYWORDS = ['rough'] as const;
export const FINISH_KEYWORDS = ['finish', 'final', 'trim', 'punch'] as const;
/** Entered-label keywords for the pour/inspection order check. */
export const POUR_KEYWORDS = ['pour'] as const;
export const INSPECTION_KEYWORDS = ['inspection', 'inspect'] as const;

/** Look-ahead window for RFI-at-risk matching, in days from today. Stated, not hidden. */
export const RFI_LOOKAHEAD_DAYS = 21;

// ---------------------------------------------------------------- findings

export const ConstructabilityFindingSchema = z.object({
  checkId: ConstructabilityCheckIdSchema,
  checkName: z.string(),
  severity: ConstructabilitySeveritySchema,
  /** The activity the finding is about. */
  taskId: UuidSchema,
  taskTitle: z.string(),
  /** The other stored task involved, when the finding is about a pair. */
  relatedTaskId: UuidSchema.nullable(),
  relatedTaskTitle: z.string().nullable(),
  /** The SOP rule involved, when checkId is sop_rule_violation. */
  sopRuleId: UuidSchema.nullable(),
  sopRuleName: z.string().nullable(),
  /** Plain-words reason citing the stored dates/status it came from. */
  reason: z.string(),
  /** Stored dates behind the reason (entered dates, echoed back). */
  taskStartsOn: IsoDateSchema,
  taskEndsOn: IsoDateSchema,
  relatedStartsOn: IsoDateSchema.nullable(),
  relatedEndsOn: IsoDateSchema.nullable(),
});
export type ConstructabilityFinding = z.infer<typeof ConstructabilityFindingSchema>;

// ---------------------------------------------------------------- SOP rules

/**
 * One side of an SOP rule. A task matches when every non-null matcher
 * matches its entered labels: trade (case-insensitive equal), visit
 * type (case-insensitive equal), title contains (case-insensitive).
 * At least one matcher must be entered per side.
 */
export const SopRuleSideSchema = z.object({
  trade: z.string().trim().min(1).max(40).nullable(),
  visitType: z.string().trim().min(1).max(60).nullable(),
  titleContains: z.string().trim().min(1).max(120).nullable(),
});
export type SopRuleSide = z.infer<typeof SopRuleSideSchema>;

export const ScheduleSopRuleSchema = z.object({
  id: UuidSchema,
  name: z.string(),
  before: SopRuleSideSchema,
  after: SopRuleSideSchema,
  /** Whole days that must pass after "before" ends before "after" may start. 0 = next day. */
  minGapDays: z.number().int().min(0),
  active: z.boolean(),
  note: z.string().nullable(),
  revision: z.number().int(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type ScheduleSopRule = z.infer<typeof ScheduleSopRuleSchema>;

export const CreateSopRuleRequestSchema = z.object({
  name: z.string().trim().min(2).max(200),
  before: SopRuleSideSchema,
  after: SopRuleSideSchema,
  minGapDays: z.number().int().min(0).max(3650).default(0),
  active: z.boolean().default(true),
  note: z.string().trim().max(2000).nullable().optional(),
});
export type CreateSopRuleRequest = z.infer<typeof CreateSopRuleRequestSchema>;

export const UpdateSopRuleRequestSchema = z.object({
  name: z.string().trim().min(2).max(200).optional(),
  before: SopRuleSideSchema.optional(),
  after: SopRuleSideSchema.optional(),
  minGapDays: z.number().int().min(0).max(3650).optional(),
  active: z.boolean().optional(),
  note: z.string().trim().max(2000).nullable().optional(),
});
export type UpdateSopRuleRequest = z.infer<typeof UpdateSopRuleRequestSchema>;

export const SopRuleListSchema = z.object({ items: z.array(ScheduleSopRuleSchema) });

/** How one SOP rule fared on this job's schedule. */
export const SopRuleOutcomeSchema = z.object({
  ruleId: UuidSchema,
  ruleName: z.string(),
  active: z.boolean(),
  beforeMatches: z.number().int(),
  afterMatches: z.number().int(),
  violations: z.number().int(),
  /** Plain note, for example when a side matched no tasks on this job. */
  note: z.string().nullable(),
});
export type SopRuleOutcome = z.infer<typeof SopRuleOutcomeSchema>;

// ---------------------------------------------------------------- RFI at risk

export const RfiMatchConfidenceSchema = z.enum(['high', 'medium']);
export type RfiMatchConfidence = z.infer<typeof RfiMatchConfidenceSchema>;

/**
 * One open RFI matched to a schedule activity. Matching is annotation
 * only: it never changes the RFI or the schedule. Confidence is high
 * when the matched activity is on the critical path or in the
 * look-ahead window; medium when the words match but the activity is
 * neither. Weaker matches are not reported as matches at all — those
 * RFIs appear in the unmatched list instead.
 */
export const RfiAtRiskMatchSchema = z.object({
  rfiId: UuidSchema,
  rfiNumber: z.number().int(),
  rfiSubject: z.string(),
  rfiStatus: z.string(),
  rfiDueOn: IsoDateSchema.nullable(),
  taskId: UuidSchema,
  taskTitle: z.string(),
  taskStartsOn: IsoDateSchema,
  taskEndsOn: IsoDateSchema,
  taskStatus: z.string(),
  /** True when the task is on the computed critical path (float 0). */
  onCriticalPath: z.boolean(),
  /** True when the task starts within the look-ahead window or is in progress. */
  inLookahead: z.boolean(),
  confidence: RfiMatchConfidenceSchema,
  /** Shared entered words that produced the match, shown for honesty. */
  matchedWords: z.array(z.string()),
});
export type RfiAtRiskMatch = z.infer<typeof RfiAtRiskMatchSchema>;

export const UnmatchedRfiSchema = z.object({
  rfiId: UuidSchema,
  rfiNumber: z.number().int(),
  rfiSubject: z.string(),
  rfiStatus: z.string(),
  rfiDueOn: IsoDateSchema.nullable(),
});
export type UnmatchedRfi = z.infer<typeof UnmatchedRfiSchema>;

// ---------------------------------------------------------------- report

export const ScheduleQualitySummarySchema = z.object({
  tasksChecked: z.number().int(),
  hardViolations: z.number().int(),
  softFlags: z.number().int(),
  /** Built-in checks applied (the full catalog, every time). */
  builtInChecksApplied: z.number().int(),
  /** Active SOP rules applied. Inactive rules are listed but not applied. */
  sopRulesApplied: z.number().int(),
  openRfis: z.number().int(),
  rfiMatches: z.number().int(),
  /** Plain verdict computed from the counts only. No score is shown. */
  verdict: z.string(),
});
export type ScheduleQualitySummary = z.infer<typeof ScheduleQualitySummarySchema>;

export const ScheduleQualityReportSchema = z.object({
  jobId: UuidSchema,
  jobNumber: z.string(),
  jobTitle: z.string(),
  /** The date the check was run against (America/Chicago). */
  today: IsoDateSchema,
  summary: ScheduleQualitySummarySchema,
  /** Every built-in check applied, with what it tests. No hidden rules. */
  checks: z.array(
    z.object({
      id: ConstructabilityCheckIdSchema,
      name: z.string(),
      severity: ConstructabilitySeveritySchema,
      tests: z.string(),
      findings: z.number().int(),
    }),
  ),
  /** Findings, hard violations first, then earliest task start. */
  findings: z.array(ConstructabilityFindingSchema),
  sopOutcomes: z.array(SopRuleOutcomeSchema),
  rfiMatches: z.array(RfiAtRiskMatchSchema),
  unmatchedRfis: z.array(UnmatchedRfiSchema),
  /** Critical-path state behind the RFI matching, stated plainly. */
  criticalPathNote: z.string(),
  /** Standing guarantee, echoed in every report. */
  annotationOnlyNote: z.string(),
});
export type ScheduleQualityReport = z.infer<typeof ScheduleQualityReportSchema>;

/** A job offered in the Schedule Quality picker, with stored counts. */
export const ScheduleQualityJobOptionSchema = z.object({
  id: UuidSchema,
  number: z.string(),
  title: z.string(),
  taskCount: z.number().int(),
  openRfiCount: z.number().int(),
});
export type ScheduleQualityJobOption = z.infer<typeof ScheduleQualityJobOptionSchema>;

export const ScheduleQualityJobOptionListSchema = z.object({
  items: z.array(ScheduleQualityJobOptionSchema),
});
