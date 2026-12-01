# HVAC split visits

One trade's work on a house or job split into phased visits — for example HVAC
rough-in, then start-up — as separate work orders on the same job, so crews only
see their phase and a house that is not ready never wastes a trip.

## How it works

Visits are the existing schedule tasks with three contractor-entered labels
added. There is no second task system.

- **Trade** — free-text label the contractor enters (for example `hvac`).
  Trades group case-insensitively, so `HVAC` and `hvac` sequence together.
- **Visit type** — the phase name the contractor defines (for example
  `Rough-in`, `Start-up`). A task with a visit type is a split visit; a task
  without one behaves exactly as before.
- **Phase number** (`visitSequence`) — the order of the phases within the
  trade on the job (1 = first). One phase number per trade per job; a
  duplicate is refused with a plain reason.

## Phase sequencing (server-enforced)

A later phase cannot **start** until the earlier phase on the same job is
marked complete. Starting means moving to `in_progress` or `complete`, or
entering progress above 0 — on create and on update. Planning a future phase
(not started, 0%) is always allowed. The refusal names the blocking phase in
plain words, for example: `"Start-up" cannot start until "Rough-in" is marked
complete.`

Blocking is read from real task state only: an incomplete same-trade visit
with a lower phase number, or the task's incomplete predecessor link. Every
task response carries `blockedByVisitId` / `blockedByVisitLabel` so screens
show what a visit is waiting on, and `latePhase` when a visit's planned end
date has passed incomplete (America/Chicago date).

## Readiness flag

A crew marks a visit **not ready** with a required reason
(`POST /pm/schedule/tasks/:id/not-ready`). New dates are optional and always
entered — never guessed. When dates change, the previous dates stay on the
row (`rescheduledFromStartsOn` / `rescheduledFromEndsOn`) and in the audit
log, so before/after is always visible. `POST .../reschedule` moves dates
without touching readiness. `POST .../ready` clears the flag.

The not-ready response (and `GET /pm/schedule/next-ready`) offers the crew's
next ready work: open, ready, unblocked tasks soonest-end first — so the crew
goes to the next ready job instead of a wasted trip.

## Where visits show up

- **Project Management → Schedule**: create visits with trade / visit type /
  phase number; mark not ready, mark ready, or reschedule inline.
- **Field home → Things to Do Today**: visit badges, waiting-on and
  late-phase flags, not-ready marking through the offline outbox (saved on
  this device with no signal, sent on reconnect), and a visit-type filter so
  each crew sees only its phase.
- **Crew Board**: open split visits across every job with readiness and
  blocking state, a visit-type filter, and late-phase warnings when a phase
  passes its planned window incomplete.

## API

- `POST /v1/pm/jobs/:jobId/schedule/tasks` — accepts `trade`, `visitType`,
  `visitSequence`.
- `PATCH /v1/pm/schedule/tasks/:id` — same fields; sequencing enforced.
- `POST /v1/pm/schedule/tasks/:id/not-ready` — `{ reason, newStartsOn?, newEndsOn? }`.
- `POST /v1/pm/schedule/tasks/:id/ready`
- `POST /v1/pm/schedule/tasks/:id/reschedule` — `{ startsOn, endsOn, reason? }`.
- `GET /v1/pm/schedule/next-ready?crewId=&excludeTaskId=&limit=`
- `GET /v1/pm/jobs/:jobId/schedule?visitType=&trade=` and
  `GET /v1/pm/field-tasks?visitType=&trade=&crewId=` — filtered visit lists.

Permissions reuse `schedule:read` / `schedule:write`. Migration
`0139_hvac_split_visits` adds the columns to `schedule_tasks`; existing tasks
keep null labels and are unchanged.

## Honest limits

- Readiness and dates are entered by people. Nothing here detects site
  conditions, guesses a new date, or moves work on its own.
- Sequencing blocks starting a phase early; it does not reschedule anything
  automatically. The crew board warns about late phases; a person decides
  what to do.
- Database-backed paths are proven by unit tests plus CI integration tests
  (`visits.int.test.ts`) until the Vercel deploy runs migration 0139 against
  the real database. No real-browser visual pass has been run on the new
  controls yet.
