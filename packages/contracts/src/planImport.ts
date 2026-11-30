// Plan import: turn rooms traced on a calibrated plan sheet into an editable
// House Studio house. The contractor uploads their own plan PDF (their designs,
// purchased plan sets, client plans — Field Pro never fetches plans from
// third-party websites), calibrates the sheet in Plan Takeoff, traces rooms with
// the area tool, and imports them here as explicit room rectangles on a studio
// house spec. From there every existing House Studio flow works unchanged:
// room editing, takeoff, studio cost, concept check, 3D, estimate snapshots,
// Start build.
//
// Honesty rules: dimensions come only from traced points at the sheet's
// calibrated scale — an uncalibrated sheet produces no rooms; a traced polygon
// becomes its bounding rectangle (rooms in the studio are axis-aligned
// rectangles), labeled measured-from-plan; AI room suggestions stay proposals
// until a person accepts them; re-tracing never silently overwrites studio
// edits — sync reports the differences and applies only on explicit confirm.
import { z } from 'zod';
import { HOUSE_LIMITS } from './homeBrief';
import {
  RoomKindSchema,
  StudioHouseSchema,
  type RoomEdit,
  type RoomKind,
  type StudioRoom,
} from './homeStudio';
import type { PlanTakeoffPoint } from './planTakeoff';

// ---------------------------------------------------------------------------------------------
// Trace → room conversion (pure; shared by API and web)
// ---------------------------------------------------------------------------------------------

export interface RoomRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Bounding rectangle of a traced polygon, in feet at the sheet's calibrated
 * scale. Returns null when it cannot be known honestly: no calibration
 * (unitsPerPoint null) or a degenerate outline. The studio models rooms as
 * axis-aligned rectangles, so an L-shaped trace becomes its bounding box —
 * the contractor adjusts it in House Studio.
 */
export function roomRectFromPolygon(
  points: readonly PlanTakeoffPoint[],
  unitsPerPoint: number | null,
): RoomRect | null {
  if (unitsPerPoint === null || !Number.isFinite(unitsPerPoint) || unitsPerPoint <= 0) return null;
  if (points.length < 3) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const w = (maxX - minX) * unitsPerPoint;
  const h = (maxY - minY) * unitsPerPoint;
  if (!(w > 0) || !(h > 0)) return null;
  return { x: r1(minX * unitsPerPoint), y: r1(minY * unitsPerPoint), w: r1(w), h: r1(h) };
}

/** One traced room ready to become a studio room (rect already in feet, sheet-relative). */
export interface TracedRoom {
  measurementId: string;
  name: string;
  kind: RoomKind;
  level: 1 | 2;
  method: 'manual' | 'agent-accepted';
  rect: RoomRect;
}

export interface ImportedHouseSpecFields {
  lengthFt: number;
  widthFt: number;
  stories: 1 | 2;
  bedrooms: number;
  bathrooms: number;
  rooms: StudioRoom[];
  /** Union-bbox origin in sheet feet the rooms were re-based from (for later sync). */
  origin: { x: number; y: number };
  /** True when the traced footprint was rotated 90° so the long side is the length. */
  rotated: boolean;
}

/** Convert a sheet-relative rect (feet) into house coordinates using a stored origin/rotation. */
export function toHouseRect(rect: RoomRect, origin: { x: number; y: number }, rotated: boolean): RoomRect {
  const base = { x: rect.x - origin.x, y: rect.y - origin.y, w: rect.w, h: rect.h };
  const out = rotated ? { x: base.y, y: base.x, w: base.h, h: base.w } : base;
  return { x: r1(out.x), y: r1(out.y), w: r1(out.w), h: r1(out.h) };
}

/** Stable room id for a traced measurement (roomEdits key off this). */
export function tracedRoomId(measurementId: string): string {
  return `imp-${measurementId}`;
}

/**
 * Build the studio spec fields for a set of traced rooms. The footprint is the
 * union bounding box of the traced rooms; rooms are re-based to its origin.
 * When the traced footprint is taller than wide it is rotated 90° so the long
 * side is the length (the layout convention). Throws RangeError with a
 * contractor-readable message when the footprint falls outside the House
 * Studio limits — dimensions are never silently clamped or invented.
 */
