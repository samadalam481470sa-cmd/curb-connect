// Plan takeoff (Plan-to-Bid): measure directly on a PDF plan sheet.
//
// A contractor uploads a plan PDF, calibrates each sheet's scale (two picked
// points on a known dimension, or a stated architectural scale), then traces
// areas, lengths and counts on the sheet. Every measurement records its
// provenance: sheet, the scale it was measured at, how it was made (manual,
// or an AI proposal the contractor accepted), and who measured it.
//
// Honesty rules, same as the rest of Plan-to-Bid: a sheet with no calibrated
// scale produces NO area/length quantities (never an assumed scale); counts
// are scale-independent and always count markers. Quantities are computed
// from the points the contractor drew — never invented. AI proposals are
// suggestions only: they never count toward a takeoff line until the
// contractor accepts each one.
//
// Coordinates are PDF points (1/72 inch) in the page's natural orientation
// (pdf.js viewport at scale 1, rotation 0), the same convention the
// enterprise takeoff uses.
import { z } from 'zod';
import { PlanToBidTradeSchema } from './planToBid';

// ---------------------------------------------------------------------------------------------
// Points and measurement kinds
// ---------------------------------------------------------------------------------------------

export const PlanTakeoffPointSchema = z
  .object({
    x: z.number().nonnegative().max(100_000),
    y: z.number().nonnegative().max(100_000),
  })
  .strict();
export type PlanTakeoffPoint = z.infer<typeof PlanTakeoffPointSchema>;

export const PlanTakeoffKindSchema = z.enum(['area', 'length', 'count']);
export type PlanTakeoffKind = z.infer<typeof PlanTakeoffKindSchema>;

/** 'active' measurements count; 'proposed' are AI suggestions awaiting review. */
export const PlanTakeoffStatusSchema = z.enum(['active', 'proposed']);
export type PlanTakeoffStatus = z.infer<typeof PlanTakeoffStatusSchema>;

/** How a measurement came to be. 'agent-accepted' = an AI proposal a person accepted. */
export const PlanTakeoffMethodSchema = z.enum(['manual', 'agent', 'agent-accepted']);
export type PlanTakeoffMethod = z.infer<typeof PlanTakeoffMethodSchema>;

export const MAX_TAKEOFF_POINTS = 500;
export const MAX_PLAN_TAKEOFF_SHEETS = 60;

export const PLAN_TAKEOFF_UNITS: Record<PlanTakeoffKind, string> = {
  area: 'SF',
  length: 'LF',
  count: 'ea',
};

// ---------------------------------------------------------------------------------------------
// Feet/inches parsing and formatting
// ---------------------------------------------------------------------------------------------

function parseFraction(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const frac = /^(\d+)\s*\/\s*(\d+)$/.exec(trimmed);
  if (frac) {
    const den = Number(frac[2]);
    if (den === 0) return null;
    return Number(frac[1]) / den;
  }
  const mixed = /^(\d+(?:\.\d+)?)\s+(\d+)\s*\/\s*(\d+)$/.exec(trimmed);
  if (mixed) {
    const den = Number(mixed[3]);
    if (den === 0) return null;
    return Number(mixed[1]) + Number(mixed[2]) / den;
  }
  const plain = Number(trimmed);
  return Number.isFinite(plain) ? plain : null;
}

/**
 * Parse a feet/inches length into feet. Accepts the forms contractors type:
 * `12-6`, `12-6 1/2`, `12' 6"`, `12'6"`, `12 ft 6 in`, `12.5`, `12'`, `6"`,
 * `6 1/2"`. Returns null when the text is not a readable length — never a guess.
 */
