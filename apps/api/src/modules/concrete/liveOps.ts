// Concrete live operations (0140): read models over stored dispatch,
// telematics, and quality records, registered inside the concrete module.
// Positions come only from device-reported telemetry; ETAs only from stored
// inputs with the basis named; slump/water only from entered tests or
// sensor-sourced measurements, labeled by source. Nothing is simulated.
import {
  AttentionResponseSchema,
  BackAtPlantResponseSchema,
  LiveOpsBoardSchema,
  MarkAttentionReadRequestSchema,
  PanelsResponseSchema,
  PeaksResponseSchema,
  ReplayResponseSchema,
} from '@fieldline/contracts';
import { and, asc, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  concreteAttentionReads,
  concreteLoads,
  concreteMixDesigns,
  concreteOrders,
  concretePlants,
  concreteQualityMeasurements,
  concreteTruckProfiles,
  fleetAssets,
  geofenceZones,
  jobs,
  loadStageEvents,
  truckDevices,
  truckTelemetry,
} from '../../db/schema';
import type { Tx } from '../../db/runtime';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { auditRequest } from '../../services/audit';
import { telemetryFreshness } from '../telematics/parity';
import {
  average,
  computeEta,
  cycleMinutesFromStages,
  estimateReturn,
  isWithinNextMinutes,
  litersToGallons,
  totalWaterLiters,
  waitMinutesFromStages,
  type WaterEventLike,
} from './liveOpsLogic';
import { mixSpec } from './quality';
import { isOutOfSpec, specChecks } from './specCheck';

const READ = 'concrete:read';
const WRITE = 'concrete:write';
const LONG_WAIT_MINUTES = 30;
const ACTIVE = ['scheduled', 'batched', 'en_route', 'on_site', 'pouring'] as const;

const DateQuery = z.object({ date: z.iso.date().optional() });
const RangeQuery = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() });

const num = (v: string | null) => (v === null ? null : Number(v));
const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
const todayUtc = () => new Date().toISOString().slice(0, 10);

type OrderRow = typeof concreteOrders.$inferSelect;
type LoadRow = typeof concreteLoads.$inferSelect;

function waterEvents(load: LoadRow): WaterEventLike[] {
  const parsed = z
    .array(z.object({ at: z.string(), liters: z.number(), source: z.string() }))
    .safeParse(load.waterAddedEvents);
  return parsed.success ? parsed.data : [];
}

async function ordersForDate(tx: Tx, orgId: string, date: string): Promise<OrderRow[]> {
  return tx
    .select()
    .from(concreteOrders)
    .where(and(eq(concreteOrders.orgId, orgId), eq(concreteOrders.requestedOn, date)))
    .orderBy(asc(concreteOrders.createdAt))
    .limit(200);
}

async function ordersForRange(tx: Tx, orgId: string, from: string, to: string): Promise<OrderRow[]> {
  return tx
    .select()
    .from(concreteOrders)
    .where(
      and(
        eq(concreteOrders.orgId, orgId),
        gte(concreteOrders.requestedOn, from),
        lte(concreteOrders.requestedOn, to),
      ),
    )
    .orderBy(asc(concreteOrders.requestedOn), asc(concreteOrders.createdAt))
    .limit(300);
}

async function loadsForOrders(tx: Tx, orgId: string, orderIds: string[]): Promise<LoadRow[]> {
  if (orderIds.length === 0) return [];
  return tx
    .select()
    .from(concreteLoads)
    .where(and(eq(concreteLoads.orgId, orgId), inArray(concreteLoads.orderId, orderIds)))
    .orderBy(asc(concreteLoads.createdAt));
}

async function jobMap(tx: Tx, orgId: string, orders: OrderRow[]) {
  const ids = [...new Set(orders.map((o) => o.jobId))];
  const rows =
    ids.length > 0
      ? await tx
          .select({ id: jobs.id, number: jobs.number, title: jobs.title })
          .from(jobs)
          .where(and(eq(jobs.orgId, orgId), inArray(jobs.id, ids)))
      : [];
  return new Map(rows.map((r) => [r.id, r]));
}

