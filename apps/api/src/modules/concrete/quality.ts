// Concrete Quality Measurements (0124): per-load fresh-concrete tests with
// source labels, contractor-entered mix spec ranges, server-side spec
// checks, cylinder results, and a quality report. Sensor-sourced values
// arrive through telematics ingestion later; until then entered tests only.
// No value is ever invented — missing spec = "no spec entered".
import {
  CreateCylinderResultRequestSchema,
  CreateQualityMeasurementRequestSchema,
  CylinderResultSchema,
  MixSpecRangesSchema,
  QualityMeasurementSchema,
  QualityReportSchema,
  UpdateMixSpecRangesRequestSchema,
} from '@fieldline/contracts';
import { and, asc, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  concreteCylinderResults,
  concreteLoads,
  concreteMixDesigns,
  concreteOrders,
  concreteQualityMeasurements,
  jobs,
} from '../../db/schema';
import type { Tx } from '../../db/runtime';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { auditRequest } from '../../services/audit';
import { isOutOfSpec, specChecks, type MixSpec } from './specCheck';

const READ = 'concrete:read';
const WRITE = 'concrete:write';

const UUID = z.uuid();
const LoadParams = z.object({ loadId: UUID });
const MixParams = z.object({ mixId: UUID });
const ReportQuery = z.object({ from: z.iso.date(), to: z.iso.date() });

type MeasurementRow = typeof concreteQualityMeasurements.$inferSelect;
type MixRow = typeof concreteMixDesigns.$inferSelect;
type CylinderRow = typeof concreteCylinderResults.$inferSelect;

const num = (v: string | null) => (v === null ? null : Number(v));
const str = (v: number | null | undefined) => (v == null ? null : String(v));

export function mixSpec(m: MixRow): MixSpec {
  return {
    targetSlumpIn: num(m.targetSlumpIn),
    slumpToleranceIn: num(m.slumpToleranceIn),
    airMinPct: num(m.airMinPct),
    airMaxPct: num(m.airMaxPct),
    tempMinF: num(m.tempMinF),
    tempMaxF: num(m.tempMaxF),
    unitWeightTargetLbFt3: num(m.unitWeightTargetLbFt3),
    unitWeightToleranceLbFt3: num(m.unitWeightToleranceLbFt3),
  };
}

