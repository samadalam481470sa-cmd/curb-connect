// Plan import: turn rooms traced on a calibrated plan sheet into an editable
// House Studio house, and keep them in sync when the contractor re-traces.
//
// Flow: the contractor uploads a plan PDF they have the right to use (their own
// designs, purchased plan sets, client plans — Field Pro never fetches plans
// from third-party websites), calibrates the sheet in Plan Takeoff, traces
// rooms with the area tool (or accepts AI room suggestions), then imports the
// traced rooms here. The import creates a draft studio house whose spec carries
// the rooms as explicit rectangles, so every existing House Studio flow works
// unchanged: room editing, takeoff, studio cost, concept check, 3D, estimate
// snapshots, lot placement, Start build.
//
// Honesty rules: dimensions come only from traced points at the sheet's
// calibrated scale; an uncalibrated sheet imports nothing; AI room suggestions
// stay proposals until accepted (method 'agent-accepted' is recorded when they
// are); re-trace sync reports differences first and applies only on explicit
// confirm — studio edits are never silently overwritten.
import {
  PlanImportHouseCreateSchema,
  PlanImportHouseResponseSchema,
  PlanImportSyncRequestSchema,
  PlanImportSyncResponseSchema,
  PlanTakeoffProposalsResponseSchema,
  StudioHouseSettingsSchema,
  StudioHouseSpecSchema,
  applyTracedRoomUpdates,
  diffTracedRooms,
  guessRoomKind,
  roomRectFromPolygon,
  toHouseRect,
  tracedRoomsToSpec,
  type PlanImportProvenance,
  type PlanImportRoomPick,
  type PlanTakeoffMeasurement,
  type PlanTakeoffSheet,
  type StudioHouseSpec,
  type TracedRoom,
} from '@fieldline/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
// NOTE: the barrel import below must stay first (circular schema graph — see
// permitLeads/funnel/store.ts for why).
import '../../db/schema';
import { studioHouses } from '../../db/schema/homeBuilder';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { auditRequest } from '../../services/audit';
import { assertUnderLimit, findHouse, toHouse } from '../homeBuilder/studioHouses';
import { planTakeoffStoreFor, renderSheetPng } from './takeoff';
import { proposeRoomsWithAi } from './takeoff-ai';

const ProjectParams = z.object({ projectId: z.string().uuid() });
const SheetParams = z.object({ projectId: z.string().uuid(), sheetId: z.string().uuid() });
const HouseParams = z.object({ id: z.string().uuid() });

const IMPORT_NOTE =
  'Rooms measured from your plan at the sheet scale. Wall height (9 ft) and roof pitch (6/12) start at the studio defaults — change them in House Studio. Open the house to edit rooms, snapshot an estimate, place it on a lot, or Start build.';
const ROOM_PROPOSALS_NOTE =
  'AI room suggestions added as proposals. They are guesses from the sheet image — accept each one you agree with (it becomes a traced room you can import), reject the rest. Nothing is created until you accept.';
const SYNC_PREVIEW_NOTE =
  'Preview only — nothing changed. Applying updates room positions and sizes from the re-traced plan; your room names, kinds and hand edits stay.';
const SYNC_APPLIED_NOTE =
  'Room positions and sizes updated from the re-traced plan. Room names, kinds and hand edits were kept.';

/**
 * Convert picked area measurements into traced rooms (rects in sheet feet).
 * Throws a contractor-readable problem when a pick cannot become a room:
 * uncalibrated sheet, missing measurement, wrong sheet, not an area, still a
 * proposal, or a degenerate outline.
 */