async function truckNameMap(tx: Tx, orgId: string) {
  const rows = await tx
    .select({ id: fleetAssets.id, name: fleetAssets.name })
    .from(fleetAssets)
    .where(eq(fleetAssets.orgId, orgId));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function stagesByLoad(tx: Tx, orgId: string, loadIds: string[]) {
  const map = new Map<string, (typeof loadStageEvents.$inferSelect)[]>();
  if (loadIds.length === 0) return map;
  const rows = await tx
    .select()
    .from(loadStageEvents)
    .where(and(eq(loadStageEvents.orgId, orgId), inArray(loadStageEvents.loadId, loadIds)))
    .orderBy(asc(loadStageEvents.occurredAt));
  for (const r of rows) {
    const list = map.get(r.loadId) ?? [];
    list.push(r);
    map.set(r.loadId, list);
  }
  return map;
}

async function measurementsByLoad(tx: Tx, orgId: string, loadIds: string[]) {
  const map = new Map<string, (typeof concreteQualityMeasurements.$inferSelect)[]>();
  if (loadIds.length === 0) return map;
  const rows = await tx
    .select()
    .from(concreteQualityMeasurements)
    .where(and(eq(concreteQualityMeasurements.orgId, orgId), inArray(concreteQualityMeasurements.loadId, loadIds)))
    .orderBy(desc(concreteQualityMeasurements.measuredAt));
  for (const r of rows) {
    const list = map.get(r.loadId) ?? [];
    list.push(r);
    map.set(r.loadId, list);
  }
  return map;
}

export function registerLiveOpsRoutes(app: Parameters<FastifyPluginAsyncZod>[0]): void {
  app.get(
    '/concrete/live-ops/board',
    {
      config: { permission: READ },
      schema: {
        tags: ['concrete'],
        querystring: DateQuery,
        summary: 'Live operations board: trucks (device positions only), sites, and loads with labeled ETAs for a day.',
        response: { 200: LiveOpsBoardSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const date = request.query.date ?? todayUtc();
      return tenantTx(request, async (tx) => {
        const orders = await ordersForDate(tx, orgId, date);
        const loads = await loadsForOrders(tx, orgId, orders.map((o) => o.id));
        const jobById = await jobMap(tx, orgId, orders);
        const truckNames = await truckNameMap(tx, orgId);
        const plants = await tx
          .select()
          .from(concretePlants)
          .where(eq(concretePlants.orgId, orgId))
          .orderBy(asc(concretePlants.name));
        const plantName = new Map(plants.map((p) => [p.id, p.name]));

        // Latest telemetry per truck (stored reports only).
        const telemetryRows = await tx
          .select()
          .from(truckTelemetry)
          .where(eq(truckTelemetry.orgId, orgId))
          .orderBy(asc(truckTelemetry.reportedAt));
        const latestByTruck = new Map<string, (typeof truckTelemetry.$inferSelect)>();
        for (const r of telemetryRows) latestByTruck.set(r.truckAssetId, r);
        const devices = await tx.select().from(truckDevices).where(eq(truckDevices.orgId, orgId));
        const lastSeenByTruck = new Map<string, Date | null>();
        for (const d of devices) {
          const prev = lastSeenByTruck.get(d.truckAssetId) ?? null;
          if (d.lastSeenAt && (!prev || d.lastSeenAt > prev)) lastSeenByTruck.set(d.truckAssetId, d.lastSeenAt);
        }
        const profiles = await tx
          .select()
          .from(concreteTruckProfiles)
          .where(eq(concreteTruckProfiles.orgId, orgId));
        const profileByTruck = new Map(profiles.map((p) => [p.truckAssetId, p]));
        const assets = await tx
          .select()
          .from(fleetAssets)
          .where(eq(fleetAssets.orgId, orgId))
          .orderBy(asc(fleetAssets.name))
          .limit(300);
        const activeLoadByTruck = new Map<string, LoadRow>();
        for (const l of loads) {
          if (l.truckAssetId && (ACTIVE as readonly string[]).includes(l.status)) {
            activeLoadByTruck.set(l.truckAssetId, l);
          }
        }
        const now = new Date();
        const trucks = assets.map((a) => {
          const tel = latestByTruck.get(a.id) ?? null;
          const fresh = telemetryFreshness(lastSeenByTruck.get(a.id) ?? null, now);
          const profile = profileByTruck.get(a.id) ?? null;
          const active = activeLoadByTruck.get(a.id) ?? null;
          return {
            truckAssetId: a.id,
            truckName: a.name,
            driverName: profile?.driverName ?? active?.driverName ?? null,
            dispatchStatus: profile?.dispatchStatus ?? 'available',
            deviceConnected: fresh.connected,
            latitude: tel ? num(tel.latitude) : null,
            longitude: tel ? num(tel.longitude) : null,
            speedKmh: tel ? num(tel.speedKmh) : null,
            drumDirection: tel?.drumDirection ?? null,
            lastSeenAt: iso(lastSeenByTruck.get(a.id) ?? null),
            locationLabel: profile?.locationLabel ?? null,
            activeLoadId: active?.id ?? null,
            activeLoadStatus: active?.status ?? null,
          };
        });

        const zones = await tx
          .select()
          .from(geofenceZones)
          .where(and(eq(geofenceZones.orgId, orgId), eq(geofenceZones.kind, 'jobsite'), eq(geofenceZones.active, true)));
        const zoneByJob = new Map(zones.filter((z) => z.jobId).map((z) => [z.jobId!, z]));
        const sites = orders.map((o) => {
          const zone = zoneByJob.get(o.jobId) ?? null;
          const job = jobById.get(o.jobId);
          return {
            orderId: o.id,
            jobId: o.jobId,
            jobNumber: job?.number ?? '',
            jobTitle: job?.title ?? '',
            pourLocation: o.pourLocation,
            plantId: o.plantId,
            plantName: o.plantId ? (plantName.get(o.plantId) ?? o.plantName) : o.plantName,
            status: o.status,
            latitude: zone ? num(zone.centerLatitude) : null,
            longitude: zone ? num(zone.centerLongitude) : null,
            zoneName: zone?.name ?? null,
          };
        });

        const measByLoad = await measurementsByLoad(tx, orgId, loads.map((l) => l.id));
        const orderById = new Map(orders.map((o) => [o.id, o]));
        const loadDtos = loads.map((l) => {
          const order = orderById.get(l.orderId)!;
          const eta = computeEta({
            enteredEta: order.enteredEta,
            requestedArrivalAt: l.requestedArrivalAt,
            batchTime: l.batchTime,
            travelMinutes: order.travelMinutes,
          });
          const ms = measByLoad.get(l.id) ?? [];
          const withSlump = ms.find((m) => m.slumpIn != null) ?? null;
          const withWater = ms.find((m) => m.waterAddedGal != null) ?? null;
          return {
            loadId: l.id,
            orderId: l.orderId,
            jobNumber: jobById.get(order.jobId)?.number ?? '',
            pourLocation: order.pourLocation,
            truckAssetId: l.truckAssetId,
            truckName: l.truckAssetId ? (truckNames.get(l.truckAssetId) ?? null) : null,
            driverName: l.driverName,
            status: l.status,
            ticketNumber: l.ticketNumber,
            batchTime: iso(l.batchTime),
            yardsLoaded: num(l.yardsLoaded),
            yardsDelivered: num(l.yardsDelivered),
            yardsReturned: num(l.yardsReturned),
            etaAt: iso(eta.etaAt),
            etaBasis: eta.basis,
            enteredEta: order.enteredEta,
            latestSlumpIn: withSlump ? num(withSlump.slumpIn) : null,
            latestSlumpSource: withSlump?.source ?? null,
            latestWaterAddedGal: withWater ? num(withWater.waterAddedGal) : null,
            latestWaterSource: withWater?.source ?? null,
          };
        });

        const notes: string[] = [];
        if (trucks.every((t) => !t.deviceConnected)) {
          notes.push('No truck device has reported — positions stay blank. Connect a device under Truck Telematics to see live positions.');
        }
        if (sites.every((s) => s.latitude == null)) {
          notes.push('No jobsite geofence zones are linked to these jobs — sites list without map pins. Add zones under Truck Telematics.');
        }
        return {
          date,
          generatedAt: now.toISOString(),
          trucks,
          sites,
          loads: loadDtos,
          plants: plants.map((p) => ({ id: p.id, name: p.name, active: p.active })),
          notes,
        };
      });
    },
  );

  app.get(
    '/concrete/live-ops/attention',
    {
      config: { permission: READ },
      schema: {
        tags: ['concrete'],
        querystring: RangeQuery,
        summary: 'Attention flags derived from stored records, with per-user read state.',
        response: { 200: AttentionResponseSchema },
      },
    },
    async (request) => {
      const { orgId, userId } = requireOrg(request);
      const to = request.query.to ?? todayUtc();
      const from = request.query.from ?? to;
      if (to < from) throw problem('validation_failed', 'End date must be on or after the start date.');
      return tenantTx(request, async (tx) => {
        const orders = await ordersForRange(tx, orgId, from, to);
        const loads = await loadsForOrders(tx, orgId, orders.map((o) => o.id));
        const jobById = await jobMap(tx, orgId, orders);
        const truckNames = await truckNameMap(tx, orgId);
        const orderById = new Map(orders.map((o) => [o.id, o]));
        const stages = await stagesByLoad(tx, orgId, loads.map((l) => l.id));
        const measByLoad = await measurementsByLoad(tx, orgId, loads.map((l) => l.id));
        const mixes = await tx.select().from(concreteMixDesigns).where(eq(concreteMixDesigns.orgId, orgId));
        const mixById = new Map(mixes.map((m) => [m.id, m]));
        const reads = await tx
          .select()
          .from(concreteAttentionReads)
          .where(and(eq(concreteAttentionReads.orgId, orgId), eq(concreteAttentionReads.userId, userId)));
        const readByKey = new Map(reads.map((r) => [r.flagKey, r.readAt]));
        const now = new Date();

        type Flag = z.infer<typeof AttentionResponseSchema>['items'][number];
        const flags: Flag[] = [];
        const push = (f: Omit<Flag, 'read' | 'readAt'>) => {
          const readAt = readByKey.get(f.flagKey) ?? null;
          flags.push({ ...f, read: readAt != null, readAt: iso(readAt) });
        };

        for (const load of loads) {
          const order = orderById.get(load.orderId)!;
          const base = {
            loadId: load.id,
            orderId: order.id,
            jobNumber: jobById.get(order.jobId)?.number ?? '',
            pourLocation: order.pourLocation,
            truckName: load.truckAssetId ? (truckNames.get(load.truckAssetId) ?? null) : null,
          };
          const events = waterEvents(load);
          const liters = totalWaterLiters(events);
          const meas = measByLoad.get(load.id) ?? [];
          const waterMeas = meas.find((m) => m.waterAddedGal != null && Number(m.waterAddedGal) > 0) ?? null;
          if ((liters != null && liters > 0) || waterMeas) {
            push({
              ...base,
              flagKey: `water:${load.id}`,
              kind: 'water_added',
              detail:
                liters != null && liters > 0
                  ? `${litersToGallons(liters)} gal of water added across ${events.length} stored event(s).`
                  : `${num(waterMeas!.waterAddedGal)} gal of water recorded on a quality measurement.`,
              source: liters != null && liters > 0 ? `load water log (${events[0]?.source ?? 'entered'})` : `quality measurement (${waterMeas!.source})`,
              occurredAt: events[0]?.at ?? iso(waterMeas?.measuredAt ?? null),
            });
          }
          const returned = num(load.yardsReturned);
          if (returned != null && returned > 0) {
            push({
              ...base,
              flagKey: `returned:${load.id}`,
              kind: 'returned_concrete',
              detail: `${returned} yd returned on ticket ${load.ticketNumber ?? '(no ticket number)'}.`,
              source: 'load ticket (entered yards returned)',
              occurredAt: iso(load.batchTime),
            });
          }
          const loadStages = (stages.get(load.id) ?? []).map((s) => ({ stage: s.stage, occurredAt: s.occurredAt }));
          const wait = waitMinutesFromStages(loadStages);
          if (wait != null && wait > LONG_WAIT_MINUTES) {
            push({
              ...base,
              flagKey: `wait:${load.id}`,
              kind: 'long_wait',
              detail: `Waited ${wait} min between arrival and pour (threshold ${LONG_WAIT_MINUTES} min).`,
              source: 'stored load stage events',
              occurredAt: iso(loadStages.find((s) => s.stage === 'wait' || s.stage === 'arrival')?.occurredAt ?? null),
            });
          }
          const mix = mixById.get(order.mixDesignId);
          if (mix) {
            const spec = mixSpec(mix);
            for (const m of meas) {
              const checks = specChecks(
                {
                  concreteTempF: num(m.concreteTempF),
                  slumpIn: num(m.slumpIn),
                  airContentPct: num(m.airContentPct),
                  unitWeightLbFt3: num(m.unitWeightLbFt3),
                },
                spec,
              );
              if (isOutOfSpec(checks)) {
                const failed = checks.filter((c) => c.status === 'out_of_spec').map((c) => c.detail).join(' ');
                push({
                  ...base,
                  flagKey: `oos:${m.id}`,
                  kind: 'out_of_tolerance',
                  detail: `Out of entered spec: ${failed}.`,
                  source: `quality measurement (${m.source}${m.testMethod ? `, ${m.testMethod}` : ''})`,
                  occurredAt: iso(m.measuredAt),
                });
              }
            }
          }
          if (
            load.batchTime &&
            order.dischargeLimitMinutes != null &&
            (ACTIVE as readonly string[]).includes(load.status) &&
            now.getTime() > load.batchTime.getTime() + order.dischargeLimitMinutes * 60_000
          ) {
            push({
              ...base,
              flagKey: `discharge:${load.id}`,
              kind: 'past_discharge_limit',
              detail: `Batched ${Math.round((now.getTime() - load.batchTime.getTime()) / 60_000)} min ago; entered discharge limit is ${order.dischargeLimitMinutes} min.`,
              source: 'load batch time + entered discharge limit',
              occurredAt: iso(load.batchTime),
            });
          }
        }

        flags.sort((a, b) => (a.occurredAt ?? '').localeCompare(b.occurredAt ?? ''));
        return {
          items: flags,
          unreadCount: flags.filter((f) => !f.read).length,
          longWaitThresholdMinutes: LONG_WAIT_MINUTES,
        };
      });
    },
  );

  app.post(
    '/concrete/live-ops/attention/read',
    {
      config: { permission: WRITE, rateLimit: { max: 120, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        body: MarkAttentionReadRequestSchema,
        summary: 'Mark an attention flag as read for the signed-in user.',
        response: { 200: z.object({ flagKey: z.string(), readAt: z.string() }) },
      },
    },
    async (request) => {
      const { orgId, userId } = requireOrg(request);
      const flagKey = request.body.flagKey;
      return tenantTx(request, async (tx) => {
        const now = new Date();
        const [existing] = await tx
          .select()
          .from(concreteAttentionReads)
          .where(
            and(
              eq(concreteAttentionReads.orgId, orgId),
              eq(concreteAttentionReads.userId, userId),
              eq(concreteAttentionReads.flagKey, flagKey),
            ),
          )
          .limit(1);
        if (existing) return { flagKey, readAt: existing.readAt.toISOString() };
        const [row] = await tx
          .insert(concreteAttentionReads)
          .values({ orgId, userId, flagKey, readAt: now })
          .returning();
        if (!row) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'concrete.attention_read',
          resourceType: 'concrete_attention_flag',
          resourceId: row.id,
          after: { flagKey },
        });
        return { flagKey, readAt: row.readAt.toISOString() };
      });
    },
  );

  app.get(
    '/concrete/live-ops/back-at-plant',
    {
      config: { permission: READ },
      schema: {
        tags: ['concrete'],
        summary: 'Trucks on active loads with estimated plant returns; missing inputs named, never guessed.',
        response: { 200: BackAtPlantResponseSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const loads = await tx
          .select()
          .from(concreteLoads)
          .where(and(eq(concreteLoads.orgId, orgId), inArray(concreteLoads.status, [...ACTIVE])))
          .orderBy(asc(concreteLoads.createdAt))
          .limit(200);
        const orders = await ordersForRange(tx, orgId, '1970-01-01', '2999-12-31');
        const orderById = new Map(orders.map((o) => [o.id, o]));
        const jobById = await jobMap(tx, orgId, orders);
        const truckNames = await truckNameMap(tx, orgId);
        const profiles = await tx
          .select()
          .from(concreteTruckProfiles)
          .where(eq(concreteTruckProfiles.orgId, orgId));
        const profileByTruck = new Map(profiles.map((p) => [p.truckAssetId, p]));
        const stages = await stagesByLoad(tx, orgId, loads.map((l) => l.id));
        const now = new Date();
        const items = loads
          .filter((l) => l.truckAssetId)
          .map((l) => {
            const order = orderById.get(l.orderId);
            const loadStages = stages.get(l.id) ?? [];
            const last = loadStages[loadStages.length - 1] ?? null;
            const est = estimateReturn({
              loadStatus: l.status,
              batchTime: l.batchTime,
              travelMinutes: order?.travelMinutes ?? null,
              emptyTravelMinutes: profileByTruck.get(l.truckAssetId!)?.emptyTravelMinutes ?? null,
              lastStageAt: last?.occurredAt ?? null,
              lastStage: last?.stage ?? null,
              now,
            });
            return {
              truckAssetId: l.truckAssetId!,
              truckName: truckNames.get(l.truckAssetId!) ?? '',
              loadId: l.id,
              jobNumber: order ? (jobById.get(order.jobId)?.number ?? '') : '',
              loadStatus: l.status,
              estimatedReturnAt: iso(est.estimatedReturnAt),
              estimateBasis: est.basis,
              missingReason: est.missingReason,
              within60Minutes: isWithinNextMinutes(est.estimatedReturnAt, now, 60),
            };
          });
        const notes: string[] = [];
        if (items.length === 0) notes.push('No active loads with an assigned truck right now.');
        if (items.some((i) => i.estimatedReturnAt == null)) {
          notes.push('Rows without an estimate name the missing stored input — enter empty-travel minutes on truck profiles to enable estimates.');
        }
        return { generatedAt: now.toISOString(), items, notes };
      });
    },
  );

  app.get(
    '/concrete/live-ops/panels',
    {
      config: { permission: READ },
      schema: {
        tags: ['concrete'],
        querystring: DateQuery,
        summary: 'Per-site and per-plant panels for a day, from stored records. Multi-plant rollup when plants exist.',
        response: { 200: PanelsResponseSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const date = request.query.date ?? todayUtc();
      return tenantTx(request, async (tx) => {
        const orders = await ordersForDate(tx, orgId, date);
        const loads = await loadsForOrders(tx, orgId, orders.map((o) => o.id));
        const jobById = await jobMap(tx, orgId, orders);
        const truckNames = await truckNameMap(tx, orgId);
        const plants = await tx
          .select()
          .from(concretePlants)
          .where(eq(concretePlants.orgId, orgId))
          .orderBy(asc(concretePlants.name));
        const plantName = new Map(plants.map((p) => [p.id, p.name]));
        const stages = await stagesByLoad(tx, orgId, loads.map((l) => l.id));
        const loadsByOrder = new Map<string, LoadRow[]>();
        for (const l of loads) {
          const list = loadsByOrder.get(l.orderId) ?? [];
          list.push(l);
          loadsByOrder.set(l.orderId, list);
        }

        const sites = orders.map((o) => {
          const orderLoads = loadsByOrder.get(o.id) ?? [];
          const cycles = orderLoads
            .map((l) => cycleMinutesFromStages((stages.get(l.id) ?? []).map((s) => ({ stage: s.stage, occurredAt: s.occurredAt }))))
            .filter((v): v is number => v != null);
          const upcoming = orderLoads
            .filter((l) => (ACTIVE as readonly string[]).includes(l.status))
            .map((l) => ({
              load: l,
              eta: computeEta({
                enteredEta: o.enteredEta,
                requestedArrivalAt: l.requestedArrivalAt,
                batchTime: l.batchTime,
                travelMinutes: o.travelMinutes,
              }),
            }))
            .filter((x) => x.eta.etaAt != null)
            .sort((a, b) => a.eta.etaAt!.getTime() - b.eta.etaAt!.getTime());
          const next = upcoming[0] ?? null;
          return {
            orderId: o.id,
            jobId: o.jobId,
            jobNumber: jobById.get(o.jobId)?.number ?? '',
            jobTitle: jobById.get(o.jobId)?.title ?? '',
            pourLocation: o.pourLocation,
            plantName: o.plantId ? (plantName.get(o.plantId) ?? o.plantName) : o.plantName,
            status: o.status,
            volumeYardsOrdered: Number(o.volumeYards),
            yardsBatched: orderLoads.reduce((s, l) => s + (num(l.yardsLoaded) ?? 0), 0),
            yardsDelivered: orderLoads.reduce((s, l) => s + (num(l.yardsDelivered) ?? 0), 0),
            yardsReturned: orderLoads.reduce((s, l) => s + (num(l.yardsReturned) ?? 0), 0),
            loadCount: orderLoads.length,
            completedLoadCount: orderLoads.filter((l) => l.status === 'complete').length,
            trucksOnSite: orderLoads
              .filter((l) => l.truckAssetId && (l.status === 'on_site' || l.status === 'pouring'))
              .map((l) => ({
                truckAssetId: l.truckAssetId!,
                truckName: truckNames.get(l.truckAssetId!) ?? '',
                loadStatus: l.status,
              })),
            nextArrivalAt: iso(next?.eta.etaAt ?? null),
            nextArrivalBasis: next?.eta.basis ?? ('none' as const),
            averageCycleMinutes: average(cycles),
          };
        });

        const plantKeys = new Map<string, { plantId: string | null; plantName: string }>();
        for (const o of orders) {
          const key = o.plantId ?? `name:${o.plantName ?? 'No plant entered'}`;
          plantKeys.set(key, {
            plantId: o.plantId,
            plantName: o.plantId ? (plantName.get(o.plantId) ?? o.plantName ?? 'Plant') : (o.plantName ?? 'No plant entered'),
          });
        }
        const plantPanels = [...plantKeys.values()].map(({ plantId, plantName: name }) => {
          const plantOrders = orders.filter((o) => (plantId ? o.plantId === plantId : o.plantId == null && (o.plantName ?? 'No plant entered') === name));
          const plantOrderIds = new Set(plantOrders.map((o) => o.id));
          const plantLoads = loads.filter((l) => plantOrderIds.has(l.orderId));
          const cycles = plantLoads
            .map((l) => cycleMinutesFromStages((stages.get(l.id) ?? []).map((s) => ({ stage: s.stage, occurredAt: s.occurredAt }))))
            .filter((v): v is number => v != null);
          const arrivals = plantLoads
            .filter((l) => (ACTIVE as readonly string[]).includes(l.status) && l.requestedArrivalAt)
            .map((l) => l.requestedArrivalAt!)
            .sort((a, b) => a.getTime() - b.getTime());
          return {
            plantId,
            plantName: name,
            orderCount: plantOrders.length,
            loadCount: plantLoads.length,
            yardsBatched: plantLoads.reduce((s, l) => s + (num(l.yardsLoaded) ?? 0), 0),
            yardsDelivered: plantLoads.reduce((s, l) => s + (num(l.yardsDelivered) ?? 0), 0),
            yardsReturned: plantLoads.reduce((s, l) => s + (num(l.yardsReturned) ?? 0), 0),
            trucksOnSiteCount: plantLoads.filter((l) => l.status === 'on_site' || l.status === 'pouring').length,
            nextArrivalAt: iso(arrivals[0] ?? null),
            averageCycleMinutes: average(cycles),
          };
        });

        const notes: string[] = [];
        if (plants.length <= 1) {
          notes.push('Single-plant view: add more plants under Dispatch Pilot and this panel rolls up per plant automatically.');
        }
        if (orders.length === 0) notes.push(`No concrete orders requested on ${date}.`);
        return {
          date,
          plantCount: plants.length,
          singlePlant: plants.length <= 1,
          sites,
          plants: plantPanels,
          notes,
        };
      });
    },
  );

  app.get(
    '/concrete/live-ops/peaks',
    {
      config: { permission: READ },
      schema: {
        tags: ['concrete'],
        querystring: RangeQuery,
        summary: 'Wait, water, returns, and incident totals by plant and site for a date range (stored records only).',
        response: { 200: PeaksResponseSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const to = request.query.to ?? todayUtc();
      const from = request.query.from ?? to;
      if (to < from) throw problem('validation_failed', 'End date must be on or after the start date.');
      return tenantTx(request, async (tx) => {
        const orders = await ordersForRange(tx, orgId, from, to);
        const loads = await loadsForOrders(tx, orgId, orders.map((o) => o.id));
        const jobById = await jobMap(tx, orgId, orders);
        const plants = await tx.select().from(concretePlants).where(eq(concretePlants.orgId, orgId));
        const plantName = new Map(plants.map((p) => [p.id, p.name]));
        const stages = await stagesByLoad(tx, orgId, loads.map((l) => l.id));
        const measByLoad = await measurementsByLoad(tx, orgId, loads.map((l) => l.id));
        const mixes = await tx.select().from(concreteMixDesigns).where(eq(concreteMixDesigns.orgId, orgId));
        const mixById = new Map(mixes.map((m) => [m.id, m]));
        const orderById = new Map(orders.map((o) => [o.id, o]));

        interface Agg {
          place: string;
          placeKind: 'plant' | 'site';
          loadCount: number;
          waitSum: number;
          waitCount: number;
          waterSum: number;
          waterCount: number;
          returnedSum: number;
          returnedCount: number;
          incidents: number;
        }
        const aggs = new Map<string, Agg>();
        const aggFor = (place: string, kind: 'plant' | 'site'): Agg => {
          const key = `${kind}:${place}`;
          let a = aggs.get(key);
          if (!a) {
            a = { place, placeKind: kind, loadCount: 0, waitSum: 0, waitCount: 0, waterSum: 0, waterCount: 0, returnedSum: 0, returnedCount: 0, incidents: 0 };
            aggs.set(key, a);
          }
          return a;
        };

        for (const load of loads) {
          const order = orderById.get(load.orderId)!;
          const plantLabel = order.plantId ? (plantName.get(order.plantId) ?? order.plantName ?? 'Plant') : (order.plantName ?? 'No plant entered');
          const siteLabel = `${jobById.get(order.jobId)?.number ?? ''} — ${order.pourLocation}`;
          const wait = waitMinutesFromStages((stages.get(load.id) ?? []).map((s) => ({ stage: s.stage, occurredAt: s.occurredAt })));
          const liters = totalWaterLiters(waterEvents(load));
          const measWater = (measByLoad.get(load.id) ?? []).reduce(
            (s, m) => s + (m.waterAddedGal != null ? Number(m.waterAddedGal) : 0),
            0,
          );
          const waterGal = liters != null ? litersToGallons(liters) : measWater > 0 ? measWater : null;
          const returned = num(load.yardsReturned);
          const mix = mixById.get(order.mixDesignId);
          let incidents = 0;
          if (returned != null && returned > 0) incidents += 1;
          if (wait != null && wait > LONG_WAIT_MINUTES) incidents += 1;
          if (mix) {
            const spec = mixSpec(mix);
            for (const m of measByLoad.get(load.id) ?? []) {
              if (
                isOutOfSpec(
                  specChecks(
                    {
                      concreteTempF: num(m.concreteTempF),
                      slumpIn: num(m.slumpIn),
                      airContentPct: num(m.airContentPct),
                      unitWeightLbFt3: num(m.unitWeightLbFt3),
                    },
                    spec,
                  ),
                )
              ) {
                incidents += 1;
              }
            }
          }
          for (const a of [aggFor(plantLabel, 'plant'), aggFor(siteLabel, 'site')]) {
            a.loadCount += 1;
            if (wait != null) {
              a.waitSum += wait;
              a.waitCount += 1;
            }
            if (waterGal != null) {
              a.waterSum += waterGal;
              a.waterCount += 1;
            }
            if (returned != null) {
              a.returnedSum += returned;
              a.returnedCount += 1;
            }
            a.incidents += incidents;
          }
        }

        const rows = [...aggs.values()]
          .map((a) => ({
            place: a.place,
            placeKind: a.placeKind,
            loadCount: a.loadCount,
            totalWaitMinutes: a.waitCount > 0 ? a.waitSum : null,
            loadsWithWaitData: a.waitCount,
            totalWaterAddedGal: a.waterCount > 0 ? Math.round(a.waterSum * 100) / 100 : null,
            loadsWithWaterData: a.waterCount,
            totalReturnedYards: a.returnedCount > 0 ? a.returnedSum : null,
            incidentCount: a.incidents,
          }))
          .sort((x, y) => y.incidentCount - x.incidentCount || y.loadCount - x.loadCount);
        const notes: string[] = [];
        if (rows.length === 0) notes.push(`No loads in orders requested between ${from} and ${to}.`);
        notes.push('Blank totals mean no stored record supports the number — they are never estimated.');
        return { from, to, rows, notes };
      });
    },
  );

  app.get(
    '/concrete/live-ops/replay',
    {
      config: { permission: READ },
      schema: {
        tags: ['concrete'],
        querystring: DateQuery,
        summary: 'Past-day replay: stored stage, telemetry, and quality events for the day in time order.',
        response: { 200: ReplayResponseSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const date = request.query.date ?? todayUtc();
      return tenantTx(request, async (tx) => {
        const orders = await ordersForDate(tx, orgId, date);
        const loads = await loadsForOrders(tx, orgId, orders.map((o) => o.id));
        const jobById = await jobMap(tx, orgId, orders);
        const truckNames = await truckNameMap(tx, orgId);
        const orderById = new Map(orders.map((o) => [o.id, o]));
        const loadById = new Map(loads.map((l) => [l.id, l]));
        const stages = await stagesByLoad(tx, orgId, loads.map((l) => l.id));
        const measByLoad = await measurementsByLoad(tx, orgId, loads.map((l) => l.id));
        const dayStart = new Date(`${date}T00:00:00.000Z`);
        const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60_000);
        const telemetry = await tx
          .select()
          .from(truckTelemetry)
          .where(
            and(
              eq(truckTelemetry.orgId, orgId),
              gte(truckTelemetry.reportedAt, dayStart),
              lte(truckTelemetry.reportedAt, dayEnd),
            ),
          )
          .orderBy(asc(truckTelemetry.reportedAt))
          .limit(500);

        type Ev = z.infer<typeof ReplayResponseSchema>['events'][number];
        const events: Ev[] = [];
        for (const load of loads) {
          const order = orderById.get(load.orderId)!;
          const jobNumber = jobById.get(order.jobId)?.number ?? '';
          if (load.batchTime) {
            events.push({
              at: load.batchTime.toISOString(),
              kind: 'load_status',
              loadId: load.id,
              truckAssetId: load.truckAssetId,
              truckName: load.truckAssetId ? (truckNames.get(load.truckAssetId) ?? null) : null,
              jobNumber,
              label: `Load batched${load.ticketNumber ? ` (ticket ${load.ticketNumber})` : ''}`,
              source: 'load ticket',
              latitude: null,
              longitude: null,
            });
          }
          for (const s of stages.get(load.id) ?? []) {
            events.push({
              at: s.occurredAt.toISOString(),
              kind: 'stage',
              loadId: load.id,
              truckAssetId: load.truckAssetId,
              truckName: load.truckAssetId ? (truckNames.get(load.truckAssetId) ?? null) : null,
              jobNumber,
              label: `Stage: ${s.stage.replace(/_/g, ' ')}`,
              source: s.source,
              latitude: num(s.latitude),
              longitude: num(s.longitude),
            });
          }
          for (const m of measByLoad.get(load.id) ?? []) {
            events.push({
              at: m.measuredAt.toISOString(),
              kind: 'quality',
              loadId: load.id,
              truckAssetId: load.truckAssetId,
              truckName: load.truckAssetId ? (truckNames.get(load.truckAssetId) ?? null) : null,
              jobNumber,
              label: `Quality test${m.slumpIn != null ? ` — slump ${num(m.slumpIn)} in` : ''}${m.waterAddedGal != null ? `, water ${num(m.waterAddedGal)} gal` : ''}`,
              source: m.source,
              latitude: null,
              longitude: null,
            });
          }
        }
        for (const tel of telemetry) {
          const load = loads.find((l) => l.truckAssetId === tel.truckAssetId) ?? null;
          events.push({
            at: tel.reportedAt.toISOString(),
            kind: 'telemetry',
            loadId: load?.id ?? null,
            truckAssetId: tel.truckAssetId,
            truckName: truckNames.get(tel.truckAssetId) ?? null,
            jobNumber: load ? (jobById.get(orderById.get(load.orderId)!.jobId)?.number ?? null) : null,
            label: `Device report${tel.speedKmh != null ? ` — ${num(tel.speedKmh)} km/h` : ''}${tel.drumDirection ? `, drum ${tel.drumDirection}` : ''}`,
            source: tel.adapterKind,
            latitude: num(tel.latitude),
            longitude: num(tel.longitude),
          });
        }
        events.sort((a, b) => a.at.localeCompare(b.at));
        const notes: string[] = [];
        if (events.length === 0) notes.push(`No stored events for ${date} — replay only shows what was recorded.`);
        if (telemetry.length === 0) notes.push('No device reports that day; replay shows entered stage and test records only.');
        void loadById;
        return { date, events, notes };
      });
    },
  );
}
