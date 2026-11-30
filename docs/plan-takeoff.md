# Plan takeoff (measure on the plan)

Plan-to-Bid can now measure directly on the plan PDF: open a plan set,
calibrate each sheet's scale, trace areas, lengths and counts on the
drawing, and send those quantities into takeoff lines. The concept follows
browser-based plan-takeoff tools (e.g. the OpenTakeoff project); the
implementation is Field Pro's own TypeScript, written from scratch —
no code, text or assets were taken from any other project.

Shipped in migration `0114_plan_takeoff` (tables `plan_takeoff_projects`,
`plan_takeoff_sheets`, `plan_takeoff_measurements`,
`plan_takeoff_assemblies`). Routes live under `/v1/plan-to-bid/takeoff` and
use the same RBAC as Plan-to-Bid (`estimate:read` / `estimate:write`).

## The flow

1. **Upload a plan PDF** (up to 8 MB) in the "Measure on the plan" section
   of Plan-to-Bid. The file is stored through the existing storage layer;
   each PDF page becomes a sheet with its own size and rotation.
2. **Calibrate each sheet** before measuring:
   - *Two-point*: click the two ends of a dimension whose real length you
     know and enter it (`12-6`, `12'-6"`, `12.5` all parse). The sheet
     stores real feet per PDF point plus the method used.
   - *Stated scale*: pick the drawing's printed scale (`1/4" = 1'-0"`, …).
   - *Check scale*: click a printed dimension, enter its stated length, and
     see what the current scale computes with the % error. One tap
     recalibrates from that dimension. Checking never changes the scale by
     itself.
   Recalibrating recomputes every quantity on that sheet.
3. **Measure**: Area (closed polygon → SF), Length (polyline → LF), Count
   (markers → ea). Every measurement records provenance: sheet, the scale
   in force, method (`manual`, `agent`, `agent-accepted`), who measured,
   and timestamps. Vertices can be dragged to edit; measurements can be
   renamed, assigned to a trade, or deleted.
4. **Send to takeoff lines**: a measurement can feed one Plan-to-Bid review
   line. The line's quantity and unit follow the measurement (labeled
   "Quantity from measurement"), the quantity box locks while linked, and
   per-trade totals reflect it. Unlinking keeps the last quantity as a
   hand-entered value. Deleting the measurement clears the link the same
   way. Lines without measurements keep contractor-entered quantities —
   nothing is ever invented.
5. **Assemblies**: org-scoped material assemblies (name, trade, unit,
   material lines with quantity-per-unit, waste %, optional contractor
   price). Applying one to a measurement produces draft material lines:
   measurement × per-unit × (1 + waste). Blank prices stay "Price
   missing". Draft lines can become a supplier order draft (existing
   `/v1/supplier-orders/manual` flow — drafts only, nothing is sent).
6. **Export**: a marked-up plan PDF — the sheet with measurements drawn on
   it (polygons, polylines, count markers, labels), the scale and
   calibration method printed on the sheet, plus a quantity report page
   (per-trade totals, measurement list with provenance). Labeled
   "DRAFT — review before sending" like the other exports.
7. **AI proposals** (gated): "Ask AI for measurement proposals" renders
   the sheet and asks the connected model (home AI server first, open
   model backup — the same hook as the house-model chat) for suggested
   regions. Suggestions are stored as `proposed` and drawn dashed; they
   never count toward a takeoff line until the contractor accepts each
   one (accept → normal measurement with `agent-accepted` provenance;
   reject → deleted). With no AI connected the endpoint answers with an
   honest not-connected state and creates nothing.

## Honest limits

- **An uncalibrated sheet produces no area/length quantities.** The panel
  prompts to calibrate; a scale is never assumed. Counts are
  scale-independent (quantity = marker count) and work uncalibrated.
- Quantities are only as good as the calibration and the tracing. The
  export prints the scale and method so a reader can audit the numbers;
  the scale-check tool exists because a wrong calibration is the classic
  takeoff failure.
- Coordinates are PDF points at scale 1, rotation 0 (the reference
  viewport). Sheets with non-zero page rotation are rendered and measured
  in that same reference frame.
- AI proposals are suggestions from a general model looking at a rendered
  image — not element detection. Every proposal needs human review; the
  model only supplies positions, and all quantities are computed
  server-side from the sheet's own scale.
- Assembly prices are contractor-entered only. There are no default
  prices, and material lines with no price show "Price missing" and no
  amount.
- The plan PDF itself is never modified; the marked-up export is a new
  PDF rendered from the stored measurements.

## Code map

- Contracts + pure math: `packages/contracts/src/planTakeoff.ts`
  (ft-in parsing/formatting, scale math, polygon area, polyline length,
  assembly math).
- API: `apps/api/src/modules/planToBid/takeoff.ts` (store + routes),
  `takeoff-ai.ts` (proposals), schema in
  `apps/api/src/db/schema/planTakeoff.ts`, migration
  `apps/api/drizzle/0114_plan_takeoff.sql`.
- PDF: `packages/pdf/src/templates/takeoff-markup.tsx` (shared with the
  enterprise takeoff export; the quantity-report page renders only when a
  report snapshot is supplied).
- Web: `apps/web/src/features/planToBid/PlanTakeoffPanel.tsx`,
  `PlanTakeoffViewer.tsx`, linkage helpers in `planToBid.ts`.
