// Mixer-truck telematics + dispatch parity API (0123). Device registry with
// hashed per-device ingestion keys, idempotent ingestion (device key auth,
// org-bound), canonical telemetry + raw retention, geofence zones and load
// stage events, batch-clock inputs, wait/cycle reporting, hours-based
// maintenance, mixer DVIR, pour verification, and driver events (device
// reports only). No hardware is connected yet: until a device reports,
// every surface says so honestly and the manual pilot keeps working.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  AddWaterEventRequestSchema,
  CreateDeviceRequestSchema,
  CreateDvirRequestSchema,
  CreateServiceItemRequestSchema,
  CreateStageEventRequestSchema,
  CreateZoneRequestSchema,
  DeviceCreatedResponseSchema,
  DriverEventSchema,
  DvirInspectionSchema,
  GeofenceZoneSchema,
  IngestRequestSchema,
  IngestResponseSchema,
  PourVerificationSchema,
  ServiceItemSchema,
  StageEventSchema,
  TelemetryRecordSchema,
  TruckDeviceSchema,
  UpdateDeviceRequestSchema,
  WaitCycleRowSchema,
} from '@fieldline/contracts';
import { canonicalJson } from '@fieldline/pdf';
import { and, asc, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  concreteLoads,
  concreteOrders,
  concreteQualityMeasurements,
  concreteTruckProfiles,
  driverEvents,
  dvirInspections,
  fleetAssets,
  geofenceZones,
  jobs,
  loadStageEvents,
  truckDevices,
  truckServiceItems,
  truckTelemetry,
} from '../../db/schema';
import type { Tx } from '../../db/runtime';
import { platformTx, requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { auditRequest } from '../../services/audit';
import { extractDriverEvents, normalizeTelemetry, type AdapterKind } from './adapters';
import {
  cycleMinutes,
  deriveStageEvents,
  serviceDue,
  stageTimesFromEvents,
  telemetryFreshness,
  waitChargeMinor,
  waitMinutes,
  type Zone,
} from './parity';

const READ = 'concrete:read';
const WRITE = 'concrete:write';
const UUID = z.uuid();
const DeviceParams = z.object({ deviceId: UUID });
const TruckParams = z.object({ assetId: UUID });
const LoadParams = z.object({ loadId: UUID });
const DvirParams = z.object({ inspectionId: UUID });
const ServiceParams = z.object({ itemId: UUID });

const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');
const payloadHash = (raw: unknown) => createHash('sha256').update(canonicalJson(raw)).digest('hex');

function keyMatches(provided: string, storedHash: string | null): boolean {
  if (!storedHash) return false;
  const a = Buffer.from(hashKey(provided));
  const b = Buffer.from(storedHash);
  return a.length === b.length && timingSafeEqual(a, b);
}

const num = (v: string | null) => (v === null ? null : Number(v));
const iso = (d: Date | null) => d?.toISOString() ?? null;

type DeviceRow = typeof truckDevices.$inferSelect;
type TelemetryRow = typeof truckTelemetry.$inferSelect;

function deviceDto(d: DeviceRow, truckName: string) {
  return {
    id: d.id,
    truckAssetId: d.truckAssetId,
    truckName,
    adapterKind: d.adapterKind,
    connectorType: d.connectorType,
    protocol: d.protocol,
    serial: d.serial,
    installedOn: d.installedOn,
    status: d.status,
    hasApiKey: d.apiKeyHash !== null,
    lastSeenAt: iso(d.lastSeenAt),
    connected: d.status === 'registered' && d.lastSeenAt !== null,
    revision: d.revision,
  };
}

function telemetryDto(t: TelemetryRow) {
  const faults = z
    .array(z.object({ spn: z.number().nullable().optional(), fmi: z.number().nullable().optional(), dtc: z.string().nullable().optional(), description: z.string().nullable().optional() }))
    .safeParse(t.faultCodes);
  return {
    id: t.id,
    truckAssetId: t.truckAssetId,
    deviceId: t.deviceId,
    adapterKind: t.adapterKind,
    reportedAt: t.reportedAt.toISOString(),
    receivedAt: t.createdAt.toISOString(),
    latitude: num(t.latitude),
    longitude: num(t.longitude),
    speedKmh: num(t.speedKmh),
    engineRpm: num(t.engineRpm),
    engineHours: num(t.engineHours),
    fuelLevelPct: num(t.fuelLevelPct),
    odometerKm: num(t.odometerKm),
    faultCodes: faults.success ? faults.data : [],
    drumRpm: num(t.drumRpm),
    drumDirection: t.drumDirection,
    drumRevolutions: num(t.drumRevolutions),
    hydraulicPressure: num(t.hydraulicPressure),
    waterAddedLiters: num(t.waterAddedLiters),
    ptoOn: t.ptoOn,
    ambientTempC: num(t.ambientTempC),
  };
}

async function truckNameMap(tx: Tx, orgId: string) {
  const assets = await tx.select({ id: fleetAssets.id, name: fleetAssets.name }).from(fleetAssets).where(eq(fleetAssets.orgId, orgId));
  return new Map(assets.map((a) => [a.id, a.name]));
}

const telematicsModule: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/telematics/devices',
    {
      config: { permission: READ },
      schema: {
        tags: ['telematics'],
        summary: 'Truck device registry with honest connected/not-connected state.',
        response: { 200: z.object({ items: z.array(TruckDeviceSchema) }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const rows = await tx.select().from(truckDevices).where(eq(truckDevices.orgId, orgId)).orderBy(asc(truckDevices.createdAt));
        const names = await truckNameMap(tx, orgId);
        return { items: rows.map((d) => deviceDto(d, names.get(d.truckAssetId) ?? '')) };
      });
    },
  );

  app.post(
    '/telematics/devices',
    {
      config: { permission: WRITE, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['telematics'],
        body: CreateDeviceRequestSchema,
        summary: 'Register a truck device. Returns the ingestion API key once (only its hash is stored).',
        response: { 201: DeviceCreatedResponseSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const apiKey = `fp_dev_${randomBytes(24).toString('base64url')}`;
      const created = await tenantTx(request, async (tx) => {
        const [asset] = await tx
          .select()
          .from(fleetAssets)
          .where(and(eq(fleetAssets.orgId, orgId), eq(fleetAssets.id, request.body.truckAssetId)));
        if (!asset) throw problem('not_found');
        const [row] = await tx
          .insert(truckDevices)
          .values({
            orgId,
            truckAssetId: asset.id,
            adapterKind: request.body.adapterKind,
            connectorType: request.body.connectorType,
            protocol: request.body.protocol ?? null,
            serial: request.body.serial ?? null,
            installedOn: request.body.installedOn ?? null,
            status: request.body.status,
            apiKeyHash: hashKey(apiKey),
          })
          .returning();
        if (!row) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'telematics.device_registered',
          resourceType: 'truck_device',
          resourceId: row.id,
          after: { truckAssetId: asset.id, adapterKind: row.adapterKind, connectorType: row.connectorType },
        });
        return { row, asset };
      });
      return reply.code(201).send({ device: deviceDto(created.row, created.asset.name), apiKey });
    },
  );

  app.patch(
    '/telematics/devices/:deviceId',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['telematics'],
        params: DeviceParams,
        body: UpdateDeviceRequestSchema,
        summary: 'Update a device registry entry (status, connector, serial).',
        response: { 200: TruckDeviceSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [device] = await tx
          .select()
          .from(truckDevices)
          .where(and(eq(truckDevices.orgId, orgId), eq(truckDevices.id, request.params.deviceId)))
          .for('update');
        if (!device) throw problem('not_found');
        const b = request.body;
        const [updated] = await tx
          .update(truckDevices)
          .set({
            ...(b.adapterKind !== undefined && { adapterKind: b.adapterKind }),
            ...(b.connectorType !== undefined && { connectorType: b.connectorType }),
            ...(b.protocol !== undefined && { protocol: b.protocol }),
            ...(b.serial !== undefined && { serial: b.serial }),
            ...(b.installedOn !== undefined && { installedOn: b.installedOn }),
            ...(b.status !== undefined && { status: b.status }),
            revision: device.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(truckDevices.orgId, orgId), eq(truckDevices.id, device.id)))
          .returning();
        if (!updated) throw problem('internal');
        const names = await truckNameMap(tx, orgId);
        return deviceDto(updated, names.get(updated.truckAssetId) ?? '');
      });
    },
  );

  app.post(
    '/telematics/devices/:deviceId/rotate-key',
    {
      config: { permission: WRITE, rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['telematics'],
        params: DeviceParams,
        summary: 'Rotate a device ingestion key. The new key is shown once; the old key stops working immediately.',
        response: { 200: DeviceCreatedResponseSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const apiKey = `fp_dev_${randomBytes(24).toString('base64url')}`;
      const updated = await tenantTx(request, async (tx) => {
        const [device] = await tx
          .select()
          .from(truckDevices)
          .where(and(eq(truckDevices.orgId, orgId), eq(truckDevices.id, request.params.deviceId)))
          .for('update');
        if (!device) throw problem('not_found');
        const [row] = await tx
          .update(truckDevices)
          .set({ apiKeyHash: hashKey(apiKey), revision: device.revision + 1, updatedAt: new Date() })
          .where(and(eq(truckDevices.orgId, orgId), eq(truckDevices.id, device.id)))
          .returning();
        if (!row) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'telematics.device_key_rotated',
          resourceType: 'truck_device',
          resourceId: row.id,
        });
        const names = await truckNameMap(tx, orgId);
        return { row, name: names.get(row.truckAssetId) ?? '' };
      });
      return { device: deviceDto(updated.row, updated.name), apiKey };
    },
  );

  app.post(
    '/telematics/ingest',
    {
      config: { auth: 'none', allowCrossOrigin: true, rateLimit: { max: 600, timeWindow: '1 minute' } },
      schema: {
        tags: ['telematics'],
        body: IngestRequestSchema,
        summary:
          'Device telemetry ingestion (x-device-key header). Idempotent on device+timestamp+payload hash; raw payload retained.',
        response: { 200: IngestResponseSchema },
      },
    },
    async (request) => {
      const provided = request.headers['x-device-key'];
      if (typeof provided !== 'string' || provided.length < 10) {
        throw problem('unauthenticated', 'A valid x-device-key header is required.');
      }
      const providedHash = hashKey(provided);
      return platformTx(request, 'telematics.ingest', async (tx) => {
        const [device] = await tx
          .select()
          .from(truckDevices)
          .where(eq(truckDevices.apiKeyHash, providedHash))
          .for('update')
          .limit(1);
        if (!device || !keyMatches(provided, device.apiKeyHash)) {
          throw problem('unauthenticated', 'Unknown device key.');
        }
        if (device.status === 'disabled') throw problem('forbidden', 'This device is disabled.');
        const orgId = device.orgId;
        const raw = request.body.payload;
        const canonical = normalizeTelemetry(request.body.adapterKind as AdapterKind, raw, new Date());
        const reportedAt = new Date(canonical.reportedAt);
        const hash = payloadHash(raw);
        const sameTime = await tx
          .select()
          .from(truckTelemetry)
          .where(
            and(
              eq(truckTelemetry.orgId, orgId),
              eq(truckTelemetry.deviceId, device.id),
              eq(truckTelemetry.reportedAt, reportedAt),
            ),
          );
        const duplicate = sameTime.find((r) => payloadHash(r.rawPayload) === hash);
        if (duplicate) {
          return { accepted: true, telemetryId: duplicate.id, stageEventsCreated: 0 };
        }
        const [row] = await tx
          .insert(truckTelemetry)
          .values({
            orgId,
            deviceId: device.id,
            truckAssetId: device.truckAssetId,
            adapterKind: request.body.adapterKind,
            reportedAt,
            latitude: canonical.latitude != null ? String(canonical.latitude) : null,
            longitude: canonical.longitude != null ? String(canonical.longitude) : null,
            speedKmh: canonical.speedKmh != null ? String(canonical.speedKmh) : null,
            engineRpm: canonical.engineRpm != null ? String(canonical.engineRpm) : null,
            engineHours: canonical.engineHours != null ? String(canonical.engineHours) : null,
            fuelLevelPct: canonical.fuelLevelPct != null ? String(canonical.fuelLevelPct) : null,
            odometerKm: canonical.odometerKm != null ? String(canonical.odometerKm) : null,
            faultCodes: canonical.faultCodes,
            drumRpm: canonical.drumRpm != null ? String(canonical.drumRpm) : null,
            drumDirection: canonical.drumDirection,
            drumRevolutions: canonical.drumRevolutions != null ? String(canonical.drumRevolutions) : null,
            hydraulicPressure: canonical.hydraulicPressure != null ? String(canonical.hydraulicPressure) : null,
            waterAddedLiters: canonical.waterAddedLiters != null ? String(canonical.waterAddedLiters) : null,
            ptoOn: canonical.ptoOn,
            ambientTempC: canonical.ambientTempC != null ? String(canonical.ambientTempC) : null,
            rawPayload: raw,
          })
          .returning();
        if (!row) throw problem('internal');
        if (!device.lastSeenAt || reportedAt.getTime() > device.lastSeenAt.getTime()) {
          await tx
            .update(truckDevices)
            .set({ lastSeenAt: reportedAt, status: device.status === 'not_installed' ? 'registered' : device.status, updatedAt: new Date() })
            .where(and(eq(truckDevices.orgId, orgId), eq(truckDevices.id, device.id)));
        }
        for (const ev of extractDriverEvents(raw)) {
          await tx.insert(driverEvents).values({
            orgId,
            deviceId: device.id,
            truckAssetId: device.truckAssetId,
            eventType: ev.eventType as 'speeding' | 'harsh_braking' | 'harsh_acceleration' | 'harsh_cornering' | 'other',
            occurredAt: new Date(ev.occurredAt!),
            value: ev.value != null ? String(ev.value) : null,
            rawPayload: raw,
          });
        }
        let stageEventsCreated = 0;
        if (canonical.latitude !== null && canonical.longitude !== null) {
          const [prev] = await tx
            .select()
            .from(truckTelemetry)
            .where(
              and(
                eq(truckTelemetry.orgId, orgId),
                eq(truckTelemetry.truckAssetId, device.truckAssetId),
                lte(truckTelemetry.reportedAt, reportedAt),
              ),
            )
            .orderBy(desc(truckTelemetry.reportedAt))
            .offset(1)
            .limit(1);
          const [activeLoad] = await tx
            .select()
            .from(concreteLoads)
            .where(
              and(
                eq(concreteLoads.orgId, orgId),
                eq(concreteLoads.truckAssetId, device.truckAssetId),
                inArray(concreteLoads.status, ['scheduled', 'batched', 'en_route', 'on_site', 'pouring']),
              ),
            )
            .orderBy(desc(concreteLoads.createdAt))
            .limit(1);
          if (activeLoad) {
            const zoneRows = await tx
              .select()
              .from(geofenceZones)
              .where(and(eq(geofenceZones.orgId, orgId), eq(geofenceZones.active, true)));
            const zones: Zone[] = zoneRows.map((z) => ({
              id: z.id,
              kind: z.kind,
              centerLatitude: Number(z.centerLatitude),
              centerLongitude: Number(z.centerLongitude),
              radiusMeters: z.radiusMeters,
            }));
            const points = [
              ...(prev && prev.latitude !== null && prev.longitude !== null
                ? [{ latitude: Number(prev.latitude), longitude: Number(prev.longitude), at: prev.reportedAt }]
                : []),
              { latitude: canonical.latitude, longitude: canonical.longitude, at: reportedAt },
            ];
            for (const ev of deriveStageEvents(points, zones)) {
              const [existing] = await tx
                .select({ id: loadStageEvents.id })
                .from(loadStageEvents)
                .where(
                  and(
                    eq(loadStageEvents.orgId, orgId),
                    eq(loadStageEvents.loadId, activeLoad.id),
                    eq(loadStageEvents.stage, ev.stage),
                    eq(loadStageEvents.occurredAt, ev.occurredAt),
                  ),
                )
                .limit(1);
              if (existing) continue;
              await tx.insert(loadStageEvents).values({
                orgId,
                loadId: activeLoad.id,
                stage: ev.stage,
                occurredAt: ev.occurredAt,
                source: 'gps',
                zoneId: ev.zoneId,
                latitude: String(ev.latitude),
                longitude: String(ev.longitude),
              });
              stageEventsCreated += 1;
            }
          }
        }
        // Sensor-sourced quality values (0124): when a device reports ambient
        // temp / water added / drum revolutions for a truck with an active
        // load, attach a source='sensor' quality measurement to that load.
        // No device report = no sensor measurement, ever.
        if (canonical.ambientTempC !== null || canonical.waterAddedLiters !== null || canonical.drumRevolutions !== null) {
          const [activeLoad] = await tx
            .select()
            .from(concreteLoads)
            .where(
              and(
                eq(concreteLoads.orgId, orgId),
                eq(concreteLoads.truckAssetId, device.truckAssetId),
                inArray(concreteLoads.status, ['scheduled', 'batched', 'en_route', 'on_site', 'pouring']),
              ),
            )
            .orderBy(desc(concreteLoads.createdAt))
            .limit(1);
          if (activeLoad) {
            await tx.insert(concreteQualityMeasurements).values({
              orgId,
              loadId: activeLoad.id,
              measuredAt: reportedAt,
              source: 'sensor',
              testMethod: 'sensor',
              ambientTempF: canonical.ambientTempC !== null ? String(Math.round((canonical.ambientTempC * 9) / 5 + 32)) : null,
              waterAddedGal: canonical.waterAddedLiters !== null ? String(Math.round(canonical.waterAddedLiters * 0.264172 * 100) / 100) : null,
              drumRevolutions: canonical.drumRevolutions !== null ? String(canonical.drumRevolutions) : null,
            });
          }
        }
        return { accepted: true, telemetryId: row.id, stageEventsCreated };
      });
    },
  );

  app.get(
    '/telematics/latest',
    {
      config: { permission: READ },
      schema: {
        tags: ['telematics'],
        summary: 'Latest canonical telemetry per truck (telemetry null until a device reports).',
        response: {
          200: z.object({
            items: z.array(
              z.object({
                truckAssetId: z.string(),
                truckName: z.string(),
                telemetry: TelemetryRecordSchema.nullable(),
                ageSeconds: z.number().nullable(),
                stale: z.boolean(),
              }),
            ),
          }),
        },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const assets = await tx.select({ id: fleetAssets.id, name: fleetAssets.name }).from(fleetAssets).where(eq(fleetAssets.orgId, orgId));
        const rows = await tx
          .select()
          .from(truckTelemetry)
          .where(eq(truckTelemetry.orgId, orgId))
          .orderBy(asc(truckTelemetry.reportedAt));
        const latestByTruck = new Map<string, TelemetryRow>();
        for (const r of rows) latestByTruck.set(r.truckAssetId, r);
        const now = new Date();
        return {
          items: assets.map((a) => {
            const row = latestByTruck.get(a.id) ?? null;
            const fresh = telemetryFreshness(row?.reportedAt ?? null, now);
            return {
              truckAssetId: a.id,
              truckName: a.name,
              telemetry: row ? telemetryDto(row) : null,
              ageSeconds: fresh.ageSeconds,
              stale: fresh.stale,
            };
          }),
        };
      });
    },
  );

  app.get(
    '/telematics/trucks/:assetId/latest',
    {
      config: { permission: READ },
      schema: {
        tags: ['telematics'],
        params: TruckParams,
        summary: 'Latest canonical telemetry for a truck (null fields when never reported).',
        response: { 200: z.object({ latest: TelemetryRecordSchema.nullable() }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [row] = await tx
          .select()
          .from(truckTelemetry)
          .where(and(eq(truckTelemetry.orgId, orgId), eq(truckTelemetry.truckAssetId, request.params.assetId)))
          .orderBy(desc(truckTelemetry.reportedAt))
          .limit(1);
        return { latest: row ? telemetryDto(row) : null };
      });
    },
  );

  app.get(
    '/telematics/trucks/:assetId/history',
    {
      config: { permission: READ },
      schema: {
        tags: ['telematics'],
        params: TruckParams,
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }),
        summary: 'Recent telemetry history for a truck (newest first).',
        response: { 200: z.object({ items: z.array(TelemetryRecordSchema) }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const rows = await tx
          .select()
          .from(truckTelemetry)
          .where(and(eq(truckTelemetry.orgId, orgId), eq(truckTelemetry.truckAssetId, request.params.assetId)))
          .orderBy(desc(truckTelemetry.reportedAt))
          .limit(request.query.limit);
        return { items: rows.map(telemetryDto) };
      });
    },
  );

  app.get(
    '/telematics/zones',
    {
      config: { permission: READ },
      schema: {
        tags: ['telematics'],
        summary: 'Geofence zones (plant, jobsite, washout).',
        response: { 200: z.object({ items: z.array(GeofenceZoneSchema) }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const rows = await tx.select().from(geofenceZones).where(eq(geofenceZones.orgId, orgId)).orderBy(asc(geofenceZones.name));
        return {
          items: rows.map((z) => ({
            id: z.id,
            name: z.name,
            kind: z.kind,
            centerLatitude: Number(z.centerLatitude),
            centerLongitude: Number(z.centerLongitude),
            radiusMeters: z.radiusMeters,
            plantId: z.plantId,
            jobId: z.jobId,
            active: z.active,
          })),
        };
      });
    },
  );

  app.post(
    '/telematics/zones',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['telematics'],
        body: CreateZoneRequestSchema,
        summary: 'Create a geofence zone (dispatcher-defined center + radius).',
        response: { 201: GeofenceZoneSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const created = await tenantTx(request, async (tx) => {
        const [row] = await tx
          .insert(geofenceZones)
          .values({
            orgId,
            name: request.body.name,
            kind: request.body.kind,
            centerLatitude: String(request.body.centerLatitude),
            centerLongitude: String(request.body.centerLongitude),
            radiusMeters: request.body.radiusMeters,
            plantId: request.body.plantId ?? null,
            jobId: request.body.jobId ?? null,
          })
          .returning();
        if (!row) throw problem('internal');
        return row;
      });
      return reply.code(201).send({
        id: created.id,
        name: created.name,
        kind: created.kind,
        centerLatitude: Number(created.centerLatitude),
        centerLongitude: Number(created.centerLongitude),
        radiusMeters: created.radiusMeters,
        plantId: created.plantId,
        jobId: created.jobId,
        active: created.active,
      });
    },
  );

  app.get(
    '/concrete/pilot/loads/:loadId/stages',
    {
      config: { permission: READ },
      schema: {
        tags: ['telematics'],
        params: LoadParams,
        summary: 'Stage timestamps for a load (GPS-derived or manually entered, labeled).',
        response: { 200: z.object({ items: z.array(StageEventSchema) }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const rows = await tx
          .select()
          .from(loadStageEvents)
          .where(and(eq(loadStageEvents.orgId, orgId), eq(loadStageEvents.loadId, request.params.loadId)))
          .orderBy(asc(loadStageEvents.occurredAt));
        return {
          items: rows.map((r) => ({
            id: r.id,
            loadId: r.loadId,
            stage: r.stage,
            occurredAt: r.occurredAt.toISOString(),
            source: r.source,
            zoneId: r.zoneId,
            latitude: num(r.latitude),
            longitude: num(r.longitude),
            note: r.note,
          })),
        };
      });
    },
  );

  app.post(
    '/concrete/pilot/loads/:loadId/stages',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['telematics'],
        params: LoadParams,
        body: CreateStageEventRequestSchema,
        summary: 'Manually record a load stage timestamp (used when no GPS device reports).',
        response: { 201: StageEventSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const created = await tenantTx(request, async (tx) => {
        const [load] = await tx
          .select()
          .from(concreteLoads)
          .where(and(eq(concreteLoads.orgId, orgId), eq(concreteLoads.id, request.params.loadId)));
        if (!load) throw problem('not_found');
        const [row] = await tx
          .insert(loadStageEvents)
          .values({
            orgId,
            loadId: load.id,
            stage: request.body.stage,
            occurredAt: new Date(request.body.occurredAt),
            source: 'manual',
            note: request.body.note ?? null,
          })
          .returning();
        if (!row) throw problem('internal');
        return row;
      });
      return reply.code(201).send({
        id: created.id,
        loadId: created.loadId,
        stage: created.stage,
        occurredAt: created.occurredAt.toISOString(),
        source: created.source,
        zoneId: created.zoneId,
        latitude: num(created.latitude),
        longitude: num(created.longitude),
        note: created.note,
      });
    },
  );

  app.post(
    '/concrete/pilot/loads/:loadId/water-events',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['telematics'],
        params: LoadParams,
        body: AddWaterEventRequestSchema,
        summary: 'Log a water-added event on a load (driver/dispatcher entered, labeled by source).',
        response: { 200: z.object({ ok: z.boolean() }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      await tenantTx(request, async (tx) => {
        const [load] = await tx
          .select()
          .from(concreteLoads)
          .where(and(eq(concreteLoads.orgId, orgId), eq(concreteLoads.id, request.params.loadId)))
          .for('update');
        if (!load) throw problem('not_found');
        const existing = Array.isArray(load.waterAddedEvents) ? load.waterAddedEvents : [];
        const entry = {
          at: request.body.at ?? new Date().toISOString(),
          liters: request.body.liters,
          source: request.body.source,
        };
        await tx
          .update(concreteLoads)
          .set({ waterAddedEvents: [...existing, entry], revision: load.revision + 1, updatedAt: new Date() })
          .where(and(eq(concreteLoads.orgId, orgId), eq(concreteLoads.id, load.id)));
      });
      return { ok: true };
    },
  );

  app.get(
    '/concrete/pilot/loads/:loadId/pour-verification',
    {
      config: { permission: READ },
      schema: {
        tags: ['telematics'],
        params: LoadParams,
        summary: 'Pour verification record: stage timestamps, GPS when reported, photos, drum and water log.',
        response: { 200: PourVerificationSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [load] = await tx
          .select()
          .from(concreteLoads)
          .where(and(eq(concreteLoads.orgId, orgId), eq(concreteLoads.id, request.params.loadId)));
        if (!load) throw problem('not_found');
        const events = await tx
          .select()
          .from(loadStageEvents)
          .where(and(eq(loadStageEvents.orgId, orgId), eq(loadStageEvents.loadId, load.id)))
          .orderBy(asc(loadStageEvents.occurredAt));
        const times = stageTimesFromEvents(events.map((e) => ({ stage: e.stage, occurredAt: e.occurredAt })));
        const gpsEvent = events.find((e) => e.latitude !== null && e.longitude !== null);
        const photos = z
          .array(z.object({ label: z.string().default(''), reference: z.string() }))
          .safeParse(load.photoRefs);
        const water = z
          .array(z.object({ at: z.string(), liters: z.number(), source: z.enum(['device', 'driver_entered', 'dispatcher_entered']) }))
          .safeParse(load.waterAddedEvents);
        return {
          loadId: load.id,
          arrivalAt: iso(times.arrival ?? null),
          pourStartAt: iso(times.pour ?? null),
          pourCompleteAt: iso(times.washout ?? null),
          departureAt: iso(times.departure ?? null),
          gps: gpsEvent
            ? { latitude: Number(gpsEvent.latitude), longitude: Number(gpsEvent.longitude), source: gpsEvent.source }
            : null,
          photoRefs: photos.success ? photos.data : [],
          stageEvents: events.map((r) => ({
            id: r.id,
            loadId: r.loadId,
            stage: r.stage,
            occurredAt: r.occurredAt.toISOString(),
            source: r.source,
            zoneId: r.zoneId,
            latitude: num(r.latitude),
            longitude: num(r.longitude),
            note: r.note,
          })),
          drumRevolutions: num(load.drumRevolutions),
          waterAddedEvents: water.success ? water.data : [],
        };
      });
    },
  );

  app.get(
    '/concrete/pilot/reports/wait-cycle',
    {
      config: { permission: READ },
      schema: {
        tags: ['telematics'],
        querystring: z.object({ from: z.iso.date(), to: z.iso.date() }),
        summary: 'Wait-time and cycle-time per load from stage timestamps; charges only from entered rates.',
        response: { 200: z.object({ items: z.array(WaitCycleRowSchema) }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const orders = await tx
          .select()
          .from(concreteOrders)
          .where(
            and(
              eq(concreteOrders.orgId, orgId),
              gte(concreteOrders.requestedOn, request.query.from),
              lte(concreteOrders.requestedOn, request.query.to),
            ),
          )
          .limit(300);
        if (orders.length === 0) return { items: [] };
        const loads = await tx
          .select()
          .from(concreteLoads)
          .where(and(eq(concreteLoads.orgId, orgId), inArray(concreteLoads.orderId, orders.map((o) => o.id))));
        const events = loads.length
          ? await tx
              .select()
              .from(loadStageEvents)
              .where(and(eq(loadStageEvents.orgId, orgId), inArray(loadStageEvents.loadId, loads.map((l) => l.id))))
          : [];
        const jobRows = await tx.select({ id: jobs.id, number: jobs.number }).from(jobs).where(eq(jobs.orgId, orgId));
        const jobNumber = new Map(jobRows.map((j) => [j.id, j.number]));
        const orderById = new Map(orders.map((o) => [o.id, o]));
        const items = loads.map((l) => {
          const order = orderById.get(l.orderId)!;
          const times = stageTimesFromEvents(
            events.filter((e) => e.loadId === l.id).map((e) => ({ stage: e.stage, occurredAt: e.occurredAt })),
          );
          const wait = waitMinutes(times);
          return {
            loadId: l.id,
            orderId: l.orderId,
            jobNumber: jobNumber.get(order.jobId) ?? '',
            pourLocation: order.pourLocation,
            waitMinutes: wait,
            cycleMinutes: cycleMinutes(times),
            waitChargeMinor: waitChargeMinor(wait, order.waitRateMinorPerHour),
          };
        });
        return { items };
      });
    },
  );

  app.get(
    '/telematics/service-items',
    {
      config: { permission: READ },
      schema: {
        tags: ['telematics'],
        summary: 'Hours-based maintenance reminders (telemetry hours when reported, entered otherwise, labeled).',
        response: { 200: z.object({ items: z.array(ServiceItemSchema) }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const items = await tx.select().from(truckServiceItems).where(eq(truckServiceItems.orgId, orgId));
        const names = await truckNameMap(tx, orgId);
        const out = [];
        for (const item of items) {
          const [latest] = await tx
            .select()
            .from(truckTelemetry)
            .where(and(eq(truckTelemetry.orgId, orgId), eq(truckTelemetry.truckAssetId, item.truckAssetId)))
            .orderBy(desc(truckTelemetry.reportedAt))
            .limit(1);
          const telemetryHours = item.basis === 'engine_hours' ? num(latest?.engineHours ?? null) : null;
          const [profile] = await tx
            .select()
            .from(concreteTruckProfiles)
            .where(
              and(
                eq(concreteTruckProfiles.orgId, orgId),
                eq(concreteTruckProfiles.truckAssetId, item.truckAssetId),
              ),
            );
          const enteredHours =
            item.basis === 'engine_hours' ? num(profile?.enteredEngineHours ?? null) : num(profile?.enteredDrumHours ?? null);
          const currentHours = telemetryHours ?? enteredHours;
          const source = telemetryHours !== null ? 'telemetry' : enteredHours !== null ? 'entered' : 'unknown';
          const due = serviceDue(Number(item.intervalHours), num(item.lastDoneHours), currentHours);
          out.push({
            id: item.id,
            truckAssetId: item.truckAssetId,
            truckName: names.get(item.truckAssetId) ?? '',
            name: item.name,
            basis: item.basis,
            intervalHours: Number(item.intervalHours),
            lastDoneHours: num(item.lastDoneHours),
            lastDoneAt: iso(item.lastDoneAt),
            currentHours,
            currentHoursSource: source as 'telemetry' | 'entered' | 'unknown',
            due: due.due,
            hoursRemaining: due.hoursRemaining,
          });
        }
        return { items: out };
      });
    },
  );

  app.post(
    '/telematics/service-items',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['telematics'],
        body: CreateServiceItemRequestSchema,
        summary: 'Create an hours-based service reminder with an entered interval.',
        response: { 201: ServiceItemSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const created = await tenantTx(request, async (tx) => {
        const [asset] = await tx
          .select()
          .from(fleetAssets)
          .where(and(eq(fleetAssets.orgId, orgId), eq(fleetAssets.id, request.body.truckAssetId)));
        if (!asset) throw problem('not_found');
        const [row] = await tx
          .insert(truckServiceItems)
          .values({
            orgId,
            truckAssetId: asset.id,
            name: request.body.name,
            basis: request.body.basis,
            intervalHours: String(request.body.intervalHours),
            lastDoneHours: request.body.lastDoneHours != null ? String(request.body.lastDoneHours) : null,
            lastDoneAt: request.body.lastDoneAt ? new Date(request.body.lastDoneAt) : null,
          })
          .returning();
        if (!row) throw problem('internal');
        return { row, asset };
      });
      return reply.code(201).send({
        id: created.row.id,
        truckAssetId: created.row.truckAssetId,
        truckName: created.asset.name,
        name: created.row.name,
        basis: created.row.basis,
        intervalHours: Number(created.row.intervalHours),
        lastDoneHours: num(created.row.lastDoneHours),
        lastDoneAt: iso(created.row.lastDoneAt),
        currentHours: null,
        currentHoursSource: 'unknown' as const,
        due: false,
        hoursRemaining: null,
      });
    },
  );

  app.post(
    '/telematics/service-items/:itemId/complete',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['telematics'],
        params: ServiceParams,
        body: z.object({ atHours: z.number().min(0) }),
        summary: 'Mark a service item done at the entered current hours.',
        response: { 200: ServiceItemSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [item] = await tx
          .select()
          .from(truckServiceItems)
          .where(and(eq(truckServiceItems.orgId, orgId), eq(truckServiceItems.id, request.params.itemId)))
          .for('update');
        if (!item) throw problem('not_found');
        const [updated] = await tx
          .update(truckServiceItems)
          .set({
            lastDoneHours: String(request.body.atHours),
            lastDoneAt: new Date(),
            revision: item.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(truckServiceItems.orgId, orgId), eq(truckServiceItems.id, item.id)))
          .returning();
        if (!updated) throw problem('internal');
        const names = await truckNameMap(tx, orgId);
        return {
          id: updated.id,
          truckAssetId: updated.truckAssetId,
          truckName: names.get(updated.truckAssetId) ?? '',
          name: updated.name,
          basis: updated.basis,
          intervalHours: Number(updated.intervalHours),
          lastDoneHours: num(updated.lastDoneHours),
          lastDoneAt: iso(updated.lastDoneAt),
          currentHours: request.body.atHours,
          currentHoursSource: 'entered' as const,
          due: false,
          hoursRemaining: Number(updated.intervalHours),
        };
      });
    },
  );

  app.get(
    '/telematics/dvir',
    {
      config: { permission: READ },
      schema: {
        tags: ['telematics'],
        querystring: z.object({ truckAssetId: UUID.optional(), date: z.iso.date().optional() }),
        summary: 'Mixer DVIR inspections (pre/post-trip, mixer-specific checklist).',
        response: { 200: z.object({ items: z.array(DvirInspectionSchema) }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const conditions = [eq(dvirInspections.orgId, orgId)];
        if (request.query.truckAssetId) conditions.push(eq(dvirInspections.truckAssetId, request.query.truckAssetId));
        if (request.query.date) conditions.push(eq(dvirInspections.inspectionDate, request.query.date));
        const rows = await tx
          .select()
          .from(dvirInspections)
          .where(and(...conditions))
          .orderBy(desc(dvirInspections.inspectionDate), desc(dvirInspections.createdAt))
          .limit(100);
        const names = await truckNameMap(tx, orgId);
        const itemsSchema = z.array(
          z.object({ key: z.string(), label: z.string(), status: z.enum(['ok', 'defect', 'na']), note: z.string().nullable().optional() }),
        );
        return {
          items: rows.map((r) => {
            const parsed = itemsSchema.safeParse(r.items);
            return {
              id: r.id,
              truckAssetId: r.truckAssetId,
              truckName: names.get(r.truckAssetId) ?? '',
              inspectionDate: r.inspectionDate,
              kind: r.kind,
              inspectorName: r.inspectorName,
              items: parsed.success ? parsed.data : [],
              defectsFound: r.defectsFound,
              clearedAt: iso(r.clearedAt),
            };
          }),
        };
      });
    },
  );

  app.post(
    '/telematics/dvir',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['telematics'],
        body: CreateDvirRequestSchema,
        summary: 'Record a mixer DVIR inspection. Defects gate the truck out of the scheduler until cleared.',
        response: { 201: DvirInspectionSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const created = await tenantTx(request, async (tx) => {
        const [asset] = await tx
          .select()
          .from(fleetAssets)
          .where(and(eq(fleetAssets.orgId, orgId), eq(fleetAssets.id, request.body.truckAssetId)));
        if (!asset) throw problem('not_found');
        const defectsFound = request.body.items.some((i) => i.status === 'defect');
        const [row] = await tx
          .insert(dvirInspections)
          .values({
            orgId,
            truckAssetId: asset.id,
            inspectionDate: request.body.inspectionDate,
            kind: request.body.kind,
            inspectorName: request.body.inspectorName ?? null,
            items: request.body.items,
            defectsFound,
          })
          .returning();
        if (!row) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'telematics.dvir_recorded',
          resourceType: 'dvir_inspection',
          resourceId: row.id,
          after: { truckAssetId: asset.id, defectsFound },
        });
        return { row, asset };
      });
      return reply.code(201).send({
        id: created.row.id,
        truckAssetId: created.row.truckAssetId,
        truckName: created.asset.name,
        inspectionDate: created.row.inspectionDate,
        kind: created.row.kind,
        inspectorName: created.row.inspectorName,
        items: request.body.items,
        defectsFound: created.row.defectsFound,
        clearedAt: iso(created.row.clearedAt),
      });
    },
  );

  app.post(
    '/telematics/dvir/:inspectionId/clear',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['telematics'],
        params: DvirParams,
        summary: 'Clear DVIR defects (repair verified); the truck becomes scheduler-eligible again.',
        response: { 200: DvirInspectionSchema },
      },
    },
    async (request) => {
      const { orgId, userId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [row] = await tx
          .select()
          .from(dvirInspections)
          .where(and(eq(dvirInspections.orgId, orgId), eq(dvirInspections.id, request.params.inspectionId)))
          .for('update');
        if (!row) throw problem('not_found');
        const [updated] = await tx
          .update(dvirInspections)
          .set({ clearedAt: new Date(), clearedByUserId: userId, revision: row.revision + 1, updatedAt: new Date() })
          .where(and(eq(dvirInspections.orgId, orgId), eq(dvirInspections.id, row.id)))
          .returning();
        if (!updated) throw problem('internal');
        const names = await truckNameMap(tx, orgId);
        const itemsSchema = z.array(
          z.object({ key: z.string(), label: z.string(), status: z.enum(['ok', 'defect', 'na']), note: z.string().nullable().optional() }),
        );
        const parsed = itemsSchema.safeParse(updated.items);
        return {
          id: updated.id,
          truckAssetId: updated.truckAssetId,
          truckName: names.get(updated.truckAssetId) ?? '',
          inspectionDate: updated.inspectionDate,
          kind: updated.kind,
          inspectorName: updated.inspectorName,
          items: parsed.success ? parsed.data : [],
          defectsFound: updated.defectsFound,
          clearedAt: iso(updated.clearedAt),
        };
      });
    },
  );

  app.get(
    '/telematics/driver-events',
    {
      config: { permission: READ },
      schema: {
        tags: ['telematics'],
        querystring: z.object({ truckAssetId: UUID.optional() }),
        summary: 'Driver events from real device reports only (empty until a device reports them).',
        response: { 200: z.object({ items: z.array(DriverEventSchema) }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const conditions = [eq(driverEvents.orgId, orgId)];
        if (request.query.truckAssetId) conditions.push(eq(driverEvents.truckAssetId, request.query.truckAssetId));
        const rows = await tx
          .select()
          .from(driverEvents)
          .where(and(...conditions))
          .orderBy(desc(driverEvents.occurredAt))
          .limit(100);
        const names = await truckNameMap(tx, orgId);
        return {
          items: rows.map((r) => ({
            id: r.id,
            truckAssetId: r.truckAssetId,
            truckName: names.get(r.truckAssetId) ?? '',
            eventType: r.eventType,
            occurredAt: r.occurredAt.toISOString(),
            value: num(r.value),
          })),
        };
      });
    },
  );
};

export default telematicsModule;
