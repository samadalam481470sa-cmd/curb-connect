// Optional AI measurement proposals for plan takeoff, using the user's own
// Qwen model through the existing AI hook (home AI server first, open model
// as backup — the same pattern as plan-ai.ts). No new AI provider.
//
// The model looks at a rendered sheet image and suggests measurable regions
// (rooms, wall runs, fixtures) as polygons/polylines/markers in normalized
// 0-1 sheet coordinates. Every suggestion is validated against the contract
// schema and dropped when invalid. Suggestions are stored as PROPOSED
// measurements: they never count toward a takeoff line until the contractor
// accepts each one. When no AI is configured this returns null and the route
// answers with an honest not-connected state — no fake proposals, ever.
import {
  MAX_TAKEOFF_POINTS,
  PlanTakeoffPointSchema,
  type PlanTakeoffKind,
  type PlanTakeoffPoint,
  type PlanToBidTrade,
} from '@fieldline/contracts';
import { z } from 'zod';
import {
  askOpenModelWithFallback,
  type FetchLike,
  type OpenModelSettings,
} from '../../services/open-model';
import { extractJsonObject, type PlanAiConfig } from './plan-ai';

export interface TakeoffProposalDraft {
  kind: PlanTakeoffKind;
  label: string;
  trade: PlanToBidTrade | null;
  points: PlanTakeoffPoint[];
}

export interface TakeoffProposalsResult {
  proposals: TakeoffProposalDraft[];
  model: string;
  source: 'home' | 'open';
}

const NormalizedPointSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

const ProposalSchema = z.object({
  kind: z.enum(['area', 'length', 'count']),
  label: z.string().min(1).max(160),
  trade: z
    .enum([
      'sitework', 'excavation', 'foundations', 'underground_plumbing', 'rebar_vapor',
      'structural_steel', 'framing', 'roofing', 'envelope', 'electrical', 'plumbing',
      'hvac', 'interior_finishes', 'exterior_finishes',
    ])
    .nullable(),
  points: z.array(NormalizedPointSchema).min(1).max(MAX_TAKEOFF_POINTS),
});

const ProposalsSchema = z.object({ proposals: z.array(ProposalSchema).max(30) });

const SYSTEM = [
  'You look at a construction plan sheet image and suggest regions a contractor would measure for a takeoff: room areas, wall or run lengths, and countable fixtures.',
  'Reply with ONLY a JSON object {"proposals": [...]}, no prose. Each proposal: "kind" one of area, length, count; "label" a short name for what you see (e.g. "Kitchen floor", "North wall", "Doors"); "trade" one of sitework, excavation, foundations, underground_plumbing, rebar_vapor, structural_steel, framing, roofing, envelope, electrical, plumbing, hvac, interior_finishes, exterior_finishes, or null when unsure; "points" a list of {"x": 0-1, "y": 0-1} positions as fractions of the sheet width and height, origin at the top-left. Area needs at least 3 points tracing the room outline, length at least 2 points along the run, count one point per fixture.',
  'Only suggest regions you can actually see in the image. Never invent dimensions, quantities or prices — positions only. At most 30 proposals. If you cannot read the sheet, reply {"proposals": []}.',
].join('\n');

const MIN_POINTS: Record<PlanTakeoffKind, number> = { area: 3, length: 2, count: 1 };

/**
 * Convert a validated model reply into sheet-point proposals. Normalized
 * coordinates are scaled by the sheet size and clamped into the sheet;
 * proposals with too few points for their kind are dropped.
 */
export function proposalsFromReply(
  reply: unknown,
  sheet: { widthPoints: number; heightPoints: number },
): TakeoffProposalDraft[] {
  const parsed = ProposalsSchema.safeParse(reply);
  if (!parsed.success) return [];
  const out: TakeoffProposalDraft[] = [];
  for (const proposal of parsed.data.proposals) {
    if (proposal.points.length < MIN_POINTS[proposal.kind]) continue;
    const points: PlanTakeoffPoint[] = [];
    let valid = true;
    for (const p of proposal.points) {
      const point = {
        x: Math.min(sheet.widthPoints, Math.max(0, p.x * sheet.widthPoints)),
        y: Math.min(sheet.heightPoints, Math.max(0, p.y * sheet.heightPoints)),
      };
      if (!PlanTakeoffPointSchema.safeParse(point).success) {
        valid = false;
        break;
      }
      points.push(point);
    }
    if (!valid || points.length < MIN_POINTS[proposal.kind]) continue;
    out.push({
      kind: proposal.kind,
      label: proposal.label,
      trade: proposal.trade as PlanToBidTrade | null,
      points,
    });
  }
  return out;
}

/**
 * Ask the connected AI for measurement proposals on one sheet image.
 * Returns null when no AI is configured or the answer cannot be used.
 */
