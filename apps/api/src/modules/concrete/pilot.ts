// Dispatch Pilot API (0122): dispatcher-approved ready-mix dispatch for one
// plant, registered inside the concrete module. Recommendations are computed
// server-side by scheduler.ts from dispatcher-entered estimates; a
// recommendation is only saved on explicit dispatcher approval, availability
// is rechecked inside the save transaction (double-booking is blocked even
// for overrides), and every assignment/override is logged. The explain
// endpoint uses the existing AI hook (home AI first, open model backup) ONLY
// to explain scheduler facts — recommendations work fully without AI.
import {
  AssignLoadRequestSchema,
  CreatePilotLoadRequestSchema,
  CreatePlantRequestSchema,
  CsvConfirmResponseSchema,
  CsvImportRequestSchema,
  CsvPreviewResponseSchema,
  ExplainResponseSchema,
  PilotBoardResponseSchema,
  PilotLoadSchema,
  PilotOrderSchema,
  PlantMixSchema,
  PlantSchema,
  RecommendationsResponseSchema,
  RecordDelayRequestSchema,
  SampleDataRequestSchema,
  SampleDataResponseSchema,
  SetPlantMixRequestSchema,
  SetTruckStatusRequestSchema,
  TruckProfileSchema,
  UpdatePilotOrderRequestSchema,
  UpdatePlantRequestSchema,
  UpsertTruckProfileRequestSchema,
} from '@fieldline/contracts';
import { and, asc, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  concreteAssignments,
  concreteLoads,
  concreteMixDesigns,
  concreteOrders,
  concretePlantMixes,
  concretePlants,
  concreteQualityMeasurements,
  concreteTruckProfiles,
  dvirInspections,
  fleetAssets,
  jobs,
  truckDevices,
  truckTelemetry,
} from '../../db/schema';
import type { Tx } from '../../db/runtime';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { auditRequest } from '../../services/audit';
import { askOpenModelWithFallback, type OpenModelSettings } from '../../services/open-model';
import { parseCsv, validateOrderRows, validateTruckRows } from './csv';
import {
  assessLoadRisk,
  recommendTrucks,
  recheckAssignment,
  type SchedulerInput,
  type SchedulerTruck,
} from './scheduler';
import { batchClock, telemetryFreshness } from '../telematics/parity';
import { measurementDto, mixSpec } from './quality';

const READ = 'concrete:read';
const WRITE = 'concrete:write';
const UUID = z.uuid();
const PlantParams = z.object({ plantId: UUID });
const TruckParams = z.object({ assetId: UUID });
const OrderParams = z.object({ orderId: UUID });
const LoadParams = z.object({ loadId: UUID });
const BoardQuery = z.object({ date: z.iso.date(), plantId: UUID.optional() });

const ACTIVE_LOAD_STATUSES = ['scheduled', 'batched', 'en_route', 'on_site', 'pouring'] as const;
const ESTIMATE_NOTICE =
  'Projections use dispatcher-entered estimates (loading, travel, delays). No GPS/telematics is connected — this is not live tracking.';

type PlantRow = typeof concretePlants.$inferSelect;
type OrderRow = typeof concreteOrders.$inferSelect;
type LoadRow = typeof concreteLoads.$inferSelect;
type ProfileRow = typeof concreteTruckProfiles.$inferSelect;
type AssetRow = typeof fleetAssets.$inferSelect;

const num = (v: string | null) => (v === null ? null : Number(v));
const iso = (d: Date | null) => d?.toISOString() ?? null;

function plantDto(p: PlantRow) {
  return {
    id: p.id,
    name: p.name,
    loadingMinutesPerLoad: p.loadingMinutesPerLoad,
    plantDelayMinutes: p.plantDelayMinutes,
    active: p.active,
    revision: p.revision,
    updatedAt: p.updatedAt.toISOString(),
  };
}

async function pilotPlant(tx: Tx, orgId: string, plantId?: string): Promise<PlantRow | null> {
  const conditions = [eq(concretePlants.orgId, orgId)];
  if (plantId) conditions.push(eq(concretePlants.id, plantId));
  else conditions.push(eq(concretePlants.active, true));
  const [plant] = await tx
    .select()
    .from(concretePlants)
    .where(and(...conditions))
    .orderBy(asc(concretePlants.createdAt))
    .limit(1);
  return plant ?? null;
}

async function plantMixRows(tx: Tx, orgId: string, plantId: string) {
  const mixes = await tx
    .select()
    .from(concreteMixDesigns)
    .where(eq(concreteMixDesigns.orgId, orgId))
    .orderBy(asc(concreteMixDesigns.name));
  const settings = await tx
    .select()
    .from(concretePlantMixes)
    .where(and(eq(concretePlantMixes.orgId, orgId), eq(concretePlantMixes.plantId, plantId)));
  const byMix = new Map(settings.map((s) => [s.mixDesignId, s.available]));
  return mixes.map((m) => ({
    mixDesignId: m.id,
    mixName: m.name,
    available: byMix.get(m.id) ?? true,
    configured: byMix.has(m.id),
  }));
}

interface TruckWithProfile {
  asset: AssetRow;
  profile: ProfileRow | null;
  latestTelemetry: typeof truckTelemetry.$inferSelect | null;
  deviceLastSeenAt: Date | null;
  deviceAdapterKind: string | null;
  dvirDefectOpen: boolean;
}

async function trucksWithProfiles(tx: Tx, orgId: string): Promise<TruckWithProfile[]> {
  const assets = await tx
    .select()
    .from(fleetAssets)
    .where(eq(fleetAssets.orgId, orgId))
    .orderBy(asc(fleetAssets.name))
    .limit(300);
  const profiles = await tx.select().from(concreteTruckProfiles).where(eq(concreteTruckProfiles.orgId, orgId));
  const byAsset = new Map(profiles.map((p) => [p.truckAssetId, p]));
  const telemetryRows = await tx
    .select()
    .from(truckTelemetry)
    .where(eq(truckTelemetry.orgId, orgId))
    .orderBy(asc(truckTelemetry.reportedAt));
  const latestByTruck = new Map<string, typeof truckTelemetry.$inferSelect>();
  for (const r of telemetryRows) latestByTruck.set(r.truckAssetId, r);
  const devices = await tx.select().from(truckDevices).where(eq(truckDevices.orgId, orgId));
  const deviceByTruck = new Map<string, (typeof truckDevices.$inferSelect)[]>();
  for (const d of devices) {
    const list = deviceByTruck.get(d.truckAssetId) ?? [];
    list.push(d);
    deviceByTruck.set(d.truckAssetId, list);
  }
  const openDefects = await tx
    .select({ truckAssetId: dvirInspections.truckAssetId })
    .from(dvirInspections)
    .where(
      and(
        eq(dvirInspections.orgId, orgId),
        eq(dvirInspections.defectsFound, true),
        isNull(dvirInspections.clearedAt),
      ),
    );
  const defectTrucks = new Set(openDefects.map((d) => d.truckAssetId));
  return assets.map((asset) => {
    const truckDevicesList = deviceByTruck.get(asset.id) ?? [];
    const lastSeen = truckDevicesList.reduce<Date | null>(
      (best, d) => (d.lastSeenAt && (!best || d.lastSeenAt.getTime() > best.getTime()) ? d.lastSeenAt : best),
      null,
    );
    return {
      asset,
      profile: byAsset.get(asset.id) ?? null,
      latestTelemetry: latestByTruck.get(asset.id) ?? null,
      deviceLastSeenAt: lastSeen,
      deviceAdapterKind: truckDevicesList.find((d) => d.lastSeenAt)?.adapterKind ?? null,
      dvirDefectOpen: defectTrucks.has(asset.id),
    };
  });
}

