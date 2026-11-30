// `steelFraming` module: steel framing production. Frame/panel tracking
// across five stages (not fabricated -> fabricated -> loaded -> delivered
// -> installed) linked to jobs, land houses, House Studio plans and PM
// schedule tasks; a production dashboard fed only by entered production
// logs; production rescheduling around entered crew/machine capacity that
// previews every change (with the linked schedule task shift and its
// critical-path flag from the existing CPM engine) before anything is
// applied; material forecasts from booked frames and plan takeoff
// assemblies with contractor-entered lead time and waste; per-truck load
// manifests with typed-name signed delivery dockets and delivery photos;
// and a machine registry whose monitoring stays honestly not-connected
// until a real roll-former feed is connected — no fake readings anywhere.
import {
  CreateSteelForecastSchema,
  CreateSteelFrameSchema,
  CreateSteelMachineSchema,
  CreateSteelManifestSchema,
  CreateSteelProductionLogSchema,
  SignSteelManifestSchema,
  SteelDashboardSchema,
  SteelForecastListSchema,
  SteelForecastSchema,
  SteelFrameListSchema,
  SteelFrameSchema,
  SteelHouseOverlaySchema,
  SteelJobOptionListSchema,
  SteelMachineListSchema,
  SteelMachineSchema,
  SteelMachineStatusSchema,
  SteelManifestFramesSchema,
  SteelManifestListSchema,
  SteelManifestSchema,
  SteelProductionLogListSchema,
  SteelProductionLogSchema,
  SteelRescheduleApplyResultSchema,
  SteelRescheduleApplySchema,
  SteelReschedulePreviewSchema,
  SteelRescheduleRequestSchema,
  SteelTelemetryResultSchema,
  STEEL_FRAME_STAGE_COLORS,
  STEEL_FRAME_STAGE_LABELS,
  STEEL_FRAME_STAGES,
  UpdateSteelFrameSchema,
  UpdateSteelMachineSchema,
  UpdateSteelManifestSchema,
  UpdateSteelProductionLogSchema,
  steelQuantityProgressPercent,
  steelStageProgressPercent,
  type SteelFrameStage,
} from '@fieldline/contracts';
import { and, asc, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  crews,
  fleetAssets,
  jobs,
  planTakeoffAssemblies,
  planTakeoffMeasurements,
  scheduleDependencies,
  scheduleTasks,
  steelForecasts,
  steelFrames,
  steelMachines,
  steelManifestFrames,
  steelManifests,
  steelProductionLogs,
} from '../../db/schema';
import type { Tx } from '../../db/runtime';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { auditRequest } from '../../services/audit';
import { typedSignatureMatches } from '../changeorders/attestation';
import { computeCriticalPath, type CpmDependencyInput, type CpmTaskInput } from '../projectManagement/criticalPath';
import {
  bucketOutput,
  buildForecastLines,
  canTransitionStage,
  forecastOrderBy,
  framesReadyToLoad,
  manifestDocumentHash,
  previewReschedule,
  stageTimestampField,
  summarizeJob,
  type ForecastMeasurementFact,
  type RescheduleResult,
} from './logic';

const READ = 'steel:read';
const WRITE = 'steel:write';
const MANAGE = 'steel:manage';

const UUID = z.uuid();
const FrameParams = z.object({ frameId: UUID });
const LogParams = z.object({ logId: UUID });
const ForecastParams = z.object({ forecastId: UUID });
const ManifestParams = z.object({ manifestId: UUID });
const MachineParams = z.object({ machineId: UUID });
const HouseParams = z.object({ studioHouseId: UUID });
const FrameListQuery = z.object({
  jobId: UUID.optional(),
  stage: z.enum(['not_fabricated', 'fabricated', 'loaded', 'delivered', 'installed']).optional(),
  landHouseId: UUID.optional(),
  studioHouseId: UUID.optional(),
});
const DashboardQuery = z.object({
  jobId: UUID.optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});
const LogListQuery = z.object({
  jobId: UUID.optional(),
  frameId: UUID.optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});
const ForecastListQuery = z.object({ jobId: UUID.optional() });
const ManifestListQuery = z.object({
  jobId: UUID.optional(),
  status: z.enum(['draft', 'loaded', 'delivered', 'signed']).optional(),
});

type FrameRow = typeof steelFrames.$inferSelect;
type LogRow = typeof steelProductionLogs.$inferSelect;
type ForecastRow = typeof steelForecasts.$inferSelect;
type ManifestRow = typeof steelManifests.$inferSelect;
type MachineRow = typeof steelMachines.$inferSelect;

const num = (v: string | null) => (v === null ? null : Number(v));
const day = (v: string | Date | null) =>
  v === null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);

async function jobLookup(tx: Tx, orgId: string, jobIds: readonly string[]) {
  const map = new Map<string, { number: string; title: string }>();
  if (jobIds.length === 0) return map;
  const rows = await tx
    .select({ id: jobs.id, number: jobs.number, title: jobs.title })
    .from(jobs)
    .where(and(eq(jobs.orgId, orgId), inArray(jobs.id, [...jobIds])));
  for (const row of rows) map.set(row.id, { number: row.number, title: row.title });
  return map;
}

async function crewLookup(tx: Tx, orgId: string, crewIds: readonly (string | null)[]) {
  const map = new Map<string, string>();
  const ids = [...new Set(crewIds.filter((v): v is string => v !== null))];
  if (ids.length === 0) return map;
  const rows = await tx
    .select({ id: crews.id, name: crews.name })
    .from(crews)
    .where(and(eq(crews.orgId, orgId), inArray(crews.id, ids)));
  for (const row of rows) map.set(row.id, row.name);
  return map;
}