export async function proposeMeasurementsWithAi(
  config: PlanAiConfig,
  sheetImagePngBase64: string,
  sheet: { widthPoints: number; heightPoints: number; pageLabel: string },
  fetchImpl: FetchLike = fetch,
  onFailure?: (source: 'home' | 'open', error: Error) => void,
): Promise<TakeoffProposalsResult | null> {
  const candidates: { source: 'home' | 'open'; settings: OpenModelSettings }[] = [];
  if (config.homeAi) candidates.push({ source: 'home', settings: config.homeAi });
  if (config.openModel) candidates.push({ source: 'open', settings: config.openModel });
  if (candidates.length === 0) return null;
  const prompt = `${SYSTEM}\n\nThis is sheet "${sheet.pageLabel}" of a construction plan set. Suggest takeoff measurements for what you can see.`;
  for (const { source, settings } of candidates) {
    try {
      const answer = await askOpenModelWithFallback(
        settings,
        {
          text: prompt,
          image: { mediaType: 'image/png', data: sheetImagePngBase64 },
          maxTokens: 3000,
          timeoutMs: 120_000,
        },
        fetchImpl,
      );
      const proposals = proposalsFromReply(extractJsonObject(answer.reply), sheet);
      return { proposals, model: answer.model, source };
    } catch (error) {
      onFailure?.(source, error as Error);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Room proposals (plan import): the model suggests room rectangles with name
// guesses. Stored as proposed area measurements like every other suggestion —
// accepting one makes it a traced room that can be imported into House Studio.
// The model supplies positions and labels only; dimensions are computed later
// from the sheet's calibrated scale. Never claimed as detection.
// ---------------------------------------------------------------------------------------------

const RoomProposalSchema = z.object({
  name: z.string().min(1).max(80),
  rect: z.object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    w: z.number().min(0).max(1),
    h: z.number().min(0).max(1),
  }),
});

const RoomProposalsSchema = z.object({ rooms: z.array(RoomProposalSchema).max(40) });

const ROOM_SYSTEM = [
  'You look at a construction floor plan sheet image and suggest the rooms you can see, so a contractor can turn the plan into an editable model.',
  'Reply with ONLY a JSON object {"rooms": [...]}, no prose. Each room: "name" your best guess at the room name as printed on the plan or from what you see (e.g. "Kitchen", "Bedroom 2", "Bath"); "rect" {"x","y","w","h"} the room outline as fractions of the sheet width and height, origin at the top-left.',
  'Only suggest rooms you can actually see in the image. Never invent dimensions, quantities or prices — positions and names only. At most 40 rooms. If you cannot read the sheet, reply {"rooms": []}.',
].join('\n');

/**
 * Convert a validated room reply into area-measurement drafts (four-corner
 * polygons in sheet points). Degenerate rectangles are dropped; coordinates
 * are clamped into the sheet.
 */
export function roomProposalsFromReply(
  reply: unknown,
  sheet: { widthPoints: number; heightPoints: number },
): TakeoffProposalDraft[] {
  const parsed = RoomProposalsSchema.safeParse(reply);
  if (!parsed.success) return [];
  const out: TakeoffProposalDraft[] = [];
  for (const room of parsed.data.rooms) {
    const x0 = Math.min(1, Math.max(0, room.rect.x));
    const y0 = Math.min(1, Math.max(0, room.rect.y));
    const x1 = Math.min(1, Math.max(0, room.rect.x + room.rect.w));
    const y1 = Math.min(1, Math.max(0, room.rect.y + room.rect.h));
    if (x1 - x0 < 0.005 || y1 - y0 < 0.005) continue;
    const corners = [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ];
    const points: PlanTakeoffPoint[] = [];
    let valid = true;
    for (const c of corners) {
      const point = { x: c.x * sheet.widthPoints, y: c.y * sheet.heightPoints };
      if (!PlanTakeoffPointSchema.safeParse(point).success) {
        valid = false;
        break;
      }
      points.push(point);
    }
    if (!valid) continue;
    out.push({ kind: 'area', label: room.name, trade: null, points });
  }
  return out;
}

/**
 * Ask the connected AI for room suggestions on one sheet image.
 * Returns null when no AI is configured or the answer cannot be used.
 */
export async function proposeRoomsWithAi(
  config: PlanAiConfig,
  sheetImagePngBase64: string,
  sheet: { widthPoints: number; heightPoints: number; pageLabel: string },
  fetchImpl: FetchLike = fetch,
  onFailure?: (source: 'home' | 'open', error: Error) => void,
): Promise<TakeoffProposalsResult | null> {
  const candidates: { source: 'home' | 'open'; settings: OpenModelSettings }[] = [];
  if (config.homeAi) candidates.push({ source: 'home', settings: config.homeAi });
  if (config.openModel) candidates.push({ source: 'open', settings: config.openModel });
  if (candidates.length === 0) return null;
  const prompt = `${ROOM_SYSTEM}\n\nThis is sheet "${sheet.pageLabel}" of a construction plan set. Suggest the rooms you can see.`;
  for (const { source, settings } of candidates) {
    try {
      const answer = await askOpenModelWithFallback(
        settings,
        {
          text: prompt,
          image: { mediaType: 'image/png', data: sheetImagePngBase64 },
          maxTokens: 3000,
          timeoutMs: 120_000,
        },
        fetchImpl,
      );
      const proposals = roomProposalsFromReply(extractJsonObject(answer.reply), sheet);
      return { proposals, model: answer.model, source };
    } catch (error) {
      onFailure?.(source, error as Error);
    }
  }
  return null;
}
