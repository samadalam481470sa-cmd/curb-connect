# Drywall Materials

Drywall material estimating, job-site inventory, delivery timing, and a
completion-to-draft-invoice link. Ideas only, in Field Pro's own code and
wording. Migration `0141_drywall_materials`, journal 142 entries.

## Honesty rules

- Every quantity is contractor-entered or computed from entered
  quantities and stored geometry. A blank input stays missing and is
  named as missing — never defaulted, never shown as zero.
- Every coverage rate, sheet size, piece length, spacing, waste percent
  and price is an entered assumption stored on the estimate.
- Inventory "ordered" comes only from stored purchase-order lines;
  "on-site" only from entered receipts; "still needed" is null whenever
  an input it needs is missing. Units are never converted silently.
- Delivery dates come from the stored schedule or entered dates.
  Conflicts are flagged in plain words, never auto-rescheduled.
- Completion creates a **draft** invoice only. Sending stays on the
  existing mailer-gated invoice flow. Blank prices stay missing and
  block completion with the missing input named.

## 1. Material estimator

`POST /v1/drywall/estimates` builds an estimate for one job from:

- **House Studio rooms** on the linked house (or the job's house):
  wall area = room perimeter × entered wall height; ceiling area =
  room floor area when ceilings are included.
- **Plan-takeoff measurements** (active only): area measurements add
  to board area, length measurements add to wall length. Measurements
  with no quantity (uncalibrated sheet) never count and are named.

Computed lines, each rounded up to whole units with the exact value
kept for transparency:

- Board sheets = board area × (1 + waste) ÷ entered sheet size.
- Joint compound units = board area × (1 + waste) ÷ entered coverage.
- Framing pieces = wall length × (1 + waste) ÷ entered piece length
  (entered stud spacing is recorded on the line basis).

Waste applies only when entered. Line totals use entered unit prices
only. `PATCH /v1/drywall/estimates/:id` updates assumptions and
recomputes from a refreshed source snapshot. Completed estimates
cannot change.

## 2. Inventory by job site

`GET /v1/drywall/estimates/:id/inventory` returns, per material:

- **Needed** — the estimate quantity (null when incomplete).
- **Ordered** — stored `supplier_orders` lines for the job matched by
  plain keywords (board/drywall/gypsum, compound/joint/mud,
  framing/stud/track) **and** the same unit as the estimate.
- **On site** — sum of entered receipts
  (`POST /v1/drywall/estimates/:id/receipts`) in the estimate unit.
- **Still needed** — needed − on-site (never negative, null when
  needed is unknown).

PO lines that match no material, or match in a different unit, are
listed under "PO lines not counted" with a plain note. Nothing is
hidden and nothing is converted.

## 3. Delivery timing

`POST /v1/drywall/estimates/:id/deliveries` plans a delivery with an
entered date, materials, and an optional link to a stored schedule
task (`GET .../schedule-tasks` lists the job's tasks). Multiple
deliveries per estimate are supported for larger jobs.

Flags are computed on read from stored dates:

- Planned before the linked task starts.
- Planned after the linked task ends.
- Task already completed but delivery still planned.
- No task linked (timing cannot be checked).

`PATCH /v1/drywall/deliveries/:id` updates the entered date, link,
materials, or delivered/cancelled state. Dates are never moved
automatically.

## 4. Completion to draft invoice

`POST /v1/drywall/estimates/:id/complete` (requires `drywall:write`
and `invoice:write`):

- Refuses with the missing inputs named while any line quantity or
  price is missing.
- Creates exactly one draft invoice (same `INV-YYYY-NNNN` numbering)
  with one line per material, tied to the job, and naming the original
  purchase order in the memo when one is linked.
- Re-completing returns the existing invoice (`created: false`) — it
  never creates a second one.
- The invoice is a draft. Review and send it from Billing; email
  delivery stays mailer-gated.

## Permissions

- `drywall:read` — all roles.
- `drywall:write` — owner, admin, estimator, crew manager, finance.
- Completion additionally requires `invoice:write`.

## Limits

- No browser visual pass yet; verified by code, unit tests, and route
  wiring.
- Database paths are unit-proven only until the Vercel deploy runs
  migration 0141 against the real database. Integration tests in
  `drywall.int.test.ts` run in CI against `TEST_DATABASE_URL`.
- PO-line matching is keyword + unit based by design; free-text PO
  labels that use other words show as unmatched rather than guessed.
