# Steel Framing Production

Steel framing production for Field Pro: frame tracking, a production
dashboard, capacity-aware rescheduling, material forecasting, load
manifests with signed delivery dockets, and gated machine monitoring.
Built in Field Pro's own code and wording. Migration
`0137_steel_framing_production`.

## What it does

### 1. Frame tracking (`steel_frames`)

Every frame/panel on a job moves through five stages:
`not_fabricated -> fabricated -> loaded -> delivered -> installed`.
Forward moves to any later stage are allowed; moving backward is allowed
only one step (a correction). Each stage stamps its timestamp.

- Frames link to a job (required), a land-management house, a House
  Studio plan, and a PM schedule task — all optional except the job.
- Steel quantities are contractor-entered pounds (`planned_steel_lb`,
  `produced_steel_lb`). Blank stays blank and shows as "Not entered".
  Quantity progress is computed only when both sides are entered;
  otherwise it shows as insufficient data. Stage progress (0/25/50/75/100)
  is always available.
- The frame list is status-colored by stage. The house-model overlay
  endpoint (`GET /v1/steel-framing/houses/:studioHouseId/overlay`) groups
  a plan's frames by stage with the same colors, so the existing 3D house
  model can tint frames by production stage. Frames carry an entered
  `positionLabel` (room/level) for placement.

### 2. Production dashboard

`GET /v1/steel-framing/dashboard` returns:

- Jobs by production status (no frames / in production / complete,
  derived from frame stages) with planned vs produced steel sums over
  entered quantities only, plus counts of frames missing each quantity.
- Frames by stage.
- Output by day and by week (Monday-start) from entered production logs
  only. A log without a quantity counts as a log without a quantity —
  output is never invented.

Production logs (`steel_production_logs`) are entered per day, per job,
optionally per frame, with steel produced, frames completed, crew and
machine name.

### 3. Auto-reschedule

`POST /v1/steel-framing/reschedule/preview` rebuilds the production
schedule after a builder moves one frame's planned date:

- Frames keep their relative order and are placed on the earliest day
  where both their crew and machine still have entered daily capacity.
  Crew capacity comes from `crews.capacity_per_day`; machine capacity
  from the machine registry. A crew or machine with no entered capacity
  is named as a missing input and that constraint is not enforced.
- Every change lists before/after dates, shift days, and the reason in
  plain words. A linked PM schedule task shifts by the same number of
  days (duration preserved), and tasks on the job's critical path are
  flagged using the existing CPM engine
  (`projectManagement/criticalPath.ts`).
- Nothing is applied by preview. `POST /v1/steel-framing/reschedule/apply`
  requires `confirm: true`, re-runs the preview server-side, applies
  exactly those changes, and writes an audit entry per moved frame.
  Committed dates are never changed silently.

### 4. Material forecasting

`POST /v1/steel-framing/forecasts` saves a forecast run for a job:

- Booked-work line: total planned steel across the job's frames, with
  frames missing a planned quantity counted and named.
- Takeoff lines (when a plan takeoff project is given): active
  measurements on steel/framing trades with an assembly contribute
  `quantity x qtyPerUnit x (1 + waste)`, grouped by material and unit.
  Waste comes from the assembly line when entered, else the forecast's
  entered waste, else no waste factor and the gap is named.
  Measurements without a quantity (uncalibrated sheet) contribute
  nothing and are named.
- `orderBy = neededBy - leadTimeDays`, computed only when both are
  entered. Lead time and waste are contractor-entered; missing inputs
  are listed on the run.

### 5. Load manifests + delivery dockets

`steel_manifests` + `steel_manifest_frames`: a per-truck manifest with
driver, planned date, fleet truck, frames, and delivery photo references
(from the existing media/upload flow). Frames must belong to the same
job and be fabricated or later — anything else is refused with the
frame names listed.

Signing (`POST /v1/steel-framing/manifests/:id/sign`) is a typed-name
attestation (same pattern as change orders): the typed signature must
match the signer name, and a SHA-256 of the exact docket terms is
stored. With `advanceFrames: true`, loaded frames on the manifest move
to delivered. A signed docket cannot change status or take more frames.

### 6. Machine monitoring (gated)

`steel_machines` is a registry: name, kind, entered daily capacity.
`connection_state` stays `not_connected` — no roll-former feed is
connected, so:

- `GET /v1/steel-framing/machines/status` reports the honest
  not-connected state and names what the owner must connect.
- `POST /v1/steel-framing/machines/:id/telemetry` accepts nothing and
  records nothing while not connected. No readings are simulated, ever.

## Permissions

- `steel:read` — all roles.
- `steel:write` — owner, admin, estimator, crew manager, finance.
- `steel:manage` — owner, admin (machine registry).

## API surface (`/v1/steel-framing`)

- `GET /jobs` — job picker with frame counts.
- `GET|POST /frames`, `GET|PATCH|DELETE /frames/:frameId`.
- `GET /houses/:studioHouseId/overlay` — frames by stage for a plan.
- `GET /dashboard` — jobs, frames by stage, output by day/week.
- `GET|POST /production-logs`, `PATCH|DELETE /production-logs/:logId`.
- `POST /reschedule/preview`, `POST /reschedule/apply`.
- `GET|POST /forecasts`, `GET /forecasts/:forecastId`.
- `GET|POST /manifests`, `GET|PATCH /manifests/:manifestId`,
  `POST /manifests/:manifestId/frames`, `POST /manifests/:manifestId/sign`.
- `GET /machines`, `GET /machines/status`, `POST /machines`,
  `PATCH /machines/:machineId`, `POST /machines/:machineId/telemetry`.

Web UI: `/steel-framing` (Operations → Orders & bids).

## Honest limits

- No browser visual pass has been run on the new screen; wiring is
  verified by unit tests and route registration checks.
- Database paths are proven by unit tests; integration tests
  (`steelFraming.int.test.ts`) run in CI against `TEST_DATABASE_URL`.
- Migration 0137 reaches users only on the next Vercel deploy.
- Machine monitoring needs a real roll-former feed (vendor API
  credentials or a device gateway) before any live reading can appear.
- The 3D overlay is a data hook (frames by stage with colors and entered
  position labels) into the existing house model; it does not rebuild
  the 3D renderer.
