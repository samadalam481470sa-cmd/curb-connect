// `drywall` module: drywall material estimator, inventory by job site,
// delivery timing against the crew schedule, and completion to a draft
// invoice tied to the original purchase order. Ideas only, in Field
// Pro's own code.
//
// The estimator reads stored House Studio rooms and/or active
// plan-takeoff measurements and computes board / joint compound /
// framing quantities from contractor-entered assumptions only (sheet
// size, coverage, piece length, waste, prices). Blank inputs stay
// missing and are named — no default coverage rates, no invented
// quantities. Inventory "ordered" comes from stored supplier-order
// lines matched by plain keywords + unit; "on-site" comes only from
// entered receipts; "still needed" is null when the estimate is
// incomplete. Deliveries anchor to stored schedule tasks; conflicts
// are flagged in plain words and never auto-rescheduled. Completion
// creates exactly one DRAFT invoice (existing invoice flow, same
// numbering) tied to the job and, in its memo/lines, to the original
// PO; sending stays on the mailer-gated invoice send path.
import {
  CreateDrywallDeliveryRequestSchema,
  CreateDrywallEstimateRequestSchema,
  CreateDrywallReceiptRequestSchema,
  DrywallCompleteResultSchema,
  DrywallDeliveryListSchema,
  DrywallDeliverySchema,
  DrywallEstimateListSchema,
  DrywallEstimateSchema,
  DrywallInventorySchema,
  DrywallReceiptSchema,
  DrywallScheduleTaskOptionListSchema,
  StudioHouseSpecSchema,
  UpdateDrywallDeliveryRequestSchema,
  UpdateDrywallEstimateRequestSchema,
  type DrywallInputs,
  type DrywallMeasurementSource,
  type DrywallSources,
} from '@fieldline/contracts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  drywallDeliveries,
  drywallEstimates,
  drywallReceipts,
  invoiceLines,
  invoices,
  jobs,
  planTakeoffMeasurements,
  planTakeoffProjects,
  scheduleTasks,
  studioHouses,
  supplierOrders,
} from '../../db/schema';
import type { Tx } from '../../db/runtime';
import { assertCan, requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { auditRequest } from '../../services/audit';
import {
  computeEstimate,
  computeInventory,
  deliveryFlags,
  roomSources,
  type PoLineLookup,
} from './logic';

const READ = 'drywall:read';
const WRITE = 'drywall:write';
const INVOICE_WRITE = 'invoice:write';

const IdParams = z.object({ id: z.uuid() });

type EstimateRow = typeof drywallEstimates.$inferSelect;
type ReceiptRow = typeof drywallReceipts.$inferSelect;
type DeliveryRow = typeof drywallDeliveries.$inferSelect;
type JobRow = typeof jobs.$inferSelect;

function estimateDto(row: EstimateRow, job: JobRow, invoiceNumber: string | null) {
  return {
    id: row.id,
    jobId: row.jobId,
    jobNumber: job.number,
    jobTitle: job.title,
    label: row.label,
    status: row.status,
    inputs: row.inputs,
    sources: row.sources,
    results: row.results,
    missingInputs: row.missingInputs,
    supplierOrderId: row.supplierOrderId,
    invoiceId: row.invoiceId,
    invoiceNumber,
    completedAt: row.completedAt?.toISOString() ?? null,
    completedByUserId: row.completedByUserId,
    currency: row.currency,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function receiptDto(row: ReceiptRow) {
  return {
    id: row.id,
    estimateId: row.estimateId,
    jobId: row.jobId,
    supplierOrderId: row.supplierOrderId,
    materialKey: row.materialKey,
    quantity: Number(row.quantity),
    unit: row.unit,
    receivedOn: row.receivedOn,
    note: row.note,
    enteredByUserId: row.enteredByUserId,
    createdAt: row.createdAt.toISOString(),
  };
}

async function loadJob(tx: Tx, orgId: string, jobId: string): Promise<JobRow> {
  const [job] = await tx
    .select()
    .from(jobs)
    .where(and(eq(jobs.orgId, orgId), eq(jobs.id, jobId)))
    .limit(1);
  if (!job) throw problem('not_found', 'That job is not in this company.');
  return job;
}

async function loadEstimate(tx: Tx, orgId: string, id: string, lock = false): Promise<EstimateRow> {
  const query = tx
    .select()
    .from(drywallEstimates)
    .where(and(eq(drywallEstimates.orgId, orgId), eq(drywallEstimates.id, id)))
    .limit(1);
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw problem('not_found', 'That drywall estimate is not in this company.');
  return row;
}

async function invoiceNumberFor(tx: Tx, orgId: string, invoiceId: string | null) {
  if (!invoiceId) return null;
  const [invoice] = await tx
    .select({ number: invoices.number })
    .from(invoices)
    .where(and(eq(invoices.orgId, orgId), eq(invoices.id, invoiceId)))
    .limit(1);
  return invoice?.number ?? null;
}

async function estimateDetail(tx: Tx, orgId: string, row: EstimateRow) {
  const job = await loadJob(tx, orgId, row.jobId);
  return estimateDto(row, job, await invoiceNumberFor(tx, orgId, row.invoiceId));
}

/** Builds the stored source snapshot from real rooms + measurements. */
async function buildSources(
  tx: Tx,
  orgId: string,
  input: {
    studioHouseId?: string | null;
    takeoffProjectId?: string | null;
    measurementIds?: string[];
    inputs: DrywallInputs;
  },
): Promise<DrywallSources> {
  let rooms: DrywallSources['rooms'] = [];
  let studioHouseName: string | null = null;
  if (input.studioHouseId) {
    const [house] = await tx
      .select()
      .from(studioHouses)
      .where(and(eq(studioHouses.orgId, orgId), eq(studioHouses.id, input.studioHouseId)))
      .limit(1);
    if (!house) throw problem('not_found', 'That House Studio house is not in this company.');
    studioHouseName = house.name;
    const spec = StudioHouseSpecSchema.parse(house.spec);
    rooms = roomSources(spec.rooms ?? [], input.inputs.wallHeightFt, input.inputs.includeCeilings);
  }

  let measurements: DrywallMeasurementSource[] = [];
  if (input.takeoffProjectId) {
    const [project] = await tx
      .select({ id: planTakeoffProjects.id })
      .from(planTakeoffProjects)
      .where(
        and(eq(planTakeoffProjects.orgId, orgId), eq(planTakeoffProjects.id, input.takeoffProjectId)),
      )
      .limit(1);
    if (!project) throw problem('not_found', 'That plan takeoff project is not in this company.');
    const rows = await tx
      .select()
      .from(planTakeoffMeasurements)
      .where(
        and(
          eq(planTakeoffMeasurements.orgId, orgId),
          eq(planTakeoffMeasurements.projectId, input.takeoffProjectId),
          eq(planTakeoffMeasurements.status, 'active'),
          ...(input.measurementIds?.length
            ? [inArray(planTakeoffMeasurements.id, input.measurementIds)]
            : []),
        ),
      )
      .orderBy(asc(planTakeoffMeasurements.createdAt))
      .limit(500);
    measurements = rows.map((m) => ({
      measurementId: m.id,
      label: m.label,
      kind: m.kind,
      unit: m.unit,
      quantity: m.quantity,
      trade: m.trade,
    }));
  }

  return {
    studioHouseId: input.studioHouseId ?? null,
    studioHouseName,
    takeoffProjectId: input.takeoffProjectId ?? null,
    rooms,
    measurements,
  };
}

async function assertSupplierOrder(tx: Tx, orgId: string, jobId: string, supplierOrderId: string | null | undefined) {
  if (!supplierOrderId) return;
  const [order] = await tx
    .select({ id: supplierOrders.id, jobId: supplierOrders.jobId })
    .from(supplierOrders)
    .where(and(eq(supplierOrders.orgId, orgId), eq(supplierOrders.id, supplierOrderId)))
    .limit(1);
  if (!order) throw problem('not_found', 'That purchase order is not in this company.');
  if (order.jobId !== jobId) {
    throw problem('validation_failed', 'That purchase order belongs to a different job.');
  }
}

/** Same numbering scheme as the invoices module (advisory lock + INV-YYYY-NNNN). */
async function nextInvoiceNumber(tx: Tx, orgId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`invoices:${orgId}`}))`);
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(invoices)
    .where(eq(invoices.orgId, orgId));
  const year = new Date().getFullYear();
  for (let sequence = (row?.count ?? 0) + 1; ; sequence += 1) {
    const candidate = `INV-${year}-${String(sequence).padStart(4, '0')}`;
    const [taken] = await tx
      .select({ id: invoices.id })
      .from(invoices)
      .where(and(eq(invoices.orgId, orgId), eq(invoices.number, candidate)))
      .limit(1);
    if (!taken) return candidate;
  }
}

async function deliveryDto(tx: Tx, orgId: string, row: DeliveryRow) {
  let task: { title: string; startsOn: string; endsOn: string; status: string } | null = null;
  if (row.scheduleTaskId) {
    const [found] = await tx
      .select({
        title: scheduleTasks.title,
        startsOn: scheduleTasks.startsOn,
        endsOn: scheduleTasks.endsOn,
        status: scheduleTasks.status,
      })
      .from(scheduleTasks)
      .where(and(eq(scheduleTasks.orgId, orgId), eq(scheduleTasks.id, row.scheduleTaskId)))
      .limit(1);
    task = found ?? null;
  }
  return {
    id: row.id,
    estimateId: row.estimateId,
    jobId: row.jobId,
    scheduleTaskId: row.scheduleTaskId,
    scheduleTaskTitle: task?.title ?? null,
    taskStartsOn: task?.startsOn ?? null,
    taskEndsOn: task?.endsOn ?? null,
    supplierOrderId: row.supplierOrderId,
    label: row.label,
    plannedOn: row.plannedOn,
    materials: row.materials,
    status: row.status,
    deliveredOn: row.deliveredOn,
    note: row.note,
    flags: deliveryFlags(row.plannedOn, task, row.status),
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const drywallModule: FastifyPluginAsyncZod = async (app) => {
  // ---------------------------------------------------------- estimates

  app.get(
    '/drywall/estimates',
    {
      config: { permission: READ },
      schema: {
        tags: ['drywall'],
        summary: 'Drywall material estimates, newest first. Optionally filter by job.',
        querystring: z.object({ jobId: z.uuid().optional() }),
        response: { 200: DrywallEstimateListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const rows = await tx
          .select()
          .from(drywallEstimates)
          .where(
            and(
              eq(drywallEstimates.orgId, orgId),
              ...(request.query.jobId ? [eq(drywallEstimates.jobId, request.query.jobId)] : []),
            ),
          )
          .orderBy(desc(drywallEstimates.createdAt))
          .limit(200);
        const items = [];
        for (const row of rows) items.push(await estimateDetail(tx, orgId, row));
        return { items };
      });
    },
  );

  app.post(
    '/drywall/estimates',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['drywall'],
        summary:
          'Create a drywall material estimate from stored House Studio rooms and/or active plan-takeoff measurements, using entered assumptions only. Blank inputs stay missing and are named.',
        body: CreateDrywallEstimateRequestSchema,
        response: { 201: DrywallEstimateSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const detail = await tenantTx(request, async (tx) => {
        const job = await loadJob(tx, orgId, request.body.jobId);
        await assertSupplierOrder(tx, orgId, job.id, request.body.supplierOrderId);
        const sources = await buildSources(tx, orgId, {
          studioHouseId: request.body.studioHouseId ?? job.studioHouseId,
          takeoffProjectId: request.body.takeoffProjectId ?? null,
          measurementIds: request.body.measurementIds,
          inputs: request.body.inputs,
        });
        const { results, missingInputs } = computeEstimate(
          request.body.inputs,
          sources.rooms,
          sources.measurements,
        );
        const [created] = await tx
          .insert(drywallEstimates)
          .values({
            orgId,
            jobId: job.id,
            label: request.body.label,
            studioHouseId: sources.studioHouseId,
            takeoffProjectId: sources.takeoffProjectId,
            inputs: request.body.inputs,
            sources,
            results,
            missingInputs,
            supplierOrderId: request.body.supplierOrderId ?? null,
            currency: job.currency,
          })
          .returning();
        if (!created) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'drywall.estimate_created',
          resourceType: 'drywall_estimate',
          resourceId: created.id,
          after: { label: created.label, jobId: job.id, missingInputs },
        });
        return estimateDetail(tx, orgId, created);
      });
      reply.code(201);
      return detail;
    },
  );

  app.get(
    '/drywall/estimates/:id',
    {
      config: { permission: READ },
      schema: {
        tags: ['drywall'],
        summary: 'One drywall estimate with its source rooms/measurements and computed lines.',
        params: IdParams,
        response: { 200: DrywallEstimateSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const row = await loadEstimate(tx, orgId, request.params.id);
        return estimateDetail(tx, orgId, row);
      });
    },
  );

  app.patch(
    '/drywall/estimates/:id',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['drywall'],
        summary:
          'Update entered assumptions (recomputes quantities from the stored source snapshot), label, or the linked purchase order. Completed estimates cannot change.',
        params: IdParams,
        body: UpdateDrywallEstimateRequestSchema,
        response: { 200: DrywallEstimateSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const row = await loadEstimate(tx, orgId, request.params.id, true);
        if (row.status === 'completed') {
          throw problem('conflict', 'A completed estimate cannot change. Create a new estimate for new quantities.');
        }
        await assertSupplierOrder(tx, orgId, row.jobId, request.body.supplierOrderId);
        const inputs = request.body.inputs ?? row.inputs;
        // Room wall areas depend on the entered height/ceiling choice, so
        // refresh the room snapshot from the stored house when inputs change.
        const sources = request.body.inputs
          ? await buildSources(tx, orgId, {
              studioHouseId: row.studioHouseId,
              takeoffProjectId: row.takeoffProjectId,
              measurementIds: row.sources.measurements.map((m) => m.measurementId),
              inputs,
            })
          : row.sources;
        const { results, missingInputs } = computeEstimate(inputs, sources.rooms, sources.measurements);
        const [updated] = await tx
          .update(drywallEstimates)
          .set({
            label: request.body.label ?? row.label,
            inputs,
            sources,
            results,
            missingInputs,
            supplierOrderId:
              request.body.supplierOrderId === undefined
                ? row.supplierOrderId
                : request.body.supplierOrderId,
            revision: row.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(drywallEstimates.orgId, orgId), eq(drywallEstimates.id, row.id)))
          .returning();
        if (!updated) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'drywall.estimate_updated',
          resourceType: 'drywall_estimate',
          resourceId: row.id,
          after: { missingInputs },
        });
        return estimateDetail(tx, orgId, updated);
      });
    },
  );

  app.post(
    '/drywall/estimates/:id/approve',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['drywall'],
        summary: 'Approve a draft drywall estimate. Approval changes no quantities.',
        params: IdParams,
        response: { 200: DrywallEstimateSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const row = await loadEstimate(tx, orgId, request.params.id, true);
        if (row.status !== 'draft') {
          throw problem('conflict', `Only a draft estimate can be approved. This one is ${row.status}.`);
        }
        const [updated] = await tx
          .update(drywallEstimates)
          .set({ status: 'approved', revision: row.revision + 1, updatedAt: new Date() })
          .where(and(eq(drywallEstimates.orgId, orgId), eq(drywallEstimates.id, row.id)))
          .returning();
        if (!updated) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'drywall.estimate_approved',
          resourceType: 'drywall_estimate',
          resourceId: row.id,
          before: { status: row.status },
          after: { status: 'approved' },
        });
        return estimateDetail(tx, orgId, updated);
      });
    },
  );

  // ---------------------------------------------------------- inventory

  app.get(
    '/drywall/estimates/:id/inventory',
    {
      config: { permission: READ },
      schema: {
        tags: ['drywall'],
        summary:
          'Inventory by job site for one estimate: needed (estimate), ordered (stored PO lines matched by keyword + unit), on-site (entered receipts), still needed. Unmatched PO lines are listed, never hidden.',
        params: IdParams,
        response: { 200: DrywallInventorySchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const row = await loadEstimate(tx, orgId, request.params.id);
        const orders = await tx
          .select()
          .from(supplierOrders)
          .where(and(eq(supplierOrders.orgId, orgId), eq(supplierOrders.jobId, row.jobId)))
          .orderBy(desc(supplierOrders.createdAt))
          .limit(200);
        const poLines: PoLineLookup[] = [];
        for (const order of orders) {
          const lines = Array.isArray(order.lines) ? (order.lines as Record<string, unknown>[]) : [];
          for (const line of lines) {
            const label = typeof line['label'] === 'string' ? line['label'] : '';
            const quantity = typeof line['quantity'] === 'number' ? line['quantity'] : null;
            const unit = typeof line['unit'] === 'string' ? line['unit'] : '';
            if (!label || quantity === null || !unit) continue;
            poLines.push({
              supplierOrderId: order.id,
              supplierName: order.supplierName,
              reference: order.reference,
              label,
              quantity,
              unit,
            });
          }
        }
        const receiptRows = await tx
          .select()
          .from(drywallReceipts)
          .where(and(eq(drywallReceipts.orgId, orgId), eq(drywallReceipts.estimateId, row.id)))
          .orderBy(desc(drywallReceipts.receivedOn), desc(drywallReceipts.createdAt))
          .limit(500);
        const computed = computeInventory(
          row.results,
          poLines,
          receiptRows.map((r) => ({
            materialKey: r.materialKey,
            quantity: Number(r.quantity),
            unit: r.unit,
          })),
        );
        return {
          estimateId: row.id,
          jobId: row.jobId,
          lines: computed.lines,
          receipts: receiptRows.map(receiptDto),
          unmatchedPoLines: computed.unmatchedPoLines,
          notes: computed.notes,
        };
      });
    },
  );

  app.post(
    '/drywall/estimates/:id/receipts',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['drywall'],
        summary: 'Record material received on site (entered confirmation). This is the only source of on-site inventory.',
        params: IdParams,
        body: CreateDrywallReceiptRequestSchema,
        response: { 201: DrywallReceiptSchema },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const created = await tenantTx(request, async (tx) => {
        const row = await loadEstimate(tx, orgId, request.params.id);
        await assertSupplierOrder(tx, orgId, row.jobId, request.body.supplierOrderId);
        const [receipt] = await tx
          .insert(drywallReceipts)
          .values({
            orgId,
            estimateId: row.id,
            jobId: row.jobId,
            supplierOrderId: request.body.supplierOrderId ?? null,
            materialKey: request.body.materialKey,
            quantity: String(request.body.quantity),
            unit: request.body.unit,
            receivedOn: request.body.receivedOn,
            note: request.body.note ?? null,
            enteredByUserId: userId,
          })
          .returning();
        if (!receipt) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'drywall.receipt_recorded',
          resourceType: 'drywall_receipt',
          resourceId: receipt.id,
          after: { estimateId: row.id, materialKey: receipt.materialKey, quantity: request.body.quantity },
        });
        return receipt;
      });
      reply.code(201);
      return receiptDto(created);
    },
  );

  // ---------------------------------------------------------- deliveries

  app.get(
    '/drywall/estimates/:id/schedule-tasks',
    {
      config: { permission: READ },
      schema: {
        tags: ['drywall'],
        summary: 'Stored schedule tasks on this job, offered as delivery anchors.',
        params: IdParams,
        response: { 200: DrywallScheduleTaskOptionListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const row = await loadEstimate(tx, orgId, request.params.id);
        const tasks = await tx
          .select()
          .from(scheduleTasks)
          .where(and(eq(scheduleTasks.orgId, orgId), eq(scheduleTasks.jobId, row.jobId)))
          .orderBy(asc(scheduleTasks.startsOn), asc(scheduleTasks.sortOrder))
          .limit(200);
        return {
          items: tasks.map((t) => ({
            id: t.id,
            title: t.title,
            startsOn: t.startsOn,
            endsOn: t.endsOn,
            status: t.status,
            trade: t.trade,
            crewId: t.crewId,
          })),
        };
      });
    },
  );

  app.get(
    '/drywall/estimates/:id/deliveries',
    {
      config: { permission: READ },
      schema: {
        tags: ['drywall'],
        summary: 'Planned deliveries for one estimate, with plain timing flags against the linked schedule task.',
        params: IdParams,
        response: { 200: DrywallDeliveryListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const row = await loadEstimate(tx, orgId, request.params.id);
        const deliveries = await tx
          .select()
          .from(drywallDeliveries)
          .where(and(eq(drywallDeliveries.orgId, orgId), eq(drywallDeliveries.estimateId, row.id)))
          .orderBy(asc(drywallDeliveries.plannedOn), asc(drywallDeliveries.createdAt))
          .limit(200);
        const items = [];
        for (const delivery of deliveries) items.push(await deliveryDto(tx, orgId, delivery));
        return { items };
      });
    },
  );

  app.post(
    '/drywall/estimates/:id/deliveries',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['drywall'],
        summary:
          'Plan a delivery. Multiple deliveries per estimate are supported. The date is entered; link a schedule task to check timing. Nothing is auto-rescheduled.',
        params: IdParams,
        body: CreateDrywallDeliveryRequestSchema,
        response: { 201: DrywallDeliverySchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const detail = await tenantTx(request, async (tx) => {
        const row = await loadEstimate(tx, orgId, request.params.id);
        await assertSupplierOrder(tx, orgId, row.jobId, request.body.supplierOrderId);
        if (request.body.scheduleTaskId) {
          const [task] = await tx
            .select({ id: scheduleTasks.id, jobId: scheduleTasks.jobId })
            .from(scheduleTasks)
            .where(
              and(eq(scheduleTasks.orgId, orgId), eq(scheduleTasks.id, request.body.scheduleTaskId)),
            )
            .limit(1);
          if (!task) throw problem('not_found', 'That schedule task is not in this company.');
          if (task.jobId !== row.jobId) {
            throw problem('validation_failed', 'That schedule task belongs to a different job.');
          }
        }
        const [created] = await tx
          .insert(drywallDeliveries)
          .values({
            orgId,
            estimateId: row.id,
            jobId: row.jobId,
            scheduleTaskId: request.body.scheduleTaskId ?? null,
            supplierOrderId: request.body.supplierOrderId ?? null,
            label: request.body.label,
            plannedOn: request.body.plannedOn,
            materials: request.body.materials,
            note: request.body.note ?? null,
          })
          .returning();
        if (!created) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'drywall.delivery_planned',
          resourceType: 'drywall_delivery',
          resourceId: created.id,
          after: { estimateId: row.id, plannedOn: created.plannedOn },
        });
        return deliveryDto(tx, orgId, created);
      });
      reply.code(201);
      return detail;
    },
  );

  app.patch(
    '/drywall/deliveries/:id',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['drywall'],
        summary: 'Update a planned delivery (entered date, linked task, materials, or delivered/cancelled state).',
        params: IdParams,
        body: UpdateDrywallDeliveryRequestSchema,
        response: { 200: DrywallDeliverySchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [row] = await tx
          .select()
          .from(drywallDeliveries)
          .where(and(eq(drywallDeliveries.orgId, orgId), eq(drywallDeliveries.id, request.params.id)))
          .for('update')
          .limit(1);
        if (!row) throw problem('not_found', 'That delivery is not in this company.');
        await assertSupplierOrder(tx, orgId, row.jobId, request.body.supplierOrderId);
        if (request.body.scheduleTaskId) {
          const [task] = await tx
            .select({ id: scheduleTasks.id, jobId: scheduleTasks.jobId })
            .from(scheduleTasks)
            .where(
              and(eq(scheduleTasks.orgId, orgId), eq(scheduleTasks.id, request.body.scheduleTaskId)),
            )
            .limit(1);
          if (!task) throw problem('not_found', 'That schedule task is not in this company.');
          if (task.jobId !== row.jobId) {
            throw problem('validation_failed', 'That schedule task belongs to a different job.');
          }
        }
        const [updated] = await tx
          .update(drywallDeliveries)
          .set({
            label: request.body.label ?? row.label,
            plannedOn: request.body.plannedOn ?? row.plannedOn,
            scheduleTaskId:
              request.body.scheduleTaskId === undefined
                ? row.scheduleTaskId
                : request.body.scheduleTaskId,
            supplierOrderId:
              request.body.supplierOrderId === undefined
                ? row.supplierOrderId
                : request.body.supplierOrderId,
            materials: request.body.materials ?? row.materials,
            status: request.body.status ?? row.status,
            deliveredOn:
              request.body.deliveredOn === undefined ? row.deliveredOn : request.body.deliveredOn,
            note: request.body.note === undefined ? row.note : request.body.note,
            revision: row.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(drywallDeliveries.orgId, orgId), eq(drywallDeliveries.id, row.id)))
          .returning();
        if (!updated) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'drywall.delivery_updated',
          resourceType: 'drywall_delivery',
          resourceId: row.id,
          after: { status: updated.status, plannedOn: updated.plannedOn },
        });
        return deliveryDto(tx, orgId, updated);
      });
    },
  );

  // ---------------------------------------------------------- completion

  app.post(
    '/drywall/estimates/:id/complete',
    {
      config: { permission: WRITE, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['drywall'],
        summary:
          'Complete the drywall work: creates exactly one DRAFT invoice from the priced estimate lines, tied to the job and the original purchase order. Draft only — sending stays on the mailer-gated invoice flow. Refuses when any line quantity or price is missing.',
        params: IdParams,
        response: { 200: DrywallCompleteResultSchema },
      },
    },
    async (request) => {
      const org = requireOrg(request);
      assertCan(request, INVOICE_WRITE as never);
      return tenantTx(request, async (tx) => {
        const row = await loadEstimate(tx, org.orgId, request.params.id, true);
        if (row.invoiceId) {
          const number = await invoiceNumberFor(tx, org.orgId, row.invoiceId);
          return {
            estimate: await estimateDetail(tx, org.orgId, row),
            invoiceId: row.invoiceId,
            invoiceNumber: number ?? '',
            created: false,
          };
        }
        const unpriced = row.results.lines.filter((l) => l.quantity !== null && l.totalMinor === null);
        const unquantified = row.results.lines.filter((l) => l.quantity === null);
        if (unquantified.length || unpriced.length) {
          const names = [...unquantified, ...unpriced].map((l) => l.label).join(', ');
          throw problem(
            'validation_failed',
            `This estimate cannot be invoiced yet: ${names} still missing a quantity or an entered price (${row.missingInputs.join('; ') || 'see missing inputs'}). Enter the missing values first — prices and quantities are never invented.`,
          );
        }
        const total = row.results.pricedTotalMinor;
        if (total === null || total <= 0) {
          throw problem('validation_failed', 'This estimate has no priced total yet — nothing to invoice.');
        }
        const job = await loadJob(tx, org.orgId, row.jobId);
        let poNote = '';
        if (row.supplierOrderId) {
          const [order] = await tx
            .select({ reference: supplierOrders.reference, supplierName: supplierOrders.supplierName })
            .from(supplierOrders)
            .where(
              and(eq(supplierOrders.orgId, org.orgId), eq(supplierOrders.id, row.supplierOrderId)),
            )
            .limit(1);
          if (order) {
            poNote = ` Original PO: ${order.reference ?? row.supplierOrderId} (${order.supplierName}).`;
          }
        }
        const number = await nextInvoiceNumber(tx, org.orgId);
        const [invoice] = await tx
          .insert(invoices)
          .values({
            orgId: org.orgId,
            number,
            kind: 'standalone',
            status: 'draft',
            customerId: job.customerId,
            contactId: job.contactId,
            jobId: job.id,
            currency: row.currency,
            subtotalMinor: total,
            taxMinor: 0,
            totalMinor: total,
            memo: `Drywall materials — ${row.label} (job ${job.number}).${poNote}`,
          })
          .returning();
        if (!invoice) throw problem('internal');
        await tx.insert(invoiceLines).values(
          row.results.lines.map((line, index) => ({
            orgId: org.orgId,
            invoiceId: invoice.id,
            sortOrder: index,
            description: `${line.label} — ${line.quantity} ${line.unit} (${line.basis})`,
            quantity: String(line.quantity),
            unit: 'each' as const,
            unitPriceMinor: line.unitPriceMinor ?? 0,
            amountMinor: line.totalMinor ?? 0,
            taxRate: '0',
            taxMinor: 0,
            sourceType: 'drywall_estimate',
            sourceId: row.id,
          })),
        );
        const now = new Date();
        const [updated] = await tx
          .update(drywallEstimates)
          .set({
            status: 'completed',
            invoiceId: invoice.id,
            completedAt: now,
            completedByUserId: org.userId,
            revision: row.revision + 1,
            updatedAt: now,
          })
          .where(and(eq(drywallEstimates.orgId, org.orgId), eq(drywallEstimates.id, row.id)))
          .returning();
        if (!updated) throw problem('internal');
        await auditRequest(request, tx, {
          orgId: org.orgId,
          action: 'drywall.estimate_completed',
          resourceType: 'drywall_estimate',
          resourceId: row.id,
          before: { status: row.status },
          after: { status: 'completed', invoiceId: invoice.id, invoiceNumber: invoice.number, totalMinor: total },
        });
        return {
          estimate: await estimateDetail(tx, org.orgId, updated),
          invoiceId: invoice.id,
          invoiceNumber: invoice.number,
          created: true,
        };
      });
    },
  );
};

export default drywallModule;