function frameDto(
  row: FrameRow,
  job: { number: string; title: string } | undefined,
  crewName: string | null,
) {
  const plannedSteelLb = num(row.plannedSteelLb);
  const producedSteelLb = num(row.producedSteelLb);
  return {
    id: row.id,
    jobId: row.jobId,
    jobNumber: job?.number ?? '',
    jobTitle: job?.title ?? '',
    landHouseId: row.landHouseId,
    studioHouseId: row.studioHouseId,
    scheduleTaskId: row.scheduleTaskId,
    label: row.label,
    kind: row.kind,
    stage: row.stage,
    plannedSteelLb,
    producedSteelLb,
    stageProgressPercent: steelStageProgressPercent(row.stage),
    quantityProgressPercent: steelQuantityProgressPercent(producedSteelLb, plannedSteelLb),
    plannedOn: day(row.plannedOn),
    fabricatedAt: row.fabricatedAt?.toISOString() ?? null,
    loadedAt: row.loadedAt?.toISOString() ?? null,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    installedAt: row.installedAt?.toISOString() ?? null,
    crewId: row.crewId,
    crewName,
    machineName: row.machineName,
    positionLabel: row.positionLabel,
    notes: row.notes,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function frameDtos(tx: Tx, orgId: string, rows: readonly FrameRow[]) {
  const jobMap = await jobLookup(tx, orgId, rows.map((r) => r.jobId));
  const crewMap = await crewLookup(tx, orgId, rows.map((r) => r.crewId));
  return rows.map((row) =>
    frameDto(row, jobMap.get(row.jobId), row.crewId ? (crewMap.get(row.crewId) ?? null) : null),
  );
}

async function requireJob(tx: Tx, orgId: string, jobId: string) {
  const [job] = await tx
    .select({ id: jobs.id, number: jobs.number, title: jobs.title })
    .from(jobs)
    .where(and(eq(jobs.orgId, orgId), eq(jobs.id, jobId)));
  if (!job) throw problem('not_found', 'Job not found.');
  return job;
}

async function requireFrame(tx: Tx, orgId: string, frameId: string) {
  const [row] = await tx
    .select()
    .from(steelFrames)
    .where(and(eq(steelFrames.orgId, orgId), eq(steelFrames.id, frameId)));
  if (!row) throw problem('not_found', 'Frame not found.');
  return row;
}

function logDto(
  row: LogRow,
  jobNumber: string,
  frameLabel: string | null,
  crewName: string | null,
) {
  return {
    id: row.id,
    jobId: row.jobId,
    jobNumber,
    frameId: row.frameId,
    frameLabel,
    logDate: day(row.logDate) ?? '',
    steelProducedLb: num(row.steelProducedLb),
    framesCompleted: row.framesCompleted,
    crewId: row.crewId,
    crewName,
    machineName: row.machineName,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
  };
}

async function logDtos(tx: Tx, orgId: string, rows: readonly LogRow[]) {
  const jobMap = await jobLookup(tx, orgId, rows.map((r) => r.jobId));
  const crewMap = await crewLookup(tx, orgId, rows.map((r) => r.crewId));
  const frameIds = [...new Set(rows.map((r) => r.frameId).filter((v): v is string => v !== null))];
  const frameMap = new Map<string, string>();
  if (frameIds.length > 0) {
    const found = await tx
      .select({ id: steelFrames.id, label: steelFrames.label })
      .from(steelFrames)
      .where(and(eq(steelFrames.orgId, orgId), inArray(steelFrames.id, frameIds)));
    for (const f of found) frameMap.set(f.id, f.label);
  }
  return rows.map((row) =>
    logDto(
      row,
      jobMap.get(row.jobId)?.number ?? '',
      row.frameId ? (frameMap.get(row.frameId) ?? null) : null,
      row.crewId ? (crewMap.get(row.crewId) ?? null) : null,
    ),
  );
}

function forecastDto(row: ForecastRow, jobNumber: string) {
  return {
    id: row.id,
    jobId: row.jobId,
    jobNumber,
    takeoffProjectId: row.takeoffProjectId,
    neededBy: day(row.neededBy),
    leadTimeDays: row.leadTimeDays,
    wastePercent: num(row.wastePercent),
    orderBy: day(row.orderBy),
    lines: row.lines,
    missingInputs: row.missingInputs,
    createdAt: row.createdAt.toISOString(),
  };
}

function machineDto(row: MachineRow) {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    capacityPerDay: row.capacityPerDay,
    connectionState: row.connectionState,
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    notes: row.notes,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function manifestDto(tx: Tx, orgId: string, row: ManifestRow) {
  const jobMap = await jobLookup(tx, orgId, [row.jobId]);
  const links = await tx
    .select({ frameId: steelManifestFrames.frameId })
    .from(steelManifestFrames)
    .where(and(eq(steelManifestFrames.orgId, orgId), eq(steelManifestFrames.manifestId, row.id)));
  const frameRows =
    links.length > 0
      ? await tx
          .select()
          .from(steelFrames)
          .where(
            and(
              eq(steelFrames.orgId, orgId),
              inArray(
                steelFrames.id,
                links.map((l) => l.frameId),
              ),
            ),
          )
          .orderBy(asc(steelFrames.label))
      : [];
  let truckName: string | null = null;
  if (row.truckAssetId) {
    const [asset] = await tx
      .select({ name: fleetAssets.name })
      .from(fleetAssets)
      .where(and(eq(fleetAssets.orgId, orgId), eq(fleetAssets.id, row.truckAssetId)));
    truckName = asset?.name ?? null;
  }
  return {
    id: row.id,
    jobId: row.jobId,
    jobNumber: jobMap.get(row.jobId)?.number ?? '',
    jobTitle: jobMap.get(row.jobId)?.title ?? '',
    truckAssetId: row.truckAssetId,
    truckName,
    driverName: row.driverName,
    plannedOn: day(row.plannedOn),
    status: row.status,
    frames: await frameDtos(tx, orgId, frameRows),
    photoRefs: row.photoRefs as { label: string; reference: string }[],
    signatureName: row.signatureName,
    signedAt: row.signedAt?.toISOString() ?? null,
    documentSha256: row.documentSha256,
    notes: row.notes,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Validate manifest frames: same org, same job, fabricated or later. Returns the rows. */
async function validateManifestFrames(
  tx: Tx,
  orgId: string,
  jobId: string,
  frameIds: readonly string[],
) {
  if (frameIds.length === 0) return [] as FrameRow[];
  const rows = await tx
    .select()
    .from(steelFrames)
    .where(and(eq(steelFrames.orgId, orgId), inArray(steelFrames.id, [...frameIds])));
  if (rows.length !== new Set(frameIds).size) {
    throw problem('not_found', 'One or more frames were not found.');
  }
  const wrongJob = rows.filter((r) => r.jobId !== jobId);
  if (wrongJob.length > 0) {
    throw problem(
      'validation_failed',
      `These frames belong to a different job: ${wrongJob.map((r) => r.label).join(', ')}.`,
    );
  }
  const readiness = framesReadyToLoad(rows);
  if (!readiness.ready) {
    throw problem(
      'validation_failed',
      `These frames are not fabricated yet and cannot go on a load: ${readiness.notReadyLabels.join(', ')}.`,
    );
  }
  return rows;
}

async function buildReschedulePreview(
  tx: Tx,
  orgId: string,
  jobId: string,
  movedFrameId: string,
  newPlannedOn: string,
) {
  const frameRows = await tx
    .select()
    .from(steelFrames)
    .where(and(eq(steelFrames.orgId, orgId), eq(steelFrames.jobId, jobId)))
    .orderBy(asc(steelFrames.plannedOn), asc(steelFrames.label))
    .limit(1000);
  const moved = frameRows.find((f) => f.id === movedFrameId);
  if (!moved) throw problem('not_found', 'Frame not found on this job.');

  const taskRows = await tx
    .select()
    .from(scheduleTasks)
    .where(and(eq(scheduleTasks.orgId, orgId), eq(scheduleTasks.jobId, jobId)))
    .limit(500);
  const depRows = await tx
    .select()
    .from(scheduleDependencies)
    .where(and(eq(scheduleDependencies.orgId, orgId), eq(scheduleDependencies.jobId, jobId)))
    .limit(1000);

  const cpmTasks: CpmTaskInput[] = taskRows.map((t) => ({
    id: t.id,
    title: t.title,
    startsOn: day(t.startsOn) ?? '',
    endsOn: day(t.endsOn) ?? '',
    predecessorTaskId: t.predecessorTaskId,
  }));
  const cpmDeps: CpmDependencyInput[] = depRows.map((d) => ({
    predecessorTaskId: d.predecessorTaskId,
    successorTaskId: d.successorTaskId,
    lagDays: d.lagDays,
  }));
  const cpm = computeCriticalPath(cpmTasks, cpmDeps);
  const criticalTaskIds = new Set(cpm.ok ? cpm.criticalPath : []);
  const criticalPathState = cpm.ok ? 'computed' : cpm.reason === 'cycle' ? 'cycle' : 'empty';

  const crewRows = await tx
    .select({ id: crews.id, name: crews.name, capacityPerDay: crews.capacityPerDay })
    .from(crews)
    .where(eq(crews.orgId, orgId))
    .limit(500);
  const machineRows = await tx
    .select({ name: steelMachines.name, capacityPerDay: steelMachines.capacityPerDay })
    .from(steelMachines)
    .where(eq(steelMachines.orgId, orgId))
    .limit(500);

  const result: RescheduleResult = previewReschedule({
    frames: frameRows.map((f) => ({
      id: f.id,
      label: f.label,
      plannedOn: day(f.plannedOn),
      crewId: f.crewId,
      machineName: f.machineName,
      scheduleTaskId: f.scheduleTaskId,
    })),
    tasks: taskRows.map((t) => ({
      id: t.id,
      title: t.title,
      startsOn: day(t.startsOn) ?? '',
      endsOn: day(t.endsOn) ?? '',
    })),
    movedFrameId,
    newPlannedOn,
    crewCapacity: new Map(crewRows.map((c) => [c.id, c.capacityPerDay])),
    crewNames: new Map(crewRows.map((c) => [c.id, c.name])),
    machineCapacity: new Map(
      machineRows
        .filter((m) => m.capacityPerDay !== null)
        .map((m) => [m.name, m.capacityPerDay as number]),
    ),
    criticalTaskIds,
  });

  return {
    jobId,
    changes: result.changes,
    unchangedCount: result.unchangedCount,
    missingInputs: result.missingInputs,
    criticalPathState: criticalPathState as 'computed' | 'empty' | 'cycle',
    message:
      result.changes.length === 0
        ? 'No dates need to move. The production schedule already fits entered crew and machine capacity.'
        : `${result.changes.length} frame(s) would move. Review each change below — nothing is applied until you confirm.`,
  };
}

const steelFramingModule: FastifyPluginAsyncZod = async (app) => {
  // ---------------------------------------------------------- job picker
  app.get(
    '/steel-framing/jobs',
    {
      config: { permission: READ },
      schema: {
        tags: ['steel-framing'],
        summary: 'Jobs with steel frame counts, for pickers.',
        response: { 200: SteelJobOptionListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const jobRows = await tx
          .select({ id: jobs.id, number: jobs.number, title: jobs.title })
          .from(jobs)
          .where(eq(jobs.orgId, orgId))
          .orderBy(asc(jobs.number))
          .limit(500);
        const frameRows = await tx
          .select({ jobId: steelFrames.jobId })
          .from(steelFrames)
          .where(eq(steelFrames.orgId, orgId))
          .limit(5000);
        const counts = new Map<string, number>();
        for (const f of frameRows) counts.set(f.jobId, (counts.get(f.jobId) ?? 0) + 1);
        return {
          items: jobRows.map((j) => ({
            id: j.id,
            number: j.number,
            title: j.title,
            frameCount: counts.get(j.id) ?? 0,
          })),
        };
      });
    },
  );

  // ---------------------------------------------------------- frames
  app.get(
    '/steel-framing/frames',
    {
      config: { permission: READ },
      schema: {
        tags: ['steel-framing'],
        querystring: FrameListQuery,
        summary: 'Frames/panels, filterable by job, stage, land house or studio house.',
        response: { 200: SteelFrameListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const conditions = [eq(steelFrames.orgId, orgId)];
        if (request.query.jobId) conditions.push(eq(steelFrames.jobId, request.query.jobId));
        if (request.query.stage) conditions.push(eq(steelFrames.stage, request.query.stage));
        if (request.query.landHouseId)
          conditions.push(eq(steelFrames.landHouseId, request.query.landHouseId));
        if (request.query.studioHouseId)
          conditions.push(eq(steelFrames.studioHouseId, request.query.studioHouseId));
        const rows = await tx
          .select()
          .from(steelFrames)
          .where(and(...conditions))
          .orderBy(asc(steelFrames.plannedOn), asc(steelFrames.label))
          .limit(1000);
        return { items: await frameDtos(tx, orgId, rows) };
      });
    },
  );

  app.post(
    '/steel-framing/frames',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        body: CreateSteelFrameSchema,
        summary: 'Create a frame/panel on a job (starts not fabricated).',
        response: { 201: SteelFrameSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const created = await tenantTx(request, async (tx) => {
        await requireJob(tx, orgId, request.body.jobId);
        const [row] = await tx
          .insert(steelFrames)
          .values({
            orgId,
            jobId: request.body.jobId,
            landHouseId: request.body.landHouseId,
            studioHouseId: request.body.studioHouseId,
            scheduleTaskId: request.body.scheduleTaskId,
            label: request.body.label,
            kind: request.body.kind,
            plannedSteelLb:
              request.body.plannedSteelLb === null ? null : String(request.body.plannedSteelLb),
            producedSteelLb:
              request.body.producedSteelLb === null ? null : String(request.body.producedSteelLb),
            plannedOn: request.body.plannedOn,
            crewId: request.body.crewId,
            machineName: request.body.machineName,
            positionLabel: request.body.positionLabel,
            notes: request.body.notes,
          })
          .returning();
        if (!row) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'steel_frame.created',
          resourceType: 'steel_frame',
          resourceId: row.id,
          after: { label: row.label, jobId: row.jobId, stage: row.stage },
        });
        return row;
      });
      const [dto] = await tenantTx(request, (tx) => frameDtos(tx, orgId, [created]));
      if (!dto) throw problem('internal');
      return reply.code(201).send(dto);
    },
  );

  app.get(
    '/steel-framing/frames/:frameId',
    {
      config: { permission: READ },
      schema: {
        tags: ['steel-framing'],
        params: FrameParams,
        summary: 'One frame/panel.',
        response: { 200: SteelFrameSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const row = await requireFrame(tx, orgId, request.params.frameId);
        const [dto] = await frameDtos(tx, orgId, [row]);
        return dto!;
      });
    },
  );

  app.patch(
    '/steel-framing/frames/:frameId',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        params: FrameParams,
        body: UpdateSteelFrameSchema,
        summary: 'Update a frame, including stage moves (forward, or one-step correction).',
        response: { 200: SteelFrameSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const frame = await requireFrame(tx, orgId, request.params.frameId);
        const b = request.body;
        if (b.stage !== undefined && !canTransitionStage(frame.stage, b.stage)) {
          throw problem(
            'validation_failed',
            `A frame cannot move from ${STEEL_FRAME_STAGE_LABELS[frame.stage]} back to ${STEEL_FRAME_STAGE_LABELS[b.stage]}. Only forward moves and one-step corrections are allowed.`,
          );
        }
        const stampField = b.stage !== undefined ? stageTimestampField(b.stage) : null;
        const [updated] = await tx
          .update(steelFrames)
          .set({
            ...(b.label !== undefined && { label: b.label }),
            ...(b.kind !== undefined && { kind: b.kind }),
            ...(b.stage !== undefined && { stage: b.stage }),
            ...(b.landHouseId !== undefined && { landHouseId: b.landHouseId }),
            ...(b.studioHouseId !== undefined && { studioHouseId: b.studioHouseId }),
            ...(b.scheduleTaskId !== undefined && { scheduleTaskId: b.scheduleTaskId }),
            ...(b.plannedSteelLb !== undefined && {
              plannedSteelLb: b.plannedSteelLb === null ? null : String(b.plannedSteelLb),
            }),
            ...(b.producedSteelLb !== undefined && {
              producedSteelLb: b.producedSteelLb === null ? null : String(b.producedSteelLb),
            }),
            ...(b.plannedOn !== undefined && { plannedOn: b.plannedOn }),
            ...(b.crewId !== undefined && { crewId: b.crewId }),
            ...(b.machineName !== undefined && { machineName: b.machineName }),
            ...(b.positionLabel !== undefined && { positionLabel: b.positionLabel }),
            ...(b.notes !== undefined && { notes: b.notes }),
            ...(stampField !== null && { [stampField]: new Date() }),
            revision: frame.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(steelFrames.orgId, orgId), eq(steelFrames.id, frame.id)))
          .returning();
        if (!updated) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'steel_frame.updated',
          resourceType: 'steel_frame',
          resourceId: frame.id,
          before: { stage: frame.stage, plannedOn: day(frame.plannedOn) },
          after: { stage: updated.stage, plannedOn: day(updated.plannedOn) },
        });
        const [dto] = await frameDtos(tx, orgId, [updated]);
        return dto!;
      });
    },
  );

  app.delete(
    '/steel-framing/frames/:frameId',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        params: FrameParams,
        summary: 'Delete a frame/panel record.',
        response: { 200: z.object({ deleted: z.literal(true) }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const frame = await requireFrame(tx, orgId, request.params.frameId);
        await tx
          .delete(steelFrames)
          .where(and(eq(steelFrames.orgId, orgId), eq(steelFrames.id, frame.id)));
        await auditRequest(request, tx, {
          orgId,
          action: 'steel_frame.deleted',
          resourceType: 'steel_frame',
          resourceId: frame.id,
          before: { label: frame.label, jobId: frame.jobId, stage: frame.stage },
        });
        return { deleted: true as const };
      });
    },
  );

  app.get(
    '/steel-framing/houses/:studioHouseId/overlay',
    {
      config: { permission: READ },
      schema: {
        tags: ['steel-framing'],
        params: HouseParams,
        summary: 'Frames for a House Studio plan, grouped by stage for the house-model overlay.',
        response: { 200: SteelHouseOverlaySchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const rows = await tx
          .select()
          .from(steelFrames)
          .where(
            and(
              eq(steelFrames.orgId, orgId),
              eq(steelFrames.studioHouseId, request.params.studioHouseId),
            ),
          )
          .orderBy(asc(steelFrames.label))
          .limit(1000);
        const dtos = await frameDtos(tx, orgId, rows);
        return {
          studioHouseId: request.params.studioHouseId,
          totalFrames: dtos.length,
          byStage: STEEL_FRAME_STAGES.map((stage: SteelFrameStage) => ({
            stage,
            label: STEEL_FRAME_STAGE_LABELS[stage],
            color: STEEL_FRAME_STAGE_COLORS[stage],
            frames: dtos.filter((f) => f.stage === stage),
          })),
        };
      });
    },
  );

  // ---------------------------------------------------------- dashboard
  app.get(
    '/steel-framing/dashboard',
    {
      config: { permission: READ },
      schema: {
        tags: ['steel-framing'],
        querystring: DashboardQuery,
        summary: 'Production dashboard: jobs by production status, frames by stage, entered output by day/week.',
        response: { 200: SteelDashboardSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const jobRows = await tx
          .select({ id: jobs.id, number: jobs.number, title: jobs.title })
          .from(jobs)
          .where(
            request.query.jobId
              ? and(eq(jobs.orgId, orgId), eq(jobs.id, request.query.jobId))
              : eq(jobs.orgId, orgId),
          )
          .orderBy(asc(jobs.number))
          .limit(500);
        const frameConditions = [eq(steelFrames.orgId, orgId)];
        if (request.query.jobId) frameConditions.push(eq(steelFrames.jobId, request.query.jobId));
        const frameRows = await tx
          .select()
          .from(steelFrames)
          .where(and(...frameConditions))
          .limit(5000);
        const logConditions = [eq(steelProductionLogs.orgId, orgId)];
        if (request.query.jobId)
          logConditions.push(eq(steelProductionLogs.jobId, request.query.jobId));
        if (request.query.from)
          logConditions.push(gte(steelProductionLogs.logDate, request.query.from));
        if (request.query.to) logConditions.push(lte(steelProductionLogs.logDate, request.query.to));
        const logRows = await tx
          .select()
          .from(steelProductionLogs)
          .where(and(...logConditions))
          .orderBy(asc(steelProductionLogs.logDate))
          .limit(5000);

        const facts = frameRows.map((f) => ({
          id: f.id,
          jobId: f.jobId,
          stage: f.stage,
          plannedSteelLb: num(f.plannedSteelLb),
          producedSteelLb: num(f.producedSteelLb),
        }));
        const missing: string[] = [];
        const missingPlanned = facts.filter((f) => f.plannedSteelLb === null).length;
        const missingProduced = facts.filter((f) => f.producedSteelLb === null).length;
        if (facts.length === 0) missing.push('No frames yet. Add frames to a job to start tracking.');
        if (missingPlanned > 0)
          missing.push(`${missingPlanned} frame(s) have no planned steel entered.`);
        if (missingProduced > 0)
          missing.push(`${missingProduced} frame(s) have no produced steel entered.`);
        if (logRows.length === 0)
          missing.push('No production logs yet. Output appears only from entered logs.');

        return {
          jobs: jobRows.map((j) => summarizeJob(j, facts)),
          framesByStage: STEEL_FRAME_STAGES.map((stage) => ({
            stage,
            label: STEEL_FRAME_STAGE_LABELS[stage],
            count: facts.filter((f) => f.stage === stage).length,
          })),
          outputByDay: bucketOutput(
            logRows.map((l) => ({
              logDate: day(l.logDate) ?? '',
              steelProducedLb: num(l.steelProducedLb),
            })),
            'day',
          ),
          outputByWeek: bucketOutput(
            logRows.map((l) => ({
              logDate: day(l.logDate) ?? '',
              steelProducedLb: num(l.steelProducedLb),
            })),
            'week',
          ),
          missing,
        };
      });
    },
  );

  // ---------------------------------------------------------- production logs
  app.get(
    '/steel-framing/production-logs',
    {
      config: { permission: READ },
      schema: {
        tags: ['steel-framing'],
        querystring: LogListQuery,
        summary: 'Entered production logs.',
        response: { 200: SteelProductionLogListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const conditions = [eq(steelProductionLogs.orgId, orgId)];
        if (request.query.jobId)
          conditions.push(eq(steelProductionLogs.jobId, request.query.jobId));
        if (request.query.frameId)
          conditions.push(eq(steelProductionLogs.frameId, request.query.frameId));
        if (request.query.from)
          conditions.push(gte(steelProductionLogs.logDate, request.query.from));
        if (request.query.to) conditions.push(lte(steelProductionLogs.logDate, request.query.to));
        const rows = await tx
          .select()
          .from(steelProductionLogs)
          .where(and(...conditions))
          .orderBy(desc(steelProductionLogs.logDate))
          .limit(1000);
        return { items: await logDtos(tx, orgId, rows) };
      });
    },
  );

  app.post(
    '/steel-framing/production-logs',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        body: CreateSteelProductionLogSchema,
        summary: 'Record entered production for a day.',
        response: { 201: SteelProductionLogSchema },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const created = await tenantTx(request, async (tx) => {
        await requireJob(tx, orgId, request.body.jobId);
        if (request.body.frameId) {
          const frame = await requireFrame(tx, orgId, request.body.frameId);
          if (frame.jobId !== request.body.jobId) {
            throw problem('validation_failed', 'That frame belongs to a different job.');
          }
        }
        const [row] = await tx
          .insert(steelProductionLogs)
          .values({
            orgId,
            jobId: request.body.jobId,
            frameId: request.body.frameId,
            logDate: request.body.logDate,
            steelProducedLb:
              request.body.steelProducedLb === null
                ? null
                : String(request.body.steelProducedLb),
            framesCompleted: request.body.framesCompleted,
            crewId: request.body.crewId,
            machineName: request.body.machineName,
            notes: request.body.notes,
            createdByUserId: userId,
          })
          .returning();
        if (!row) throw problem('internal');
        return row;
      });
      const [dto] = await tenantTx(request, (tx) => logDtos(tx, orgId, [created]));
      if (!dto) throw problem('internal');
      return reply.code(201).send(dto);
    },
  );

  app.patch(
    '/steel-framing/production-logs/:logId',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        params: LogParams,
        body: UpdateSteelProductionLogSchema,
        summary: 'Update a production log.',
        response: { 200: SteelProductionLogSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [log] = await tx
          .select()
          .from(steelProductionLogs)
          .where(
            and(
              eq(steelProductionLogs.orgId, orgId),
              eq(steelProductionLogs.id, request.params.logId),
            ),
          );
        if (!log) throw problem('not_found', 'Production log not found.');
        const b = request.body;
        const [updated] = await tx
          .update(steelProductionLogs)
          .set({
            ...(b.frameId !== undefined && { frameId: b.frameId }),
            ...(b.logDate !== undefined && { logDate: b.logDate }),
            ...(b.steelProducedLb !== undefined && {
              steelProducedLb: b.steelProducedLb === null ? null : String(b.steelProducedLb),
            }),
            ...(b.framesCompleted !== undefined && { framesCompleted: b.framesCompleted }),
            ...(b.crewId !== undefined && { crewId: b.crewId }),
            ...(b.machineName !== undefined && { machineName: b.machineName }),
            ...(b.notes !== undefined && { notes: b.notes }),
            updatedAt: new Date(),
          })
          .where(and(eq(steelProductionLogs.orgId, orgId), eq(steelProductionLogs.id, log.id)))
          .returning();
        if (!updated) throw problem('internal');
        const [dto] = await logDtos(tx, orgId, [updated]);
        return dto!;
      });
    },
  );

  app.delete(
    '/steel-framing/production-logs/:logId',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        params: LogParams,
        summary: 'Delete a production log.',
        response: { 200: z.object({ deleted: z.literal(true) }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [log] = await tx
          .select({ id: steelProductionLogs.id })
          .from(steelProductionLogs)
          .where(
            and(
              eq(steelProductionLogs.orgId, orgId),
              eq(steelProductionLogs.id, request.params.logId),
            ),
          );
        if (!log) throw problem('not_found', 'Production log not found.');
        await tx
          .delete(steelProductionLogs)
          .where(and(eq(steelProductionLogs.orgId, orgId), eq(steelProductionLogs.id, log.id)));
        return { deleted: true as const };
      });
    },
  );

  // ---------------------------------------------------------- reschedule
  app.post(
    '/steel-framing/reschedule/preview',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        body: SteelRescheduleRequestSchema,
        summary: 'Preview a production reschedule after a builder moves a frame date. Nothing is applied.',
        response: { 200: SteelReschedulePreviewSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        await requireJob(tx, orgId, request.body.jobId);
        return buildReschedulePreview(
          tx,
          orgId,
          request.body.jobId,
          request.body.movedFrameId,
          request.body.newPlannedOn,
        );
      });
    },
  );

  app.post(
    '/steel-framing/reschedule/apply',
    {
      config: { permission: WRITE, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        body: SteelRescheduleApplySchema,
        summary: 'Apply a previewed reschedule (requires explicit confirmation). Linked schedule tasks shift with their frames.',
        response: { 200: SteelRescheduleApplyResultSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        await requireJob(tx, orgId, request.body.jobId);
        const preview = await buildReschedulePreview(
          tx,
          orgId,
          request.body.jobId,
          request.body.movedFrameId,
          request.body.newPlannedOn,
        );
        for (const change of preview.changes) {
          await tx
            .update(steelFrames)
            .set({ plannedOn: change.afterPlannedOn, updatedAt: new Date() })
            .where(and(eq(steelFrames.orgId, orgId), eq(steelFrames.id, change.frameId)));
          if (change.scheduleTaskId && change.taskAfterStartsOn && change.taskAfterEndsOn) {
            await tx
              .update(scheduleTasks)
              .set({
                startsOn: change.taskAfterStartsOn,
                endsOn: change.taskAfterEndsOn,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(scheduleTasks.orgId, orgId),
                  eq(scheduleTasks.id, change.scheduleTaskId),
                ),
              );
          }
          await auditRequest(request, tx, {
            orgId,
            action: 'steel_frame.rescheduled',
            resourceType: 'steel_frame',
            resourceId: change.frameId,
            before: { plannedOn: change.beforePlannedOn },
            after: { plannedOn: change.afterPlannedOn },
            reason: change.reason,
          });
        }
        return {
          applied: true,
          message:
            preview.changes.length === 0
              ? 'Nothing needed to move. No dates were changed.'
              : `Applied ${preview.changes.length} change(s). Every moved frame and linked task is listed in the preview and audit log.`,
          preview,
        };
      });
    },
  );

  // ---------------------------------------------------------- forecasts
  app.post(
    '/steel-framing/forecasts',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        body: CreateSteelForecastSchema,
        summary: 'Run a material forecast from booked frames and (optionally) a plan takeoff project.',
        response: { 201: SteelForecastSchema },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const created = await tenantTx(request, async (tx) => {
        const job = await requireJob(tx, orgId, request.body.jobId);
        const frameRows = await tx
          .select({ plannedSteelLb: steelFrames.plannedSteelLb })
          .from(steelFrames)
          .where(and(eq(steelFrames.orgId, orgId), eq(steelFrames.jobId, request.body.jobId)))
          .limit(5000);

        const measurements: ForecastMeasurementFact[] = [];
        if (request.body.takeoffProjectId) {
          const measurementRows = await tx
            .select()
            .from(planTakeoffMeasurements)
            .where(
              and(
                eq(planTakeoffMeasurements.orgId, orgId),
                eq(planTakeoffMeasurements.projectId, request.body.takeoffProjectId),
                eq(planTakeoffMeasurements.status, 'active'),
              ),
            )
            .limit(2000);
          const assemblyIds = [
            ...new Set(
              measurementRows.map((m) => m.assemblyId).filter((v): v is string => v !== null),
            ),
          ];
          const assemblies =
            assemblyIds.length > 0
              ? await tx
                  .select()
                  .from(planTakeoffAssemblies)
                  .where(
                    and(
                      eq(planTakeoffAssemblies.orgId, orgId),
                      inArray(planTakeoffAssemblies.id, assemblyIds),
                    ),
                  )
              : [];
          const assemblyById = new Map(assemblies.map((a) => [a.id, a]));
          const steelTrades = new Set(['structural_steel', 'framing']);
          for (const m of measurementRows) {
            const assembly = m.assemblyId ? assemblyById.get(m.assemblyId) : undefined;
            if (!assembly) continue;
            if (!steelTrades.has(m.trade ?? '') && !steelTrades.has(assembly.trade)) continue;
            measurements.push({
              quantity: m.quantity,
              unit: m.unit,
              assemblyLines: assembly.lines.map((l) => ({
                material: l.material,
                qtyPerUnit: l.qtyPerUnit,
                unit: l.unit,
                wastePercent: l.wastePercent,
              })),
            });
          }
        }

        const { lines, missingInputs } = buildForecastLines({
          frames: frameRows.map((f) => ({ plannedSteelLb: num(f.plannedSteelLb) })),
          measurements,
          wastePercent: request.body.wastePercent,
        });
        if (request.body.neededBy === null) missingInputs.push('Needed-by date not entered.');
        if (request.body.leadTimeDays === null)
          missingInputs.push('Supplier lead time not entered.');
        if (request.body.wastePercent === null)
          missingInputs.push('Waste allowance not entered on the forecast.');

        const [row] = await tx
          .insert(steelForecasts)
          .values({
            orgId,
            jobId: request.body.jobId,
            takeoffProjectId: request.body.takeoffProjectId,
            neededBy: request.body.neededBy,
            leadTimeDays: request.body.leadTimeDays,
            wastePercent:
              request.body.wastePercent === null ? null : String(request.body.wastePercent),
            orderBy: forecastOrderBy(request.body.neededBy, request.body.leadTimeDays),
            lines,
            missingInputs,
            createdByUserId: userId,
          })
          .returning();
        if (!row) throw problem('internal');
        return { row, jobNumber: job.number };
      });
      return reply.code(201).send(forecastDto(created.row, created.jobNumber));
    },
  );

  app.get(
    '/steel-framing/forecasts',
    {
      config: { permission: READ },
      schema: {
        tags: ['steel-framing'],
        querystring: ForecastListQuery,
        summary: 'Material forecast runs.',
        response: { 200: SteelForecastListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const conditions = [eq(steelForecasts.orgId, orgId)];
        if (request.query.jobId) conditions.push(eq(steelForecasts.jobId, request.query.jobId));
        const rows = await tx
          .select()
          .from(steelForecasts)
          .where(and(...conditions))
          .orderBy(desc(steelForecasts.createdAt))
          .limit(200);
        const jobMap = await jobLookup(tx, orgId, rows.map((r) => r.jobId));
        return { items: rows.map((r) => forecastDto(r, jobMap.get(r.jobId)?.number ?? '')) };
      });
    },
  );

  app.get(
    '/steel-framing/forecasts/:forecastId',
    {
      config: { permission: READ },
      schema: {
        tags: ['steel-framing'],
        params: ForecastParams,
        summary: 'One material forecast run.',
        response: { 200: SteelForecastSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [row] = await tx
          .select()
          .from(steelForecasts)
          .where(
            and(eq(steelForecasts.orgId, orgId), eq(steelForecasts.id, request.params.forecastId)),
          );
        if (!row) throw problem('not_found', 'Forecast not found.');
        const jobMap = await jobLookup(tx, orgId, [row.jobId]);
        return forecastDto(row, jobMap.get(row.jobId)?.number ?? '');
      });
    },
  );

  // ---------------------------------------------------------- manifests
  app.get(
    '/steel-framing/manifests',
    {
      config: { permission: READ },
      schema: {
        tags: ['steel-framing'],
        querystring: ManifestListQuery,
        summary: 'Load manifests with their frames.',
        response: { 200: SteelManifestListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const conditions = [eq(steelManifests.orgId, orgId)];
        if (request.query.jobId) conditions.push(eq(steelManifests.jobId, request.query.jobId));
        if (request.query.status) conditions.push(eq(steelManifests.status, request.query.status));
        const rows = await tx
          .select()
          .from(steelManifests)
          .where(and(...conditions))
          .orderBy(desc(steelManifests.createdAt))
          .limit(200);
        const items = [];
        for (const row of rows) items.push(await manifestDto(tx, orgId, row));
        return { items };
      });
    },
  );

  app.post(
    '/steel-framing/manifests',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        body: CreateSteelManifestSchema,
        summary: 'Create a per-truck load manifest. Frames must be fabricated or later.',
        response: { 201: SteelManifestSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const created = await tenantTx(request, async (tx) => {
        await requireJob(tx, orgId, request.body.jobId);
        await validateManifestFrames(tx, orgId, request.body.jobId, request.body.frameIds);
        const [row] = await tx
          .insert(steelManifests)
          .values({
            orgId,
            jobId: request.body.jobId,
            truckAssetId: request.body.truckAssetId,
            driverName: request.body.driverName,
            plannedOn: request.body.plannedOn,
            photoRefs: request.body.photoRefs,
            notes: request.body.notes,
          })
          .returning();
        if (!row) throw problem('internal');
        for (const frameId of new Set(request.body.frameIds)) {
          await tx.insert(steelManifestFrames).values({ orgId, manifestId: row.id, frameId });
        }
        await auditRequest(request, tx, {
          orgId,
          action: 'steel_manifest.created',
          resourceType: 'steel_manifest',
          resourceId: row.id,
          after: { jobId: row.jobId, frameCount: new Set(request.body.frameIds).size },
        });
        return row;
      });
      const dto = await tenantTx(request, (tx) => manifestDto(tx, orgId, created));
      return reply.code(201).send(dto);
    },
  );

  app.get(
    '/steel-framing/manifests/:manifestId',
    {
      config: { permission: READ },
      schema: {
        tags: ['steel-framing'],
        params: ManifestParams,
        summary: 'One load manifest / delivery docket.',
        response: { 200: SteelManifestSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [row] = await tx
          .select()
          .from(steelManifests)
          .where(
            and(eq(steelManifests.orgId, orgId), eq(steelManifests.id, request.params.manifestId)),
          );
        if (!row) throw problem('not_found', 'Manifest not found.');
        return manifestDto(tx, orgId, row);
      });
    },
  );

  app.patch(
    '/steel-framing/manifests/:manifestId',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        params: ManifestParams,
        body: UpdateSteelManifestSchema,
        summary: 'Update a manifest (truck, driver, date, status, delivery photos).',
        response: { 200: SteelManifestSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [manifest] = await tx
          .select()
          .from(steelManifests)
          .where(
            and(eq(steelManifests.orgId, orgId), eq(steelManifests.id, request.params.manifestId)),
          );
        if (!manifest) throw problem('not_found', 'Manifest not found.');
        if (manifest.status === 'signed' && request.body.status !== undefined) {
          throw problem('validation_failed', 'A signed docket cannot change status.');
        }
        const b = request.body;
        const [updated] = await tx
          .update(steelManifests)
          .set({
            ...(b.truckAssetId !== undefined && { truckAssetId: b.truckAssetId }),
            ...(b.driverName !== undefined && { driverName: b.driverName }),
            ...(b.plannedOn !== undefined && { plannedOn: b.plannedOn }),
            ...(b.status !== undefined && { status: b.status }),
            ...(b.photoRefs !== undefined && { photoRefs: b.photoRefs }),
            ...(b.notes !== undefined && { notes: b.notes }),
            revision: manifest.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(steelManifests.orgId, orgId), eq(steelManifests.id, manifest.id)))
          .returning();
        if (!updated) throw problem('internal');
        return manifestDto(tx, orgId, updated);
      });
    },
  );

  app.post(
    '/steel-framing/manifests/:manifestId/frames',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        params: ManifestParams,
        body: SteelManifestFramesSchema,
        summary: 'Add frames to a manifest (fabricated or later, same job).',
        response: { 200: SteelManifestSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [manifest] = await tx
          .select()
          .from(steelManifests)
          .where(
            and(eq(steelManifests.orgId, orgId), eq(steelManifests.id, request.params.manifestId)),
          );
        if (!manifest) throw problem('not_found', 'Manifest not found.');
        if (manifest.status === 'signed') {
          throw problem('validation_failed', 'A signed docket cannot take more frames.');
        }
        await validateManifestFrames(tx, orgId, manifest.jobId, request.body.frameIds);
        for (const frameId of new Set(request.body.frameIds)) {
          await tx
            .insert(steelManifestFrames)
            .values({ orgId, manifestId: manifest.id, frameId })
            .onConflictDoNothing();
        }
        return manifestDto(tx, orgId, manifest);
      });
    },
  );

  app.post(
    '/steel-framing/manifests/:manifestId/sign',
    {
      config: { permission: WRITE, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        params: ManifestParams,
        body: SignSteelManifestSchema,
        summary: 'Sign the delivery docket with a typed-name attestation.',
        response: { 200: SteelManifestSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [manifest] = await tx
          .select()
          .from(steelManifests)
          .where(
            and(eq(steelManifests.orgId, orgId), eq(steelManifests.id, request.params.manifestId)),
          );
        if (!manifest) throw problem('not_found', 'Manifest not found.');
        if (manifest.signedAt) {
          throw problem('validation_failed', 'This docket is already signed.');
        }
        if (!typedSignatureMatches(request.body.signerName, request.body.typedSignature)) {
          throw problem(
            'validation_failed',
            'The typed signature must match the signer name exactly.',
          );
        }
        const dto = await manifestDto(tx, orgId, manifest);
        const hash = manifestDocumentHash({
          manifestId: manifest.id,
          jobNumber: dto.jobNumber,
          frameLabels: dto.frames.map((f) => f.label),
          driverName: manifest.driverName,
          plannedOn: day(manifest.plannedOn),
        });
        const [updated] = await tx
          .update(steelManifests)
          .set({
            signatureName: request.body.signerName,
            signedAt: new Date(),
            documentSha256: hash,
            status: 'signed',
            revision: manifest.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(steelManifests.orgId, orgId), eq(steelManifests.id, manifest.id)))
          .returning();
        if (!updated) throw problem('internal');
        if (request.body.advanceFrames) {
          for (const frame of dto.frames) {
            if (frame.stage === 'loaded') {
              await tx
                .update(steelFrames)
                .set({ stage: 'delivered', deliveredAt: new Date(), updatedAt: new Date() })
                .where(and(eq(steelFrames.orgId, orgId), eq(steelFrames.id, frame.id)));
            }
          }
        }
        await auditRequest(request, tx, {
          orgId,
          action: 'steel_manifest.signed',
          resourceType: 'steel_manifest',
          resourceId: manifest.id,
          after: { signerName: request.body.signerName, advanceFrames: request.body.advanceFrames },
        });
        return manifestDto(tx, orgId, updated);
      });
    },
  );

  // ---------------------------------------------------------- machines (gated)
  app.get(
    '/steel-framing/machines/status',
    {
      config: { permission: READ },
      schema: {
        tags: ['steel-framing'],
        summary: 'Machine monitoring connection state (honest not-connected until a feed is connected).',
        response: { 200: SteelMachineStatusSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const rows = await tx
          .select()
          .from(steelMachines)
          .where(eq(steelMachines.orgId, orgId))
          .orderBy(asc(steelMachines.name))
          .limit(500);
        const connected = rows.some((r) => r.connectionState === 'connected');
        return {
          state: connected ? ('connected' as const) : ('not_connected' as const),
          message: connected
            ? 'A machine feed is connected. Readings appear only from real device reports.'
            : 'No roll-former or machine feed is connected yet. Register machines and enter daily capacity for scheduling; live readings appear only after a real feed is connected. Nothing here is simulated.',
          missing: connected
            ? []
            : [
                'Connect a roll-former / machine feed (vendor API credentials or device gateway) for live readings.',
                'Until then, production is tracked from entered production logs only.',
              ],
          machines: rows.map(machineDto),
        };
      });
    },
  );

  app.get(
    '/steel-framing/machines',
    {
      config: { permission: READ },
      schema: {
        tags: ['steel-framing'],
        summary: 'Machine registry.',
        response: { 200: SteelMachineListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const rows = await tx
          .select()
          .from(steelMachines)
          .where(eq(steelMachines.orgId, orgId))
          .orderBy(asc(steelMachines.name))
          .limit(500);
        return { items: rows.map(machineDto) };
      });
    },
  );

  app.post(
    '/steel-framing/machines',
    {
      config: { permission: MANAGE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        body: CreateSteelMachineSchema,
        summary: 'Register a machine with entered daily capacity.',
        response: { 201: SteelMachineSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const created = await tenantTx(request, async (tx) => {
        const [row] = await tx
          .insert(steelMachines)
          .values({
            orgId,
            name: request.body.name,
            kind: request.body.kind,
            capacityPerDay: request.body.capacityPerDay,
            notes: request.body.notes,
          })
          .returning();
        if (!row) throw problem('internal');
        return row;
      });
      return reply.code(201).send(machineDto(created));
    },
  );

  app.patch(
    '/steel-framing/machines/:machineId',
    {
      config: { permission: MANAGE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        params: MachineParams,
        body: UpdateSteelMachineSchema,
        summary: 'Update a machine registry entry.',
        response: { 200: SteelMachineSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [machine] = await tx
          .select()
          .from(steelMachines)
          .where(
            and(eq(steelMachines.orgId, orgId), eq(steelMachines.id, request.params.machineId)),
          );
        if (!machine) throw problem('not_found', 'Machine not found.');
        const b = request.body;
        const [updated] = await tx
          .update(steelMachines)
          .set({
            ...(b.name !== undefined && { name: b.name }),
            ...(b.kind !== undefined && { kind: b.kind }),
            ...(b.capacityPerDay !== undefined && { capacityPerDay: b.capacityPerDay }),
            ...(b.notes !== undefined && { notes: b.notes }),
            revision: machine.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(steelMachines.orgId, orgId), eq(steelMachines.id, machine.id)))
          .returning();
        if (!updated) throw problem('internal');
        return machineDto(updated);
      });
    },
  );

  app.post(
    '/steel-framing/machines/:machineId/telemetry',
    {
      config: { permission: MANAGE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['steel-framing'],
        params: MachineParams,
        body: z.strictObject({}),
        summary: 'Machine telemetry intake (gated: no feed is connected, so nothing is accepted or faked).',
        response: { 200: SteelTelemetryResultSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [machine] = await tx
          .select()
          .from(steelMachines)
          .where(
            and(eq(steelMachines.orgId, orgId), eq(steelMachines.id, request.params.machineId)),
          );
        if (!machine) throw problem('not_found', 'Machine not found.');
        if (machine.connectionState !== 'connected') {
          return {
            state: 'not_connected' as const,
            message: `${machine.name} has no connected feed. No readings were accepted or recorded. Connect a real roll-former feed first; entered production logs remain the source of truth.`,
          };
        }
        return {
          state: 'accepted' as const,
          message: 'Feed connected. Readings are recorded from device reports only.',
        };
      });
    },
  );
};

export default steelFramingModule;