function truckDto(t: TruckWithProfile) {
  const fresh = telemetryFreshness(t.deviceLastSeenAt, new Date());
  return {
    truckAssetId: t.asset.id,
    truckName: t.asset.name,
    identifier: t.asset.identifier,
    fleetStatus: t.asset.status,
    capacityYards: t.profile ? num(t.profile.capacityYards) : null,
    homePlantId: t.profile?.homePlantId ?? null,
    dispatchStatus: t.profile?.dispatchStatus ?? 'available',
    availableFrom: iso(t.profile?.availableFrom ?? null),
    locationLabel: t.profile?.locationLabel ?? null,
    emptyTravelMinutes: t.profile?.emptyTravelMinutes ?? null,
    driverName: t.profile?.driverName ?? null,
    isSample: t.profile?.isSample ?? false,
    updatedAt: iso(t.profile?.updatedAt ?? null),
    enteredEngineHours: t.profile ? num(t.profile.enteredEngineHours) : null,
    enteredDrumHours: t.profile ? num(t.profile.enteredDrumHours) : null,
    dvirDefectOpen: t.dvirDefectOpen,
    telemetry: t.latestTelemetry
      ? {
          connected: fresh.connected,
          lastSeenAt: iso(t.deviceLastSeenAt),
          adapterKind: t.deviceAdapterKind,
          latitude: num(t.latestTelemetry.latitude),
          longitude: num(t.latestTelemetry.longitude),
          speedKmh: num(t.latestTelemetry.speedKmh),
          drumDirection: t.latestTelemetry.drumDirection,
          engineHours: num(t.latestTelemetry.engineHours),
          ageSeconds: fresh.ageSeconds,
        }
      : null,
  };
}

async function orderDto(tx: Tx, orgId: string, o: OrderRow) {
  const [job] = await tx
    .select({ number: jobs.number, title: jobs.title })
    .from(jobs)
    .where(and(eq(jobs.orgId, orgId), eq(jobs.id, o.jobId)));
  const [mix] = await tx
    .select({ name: concreteMixDesigns.name })
    .from(concreteMixDesigns)
    .where(and(eq(concreteMixDesigns.orgId, orgId), eq(concreteMixDesigns.id, o.mixDesignId)));
  return {
    id: o.id,
    jobId: o.jobId,
    jobNumber: job?.number ?? '',
    jobTitle: job?.title ?? '',
    mixDesignId: o.mixDesignId,
    mixName: mix?.name ?? '',
    pourLocation: o.pourLocation,
    volumeYards: Number(o.volumeYards),
    requestedOn: o.requestedOn,
    windowStartAt: iso(o.windowStartAt),
    windowEndAt: iso(o.windowEndAt),
    spacingMinutes: o.spacingMinutes,
    travelMinutes: o.travelMinutes,
    delayMinutes: o.delayMinutes,
    dischargeLimitMinutes: o.dischargeLimitMinutes,
    waitRateMinorPerHour: o.waitRateMinorPerHour,
    plantId: o.plantId,
    status: o.status,
    isSample: o.isSample,
    updatedAt: o.updatedAt.toISOString(),
  };
}

function maxIso(dates: (Date | null | undefined)[]): string | null {
  let best: Date | null = null;
  for (const d of dates) if (d && (!best || d.getTime() > best.getTime())) best = d;
  return best?.toISOString() ?? null;
}

async function buildSchedulerInput(
  tx: Tx,
  orgId: string,
  load: LoadRow,
  order: OrderRow,
  plant: PlantRow | null,
  now: Date,
): Promise<SchedulerInput> {
  const trucks = await trucksWithProfiles(tx, orgId);
  const activeLoads = await tx
    .select()
    .from(concreteLoads)
    .where(
      and(
        eq(concreteLoads.orgId, orgId),
        inArray(concreteLoads.status, [...ACTIVE_LOAD_STATUSES]),
      ),
    );
  const ordersById = new Map<string, OrderRow>();
  const orderIds = [...new Set(activeLoads.map((l) => l.orderId))];
  if (orderIds.length > 0) {
    const rows = await tx
      .select()
      .from(concreteOrders)
      .where(and(eq(concreteOrders.orgId, orgId), inArray(concreteOrders.id, orderIds)));
    for (const r of rows) ordersById.set(r.id, r);
  }
  const schedulerTrucks: SchedulerTruck[] = trucks.map((t) => ({
    assetId: t.asset.id,
    name: t.asset.name,
    capacityYards: t.profile ? num(t.profile.capacityYards) : null,
    // An uncleared DVIR defect gates the truck out until cleared.
    status: t.dvirDefectOpen ? 'unavailable' : (t.profile?.dispatchStatus ?? 'available'),
    availableFrom: t.profile?.availableFrom ?? null,
    emptyTravelMinutes: t.profile?.emptyTravelMinutes ?? null,
    busyLoads: activeLoads
      .filter((l) => l.truckAssetId === t.asset.id && l.id !== load.id)
      .map((l) => ({
        loadId: l.id,
        batchStartAt: l.batchTime,
        arrivalAt: l.requestedArrivalAt,
        spacingMinutes: ordersById.get(l.orderId)?.spacingMinutes ?? null,
      })),
  }));
  const siblingArrivals = activeLoads
    .filter((l) => l.orderId === order.id && l.id !== load.id && l.requestedArrivalAt)
    .map((l) => l.requestedArrivalAt!);
  let mixAvailable: boolean | null = null;
  if (plant) {
    const [setting] = await tx
      .select()
      .from(concretePlantMixes)
      .where(
        and(
          eq(concretePlantMixes.orgId, orgId),
          eq(concretePlantMixes.plantId, plant.id),
          eq(concretePlantMixes.mixDesignId, order.mixDesignId),
        ),
      );
    mixAvailable = setting ? setting.available : null;
  }
  return {
    now,
    load: {
      loadId: load.id,
      orderId: order.id,
      yards: num(load.yardsLoaded) ?? Number(order.volumeYards),
      requestedArrivalAt: load.requestedArrivalAt,
      windowStartAt: order.windowStartAt,
      windowEndAt: order.windowEndAt,
      travelMinutes: order.travelMinutes,
      spacingMinutes: order.spacingMinutes,
      delayMinutes: load.delayMinutes + order.delayMinutes,
      siblingArrivals,
    },
    plant: {
      loadingMinutesPerLoad: plant?.loadingMinutesPerLoad ?? null,
      plantDelayMinutes: plant?.plantDelayMinutes ?? 0,
      mixAvailable,
    },
    trucks: schedulerTrucks,
  };
}