export function tracedRoomsToSpec(traced: readonly TracedRoom[]): ImportedHouseSpecFields {
  if (traced.length === 0) throw new RangeError('Trace at least one room on the plan first.');
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const t of traced) {
    minX = Math.min(minX, t.rect.x);
    minY = Math.min(minY, t.rect.y);
    maxX = Math.max(maxX, t.rect.x + t.rect.w);
    maxY = Math.max(maxY, t.rect.y + t.rect.h);
  }
  let lengthFt = r1(maxX - minX);
  let widthFt = r1(maxY - minY);
  const rotate = widthFt > lengthFt;
  if (rotate) [lengthFt, widthFt] = [widthFt, lengthFt];
  if (
    lengthFt < HOUSE_LIMITS.minLength ||
    lengthFt > HOUSE_LIMITS.maxLength ||
    widthFt < HOUSE_LIMITS.minWidth ||
    widthFt > HOUSE_LIMITS.maxWidth
  ) {
    throw new RangeError(
      `The traced rooms span ${lengthFt} × ${widthFt} ft, outside the House Studio footprint limits ` +
        `(${HOUSE_LIMITS.minLength}–${HOUSE_LIMITS.maxLength} ft by ${HOUSE_LIMITS.minWidth}–${HOUSE_LIMITS.maxWidth} ft). ` +
        'Check the sheet scale, or import fewer rooms at a time.',
    );
  }
  const origin = { x: minX, y: minY };
  const rooms: StudioRoom[] = traced.map((t) => {
    const rect = toHouseRect(t.rect, origin, rotate);
    return {
      id: tracedRoomId(t.measurementId),
      name: t.name.slice(0, 80) || 'Room',
      kind: t.kind,
      level: t.level,
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      sourceMeasurementId: t.measurementId,
      method: t.method,
    };
  });
  const bedrooms = rooms.filter((r) => r.kind === 'bedroom' || r.kind === 'primary').length;
  const bathrooms = rooms.filter((r) => r.kind === 'bath').length;
  return {
    lengthFt,
    widthFt,
    stories: rooms.some((r) => r.level === 2) ? 2 : 1,
    bedrooms: Math.min(HOUSE_LIMITS.maxBedrooms, Math.max(1, bedrooms)),
    bathrooms: Math.min(HOUSE_LIMITS.maxBathrooms, Math.max(1, bathrooms)),
    rooms,
    origin,
    rotated: rotate,
  };
}

