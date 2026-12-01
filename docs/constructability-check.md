# Schedule Quality Report (constructability check)

A read-only constructability check over one job's stored schedule
tasks, dependency links, split-visit phases and RFIs, plus
contractor-entered SOP sequence rules. Ideas only, in Field Pro's own
code and wording. Migration `0142_constructability_sop_rules`,
journal 143 entries.

## Honesty rules

- Every check applied is listed by name with what it tests. The
  built-in catalog (`CONSTRUCTABILITY_CHECKS` in
  `packages/contracts/src/constructability.ts`) is the whole list,
  plus the SOP rules the company entered. There are no hidden rules.
- Every finding cites the stored tasks and entered dates it came
  from. Label-order checks match only entered visit types/titles,
  and their keyword lists are part of the catalog text.
- The check annotates only. Running a report changes no dates, no
  schedule logic, no task status, and no RFI state.
- The executive summary is counts computed from the findings. No
  score is shown, so no formula can be misread.
- RFI matching labels its confidence. Low-confidence matches stay
  unmatched and are listed as unmatched. Matched words are shown.

## 1. Schedule Quality Report entry point

`GET /v1/pm/jobs/:jobId/schedule/quality-report` runs the check for
one job and returns the full report. `GET /v1/pm/schedule/quality-jobs`
feeds the job picker with stored task/open-RFI counts. The web screen
is `/constructability` (Schedule Quality). Permission:
`constructability:read`.

## 2. Constructability check

Hard violations (schedule logic is broken as entered):

- **Successor starts before predecessor finishes** — every
  finish-to-start link (task predecessor plus dependency rows with
  entered lag) must start after the predecessor ends plus the lag.
- **Schedule cycle** — dependency loops, reported from the CPM engine.
- **Later phase started before earlier phase complete** — a
  split-visit phase in progress/complete (or with progress entered)
  while an earlier same-trade phase or linked predecessor is
  incomplete.
- **Company SOP rule violated** — an active entered rule (below).

Soft flags (planning risks to review):

- **Later phase dated before earlier phase ends** (not yet started).
- **Finish work dated before rough work ends** — entered-label order
  (finish/final/trim/punch vs rough), same trade.
- **Pour dated before inspection ends** — entered-label order
  (pour vs inspection/inspect). No inspection task, no finding.
- **Sequenced phase has no predecessor link** — phase 2+ without a
  link to an earlier phase.
- **Past its end date and not complete** — includes late phases.
- **Marked not ready** — with the crew's entered reason.

Findings sort hard-first, then by task start date. Each finding
carries both tasks' entered dates.

## 3. User-entered SOP rules

`schedule_sop_rules` stores rules per company: "before" work must
finish before "after" work starts, plus an entered gap in days
(0 = next day). Each side matches tasks by entered labels only —
trade (case-insensitive equal), visit type (case-insensitive equal),
and/or title text (case-insensitive contains). A side with no matcher
is refused (it would match everything). Rules the user did not enter
are never invented. Inactive rules are listed but not applied. A side
matching no tasks on a job is reported as matching nothing.

CRUD: `GET/POST /v1/pm/schedule/sop-rules`,
`PATCH/DELETE /v1/pm/schedule/sop-rules/:id` (PATCH requires
If-Match with the current revision). Writes need
`constructability:write` (owner/admin/crew_manager).

## 4. Executive summary

Top of the report: tasks checked, hard/soft counts, checks applied,
open/matched RFI counts, and a plain verdict computed from the
counts only ("N hard violations — this schedule cannot be built as
entered…"). No score.

## 5. RFI-at-risk annotation only

Open RFIs (draft/open) are matched to activities by shared entered
words (subject + question vs title + trade + visit type; common words
ignored). High confidence: the activity is on the computed critical
path (zero float) or in the look-ahead window (in progress, or
starting within 21 days). Medium: two or more shared words, neither
critical nor look-ahead. Anything weaker stays unmatched and is
listed. If the schedule has a cycle, no critical path exists and the
report says so. Matching never changes the RFI or the schedule.

## Limits

- No real-browser visual pass yet; verified by code, tests, and
  route matching.
- Database paths are unit-proven locally; integration tests run in
  CI against `TEST_DATABASE_URL`.
- Code on main is not live until a Vercel deploy runs migration
  0142 against the real database.