async function freshness(tx: Tx, orgId: string, plant: PlantRow | null) {
  const profiles = await tx
    .select({ updatedAt: concreteTruckProfiles.updatedAt })
    .from(concreteTruckProfiles)
    .where(eq(concreteTruckProfiles.orgId, orgId));
  const orders = await tx
    .select({ updatedAt: concreteOrders.updatedAt })
    .from(concreteOrders)
    .where(eq(concreteOrders.orgId, orgId));
  const loads = await tx
    .select({ updatedAt: concreteLoads.updatedAt })
    .from(concreteLoads)
    .where(eq(concreteLoads.orgId, orgId));
  return {
    plantUpdatedAt: plant?.updatedAt.toISOString() ?? null,
    trucksUpdatedAt: maxIso(profiles.map((p) => p.updatedAt)),
    ordersUpdatedAt: maxIso(orders.map((o) => o.updatedAt)),
    loadsUpdatedAt: maxIso(loads.map((l) => l.updatedAt)),
    generatedAt: new Date().toISOString(),
    estimateNotice: ESTIMATE_NOTICE,
  };
}

async function loadDto(
  tx: Tx,
  orgId: string,
  load: LoadRow,
  order: OrderRow,
  plant: PlantRow | null,
  truckNames: Map<string, string>,
) {
  let projectedArrivalAt: string | null = null;
  let projectedLatenessMinutes: number | null = null;
  let atRisk = false;
  let riskReasons: string[] = [];
  if (ACTIVE_LOAD_STATUSES.includes(load.status as (typeof ACTIVE_LOAD_STATUSES)[number])) {
    const input = await buildSchedulerInput(tx, orgId, load, order, plant, new Date());
    const risk = assessLoadRisk(input, load.truckAssetId);
    projectedArrivalAt = iso(risk.projectedArrivalAt);
    projectedLatenessMinutes = risk.projectedLatenessMinutes;
    atRisk = risk.atRisk;
    riskReasons = risk.riskReasons;
  }
  let clock: { batchTime: string; limitMinutes: number; elapsedMinutes: number; remainingMinutes: number; state: 'ok' | 'near_limit' | 'past_limit' } | null = null;
  if (load.batchTime && order.dischargeLimitMinutes) {
    const c = batchClock(load.batchTime, order.dischargeLimitMinutes, new Date());
    clock = {
      batchTime: load.batchTime.toISOString(),
      limitMinutes: order.dischargeLimitMinutes,
      elapsedMinutes: c.elapsedMinutes,
      remainingMinutes: c.remainingMinutes,
      state: c.state,
    };
    if (c.state === 'past_limit') {
      atRisk = true;
      riskReasons = [...riskReasons, `Past the entered ${order.dischargeLimitMinutes} min discharge limit since batch.`];
    } else if (c.state === 'near_limit') {
      atRisk = true;
      riskReasons = [...riskReasons, `Near the entered ${order.dischargeLimitMinutes} min discharge limit (${c.remainingMinutes} min left).`];
    }
  }
  const water = z
    .array(z.object({ at: z.string(), liters: z.number(), source: z.enum(['device', 'driver_entered', 'dispatcher_entered']) }))
    .safeParse(load.waterAddedEvents);
  // Latest quality measurement out-of-spec flag (0124).
  const [latestQuality] = await tx
    .select()
    .from(concreteQualityMeasurements)
    .where(and(eq(concreteQualityMeasurements.orgId, orgId), eq(concreteQualityMeasurements.loadId, load.id)))
    .orderBy(desc(concreteQualityMeasurements.measuredAt))
    .limit(1);
  let qualityOutOfSpec: boolean | null = null;
  let qualityReasons: string[] = [];
  if (latestQuality) {
    const [mix] = await tx
      .select()
      .from(concreteMixDesigns)
      .where(and(eq(concreteMixDesigns.orgId, orgId), eq(concreteMixDesigns.id, order.mixDesignId)))
      .limit(1);
    if (mix) {
      const dto = measurementDto(latestQuality, mixSpec(mix));
      qualityOutOfSpec = dto.outOfSpec;
      qualityReasons = dto.specChecks.filter((c) => c.status === 'out_of_spec').map((c) => c.detail);
      if (dto.outOfSpec) {
        atRisk = true;
        riskReasons = [...riskReasons, ...qualityReasons];
      }
    }
  }
  return {
    id: load.id,
    orderId: load.orderId,
    truckAssetId: load.truckAssetId,
    truckName: load.truckAssetId ? (truckNames.get(load.truckAssetId) ?? null) : null,
    driverName: load.driverName,
    batchTime: iso(load.batchTime),
    requestedArrivalAt: iso(load.requestedArrivalAt),
    yardsLoaded: num(load.yardsLoaded),
    yardsDelivered: num(load.yardsDelivered),
    ticketNumber: load.ticketNumber,
    status: load.status,
    delayMinutes: load.delayMinutes,
    assignedAt: iso(load.assignedAt),
    isSample: load.isSample,
    projectedArrivalAt,
    projectedLatenessMinutes,
    atRisk,
    riskReasons,
    batchClock: clock,
    drumRevolutions: num(load.drumRevolutions),
    qualityOutOfSpec,
    qualityReasons,
    waterAddedEvents: water.success ? water.data : [],
    updatedAt: load.updatedAt.toISOString(),
  };
}

async function loadLoadAndOrder(tx: Tx, orgId: string, loadId: string, lock = false) {
  const base = tx
    .select()
    .from(concreteLoads)
    .where(and(eq(concreteLoads.orgId, orgId), eq(concreteLoads.id, loadId)));
  const [load] = lock ? await base.for('update') : await base;
  if (!load) throw problem('not_found');
  const [order] = await tx
    .select()
    .from(concreteOrders)
    .where(and(eq(concreteOrders.orgId, orgId), eq(concreteOrders.id, load.orderId)));
  if (!order) throw problem('not_found');
  return { load, order };
}

function recommendationsDto(
  loadId: string,
  result: ReturnType<typeof recommendTrucks>,
  fresh: Awaited<ReturnType<typeof freshness>>,
) {
  return {
    loadId,
    eligible: result.eligible.map((t) => ({
      truckAssetId: t.assetId,
      truckName: t.name,
      projectedBatchStartAt: t.projectedBatchStartAt.toISOString(),
      projectedArrivalAt: t.projectedArrivalAt.toISOString(),
      projectedLatenessMinutes: t.projectedLatenessMinutes,
      emptyTravelMinutes: t.emptyTravelMinutes,
      notes: t.notes,
    })),
    ineligible: result.ineligible.map((t) => ({
      truckAssetId: t.assetId,
      truckName: t.name,
      reasons: t.reasons,
    })),
    plantReasons: result.plantReasons,
    insufficientData: result.insufficientData,
    freshness: fresh,
  };
}

