# Field app — Things to Do Today, Late Tasks, field extra POs, offline schedule

Field Pro's own implementation of the field-home ideas (today/late task lists,
extra purchase orders from the field, offline schedule). Ideas only — no
third-party code, text, or branding.

## What shipped

### 1. Things to Do Today + Late Tasks (field home, `/field`)

- New API feed `GET /v1/pm/field-tasks` (permission `schedule:read`): open
  schedule tasks across every job in the company, each with job number/title
  and crew name. Optional `?jobId=` filter. Full sync returns open tasks only;
  `?updatedSince=<ISO>` returns every changed task (including newly completed
  ones) plus `serverTime` for offline delta sync — same contract as the other
  synced lists.
- The screen splits tasks with the shared classifier in
  `packages/contracts/src/fieldToday.ts`:
  - **Today** — the task window includes today (`startsOn <= today <= endsOn`)
    and the task is not complete.
  - **Late** — `endsOn` is before today and the task is not complete.
  - Complete and future tasks appear in neither list.
- Day boundaries use **America/Chicago** (`chicagoDateString`), stated in the
  API response (`todayDate`, `timezone`). The device date is never trusted for
  classification.
- Tasks render grouped by job with dates, crew, status, and progress. Crew
  members with `schedule:write` can Start or Complete a task; the write goes
  through the existing offline outbox with the task revision (`If-Match`), so
  a tap with no signal is saved on the device and sent on reconnect.
- EN/ES labels follow the existing field language toggle.

### 2. Extra Purchase Orders from the field

- New API endpoint `POST /v1/requisitions/field-extra` (permission
  `requisition:write`): creates a purchase requisition **and submits it for
  approval in one call**, so one outbox entry replays safely. Approval
  (`/approve`, `/reject`) and conversion to a draft supplier order
  (`/convert`) stay on the existing office flow — a field order never approves
  itself.
- Field form: job picker (offline-cached job list), item rows (name, qty,
  unit, optional price), optional supplier, needed-by date, note. Items and
  prices are contractor-entered only; a blank price stays missing and the
  total covers priced lines only (null when nothing is priced — never $0
  invented).
- Offline: the submit goes through `submitOrQueue`; queued orders show the
  honest "saved on this device" note. "My recent requests" lists the signed-in
  user's requisitions with live status.

### 3. Offline schedule cache

- Today's tasks read through the existing per-org IndexedDB read store
  (`useSyncedList('scheduleTasks', '/v1/pm/field-tasks', 'field-open')`):
  delta-synced when online, saved copy rendered with no signal.
- The screen shows the last-synced time (the stored server watermark), a
  "showing saved copy" note when offline, and the count of changes still
  queued on the device. Queued writes are never shown as sent.
- Classification runs at render time from cached dates, so a task that becomes
  late overnight shows as late even before the next sync.

## No migration

No schema change was needed: the feed reads existing `schedule_tasks` rows and
field extra POs write existing `purchase_requisitions` rows (requester +
audit action `requisition.field_extra_created` mark the field origin). The
migration journal is unchanged.

## Permissions (existing, reused)

- `schedule:read` — view today/late lists.
- `schedule:write` — Start/Complete from the field.
- `requisition:read` / `requisition:write` — view / send field extra POs.
- `requisition:approve` — office approval (unchanged).

## Honest limits

- No real-browser visual pass yet; verified by code, unit tests, and wiring.
- Database paths are integration-tested for CI (`fieldToday.int.test.ts`);
  they need `TEST_DATABASE_URL` and do not run in the build environment.
- Code on main is not live until the Vercel deploy runs.
