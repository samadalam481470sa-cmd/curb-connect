# Plan import + edit

Import a plan PDF the contractor supplies and turn it into an editable House
Studio house, with gated AI plan analysis.

## Rights note

Only import plans you have the right to use — your own designs, purchased plan
sets, or client plans. Field Pro never fetches, scrapes, or reuses plans from
third-party websites or builder catalogs. Every imported house records where it
came from (source file name, sheet, import time) in its settings.

## Flow

1. **Upload** — In Plan-to-Bid → "Measure on the plan", upload a plan PDF
   (up to 8 MB). The file is stored as a plan takeoff project; its pages become
   sheets. (This is the existing plan takeoff storage — no second upload path.)
2. **Calibrate** — Set each sheet's scale with the two-point calibration or a
   stated scale. Room dimensions come only from the calibrated scale; an
   uncalibrated sheet imports nothing.
3. **Trace rooms** — With the Area tool, trace each room on the sheet and name
   it. A traced outline becomes its bounding rectangle (House Studio rooms are
   axis-aligned rectangles) — adjust non-rectangular rooms in House Studio.
   Or use **Analyze plan for rooms (AI)**: the connected AI suggests room
   rectangles with name guesses. Suggestions are dashed proposals — guesses
   from the sheet image, never claimed as detection. Accept each one you agree
   with (it becomes a traced room, recorded as method `agent-accepted`) or
   reject it. With no AI connected, the button answers with an honest
   not-connected message and nothing is created.
4. **Import** — In "Rooms → House Studio", pick the traced rooms, confirm each
   room kind (pre-filled from the name, always editable) and floor, name the
   house, and create it. The footprint is the union of the traced rooms,
   rotated so the long side is the length. Wall height (9 ft) and roof pitch
   (6/12) start at the studio defaults and are labeled as such. A traced
   footprint outside the House Studio limits (20–120 ft by 20–80 ft) is
   refused with an explanation — dimensions are never silently clamped.
5. **Edit** — The house opens in House Studio like any saved house: move/resize
   rooms in the CAD editor, edit the program, and every existing flow works
   unchanged — takeoff, studio cost, concept check, 3D, estimate snapshots
   (`estimates.studio_house_id`), lot placement in Land Management, and Start
   build (house → job with budget and schedule). Editing the house never
   alters the source plan or its measurements.
6. **Re-trace sync** — Re-traced a room or recalibrated the sheet? In "Houses
   imported from this plan", **Check traced rooms** previews every difference
   (size changes and new rooms) before anything changes. **Apply updates**
   updates room positions and sizes only — room names, kinds, levels and
   hand edits made in the studio are preserved. The sync refuses when a
   re-traced room falls outside the current footprint (resize the footprint in
   House Studio first) and when the house was saved elsewhere in the meantime
   (revision conflict).

## Data model

- No new tables or migration. Imported rooms live on the studio house spec
  (`spec.rooms`, JSONB): id, name, kind, level, x/y/w/h in feet inside the
  footprint, plus `sourceMeasurementId` and `method` (`manual` |
  `agent-accepted`) provenance.
- Import provenance lives on the house settings (`settings.planImport`):
  project/sheet ids, source file name, sheet label, import time, the source
  measurement ids, and the traced-rooms origin in sheet **points** plus the
  rotation flag — points are scale-independent, so sync stays correct after a
  recalibration.
- When a spec carries rooms, `generateLayout` (web and the server port in
  `services/studioEstimate`) uses them instead of generating rooms from the
  program counts. Room edits (`roomEdits`) still apply on top by room id.
  Interior wall length for traced rooms is estimated from the traced
  rectangles and labeled as such in the layout warnings.

## API

- `POST /v1/plan-to-bid/takeoff/projects/:projectId/import-house`
  (`estimate:write`) — create a studio house from picked traced rooms.
- `POST /v1/plan-to-bid/takeoff/projects/:projectId/sheets/:sheetId/room-proposals`
  (`estimate:write`) — gated AI room suggestions, stored as proposed
  measurements. No AI → 503 `dependency_unavailable`, nothing created.
- `POST /v1/studio-houses/:id/plan-rooms/sync` (`estimate:write`) — preview
  (`apply: false`) or apply traced-room geometry to an imported house, with a
  revision guard.

## Honest limits

- Rooms are rectangles. L-shaped rooms import as their bounding box; reshape
  them with room edits or split them into two traced areas.
- One sheet per import, and sync only re-reads that same sheet. Multi-sheet
  plans (one floor per sheet) import floor by floor as separate houses, or
  trace both floors on one sheet and set each room's floor at import.
- AI suggestions depend on sheet legibility and the connected model; they are
  starting points for review, not measurements.
- Wall height, roof pitch, garage, and counts derived from room kinds are
  starting values for the studio model, not read from the plan.