async function csvLookups(tx: Tx, orgId: string) {
  const jobRows = await tx.select({ number: jobs.number, id: jobs.id }).from(jobs).where(eq(jobs.orgId, orgId));
  const mixRows = await tx
    .select({ name: concreteMixDesigns.name, id: concreteMixDesigns.id })
    .from(concreteMixDesigns)
    .where(eq(concreteMixDesigns.orgId, orgId));
  const plantRows = await tx
    .select({ name: concretePlants.name, id: concretePlants.id })
    .from(concretePlants)
    .where(eq(concretePlants.orgId, orgId));
  return {
    jobNumbers: new Set(jobRows.map((j) => j.number)),
    mixNames: new Set(mixRows.map((m) => m.name)),
    plantNames: new Set(plantRows.map((p) => p.name)),
    jobByNumber: new Map(jobRows.map((j) => [j.number, j.id])),
    mixByName: new Map(mixRows.map((m) => [m.name, m.id])),
    plantByName: new Map(plantRows.map((p) => [p.name, p.id])),
  };
}

export function registerPilotRoutes(app: Parameters<FastifyPluginAsyncZod>[0]): void {
  app.get(
    '/concrete/pilot/board',
    {
      config: { permission: READ },
      schema: {
        tags: ['concrete'],
        querystring: BoardQuery,
        summary: 'Dispatch Pilot board for one plant: orders, loads, truck status, at-risk flags.',
        response: { 200: PilotBoardResponseSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const plant = await pilotPlant(tx, orgId, request.query.plantId);
        const plantMixes = plant
          ? (await plantMixRows(tx, orgId, plant.id)).map(({ mixDesignId, mixName, available }) => ({
              mixDesignId,
              mixName,
              available,
            }))
          : [];
        const trucks = await trucksWithProfiles(tx, orgId);
        const truckNames = new Map(trucks.map((t) => [t.asset.id, t.asset.name]));
        const orderConditions = [eq(concreteOrders.orgId, orgId), eq(concreteOrders.requestedOn, request.query.date)];
        if (plant) {
          orderConditions.push(or(eq(concreteOrders.plantId, plant.id), isNull(concreteOrders.plantId))!);
        }
        const orderRows = await tx
          .select()
          .from(concreteOrders)
          .where(and(...orderConditions))
          .orderBy(asc(concreteOrders.windowStartAt), asc(concreteOrders.createdAt))
          .limit(200);
        const orders = [];
        for (const o of orderRows) orders.push(await orderDto(tx, orgId, o));
        const orderById = new Map(orderRows.map((o) => [o.id, o]));
        const loadRows = orderRows.length
          ? await tx
              .select()
              .from(concreteLoads)
              .where(
                and(
                  eq(concreteLoads.orgId, orgId),
                  inArray(concreteLoads.orderId, orderRows.map((o) => o.id)),
                ),
              )
              .orderBy(asc(concreteLoads.requestedArrivalAt), asc(concreteLoads.createdAt))
          : [];
        const loads = [];
        for (const l of loadRows) {
          loads.push(await loadDto(tx, orgId, l, orderById.get(l.orderId)!, plant, truckNames));
        }
        return {
          date: request.query.date,
          plant: plant ? plantDto(plant) : null,
          plantMixes,
          trucks: trucks.map(truckDto),
          orders,
          loads,
          freshness: await freshness(tx, orgId, plant),
        };
      });
    },
  );

  app.post(
    '/concrete/pilot/plant',
    {
      config: { permission: WRITE, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        body: CreatePlantRequestSchema,
        summary: 'Create the pilot plant with dispatcher-entered loading minutes.',
        response: { 201: PlantSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const created = await tenantTx(request, async (tx) => {
        const [row] = await tx
          .insert(concretePlants)
          .values({
            orgId,
            name: request.body.name,
            loadingMinutesPerLoad: request.body.loadingMinutesPerLoad ?? null,
          })
          .returning();
        if (!row) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'concrete.pilot_plant_created',
          resourceType: 'concrete_plant',
          resourceId: row.id,
          after: { name: row.name },
        });
        return row;
      });
      return reply.code(201).send(plantDto(created));
    },
  );

  app.patch(
    '/concrete/pilot/plant/:plantId',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        params: PlantParams,
        body: UpdatePlantRequestSchema,
        summary: 'Update pilot plant settings (loading minutes, plant delay, active).',
        response: { 200: PlantSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [plant] = await tx
          .select()
          .from(concretePlants)
          .where(and(eq(concretePlants.orgId, orgId), eq(concretePlants.id, request.params.plantId)))
          .for('update');
        if (!plant) throw problem('not_found');
        const b = request.body;
        const [updated] = await tx
          .update(concretePlants)
          .set({
            ...(b.name !== undefined && { name: b.name }),
            ...(b.loadingMinutesPerLoad !== undefined && { loadingMinutesPerLoad: b.loadingMinutesPerLoad }),
            ...(b.plantDelayMinutes !== undefined && { plantDelayMinutes: b.plantDelayMinutes }),
            ...(b.active !== undefined && { active: b.active }),
            revision: plant.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(concretePlants.orgId, orgId), eq(concretePlants.id, plant.id)))
          .returning();
        if (!updated) throw problem('internal');
        return plantDto(updated);
      });
    },
  );

  app.post(
    '/concrete/pilot/plant/:plantId/delay',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        params: PlantParams,
        body: RecordDelayRequestSchema,
        summary: 'Record the current plant delay (dispatcher-entered; drives at-risk flags and recommendations).',
        response: { 200: PlantSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [plant] = await tx
          .select()
          .from(concretePlants)
          .where(and(eq(concretePlants.orgId, orgId), eq(concretePlants.id, request.params.plantId)))
          .for('update');
        if (!plant) throw problem('not_found');
        const [updated] = await tx
          .update(concretePlants)
          .set({
            plantDelayMinutes: request.body.delayMinutes,
            revision: plant.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(concretePlants.orgId, orgId), eq(concretePlants.id, plant.id)))
          .returning();
        if (!updated) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'concrete.pilot_plant_delay',
          resourceType: 'concrete_plant',
          resourceId: plant.id,
          before: { plantDelayMinutes: plant.plantDelayMinutes },
          after: { plantDelayMinutes: request.body.delayMinutes },
          reason: request.body.reason ?? null,
        });
        return plantDto(updated);
      });
    },
  );

  app.put(
    '/concrete/pilot/plant/:plantId/mixes',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        params: PlantParams,
        body: SetPlantMixRequestSchema,
        summary: 'Set whether a mix can currently be batched at the pilot plant.',
        response: { 200: z.object({ items: z.array(PlantMixSchema) }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [plant] = await tx
          .select()
          .from(concretePlants)
          .where(and(eq(concretePlants.orgId, orgId), eq(concretePlants.id, request.params.plantId)));
        if (!plant) throw problem('not_found');
        const [mix] = await tx
          .select()
          .from(concreteMixDesigns)
          .where(and(eq(concreteMixDesigns.orgId, orgId), eq(concreteMixDesigns.id, request.body.mixDesignId)));
        if (!mix) throw problem('not_found');
        await tx
          .insert(concretePlantMixes)
          .values({ orgId, plantId: plant.id, mixDesignId: mix.id, available: request.body.available })
          .onConflictDoUpdate({
            target: [concretePlantMixes.orgId, concretePlantMixes.plantId, concretePlantMixes.mixDesignId],
            set: { available: request.body.available, updatedAt: new Date() },
          });
        const items = (await plantMixRows(tx, orgId, plant.id)).map(({ mixDesignId, mixName, available }) => ({
          mixDesignId,
          mixName,
          available,
        }));
        return { items };
      });
    },
  );

  app.put(
    '/concrete/pilot/trucks/:assetId/profile',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        params: TruckParams,
        body: UpsertTruckProfileRequestSchema,
        summary: 'Upsert a truck dispatch profile (capacity, status, entered location/estimates — no GPS).',
        response: { 200: TruckProfileSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [asset] = await tx
          .select()
          .from(fleetAssets)
          .where(and(eq(fleetAssets.orgId, orgId), eq(fleetAssets.id, request.params.assetId)));
        if (!asset) throw problem('not_found');
        const b = request.body;
        const [profile] = await tx
          .insert(concreteTruckProfiles)
          .values({
            orgId,
            truckAssetId: asset.id,
            capacityYards: b.capacityYards != null ? String(b.capacityYards) : null,
            homePlantId: b.homePlantId ?? null,
            dispatchStatus: b.dispatchStatus ?? 'available',
            availableFrom: b.availableFrom ? new Date(b.availableFrom) : null,
            locationLabel: b.locationLabel ?? null,
            emptyTravelMinutes: b.emptyTravelMinutes ?? null,
            driverName: b.driverName ?? null,
            enteredEngineHours: b.enteredEngineHours != null ? String(b.enteredEngineHours) : null,
            enteredDrumHours: b.enteredDrumHours != null ? String(b.enteredDrumHours) : null,
          })
          .onConflictDoUpdate({
            target: [concreteTruckProfiles.orgId, concreteTruckProfiles.truckAssetId],
            set: {
              ...(b.capacityYards !== undefined && {
                capacityYards: b.capacityYards != null ? String(b.capacityYards) : null,
              }),
              ...(b.homePlantId !== undefined && { homePlantId: b.homePlantId }),
              ...(b.dispatchStatus !== undefined && { dispatchStatus: b.dispatchStatus }),
              ...(b.availableFrom !== undefined && { availableFrom: b.availableFrom ? new Date(b.availableFrom) : null }),
              ...(b.locationLabel !== undefined && { locationLabel: b.locationLabel }),
              ...(b.emptyTravelMinutes !== undefined && { emptyTravelMinutes: b.emptyTravelMinutes }),
              ...(b.driverName !== undefined && { driverName: b.driverName }),
              ...(b.enteredEngineHours !== undefined && {
                enteredEngineHours: b.enteredEngineHours != null ? String(b.enteredEngineHours) : null,
              }),
              ...(b.enteredDrumHours !== undefined && {
                enteredDrumHours: b.enteredDrumHours != null ? String(b.enteredDrumHours) : null,
              }),
              updatedAt: new Date(),
            },
          })
          .returning();
        if (!profile) throw problem('internal');
        const all = await trucksWithProfiles(tx, orgId);
        return truckDto(all.find((t) => t.asset.id === asset.id) ?? { asset, profile, latestTelemetry: null, deviceLastSeenAt: null, deviceAdapterKind: null, dvirDefectOpen: false });
      });
    },
  );

  app.post(
    '/concrete/pilot/trucks/:assetId/status',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        params: TruckParams,
        body: SetTruckStatusRequestSchema,
        summary: 'Set a truck dispatch status (available/unavailable/out-of-service). Affects risk flags and recommendations immediately.',
        response: { 200: TruckProfileSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [asset] = await tx
          .select()
          .from(fleetAssets)
          .where(and(eq(fleetAssets.orgId, orgId), eq(fleetAssets.id, request.params.assetId)));
        if (!asset) throw problem('not_found');
        const [existing] = await tx
          .select()
          .from(concreteTruckProfiles)
          .where(and(eq(concreteTruckProfiles.orgId, orgId), eq(concreteTruckProfiles.truckAssetId, asset.id)))
          .for('update');
        const [profile] = existing
          ? await tx
              .update(concreteTruckProfiles)
              .set({
                dispatchStatus: request.body.dispatchStatus,
                ...(request.body.availableFrom !== undefined && {
                  availableFrom: request.body.availableFrom ? new Date(request.body.availableFrom) : null,
                }),
                revision: existing.revision + 1,
                updatedAt: new Date(),
              })
              .where(and(eq(concreteTruckProfiles.orgId, orgId), eq(concreteTruckProfiles.id, existing.id)))
              .returning()
          : await tx
              .insert(concreteTruckProfiles)
              .values({
                orgId,
                truckAssetId: asset.id,
                dispatchStatus: request.body.dispatchStatus,
                availableFrom: request.body.availableFrom ? new Date(request.body.availableFrom) : null,
              })
              .returning();
        if (!profile) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'concrete.pilot_truck_status',
          resourceType: 'fleet_asset',
          resourceId: asset.id,
          before: { dispatchStatus: existing?.dispatchStatus ?? 'available' },
          after: { dispatchStatus: request.body.dispatchStatus },
          reason: request.body.reason ?? null,
        });
        const all = await trucksWithProfiles(tx, orgId);
        return truckDto(all.find((t) => t.asset.id === asset.id) ?? { asset, profile, latestTelemetry: null, deviceLastSeenAt: null, deviceAdapterKind: null, dvirDefectOpen: false });
      });
    },
  );

  app.patch(
    '/concrete/pilot/orders/:orderId',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        params: OrderParams,
        body: UpdatePilotOrderRequestSchema,
        summary: 'Set pilot scheduling fields on an order (plant, window timestamps, spacing, travel estimate).',
        response: { 200: PilotOrderSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const updated = await tenantTx(request, async (tx) => {
        const [order] = await tx
          .select()
          .from(concreteOrders)
          .where(and(eq(concreteOrders.orgId, orgId), eq(concreteOrders.id, request.params.orderId)))
          .for('update');
        if (!order) throw problem('not_found');
        const b = request.body;
        const [row] = await tx
          .update(concreteOrders)
          .set({
            ...(b.plantId !== undefined && { plantId: b.plantId }),
            ...(b.windowStartAt !== undefined && { windowStartAt: b.windowStartAt ? new Date(b.windowStartAt) : null }),
            ...(b.windowEndAt !== undefined && { windowEndAt: b.windowEndAt ? new Date(b.windowEndAt) : null }),
            ...(b.spacingMinutes !== undefined && { spacingMinutes: b.spacingMinutes }),
            ...(b.travelMinutes !== undefined && { travelMinutes: b.travelMinutes }),
            ...(b.dischargeLimitMinutes !== undefined && { dischargeLimitMinutes: b.dischargeLimitMinutes }),
            ...(b.waitRateMinorPerHour !== undefined && { waitRateMinorPerHour: b.waitRateMinorPerHour }),
            revision: order.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(concreteOrders.orgId, orgId), eq(concreteOrders.id, order.id)))
          .returning();
        if (!row) throw problem('internal');
        return row;
      });
      return tenantTx(request, (tx) => orderDto(tx, orgId, updated));
    },
  );

  app.post(
    '/concrete/pilot/orders/:orderId/loads',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        params: OrderParams,
        body: CreatePilotLoadRequestSchema,
        summary: 'Add a pilot load with a requested arrival time (truck assigned later via approval flow).',
        response: { 201: PilotLoadSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const created = await tenantTx(request, async (tx) => {
        const [order] = await tx
          .select()
          .from(concreteOrders)
          .where(and(eq(concreteOrders.orgId, orgId), eq(concreteOrders.id, request.params.orderId)));
        if (!order) throw problem('not_found');
        if (['complete', 'cancelled'].includes(order.status)) {
          throw problem('conflict', `Loads cannot be added to a ${order.status} order.`);
        }
        const [row] = await tx
          .insert(concreteLoads)
          .values({
            orgId,
            orderId: order.id,
            requestedArrivalAt: request.body.requestedArrivalAt ? new Date(request.body.requestedArrivalAt) : null,
            yardsLoaded: request.body.yardsLoaded != null ? String(request.body.yardsLoaded) : null,
            ticketNumber: request.body.ticketNumber ?? null,
            driverName: request.body.driverName ?? null,
            isSample: order.isSample,
          })
          .returning();
        if (!row) throw problem('internal');
        return { row, order };
      });
      const dto = await tenantTx(request, async (tx) => {
        const plant = await pilotPlant(tx, orgId, created.order.plantId ?? undefined);
        const trucks = await trucksWithProfiles(tx, orgId);
        return loadDto(tx, orgId, created.row, created.order, plant, new Map(trucks.map((t) => [t.asset.id, t.asset.name])));
      });
      return reply.code(201).send(dto);
    },
  );

  app.post(
    '/concrete/pilot/loads/:loadId/delay',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        params: LoadParams,
        body: RecordDelayRequestSchema,
        summary: 'Record delay minutes on a load (dispatcher-entered).',
        response: { 200: PilotLoadSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const { load, order } = await tenantTx(request, async (tx) => {
        const found = await loadLoadAndOrder(tx, orgId, request.params.loadId, true);
        const [row] = await tx
          .update(concreteLoads)
          .set({ delayMinutes: request.body.delayMinutes, revision: found.load.revision + 1, updatedAt: new Date() })
          .where(and(eq(concreteLoads.orgId, orgId), eq(concreteLoads.id, found.load.id)))
          .returning();
        if (!row) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'concrete.pilot_load_delay',
          resourceType: 'concrete_load',
          resourceId: row.id,
          before: { delayMinutes: found.load.delayMinutes },
          after: { delayMinutes: request.body.delayMinutes },
          reason: request.body.reason ?? null,
        });
        return { load: row, order: found.order };
      });
      return tenantTx(request, async (tx) => {
        const plant = await pilotPlant(tx, orgId, order.plantId ?? undefined);
        const trucks = await trucksWithProfiles(tx, orgId);
        return loadDto(tx, orgId, load, order, plant, new Map(trucks.map((t) => [t.asset.id, t.asset.name])));
      });
    },
  );

  app.post(
    '/concrete/pilot/orders/:orderId/delay',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        params: OrderParams,
        body: RecordDelayRequestSchema,
        summary: 'Record delay minutes on an order (dispatcher-entered).',
        response: { 200: PilotOrderSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const updated = await tenantTx(request, async (tx) => {
        const [order] = await tx
          .select()
          .from(concreteOrders)
          .where(and(eq(concreteOrders.orgId, orgId), eq(concreteOrders.id, request.params.orderId)))
          .for('update');
        if (!order) throw problem('not_found');
        const [row] = await tx
          .update(concreteOrders)
          .set({ delayMinutes: request.body.delayMinutes, revision: order.revision + 1, updatedAt: new Date() })
          .where(and(eq(concreteOrders.orgId, orgId), eq(concreteOrders.id, order.id)))
          .returning();
        if (!row) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'concrete.pilot_order_delay',
          resourceType: 'concrete_order',
          resourceId: row.id,
          before: { delayMinutes: order.delayMinutes },
          after: { delayMinutes: request.body.delayMinutes },
          reason: request.body.reason ?? null,
        });
        return row;
      });
      return tenantTx(request, (tx) => orderDto(tx, orgId, updated));
    },
  );

  app.get(
    '/concrete/pilot/loads/:loadId/recommendations',
    {
      config: { permission: READ },
      schema: {
        tags: ['concrete'],
        params: LoadParams,
        summary: 'Ranked truck recommendations for a load (server-side scheduler; nothing is saved).',
        response: { 200: RecommendationsResponseSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const { load, order } = await loadLoadAndOrder(tx, orgId, request.params.loadId);
        const plant = await pilotPlant(tx, orgId, order.plantId ?? undefined);
        const input = await buildSchedulerInput(tx, orgId, load, order, plant, new Date());
        return recommendationsDto(load.id, recommendTrucks(input), await freshness(tx, orgId, plant));
      });
    },
  );

  app.post(
    '/concrete/pilot/loads/:loadId/assign',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        params: LoadParams,
        body: AssignLoadRequestSchema,
        summary:
          'Save a dispatcher-approved truck assignment. Availability is rechecked in the transaction; double-booking is blocked even for overrides.',
        response: { 200: PilotLoadSchema },
      },
    },
    async (request) => {
      const { orgId, userId } = requireOrg(request);
      const { load, order } = await tenantTx(request, async (tx) => {
        const found = await loadLoadAndOrder(tx, orgId, request.params.loadId, true);
        if (['complete', 'cancelled'].includes(found.load.status)) {
          throw problem('conflict', `A ${found.load.status} load cannot be assigned.`);
        }
        const previousTruckAssetId = found.load.truckAssetId;
        const targetTruckAssetId = request.body.truckAssetId;
        let action: 'assign' | 'reassign' | 'unassign' | 'override';
        let projectedArrivalAt: Date | null = null;
        let projectedLatenessMinutes: number | null = null;
        if (targetTruckAssetId === null) {
          action = 'unassign';
        } else {
          const plant = await pilotPlant(tx, orgId, found.order.plantId ?? undefined);
          const input = await buildSchedulerInput(tx, orgId, found.load, found.order, plant, new Date());
          const recheck = recheckAssignment(input, targetTruckAssetId);
          if (recheck.overlapConflict) {
            throw problem(
              'conflict',
              `That truck is already booked for an overlapping load. ${recheck.reasons.join(' ')}`,
            );
          }
          if (!recheck.ok && !request.body.override) {
            throw problem(
              'conflict',
              `That truck no longer qualifies: ${recheck.reasons.join(' ')} Refresh recommendations or save as an override with a reason.`,
            );
          }
          if (!recheck.ok && request.body.override && !request.body.reason?.trim()) {
            throw problem('validation_failed', 'An override assignment needs a reason for the audit log.');
          }
          projectedArrivalAt = recheck.projection?.arrivalAt ?? null;
          projectedLatenessMinutes = recheck.projection?.latenessMinutes ?? null;
          action = !recheck.ok ? 'override' : previousTruckAssetId ? 'reassign' : 'assign';
        }
        const [row] = await tx
          .update(concreteLoads)
          .set({
            truckAssetId: targetTruckAssetId,
            assignedAt: targetTruckAssetId ? new Date() : null,
            assignedByUserId: targetTruckAssetId ? userId : null,
            revision: found.load.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(concreteLoads.orgId, orgId), eq(concreteLoads.id, found.load.id)))
          .returning();
        if (!row) throw problem('internal');
        await tx.insert(concreteAssignments).values({
          orgId,
          loadId: row.id,
          truckAssetId: targetTruckAssetId,
          previousTruckAssetId,
          action,
          reason: request.body.reason ?? null,
          actorUserId: userId,
          projectedArrivalAt,
          projectedLatenessMinutes,
        });
        await auditRequest(request, tx, {
          orgId,
          action: 'concrete.pilot_assignment',
          resourceType: 'concrete_load',
          resourceId: row.id,
          before: { truckAssetId: previousTruckAssetId },
          after: { truckAssetId: targetTruckAssetId, action },
          reason: request.body.reason ?? null,
        });
        return { load: row, order: found.order };
      });
      return tenantTx(request, async (tx) => {
        const plant = await pilotPlant(tx, orgId, order.plantId ?? undefined);
        const trucks = await trucksWithProfiles(tx, orgId);
        return loadDto(tx, orgId, load, order, plant, new Map(trucks.map((t) => [t.asset.id, t.asset.name])));
      });
    },
  );

  app.post(
    '/concrete/pilot/import/preview',
    {
      config: { permission: READ, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        body: CsvImportRequestSchema,
        summary: 'Validate pilot CSV rows without saving (preview with row-level errors).',
        response: { 200: CsvPreviewResponseSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const parsed = parseCsv(request.body.csv);
        const lookups = await csvLookups(tx, orgId);
        const rows =
          request.body.kind === 'orders'
            ? validateOrderRows(parsed, lookups)
            : validateTruckRows(parsed, lookups);
        return {
          kind: request.body.kind,
          columns: parsed.columns,
          rows: rows.map((r) => ({ line: r.line, valid: r.valid, errors: r.errors, values: r.values })),
          validCount: rows.filter((r) => r.valid).length,
          invalidCount: rows.filter((r) => !r.valid).length,
        };
      });
    },
  );

  app.post(
    '/concrete/pilot/import/confirm',
    {
      config: { permission: WRITE, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        body: CsvImportRequestSchema,
        summary: 'Save only the valid pilot CSV rows; invalid rows are reported and skipped.',
        response: { 200: CsvConfirmResponseSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const parsed = parseCsv(request.body.csv);
        const lookups = await csvLookups(tx, orgId);
        let savedCount = 0;
        if (request.body.kind === 'orders') {
          const rows = validateOrderRows(parsed, lookups);
          for (const r of rows) {
            if (!r.parsed) continue;
            await tx.insert(concreteOrders).values({
              orgId,
              jobId: lookups.jobByNumber.get(r.parsed.jobNumber)!,
              mixDesignId: lookups.mixByName.get(r.parsed.mixName)!,
              pourLocation: r.parsed.pourLocation,
              volumeYards: String(r.parsed.volumeYards),
              requestedOn: r.parsed.requestedOn,
              windowStartAt: r.parsed.windowStartAt ? new Date(r.parsed.windowStartAt) : null,
              windowEndAt: r.parsed.windowEndAt ? new Date(r.parsed.windowEndAt) : null,
              spacingMinutes: r.parsed.spacingMinutes,
              travelMinutes: r.parsed.travelMinutes,
              plantId: r.parsed.plantName ? lookups.plantByName.get(r.parsed.plantName)! : null,
              plantName: r.parsed.plantName,
            });
            savedCount += 1;
          }
          await auditRequest(request, tx, {
            orgId,
            action: 'concrete.pilot_csv_import',
            resourceType: 'concrete_order',
            resourceId: null,
            after: { kind: 'orders', savedCount },
          });
          return {
            kind: 'orders' as const,
            savedCount,
            rows: rows.map((r) => ({ line: r.line, valid: r.valid, errors: r.errors, values: r.values })),
          };
        }
        const rows = validateTruckRows(parsed, lookups);
        const assets = await tx.select().from(fleetAssets).where(eq(fleetAssets.orgId, orgId));
        const assetByName = new Map(assets.map((a) => [a.name.toLowerCase(), a]));
        for (const r of rows) {
          if (!r.parsed) continue;
          let asset = assetByName.get(r.parsed.name.toLowerCase());
          if (!asset) {
            const [created] = await tx
              .insert(fleetAssets)
              .values({
                orgId,
                name: r.parsed.name,
                kind: 'mixer_truck',
                identifier: r.parsed.identifier,
                status: 'in_service',
              })
              .returning();
            if (!created) throw problem('internal');
            asset = created;
            assetByName.set(asset.name.toLowerCase(), asset);
          }
          await tx
            .insert(concreteTruckProfiles)
            .values({
              orgId,
              truckAssetId: asset.id,
              capacityYards: r.parsed.capacityYards != null ? String(r.parsed.capacityYards) : null,
              homePlantId: r.parsed.homePlantName ? lookups.plantByName.get(r.parsed.homePlantName)! : null,
              dispatchStatus: r.parsed.dispatchStatus,
              locationLabel: r.parsed.locationLabel,
              emptyTravelMinutes: r.parsed.emptyTravelMinutes,
              driverName: r.parsed.driverName,
            })
            .onConflictDoUpdate({
              target: [concreteTruckProfiles.orgId, concreteTruckProfiles.truckAssetId],
              set: {
                capacityYards: r.parsed.capacityYards != null ? String(r.parsed.capacityYards) : null,
                homePlantId: r.parsed.homePlantName ? lookups.plantByName.get(r.parsed.homePlantName)! : null,
                dispatchStatus: r.parsed.dispatchStatus,
                locationLabel: r.parsed.locationLabel,
                emptyTravelMinutes: r.parsed.emptyTravelMinutes,
                driverName: r.parsed.driverName,
                updatedAt: new Date(),
              },
            });
          savedCount += 1;
        }
        await auditRequest(request, tx, {
          orgId,
          action: 'concrete.pilot_csv_import',
          resourceType: 'fleet_asset',
          resourceId: null,
          after: { kind: 'trucks', savedCount },
        });
        return {
          kind: 'trucks' as const,
          savedCount,
          rows: rows.map((r) => ({ line: r.line, valid: r.valid, errors: r.errors, values: r.values })),
        };
      });
    },
  );

  app.post(
    '/concrete/pilot/loads/:loadId/explain',
    {
      config: { permission: READ, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        params: LoadParams,
        summary:
          'Explain the scheduler result with the connected AI, grounded only in API facts. Works (honestly not-connected) without an AI provider.',
        response: { 200: ExplainResponseSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const base = await tenantTx(request, async (tx) => {
        const { load, order } = await loadLoadAndOrder(tx, orgId, request.params.loadId);
        const plant = await pilotPlant(tx, orgId, order.plantId ?? undefined);
        const input = await buildSchedulerInput(tx, orgId, load, order, plant, new Date());
        const recommendations = recommendationsDto(load.id, recommendTrucks(input), await freshness(tx, orgId, plant));
        return { recommendations, order, plant };
      });
      const { homeAi, openModel } = request.server.config;
      const candidates: OpenModelSettings[] = [];
      if (homeAi) candidates.push(homeAi);
      if (openModel) candidates.push(openModel);
      if (candidates.length === 0) {
        return {
          loadId: request.params.loadId,
          aiConnected: false,
          explanation: null,
          message:
            'AI is not connected on this server (no home AI server or open-model key), so there is no AI explanation. The ranked recommendations above come from the scheduler and are fully usable without AI.',
          recommendations: base.recommendations,
        };
      }
      const facts = {
        plant: base.plant ? { name: base.plant.name, plantDelayMinutes: base.plant.plantDelayMinutes } : null,
        order: {
          pourLocation: base.order.pourLocation,
          volumeYards: Number(base.order.volumeYards),
          windowStartAt: iso(base.order.windowStartAt),
          windowEndAt: iso(base.order.windowEndAt),
          travelMinutes: base.order.travelMinutes,
          spacingMinutes: base.order.spacingMinutes,
        },
        eligible: base.recommendations.eligible,
        ineligible: base.recommendations.ineligible,
        plantReasons: base.recommendations.plantReasons,
        insufficientData: base.recommendations.insufficientData,
      };
      const prompt = [
        'You explain a ready-mix dispatch scheduler result to a dispatcher.',
        'Use ONLY the facts in the JSON below. Do not invent trucks, times, distances, prices or reasons.',
        'Times are dispatcher-entered estimates, not live GPS. Say so if you mention timing.',
        'Write a short plain explanation: which truck is recommended first and why, why others rank lower or cannot take the load, and any missing data. Do not change the ranking.',
        '',
        JSON.stringify(facts),
      ].join('\n');
      let explanation: string | null = null;
      for (const settings of candidates) {
        try {
          const answer = await askOpenModelWithFallback(settings, {
            text: prompt,
            image: null,
            maxTokens: 700,
            timeoutMs: 60_000,
          });
          explanation = answer.reply.trim().slice(0, 4000) || null;
          if (explanation) break;
        } catch (err) {
          request.log.info({ err: (err as Error).message }, 'dispatch pilot AI explain failed');
        }
      }
      return {
        loadId: request.params.loadId,
        aiConnected: true,
        explanation,
        message: explanation
          ? 'AI explanation generated from the scheduler facts above. The ranking itself comes from the scheduler, not the AI.'
          : 'AI is configured but did not return a usable explanation. The ranked recommendations above are unaffected.',
        recommendations: base.recommendations,
      };
    },
  );

  app.post(
    '/concrete/pilot/sample-data',
    {
      config: { permission: WRITE, rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        body: SampleDataRequestSchema,
        summary: 'Create clearly-labeled SAMPLE pilot data (plant, trucks, orders, loads) for trying the pilot.',
        response: { 201: SampleDataResponseSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const result = await tenantTx(request, async (tx) => {
        const [job] = await tx
          .select()
          .from(jobs)
          .where(and(eq(jobs.orgId, orgId), eq(jobs.id, request.body.jobId)));
        if (!job) throw problem('not_found');
        const [mix] = await tx
          .select()
          .from(concreteMixDesigns)
          .where(and(eq(concreteMixDesigns.orgId, orgId), eq(concreteMixDesigns.id, request.body.mixDesignId)));
        if (!mix) throw problem('not_found');
        let plant = await pilotPlant(tx, orgId);
        if (!plant) {
          const [created] = await tx
            .insert(concretePlants)
            .values({ orgId, name: 'SAMPLE Pilot Plant 1', loadingMinutesPerLoad: 15 })
            .returning();
          if (!created) throw problem('internal');
          plant = created;
        }
        await tx
          .insert(concretePlantMixes)
          .values({ orgId, plantId: plant.id, mixDesignId: mix.id, available: true })
          .onConflictDoNothing();
        const truckAssetIds: string[] = [];
        const sampleTrucks = [
          { name: 'SAMPLE Mixer 1', capacity: 10, status: 'available' as const, location: 'At plant (sample)', empty: 10 },
          { name: 'SAMPLE Mixer 2', capacity: 10, status: 'available' as const, location: 'Returning (sample)', empty: 35 },
          { name: 'SAMPLE Mixer 3', capacity: 8, status: 'out_of_service' as const, location: 'Shop (sample)', empty: null },
        ];
        for (const s of sampleTrucks) {
          const [existing] = await tx
            .select()
            .from(fleetAssets)
            .where(and(eq(fleetAssets.orgId, orgId), eq(fleetAssets.name, s.name)));
          const asset =
            existing ??
            (
              await tx
                .insert(fleetAssets)
                .values({ orgId, name: s.name, kind: 'mixer_truck', status: 'in_service' })
                .returning()
            )[0];
          if (!asset) throw problem('internal');
          truckAssetIds.push(asset.id);
          await tx
            .insert(concreteTruckProfiles)
            .values({
              orgId,
              truckAssetId: asset.id,
              capacityYards: String(s.capacity),
              homePlantId: plant.id,
              dispatchStatus: s.status,
              locationLabel: s.location,
              emptyTravelMinutes: s.empty,
              isSample: true,
            })
            .onConflictDoNothing();
        }
        const day = request.body.requestedOn;
        const mkOrder = async (pourLocation: string, volume: number, start: string, end: string, travel: number) => {
          const [row] = await tx
            .insert(concreteOrders)
            .values({
              orgId,
              jobId: job.id,
              mixDesignId: mix.id,
              pourLocation,
              volumeYards: String(volume),
              requestedOn: day,
              plantId: plant!.id,
              plantName: plant!.name,
              windowStartAt: new Date(`${day}T${start}:00Z`),
              windowEndAt: new Date(`${day}T${end}:00Z`),
              spacingMinutes: 30,
              travelMinutes: travel,
              isSample: true,
              note: 'SAMPLE pilot order — safe to cancel.',
            })
            .returning();
          if (!row) throw problem('internal');
          return row;
        };
        const order1 = await mkOrder('SAMPLE — Building A slab', 16, '08:00', '09:00', 30);
        const order2 = await mkOrder('SAMPLE — Building B footing', 6, '09:30', '10:30', 45);
        const loadIds: string[] = [];
        const mkLoad = async (orderId: string, arrival: string, yards: number) => {
          const [row] = await tx
            .insert(concreteLoads)
            .values({
              orgId,
              orderId,
              requestedArrivalAt: new Date(`${day}T${arrival}:00Z`),
              yardsLoaded: String(yards),
              isSample: true,
              note: 'SAMPLE pilot load.',
            })
            .returning();
          if (!row) throw problem('internal');
          loadIds.push(row.id);
        };
        await mkLoad(order1.id, '08:00', 8);
        await mkLoad(order1.id, '08:40', 8);
        await mkLoad(order2.id, '09:30', 6);
        await auditRequest(request, tx, {
          orgId,
          action: 'concrete.pilot_sample_data',
          resourceType: 'concrete_plant',
          resourceId: plant.id,
          after: { orders: [order1.id, order2.id], loads: loadIds },
        });
        return {
          plantId: plant.id,
          truckAssetIds,
          orderIds: [order1.id, order2.id],
          loadIds,
          message:
            'Sample pilot data created and labeled SAMPLE (1 plant, 3 trucks, 2 orders, 3 loads). Times are entered estimates, not live tracking.',
        };
      });
      return reply.code(201).send(result);
    },
  );
}