const KIND_WORDS: readonly [RoomKind, RegExp][] = [
  ['primary', /\b(master|primary|owner'?s?)\b/],
  ['bath', /\b(bath|bathroom|powder|wc|toilet|ensuite|en-suite)\b/],
  ['bedroom', /\b(bed|bedroom|bdrm|bedrm)\b/],
  ['kitchen', /\b(kitchen|kit\.?|pantry)\b/],
  ['dining', /\b(dining|breakfast|nook)\b/],
  ['living', /\b(living|great room|family|parlor|den)\b/],
  ['laundry', /\b(laundry|utility|mud ?room)\b/],
  ['stair', /\b(stair|stairs|staircase)\b/],
  ['garage', /\b(garage|carport)\b/],
  ['hall', /\b(hall|hallway|corridor|foyer|entry|vestibule)\b/],
];

/** Best-guess room kind from a measurement label; 'flex' when nothing matches. A guess only — the contractor confirms it in the import form. */
export function guessRoomKind(label: string): RoomKind {
  const t = label.toLowerCase();
  for (const [kind, re] of KIND_WORDS) {
    if (re.test(t)) return kind;
  }
  return 'flex';
}

// ---------------------------------------------------------------------------------------------
// Re-trace sync: report differences, apply only on explicit confirm
// ---------------------------------------------------------------------------------------------

export interface TracedRoomChange {
  roomId: string;
  name: string;
  /** 'updated' = traced rect differs from the studio room; 'added' = traced room not in the house yet. */
  change: 'updated' | 'added';
  current: RoomRect | null;
  traced: RoomRect;
  /** True when the room also has a hand edit (roomEdits) that stays on top after sync. */
  hasHandEdit: boolean;
}

const sameRect = (a: RoomRect, b: RoomRect) =>
  Math.abs(a.x - b.x) < 0.05 && Math.abs(a.y - b.y) < 0.05 && Math.abs(a.w - b.w) < 0.05 && Math.abs(a.h - b.h) < 0.05;

/**
 * Compare the house's imported rooms against freshly traced rects (matched by
 * sourceMeasurementId). Rooms the contractor added by hand in the studio are
 * never listed; traced rooms with no match are 'added'. Nothing is changed —
 * this is the preview the contractor confirms before applying.
 */
export function diffTracedRooms(
  current: readonly StudioRoom[],
  traced: readonly TracedRoom[],
  roomEdits?: readonly RoomEdit[],
): TracedRoomChange[] {
  const editedIds = new Set((roomEdits ?? []).map((e) => e.roomId));
  const byMeasurement = new Map(
    current.filter((r) => r.sourceMeasurementId).map((r) => [r.sourceMeasurementId!, r]),
  );
  const changes: TracedRoomChange[] = [];
  for (const t of traced) {
    const existing = byMeasurement.get(t.measurementId);
    if (!existing) {
      changes.push({
        roomId: tracedRoomId(t.measurementId),
        name: t.name,
        change: 'added',
        current: null,
        traced: t.rect,
        hasHandEdit: false,
      });
      continue;
    }
    const currentRect = { x: existing.x, y: existing.y, w: existing.w, h: existing.h };
    if (!sameRect(currentRect, t.rect)) {
      changes.push({
        roomId: existing.id,
        name: existing.name,
        change: 'updated',
        current: currentRect,
        traced: t.rect,
        hasHandEdit: editedIds.has(existing.id),
      });
    }
  }
  return changes;
}

/**
 * Apply traced rects to the house's rooms: geometry only — the contractor's
 * names, kinds and levels are preserved, hand-added rooms are kept, and new
 * traced rooms are appended. Called only after the contractor confirms the
 * diff preview; never run silently.
 */
export function applyTracedRoomUpdates(
  current: readonly StudioRoom[],
  traced: readonly TracedRoom[],
): StudioRoom[] {
  const byMeasurement = new Map(traced.map((t) => [t.measurementId, t]));
  const out: StudioRoom[] = current.map((room) => {
    const t = room.sourceMeasurementId ? byMeasurement.get(room.sourceMeasurementId) : undefined;
    if (!t) return room;
    return { ...room, x: r1(t.rect.x), y: r1(t.rect.y), w: r1(t.rect.w), h: r1(t.rect.h) };
  });
  const known = new Set(current.map((r) => r.sourceMeasurementId).filter(Boolean));
  for (const t of traced) {
    if (known.has(t.measurementId)) continue;
    out.push({
      id: tracedRoomId(t.measurementId),
      name: t.name.slice(0, 80) || 'Room',
      kind: t.kind,
      level: t.level,
      x: r1(t.rect.x),
      y: r1(t.rect.y),
      w: r1(t.rect.w),
      h: r1(t.rect.h),
      sourceMeasurementId: t.measurementId,
      method: t.method,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// API shapes
// ---------------------------------------------------------------------------------------------

export const PlanImportRoomPickSchema = z
  .object({
    measurementId: z.string().uuid(),
    kind: RoomKindSchema,
    level: z.union([z.literal(1), z.literal(2)]).default(1),
  })
  .strict();
export type PlanImportRoomPick = z.infer<typeof PlanImportRoomPickSchema>;

export const PlanImportHouseCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    sheetId: z.string().uuid(),
    rooms: z.array(PlanImportRoomPickSchema).min(1).max(80),
  })
  .strict();
export type PlanImportHouseCreate = z.infer<typeof PlanImportHouseCreateSchema>;

export const PlanImportHouseResponseSchema = z.object({
  house: StudioHouseSchema,
  roomsImported: z.number().int().nonnegative(),
  note: z.string(),
});
export type PlanImportHouseResponse = z.infer<typeof PlanImportHouseResponseSchema>;

export const PlanImportSyncRequestSchema = z
  .object({
    /** The house revision this sync was prepared from; a different current revision is a conflict. */
    revision: z.number().int().min(1),
    measurementIds: z.array(z.string().uuid()).min(1).max(80),
    /** False = preview only (nothing changes). True = apply the traced geometry. */
    apply: z.boolean().default(false),
  })
  .strict();
export type PlanImportSyncRequest = z.infer<typeof PlanImportSyncRequestSchema>;

const RoomRectSchema = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});

export const PlanImportSyncChangeSchema = z.object({
  roomId: z.string(),
  name: z.string(),
  change: z.enum(['updated', 'added']),
  current: RoomRectSchema.nullable(),
  traced: RoomRectSchema,
  hasHandEdit: z.boolean(),
});
export type PlanImportSyncChange = z.infer<typeof PlanImportSyncChangeSchema>;

export const PlanImportSyncResponseSchema = z.object({
  changes: z.array(PlanImportSyncChangeSchema),
  applied: z.boolean(),
  house: StudioHouseSchema.nullable(),
  note: z.string(),
});
export type PlanImportSyncResponse = z.infer<typeof PlanImportSyncResponseSchema>;