export function measurementDto(row: MeasurementRow, spec: MixSpec) {
  const values = {
    concreteTempF: num(row.concreteTempF),
    slumpIn: num(row.slumpIn),
    airContentPct: num(row.airContentPct),
    unitWeightLbFt3: num(row.unitWeightLbFt3),
  };
  const checks = specChecks(values, spec);
  return {
    id: row.id,
    loadId: row.loadId,
    measuredAt: row.measuredAt.toISOString(),
    source: row.source,
    testMethod: row.testMethod as 'ASTM C1064' | 'ASTM C143' | 'ASTM C231' | 'ASTM C173' | 'ASTM C138' | 'ASTM C172' | 'sensor' | 'other' | null,
    testerName: row.testerName,
    ...values,
    waterAddedGal: num(row.waterAddedGal),
    waterAddedLocation: row.waterAddedLocation as 'plant' | 'site' | null,
    ambientTempF: num(row.ambientTempF),
    ambientHumidityPct: num(row.ambientHumidityPct),
    drumRevolutions: num(row.drumRevolutions),
    note: row.note,
    specChecks: checks,
    outOfSpec: isOutOfSpec(checks),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function cylinderDto(row: CylinderRow) {
  return {
    id: row.id,
    measurementId: row.measurementId,
    loadId: row.loadId,
    ageDays: row.ageDays,
    strengthPsi: row.strengthPsi,
    labName: row.labName,
    reportedAt: row.reportedAt.toISOString(),
  };
}

async function loadAndMix(tx: Tx, orgId: string, loadId: string) {
  const [load] = await tx
    .select()
    .from(concreteLoads)
    .where(and(eq(concreteLoads.orgId, orgId), eq(concreteLoads.id, loadId)))
    .limit(1);
  if (!load) throw problem('not_found', 'Load not found.');
  const [order] = await tx
    .select()
    .from(concreteOrders)
    .where(and(eq(concreteOrders.orgId, orgId), eq(concreteOrders.id, load.orderId)))
    .limit(1);
  if (!order) throw problem('not_found', 'Order not found for this load.');
  const [mix] = await tx
    .select()
    .from(concreteMixDesigns)
    .where(and(eq(concreteMixDesigns.orgId, orgId), eq(concreteMixDesigns.id, order.mixDesignId)))
    .limit(1);
  if (!mix) throw problem('not_found', 'Mix design not found for this order.');
  return { load, order, mix };
}

export function registerQualityRoutes(app: Parameters<FastifyPluginAsyncZod>[0]): void {
  app.get(
    '/concrete/pilot/loads/:loadId/quality',
    {
      config: { permission: READ },
      schema: {
        tags: ['concrete'],
        params: LoadParams,
        summary: 'Quality measurements for a load, newest first, with spec checks.',
        response: { 200: z.object({ items: z.array(QualityMeasurementSchema), spec: MixSpecRangesSchema }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const { mix } = await loadAndMix(tx, orgId, request.params.loadId);
        const spec = mixSpec(mix);
        const rows = await tx
          .select()
          .from(concreteQualityMeasurements)
          .where(and(eq(concreteQualityMeasurements.orgId, orgId), eq(concreteQualityMeasurements.loadId, request.params.loadId)))
          .orderBy(desc(concreteQualityMeasurements.measuredAt));
        return { items: rows.map((r) => measurementDto(r, spec)), spec };
      });
    },
  );

  app.post(
    '/concrete/pilot/loads/:loadId/quality',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        params: LoadParams,
        body: CreateQualityMeasurementRequestSchema,
        summary: 'Record a fresh-concrete measurement for a load (source-labeled).',
        response: { 201: QualityMeasurementSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const b = request.body;
      const created = await tenantTx(request, async (tx) => {
        const { mix } = await loadAndMix(tx, orgId, request.params.loadId);
        const [row] = await tx
          .insert(concreteQualityMeasurements)
          .values({
            orgId,
            loadId: request.params.loadId,
            measuredAt: b.measuredAt ? new Date(b.measuredAt) : new Date(),
            source: b.source,
            testMethod: b.testMethod ?? null,
            testerName: b.testerName ?? null,
            concreteTempF: str(b.concreteTempF),
            slumpIn: str(b.slumpIn),
            airContentPct: str(b.airContentPct),
            unitWeightLbFt3: str(b.unitWeightLbFt3),
            waterAddedGal: str(b.waterAddedGal),
            waterAddedLocation: b.waterAddedLocation ?? null,
            ambientTempF: str(b.ambientTempF),
            ambientHumidityPct: str(b.ambientHumidityPct),
            drumRevolutions: str(b.drumRevolutions),
            note: b.note ?? null,
          })
          .returning();
        if (!row) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'concrete.quality_measurement',
          resourceType: 'concrete_load',
          resourceId: request.params.loadId,
          after: { measurementId: row.id, source: row.source },
        });
        return measurementDto(row, mixSpec(mix));
      });
      return reply.code(201).send(created);
    },
  );

  app.post(
    '/concrete/pilot/loads/:loadId/cylinders',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        params: LoadParams,
        body: CreateCylinderResultRequestSchema,
        summary: 'Record a cylinder strength result (ASTM C31/C39) for a load.',
        response: { 201: CylinderResultSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const b = request.body;
      const created = await tenantTx(request, async (tx) => {
        await loadAndMix(tx, orgId, request.params.loadId);
        const [row] = await tx
          .insert(concreteCylinderResults)
          .values({
            orgId,
            loadId: request.params.loadId,
            measurementId: b.measurementId ?? null,
            ageDays: b.ageDays,
            strengthPsi: b.strengthPsi,
            labName: b.labName ?? null,
            reportedAt: new Date(),
          })
          .returning();
        if (!row) throw problem('internal');
        return cylinderDto(row);
      });
      return reply.code(201).send(created);
    },
  );

  app.patch(
    '/concrete/mix-designs/:mixId/spec-ranges',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['concrete'],
        params: MixParams,
        body: UpdateMixSpecRangesRequestSchema,
        summary: 'Set contractor-entered fresh-concrete spec ranges on a mix design.',
        response: { 200: MixSpecRangesSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const b = request.body;
      return tenantTx(request, async (tx) => {
        const [mix] = await tx
          .select()
          .from(concreteMixDesigns)
          .where(and(eq(concreteMixDesigns.orgId, orgId), eq(concreteMixDesigns.id, request.params.mixId)))
          .limit(1);
        if (!mix) throw problem('not_found', 'Mix design not found.');
        const [row] = await tx
          .update(concreteMixDesigns)
          .set({
            ...(b.targetSlumpIn !== undefined && { targetSlumpIn: str(b.targetSlumpIn) }),
            ...(b.slumpToleranceIn !== undefined && { slumpToleranceIn: str(b.slumpToleranceIn) }),
            ...(b.airMinPct !== undefined && { airMinPct: str(b.airMinPct) }),
            ...(b.airMaxPct !== undefined && { airMaxPct: str(b.airMaxPct) }),
            ...(b.tempMinF !== undefined && { tempMinF: str(b.tempMinF) }),
            ...(b.tempMaxF !== undefined && { tempMaxF: str(b.tempMaxF) }),
            ...(b.unitWeightTargetLbFt3 !== undefined && { unitWeightTargetLbFt3: str(b.unitWeightTargetLbFt3) }),
            ...(b.unitWeightToleranceLbFt3 !== undefined && { unitWeightToleranceLbFt3: str(b.unitWeightToleranceLbFt3) }),
            revision: mix.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(concreteMixDesigns.orgId, orgId), eq(concreteMixDesigns.id, mix.id)))
          .returning();
        if (!row) throw problem('internal');
        return mixSpec(row);
      });
    },
  );

  app.get(
    '/concrete/pilot/quality-report',
    {
      config: { permission: READ },
      schema: {
        tags: ['concrete'],
        querystring: ReportQuery,
        summary: 'Quality history per load for a date range (orders requested in range).',
        response: { 200: QualityReportSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const { from, to } = request.query;
      return tenantTx(request, async (tx) => {
        const orders = await tx
          .select()
          .from(concreteOrders)
          .where(
            and(
              eq(concreteOrders.orgId, orgId),
              gte(concreteOrders.requestedOn, from),
              lte(concreteOrders.requestedOn, to),
            ),
          )
          .orderBy(asc(concreteOrders.requestedOn))
          .limit(200);
        if (orders.length === 0) return { items: [] };
        const orderIds = orders.map((o) => o.id);
        const loads = await tx
          .select()
          .from(concreteLoads)
          .where(and(eq(concreteLoads.orgId, orgId), inArray(concreteLoads.orderId, orderIds)));
        const loadIds = loads.map((l) => l.id);
        const measurements =
          loadIds.length > 0
            ? await tx
                .select()
                .from(concreteQualityMeasurements)
                .where(and(eq(concreteQualityMeasurements.orgId, orgId), inArray(concreteQualityMeasurements.loadId, loadIds)))
                .orderBy(desc(concreteQualityMeasurements.measuredAt))
            : [];
        const cylinders =
          loadIds.length > 0
            ? await tx
                .select()
                .from(concreteCylinderResults)
                .where(and(eq(concreteCylinderResults.orgId, orgId), inArray(concreteCylinderResults.loadId, loadIds)))
                .orderBy(asc(concreteCylinderResults.ageDays))
            : [];
        const mixes = await tx.select().from(concreteMixDesigns).where(eq(concreteMixDesigns.orgId, orgId));
        const mixById = new Map(mixes.map((m) => [m.id, m]));
        const jobRows = await tx
          .select({ id: jobs.id, number: jobs.number })
          .from(jobs)
          .where(and(eq(jobs.orgId, orgId), inArray(jobs.id, [...new Set(orders.map((o) => o.jobId))])));
        const jobNumber = new Map(jobRows.map((j) => [j.id, j.number]));
        const byLoad = new Map<string, MeasurementRow[]>();
        for (const m of measurements) {
          const list = byLoad.get(m.loadId) ?? [];
          list.push(m);
          byLoad.set(m.loadId, list);
        }
        const cylByLoad = new Map<string, CylinderRow[]>();
        for (const c of cylinders) {
          const list = cylByLoad.get(c.loadId) ?? [];
          list.push(c);
          cylByLoad.set(c.loadId, list);
        }
        const orderById = new Map(orders.map((o) => [o.id, o]));
        return {
          items: loads.map((load) => {
            const order = orderById.get(load.orderId)!;
            const mix = mixById.get(order.mixDesignId);
            const spec = mix ? mixSpec(mix) : mixSpec({} as MixRow);
            const ms = byLoad.get(load.id) ?? [];
            const dtos = ms.map((m) => measurementDto(m, spec));
            return {
              loadId: load.id,
              orderId: load.orderId,
              jobNumber: jobNumber.get(order.jobId) ?? '',
              mixName: mix?.name ?? '',
              ticketNumber: load.ticketNumber,
              measurementCount: dtos.length,
              outOfSpecCount: dtos.filter((d) => d.outOfSpec).length,
              latest: dtos[0] ?? null,
              cylinders: (cylByLoad.get(load.id) ?? []).map(cylinderDto),
            };
          }),
        };
      });
    },
  );
}