export function parseFeetInches(input: string): number | null {
  const raw = input.trim().toLowerCase();
  if (!raw) return null;

  // Feet-inches with a dash: 12-6, 12-6 1/2, 12-6.5
  const dash = /^(\d+(?:\.\d+)?)\s*-\s*(.+)$/.exec(raw);
  if (dash) {
    const feet = Number(dash[1]);
    const inches = parseFraction(dash[2]!.replace(/["']|in|inches/g, '').trim());
    if (!Number.isFinite(feet) || inches === null || inches < 0 || inches >= 12) return null;
    return feet + inches / 12;
  }

  // Feet with ' or ft, optional inches: 12' 6", 12'-6", 12'6, 12 ft 6 in, 12'
  const feetInches =
    /^(\d+(?:\.\d+)?)\s*(?:'|ft|feet|foot)\s*-?\s*(?:(.+?)\s*(?:"|in|inches|inch)?)?$/.exec(raw);
  if (feetInches) {
    const feet = Number(feetInches[1]);
    if (!Number.isFinite(feet)) return null;
    const inchesText = feetInches[2]?.trim();
    if (!inchesText) return feet;
    const inches = parseFraction(inchesText);
    if (inches === null || inches < 0 || inches >= 12) return null;
    return feet + inches / 12;
  }

  // Inches only: 6", 6 1/2", 6 in
  const inchesOnly = /^(.+?)\s*(?:"|in|inches|inch)$/.exec(raw);
  if (inchesOnly) {
    const inches = parseFraction(inchesOnly[1]!);
    if (inches === null || inches < 0) return null;
    return inches / 12;
  }

  // Plain decimal feet: 12.5
  const plain = Number(raw);
  return Number.isFinite(plain) && plain >= 0 ? plain : null;
}

/** Format feet as architectural feet-inches, e.g. 12.5 → `12'-6"`. */
export function formatFeetInchesArch(feet: number): string {
  if (!Number.isFinite(feet) || feet < 0) return '';
  const wholeFeet = Math.floor(feet);
  const inches = Math.round((feet - wholeFeet) * 12 * 16) / 16;
  if (inches >= 12) return `${wholeFeet + 1}'-0"`;
  const wholeInches = Math.floor(inches);
  const frac = inches - wholeInches;
  const fracText =
    frac === 0 ? '' : ` ${Math.round(frac * 16)}/16`.replace(/(\d+)\/16/, (_, n: string) => {
      const num = Number(n);
      const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
      const d = gcd(num, 16);
      return `${num / d}/${16 / d}`;
    });
  return `${wholeFeet}'-${wholeInches}${fracText}"`;
}

// ---------------------------------------------------------------------------------------------
// Scale calibration math
// ---------------------------------------------------------------------------------------------

export const PlanTakeoffScaleMethodSchema = z.enum(['two_point', 'stated']);
export type PlanTakeoffScaleMethod = z.infer<typeof PlanTakeoffScaleMethodSchema>;

/** Calibrate from two picked points on a dimension whose real length is known. */
export const PlanTakeoffTwoPointCalibrationSchema = z
  .object({
    method: z.literal('two_point'),
    pointA: PlanTakeoffPointSchema,
    pointB: PlanTakeoffPointSchema,
    /** Real length between the points, in feet (from parseFeetInches or typed decimal). */
    realLengthFeet: z.number().positive().max(100_000),
    /** What the contractor typed, kept for the audit trail (e.g. `12-6`). */
    realLengthText: z.string().trim().max(40).optional(),
  })
  .strict();
export type PlanTakeoffTwoPointCalibration = z.infer<typeof PlanTakeoffTwoPointCalibrationSchema>;

/** Calibrate from a stated architectural scale, e.g. 1/4 inch on paper = 1 foot real. */
export const PlanTakeoffStatedCalibrationSchema = z
  .object({
    method: z.literal('stated'),
    /** Inches on the printed sheet. */
    drawingInches: z.number().positive().max(100),
    /** Real feet those inches represent. */
    realFeet: z.number().positive().max(10_000),
    /** Display label, e.g. `1/4" = 1'-0"`. */
    label: z.string().trim().min(1).max(60),
  })
  .strict();
export type PlanTakeoffStatedCalibration = z.infer<typeof PlanTakeoffStatedCalibrationSchema>;

export const PlanTakeoffCalibrationInputSchema = z.discriminatedUnion('method', [
  PlanTakeoffTwoPointCalibrationSchema,
  PlanTakeoffStatedCalibrationSchema,
]);
export type PlanTakeoffCalibrationInput = z.infer<typeof PlanTakeoffCalibrationInputSchema>;

export const POINTS_PER_INCH = 72;

export function distancePoints(a: PlanTakeoffPoint, b: PlanTakeoffPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Real feet per PDF point for a calibration. Throws RangeError on degenerate
 * input (identical points, non-positive lengths) — a scale is never guessed.
 */
export function computeUnitsPerPoint(calibration: PlanTakeoffCalibrationInput): number {
  if (calibration.method === 'stated') {
    const upp = calibration.realFeet / (calibration.drawingInches * POINTS_PER_INCH);
    if (!Number.isFinite(upp) || upp <= 0) throw new RangeError('Enter a valid stated scale.');
    return upp;
  }
  const drawingLength = distancePoints(calibration.pointA, calibration.pointB);
  if (!Number.isFinite(drawingLength) || drawingLength <= 0)
    throw new RangeError('Pick two different points on the dimension.');
  const upp = calibration.realLengthFeet / drawingLength;
  if (!Number.isFinite(upp) || upp <= 0) throw new RangeError('Enter a valid reference length.');
  return upp;
}

/** Human-readable scale label stored with the sheet and printed on exports. */
export function scaleLabelFor(calibration: PlanTakeoffCalibrationInput): string {
  if (calibration.method === 'stated') return `${calibration.label} (stated scale)`;
  const text = calibration.realLengthText?.trim();
  return `Calibrated on a ${text || formatFeetInchesArch(calibration.realLengthFeet)} reference (two-point)`;
}

export interface ScaleCheckResult {
  /** Length the current scale computes for the picked points, in feet. */
  computedFeet: number;
  /** The length the drawing states for that dimension, in feet. */
  statedFeet: number;
  /** Absolute percent error vs the stated length. */
  errorPercent: number;
}

/**
 * Read-only scale check: measure a printed dimension with the current scale
 * and compare against what the drawing says. Never changes the scale.
 */
export function checkScaleDimension(
  pointA: PlanTakeoffPoint,
  pointB: PlanTakeoffPoint,
  unitsPerPoint: number,
  statedFeet: number,
): ScaleCheckResult {
  const drawingLength = distancePoints(pointA, pointB);
  if (!Number.isFinite(drawingLength) || drawingLength <= 0)
    throw new RangeError('Pick two different points on the dimension.');
  if (!Number.isFinite(unitsPerPoint) || unitsPerPoint <= 0)
    throw new RangeError('Calibrate the sheet scale first.');
  if (!Number.isFinite(statedFeet) || statedFeet <= 0)
    throw new RangeError('Enter the length the drawing states.');
  const computedFeet = drawingLength * unitsPerPoint;
  const errorPercent = (Math.abs(computedFeet - statedFeet) / statedFeet) * 100;
  return { computedFeet, statedFeet, errorPercent };
}

// ---------------------------------------------------------------------------------------------
// Measurement geometry math (pure; shared by API and web so both agree)
// ---------------------------------------------------------------------------------------------

/** Shoelace area of a closed polygon, in square PDF points. */
export function polygonAreaPoints(points: readonly PlanTakeoffPoint[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

/** Total length of an open polyline, in PDF points. */
export function polylineLengthPoints(points: readonly PlanTakeoffPoint[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += distancePoints(points[i - 1]!, points[i]!);
  }
  return total;
}

export interface MeasurementQuantity {
  quantity: number;
  unit: string;
}

/**
 * Quantity for a measurement. Returns null when it cannot be known honestly:
 * too few points, or an area/length on an uncalibrated sheet (unitsPerPoint
 * null). Counts are scale-independent.
 */
export function computeMeasurementQuantity(
  kind: PlanTakeoffKind,
  points: readonly PlanTakeoffPoint[],
  unitsPerPoint: number | null,
): MeasurementQuantity | null {
  if (kind === 'count') {
    if (points.length === 0) return null;
    return { quantity: points.length, unit: PLAN_TAKEOFF_UNITS.count };
  }
  if (unitsPerPoint === null || !Number.isFinite(unitsPerPoint) || unitsPerPoint <= 0) return null;
  if (kind === 'area') {
    if (points.length < 3) return null;
    const quantity = polygonAreaPoints(points) * unitsPerPoint * unitsPerPoint;
    return Number.isFinite(quantity) && quantity > 0 ? { quantity, unit: PLAN_TAKEOFF_UNITS.area } : null;
  }
  if (points.length < 2) return null;
  const quantity = polylineLengthPoints(points) * unitsPerPoint;
  return Number.isFinite(quantity) && quantity > 0 ? { quantity, unit: PLAN_TAKEOFF_UNITS.length } : null;
}

// ---------------------------------------------------------------------------------------------
// Assemblies
// ---------------------------------------------------------------------------------------------

export const PlanTakeoffAssemblyLineSchema = z
  .object({
    material: z.string().trim().min(1).max(160),
    /** Material quantity needed per 1 unit of the measurement. */
    qtyPerUnit: z.number().positive().max(1_000_000),
    unit: z.string().trim().min(1).max(24),
    /** Waste allowance percent, contractor-entered (0 = none). */
    wastePercent: z.number().min(0).max(200),
    /** Contractor-entered unit price in cents; null = "Price missing", never invented. */
    unitPriceCents: z.number().int().min(0).max(1_000_000_000).nullable(),
  })
  .strict();
export type PlanTakeoffAssemblyLine = z.infer<typeof PlanTakeoffAssemblyLineSchema>;

export const PlanTakeoffAssemblySchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(120),
  trade: PlanToBidTradeSchema,
  /** The measurement unit this assembly applies to (SF, LF, ea…). */
  unit: z.string().min(1).max(24),
  lines: z.array(PlanTakeoffAssemblyLineSchema).min(1).max(50),
  updatedAt: z.string(),
});
export type PlanTakeoffAssembly = z.infer<typeof PlanTakeoffAssemblySchema>;

export const PlanTakeoffAssemblyCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    trade: PlanToBidTradeSchema,
    unit: z.string().trim().min(1).max(24),
    lines: z.array(PlanTakeoffAssemblyLineSchema).min(1).max(50),
  })
  .strict();
export type PlanTakeoffAssemblyCreate = z.infer<typeof PlanTakeoffAssemblyCreateSchema>;

export const PlanTakeoffAssemblyUpdateSchema = PlanTakeoffAssemblyCreateSchema.partial();
export type PlanTakeoffAssemblyUpdate = z.infer<typeof PlanTakeoffAssemblyUpdateSchema>;

export interface AssemblyMaterialLine {
  material: string;
  unit: string;
  /** Measurement qty × per-unit × (1 + waste). Null when the measurement has no quantity yet. */
  quantity: number | null;
  wastePercent: number;
  unitPriceCents: number | null;
  /** quantity × unit price, integer cents; null when either side is missing. */
  amountCents: number | null;
}

/**
 * Material quantities for a measurement under an assembly. A null measurement
 * quantity (uncalibrated sheet) yields null material quantities — never a guess.
 */
export function applyAssembly(
  measurementQuantity: number | null,
  lines: readonly PlanTakeoffAssemblyLine[],
): AssemblyMaterialLine[] {
  return lines.map((line) => {
    const quantity =
      measurementQuantity === null
        ? null
        : measurementQuantity * line.qtyPerUnit * (1 + line.wastePercent / 100);
    const amountCents =
      quantity === null || line.unitPriceCents === null
        ? null
        : Math.round(quantity * line.unitPriceCents);
    return {
      material: line.material,
      unit: line.unit,
      quantity,
      wastePercent: line.wastePercent,
      unitPriceCents: line.unitPriceCents,
      amountCents,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// API shapes: projects, sheets, measurements
// ---------------------------------------------------------------------------------------------

export const PlanTakeoffSheetSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  pageNumber: z.number().int().positive(),
  pageLabel: z.string(),
  widthPoints: z.number().positive(),
  heightPoints: z.number().positive(),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  /** Real feet per PDF point; null until the sheet is calibrated. */
  unitsPerPoint: z.number().positive().nullable(),
  scaleMethod: PlanTakeoffScaleMethodSchema.nullable(),
  scaleLabel: z.string().nullable(),
  /** The calibration input as entered, kept for audit. Null until calibrated. */
  calibration: PlanTakeoffCalibrationInputSchema.nullable(),
  calibratedAt: z.string().nullable(),
});
export type PlanTakeoffSheet = z.infer<typeof PlanTakeoffSheetSchema>;

export const PlanTakeoffProjectSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(160),
  fileName: z.string().nullable(),
  sheetCount: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PlanTakeoffProject = z.infer<typeof PlanTakeoffProjectSchema>;

export const PlanTakeoffProjectCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    file: z.object({
      mediaType: z.literal('application/pdf'),
      /** Base64 without the data: prefix. About 8 MB of file at most. */
      data: z.string().max(11_200_000).regex(/^[A-Za-z0-9+/=]+$/),
      name: z.string().trim().min(1).max(200).optional(),
    }),
  })
  .strict();
export type PlanTakeoffProjectCreate = z.infer<typeof PlanTakeoffProjectCreateSchema>;

export const PlanTakeoffProjectDetailSchema = z.object({
  project: PlanTakeoffProjectSchema,
  sheets: z.array(PlanTakeoffSheetSchema),
  measurements: z.array(z.lazy(() => PlanTakeoffMeasurementSchema)),
});
export type PlanTakeoffProjectDetail = z.infer<typeof PlanTakeoffProjectDetailSchema>;

export const PlanTakeoffProjectsListSchema = z.object({
  projects: z.array(PlanTakeoffProjectSchema),
  note: z.string(),
});
export type PlanTakeoffProjectsList = z.infer<typeof PlanTakeoffProjectsListSchema>;

export const PlanTakeoffMeasurementSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  sheetId: z.string(),
  kind: PlanTakeoffKindSchema,
  status: PlanTakeoffStatusSchema,
  method: PlanTakeoffMethodSchema,
  label: z.string().min(1).max(160),
  trade: PlanToBidTradeSchema.nullable(),
  points: z.array(PlanTakeoffPointSchema).max(MAX_TAKEOFF_POINTS),
  /** Computed from the points at the sheet's current scale; null when not measurable yet. */
  quantity: z.number().positive().nullable(),
  unit: z.string(),
  /** The scale the stored quantity was computed at (provenance snapshot). */
  scaleUnitsPerPoint: z.number().positive().nullable(),
  scaleMethod: PlanTakeoffScaleMethodSchema.nullable(),
  assemblyId: z.string().nullable(),
  /** Draft material lines when an assembly is applied; null otherwise. */
  materialLines: z
    .array(
      z.object({
        material: z.string(),
        unit: z.string(),
        quantity: z.number().nonnegative().nullable(),
        wastePercent: z.number(),
        unitPriceCents: z.number().int().nullable(),
        amountCents: z.number().int().nullable(),
      }),
    )
    .nullable(),
  /** Client takeoff-line key this measurement feeds, when linked. */
  linkedLineKey: z.string().nullable(),
  linkedLineLabel: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PlanTakeoffMeasurement = z.infer<typeof PlanTakeoffMeasurementSchema>;

export const PlanTakeoffMeasurementCreateSchema = z
  .object({
    sheetId: z.string().uuid(),
    kind: PlanTakeoffKindSchema,
    label: z.string().trim().min(1).max(160),
    trade: PlanToBidTradeSchema.nullable().optional(),
    points: z.array(PlanTakeoffPointSchema).min(1).max(MAX_TAKEOFF_POINTS),
  })
  .strict();
export type PlanTakeoffMeasurementCreate = z.infer<typeof PlanTakeoffMeasurementCreateSchema>;

export const PlanTakeoffMeasurementUpdateSchema = z
  .object({
    label: z.string().trim().min(1).max(160).optional(),
    trade: PlanToBidTradeSchema.nullable().optional(),
    points: z.array(PlanTakeoffPointSchema).min(1).max(MAX_TAKEOFF_POINTS).optional(),
    assemblyId: z.string().uuid().nullable().optional(),
    linkedLineKey: z.string().trim().min(1).max(120).nullable().optional(),
    linkedLineLabel: z.string().trim().min(1).max(160).nullable().optional(),
  })
  .strict();
export type PlanTakeoffMeasurementUpdate = z.infer<typeof PlanTakeoffMeasurementUpdateSchema>;

export const PlanTakeoffOkSchema = z.object({ ok: z.boolean() });
export type PlanTakeoffOk = z.infer<typeof PlanTakeoffOkSchema>;

export const PlanTakeoffAssembliesListSchema = z.object({
  assemblies: z.array(PlanTakeoffAssemblySchema),
  note: z.string(),
});
export type PlanTakeoffAssembliesList = z.infer<typeof PlanTakeoffAssembliesListSchema>;

export const PlanTakeoffApplyAssemblySchema = z
  .object({ assemblyId: z.string().uuid().nullable() })
  .strict();
export type PlanTakeoffApplyAssembly = z.infer<typeof PlanTakeoffApplyAssemblySchema>;

export const PlanTakeoffExportRequestSchema = z
  .object({
    sheetId: z.string().uuid(),
    organizationName: z.string().trim().min(1).max(160),
  })
  .strict();
export type PlanTakeoffExportRequest = z.infer<typeof PlanTakeoffExportRequestSchema>;

export const PlanTakeoffExportResponseSchema = z.object({
  filename: z.string(),
  contentBase64: z.string(),
  sha256Hex: z.string(),
  pages: z.number().int().min(1),
  measurements: z.number().int().nonnegative(),
});
export type PlanTakeoffExportResponse = z.infer<typeof PlanTakeoffExportResponseSchema>;

export const PlanTakeoffProposalsResponseSchema = z.object({
  proposals: z.array(PlanTakeoffMeasurementSchema),
  aiModel: z.string().nullable(),
  aiSource: z.enum(['home', 'open']).nullable(),
  note: z.string(),
});
export type PlanTakeoffProposalsResponse = z.infer<typeof PlanTakeoffProposalsResponseSchema>;