export function tracedRoomsFromPicks(
  measurements: readonly PlanTakeoffMeasurement[],
  sheet: PlanTakeoffSheet,
  picks: readonly PlanImportRoomPick[],
): TracedRoom[] {
  if (sheet.unitsPerPoint === null) {
    throw problem(
      'validation_failed',
      'Calibrate this sheet’s scale first — room dimensions come from the calibrated scale, never a guess.',
    );
  }
  const byId = new Map(measurements.map((m) => [m.id, m]));
  return picks.map((pick) => {
    const m = byId.get(pick.measurementId);
    if (!m) throw problem('validation_failed', 'One of the picked measurements no longer exists.');
    if (m.sheetId !== sheet.id) {
      throw problem('validation_failed', `"${m.label}" was traced on a different sheet. Import rooms one sheet at a time.`);
    }
    if (m.kind !== 'area') {
      throw problem('validation_failed', `"${m.label}" is a ${m.kind} measurement — only traced areas become rooms.`);
    }
    if (m.status !== 'active') {
      throw problem('validation_failed', `"${m.label}" is still an AI proposal. Accept it first, then import.`);
    }
    const rect = roomRectFromPolygon(m.points, sheet.unitsPerPoint);
    if (!rect) {
      throw problem('validation_failed', `"${m.label}" does not outline a measurable room. Re-trace it with at least 3 points.`);
    }
    return {
      measurementId: m.id,
      name: m.label,
      kind: pick.kind,
      level: pick.level,
      method: m.method === 'agent-accepted' ? ('agent-accepted' as const) : ('manual' as const),
      rect,
    };
  });
}

/** Full studio spec for an import: traced footprint + rooms, studio defaults for the rest. */
export function buildImportedSpec(traced: readonly TracedRoom[]): {
  spec: StudioHouseSpec;
  origin: { x: number; y: number };
  rotated: boolean;
} {
  let fields;
  try {
    fields = tracedRoomsToSpec(traced);
  } catch (err) {
    if (err instanceof RangeError) throw problem('validation_failed', err.message);
    throw err;
  }
  const spec = StudioHouseSpecSchema.parse({
    lengthFt: fields.lengthFt,
    widthFt: fields.widthFt,
    stories: fields.stories,
    bedrooms: fields.bedrooms,
    bathrooms: fields.bathrooms,
    garage: 'none',
    wallHeightFt: 9,
    roofPitch: 6,
    rooms: fields.rooms,
  });
  return { spec, origin: fields.origin, rotated: fields.rotated };
}

/**
 * Traced rooms for a sync, converted into house coordinates with the origin and
 * rotation stored at import time (origin stored in sheet points, so a later
 * recalibration still converts correctly).
 */
export function tracedRoomsForSync(
  measurements: readonly PlanTakeoffMeasurement[],
  sheet: PlanTakeoffSheet,
  measurementIds: readonly string[],
  provenance: PlanImportProvenance,
): TracedRoom[] {
  if (sheet.unitsPerPoint === null) {
    throw problem(
      'validation_failed',
      'The source sheet is no longer calibrated, so traced rooms cannot be measured. Calibrate it again first.',
    );
  }
  const origin = {
    x: provenance.originPointsX * sheet.unitsPerPoint,
    y: provenance.originPointsY * sheet.unitsPerPoint,
  };
  const byId = new Map(measurements.map((m) => [m.id, m]));
  return measurementIds.map((id) => {
    const m = byId.get(id);
    if (!m) throw problem('validation_failed', 'One of the picked measurements no longer exists.');
    if (m.sheetId !== sheet.id) {
      throw problem('validation_failed', `"${m.label}" was traced on a different sheet than the import.`);
    }
    if (m.kind !== 'area' || m.status !== 'active') {
      throw problem('validation_failed', `"${m.label}" is not an accepted traced area, so it cannot sync as a room.`);
    }
    const rect = roomRectFromPolygon(m.points, sheet.unitsPerPoint);
    if (!rect) {
      throw problem('validation_failed', `"${m.label}" does not outline a measurable room. Re-trace it with at least 3 points.`);
    }
    return {
      measurementId: m.id,
      name: m.label,
      kind: guessRoomKind(m.label),
      level: 1 as const,
      method: m.method === 'agent-accepted' ? ('agent-accepted' as const) : ('manual' as const),
      rect: toHouseRect(rect, origin, provenance.rotated),
    };
  });
}

export function registerPlanImportRoutes(app: Parameters<FastifyPluginAsyncZod>[0]): void {
  app.post(
    '/plan-to-bid/takeoff/projects/:projectId/import-house',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary:
          'Import traced rooms from a calibrated sheet as an editable House Studio house (plans the contractor uploaded only)',
        params: ProjectParams,
        body: PlanImportHouseCreateSchema,
        response: { 200: PlanImportHouseResponseSchema },
      },
    },
    async (request) => {
      const { orgId, userId } = requireOrg(request);
      const store = planTakeoffStoreFor(request);
      const project = await store.getProject(orgId, request.params.projectId);
      if (!project) throw problem('not_found', 'That takeoff project does not exist.');
      const sheet = await store.getSheet(orgId, request.params.projectId, request.body.sheetId);
      if (!sheet) throw problem('not_found', 'That sheet does not exist in this project.');
      const measurements = await store.listMeasurements(orgId, request.params.projectId);
      const traced = tracedRoomsFromPicks(measurements, sheet, request.body.rooms);
      const { spec, origin, rotated } = buildImportedSpec(traced);
      const provenance: PlanImportProvenance = {
        projectId: project.id,
        sheetId: sheet.id,
        fileName: project.fileName,
        sheetLabel: sheet.pageLabel,
        importedAt: new Date().toISOString(),
        measurementIds: traced.map((t) => t.measurementId),
        originPointsX: origin.x / sheet.unitsPerPoint!,
        originPointsY: origin.y / sheet.unitsPerPoint!,
        rotated,
      };
      const brief =
        `Imported from plan "${project.fileName ?? project.name}", sheet "${sheet.pageLabel}": ` +
        `${traced.length} room${traced.length === 1 ? '' : 's'} traced at the calibrated sheet scale. ` +
        'Wall height and roof pitch start at studio defaults.';
      const row = await tenantTx(request, async (tx) => {
        await assertUnderLimit(tx);
        const [inserted] = await tx
          .insert(studioHouses)
          .values({
            orgId,
            name: request.body.name,
            source: 'plan',
            brief,
            spec,
            settings: { planImport: provenance },
            createdByUserId: userId,
          })
          .returning();
        if (!inserted) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'studio_house.plan_imported',
          resourceType: 'studio_house',
          resourceId: inserted.id,
          after: { name: inserted.name, projectId: project.id, sheetId: sheet.id, rooms: traced.length },
        });
        return inserted;
      });
      return { house: toHouse(row), roomsImported: traced.length, note: IMPORT_NOTE };
    },
  );

  app.post(
    '/plan-to-bid/takeoff/projects/:projectId/sheets/:sheetId/room-proposals',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary:
          'Ask the connected AI for room suggestions on a sheet (guesses only — each must be accepted before it can be imported)',
        params: SheetParams,
        response: { 200: PlanTakeoffProposalsResponseSchema },
      },
    },
    async (request) => {
      const { orgId, userId } = requireOrg(request);
      const store = planTakeoffStoreFor(request);
      const project = await store.getProject(orgId, request.params.projectId);
      if (!project) throw problem('not_found', 'That takeoff project does not exist.');
      const { homeAi, openModel } = request.server.config;
      if (homeAi === null && openModel === null) {
        throw problem(
          'dependency_unavailable',
          'AI room suggestions need a connected AI model, and none is set up on this server. Tracing rooms by hand still works.',
          { retryable: true },
        );
      }
      const sheet = await store.getSheet(orgId, request.params.projectId, request.params.sheetId);
      if (!sheet) throw problem('not_found', 'That sheet does not exist in this project.');
      const bytes = await request.server.storage.get(project.storageKey).catch(() => null);
      if (!bytes || bytes.length !== project.byteSize) {
        throw problem('not_found', 'The stored plan file is unavailable.');
      }
      const png = await renderSheetPng(bytes, sheet);
      const result = await proposeRoomsWithAi(
        { homeAi, openModel },
        png,
        sheet,
        fetch,
        (source, error) =>
          request.log.info({ err: error.message, source }, 'plan import ai room proposals failed'),
      );
      if (!result) {
        throw problem(
          'dependency_unavailable',
          'The AI did not return usable room suggestions. Tracing rooms by hand still works.',
          { retryable: true },
        );
      }
      const proposals: PlanTakeoffMeasurement[] = [];
      for (const draft of result.proposals) {
        const created = await store.createMeasurement(
          orgId,
          request.params.projectId,
          {
            sheetId: sheet.id,
            kind: draft.kind,
            label: draft.label,
            trade: draft.trade,
            points: draft.points,
          },
          userId,
          { status: 'proposed', method: 'agent' },
        );
        if (created) proposals.push(created);
      }
      return {
        proposals,
        aiModel: result.model,
        aiSource: result.source,
        note:
          proposals.length === 0
            ? 'The AI did not suggest any rooms it could see on this sheet. Nothing was added.'
            : `${proposals.length} AI room suggestion${proposals.length === 1 ? '' : 's'} added as proposals. ${ROOM_PROPOSALS_NOTE}`,
      };
    },
  );

  app.post(
    '/studio-houses/:id/plan-rooms/sync',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['home builder'],
        summary:
          'Compare an imported house’s rooms against the re-traced plan; preview first, apply only on confirm',
        params: HouseParams,
        body: PlanImportSyncRequestSchema,
        response: { 200: PlanImportSyncResponseSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const houseRow = await tenantTx(request, (tx) => findHouse(tx, request.params.id));
      if (houseRow.deletedAt) {
        throw problem('conflict', 'This house is in the trash. Restore it before syncing rooms.');
      }
      if (houseRow.revision !== request.body.revision) {
        throw problem(
          'revision_conflict',
          `This house was saved elsewhere (now revision ${houseRow.revision}). Reload it before syncing.`,
        );
      }
      const settings = StudioHouseSettingsSchema.parse(houseRow.settings);
      const provenance = settings.planImport;
      if (!provenance) {
        throw problem('conflict', 'This house was not imported from a plan, so there is nothing to sync.');
      }
      const store = planTakeoffStoreFor(request);
      const project = await store.getProject(orgId, provenance.projectId);
      if (!project) {
        throw problem('conflict', 'The source plan project no longer exists, so its traced rooms cannot be re-read.');
      }
      const sheet = await store.getSheet(orgId, provenance.projectId, provenance.sheetId);
      if (!sheet) {
        throw problem('conflict', 'The source plan sheet no longer exists, so its traced rooms cannot be re-read.');
      }
      const measurements = await store.listMeasurements(orgId, provenance.projectId);
      const traced = tracedRoomsForSync(measurements, sheet, request.body.measurementIds, provenance);
      const spec = StudioHouseSpecSchema.parse(houseRow.spec);
      const currentRooms = spec.rooms ?? [];
      const changes = diffTracedRooms(currentRooms, traced, spec.roomEdits);
      if (!request.body.apply) {
        return { changes, applied: false, house: null, note: SYNC_PREVIEW_NOTE };
      }
      for (const t of traced) {
        if (t.rect.x < -0.05 || t.rect.y < -0.05 || t.rect.x + t.rect.w > spec.lengthFt + 0.05 || t.rect.y + t.rect.h > spec.widthFt + 0.05) {
          throw problem(
            'validation_failed',
            `"${t.name}" now falls outside the house footprint (${spec.lengthFt} × ${spec.widthFt} ft). Resize the footprint in House Studio first, then sync.`,
          );
        }
      }
      const nextSpec: StudioHouseSpec = { ...spec, rooms: applyTracedRoomUpdates(currentRooms, traced) };
      const updated = await tenantTx(request, async (tx) => {
        const [row] = await tx
          .update(studioHouses)
          .set({ spec: nextSpec, revision: sql`${studioHouses.revision} + 1`, updatedAt: new Date() })
          .where(
            and(eq(studioHouses.id, request.params.id), eq(studioHouses.revision, request.body.revision)),
          )
          .returning();
        if (!row) {
          const current = await findHouse(tx, request.params.id);
          throw problem(
            'revision_conflict',
            `This house was saved elsewhere (now revision ${current.revision}). Reload it before syncing.`,
          );
        }
        await auditRequest(request, tx, {
          orgId,
          action: 'studio_house.plan_rooms_synced',
          resourceType: 'studio_house',
          resourceId: row.id,
          after: { changes: changes.length, rooms: nextSpec.rooms?.length ?? 0 },
        });
        return row;
      });
      return { changes, applied: true, house: toHouse(updated), note: SYNC_APPLIED_NOTE };
    },
  );
}
