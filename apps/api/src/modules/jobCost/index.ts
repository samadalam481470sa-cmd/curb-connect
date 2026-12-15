// `jobCost` module (builder operations section, items 2–4): the in-app job-cost ledger
// (budget lines per cost code + actual entries, budget-to-actual summary), draw/progress
// billing against a contract amount, the AP workflow (capture → approval → payment recorded;
// moving money stays gated on a payments provider), and lien-release document tracking.
// Every number is builder-entered or carried from an existing record — never invented.
// Lien releases track paperwork (Texas has statutory waiver forms); they are not legal advice.
import {
  ApInvoiceListSchema,
  ApInvoiceSchema,
  CreateApInvoiceRequestSchema,
  CreateDrawRequestSchema,
  CreateJobCostEntryRequestSchema,
  CreateLienReleaseRequestSchema,
  CreateMilestonePaymentRequestSchema,
  DecideApInvoiceRequestSchema,
  DrawRequestListSchema,
  DrawRequestSchema,
  JobCostEntrySchema,
  JobCostSummarySchema,
  LienReleaseListSchema,
  LienReleaseSchema,
  MilestonePaymentListSchema,
  MilestonePaymentSchema,
  UpdateDrawRequestSchema,
  UpdateLienReleaseRequestSchema,
  UpdateMilestonePaymentRequestSchema,
  UpsertJobCostBudgetRequestSchema,
  JobCostBudgetLineSchema,
} from '@fieldline/contracts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  apInvoiceMatches,
  apInvoices,
  drawRequests,
  invoices,
  jobCostBudgets,
  jobCostEntries,
  jobs,
  lienReleases,
  milestonePayments,
  progressBillingApplications,
  scheduleTasks,
} from '../../db/schema';
import type { Tx } from '../../db/runtime';
import { assertCan, requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { auditRequest } from '../../services/audit';

const COST_READ = 'job_cost:read';
const COST_WRITE = 'job_cost:write';
const DRAW_READ = 'draw:read';
const DRAW_WRITE = 'draw:write';
const DRAW_APPROVE = 'draw:approve';
const AP_READ = 'ap:read';
const AP_WRITE = 'ap:write';
const AP_APPROVE = 'ap:approve';
const LIEN_READ = 'lien_release:read';
const LIEN_WRITE = 'lien_release:write';

const IdParams = z.object({ id: z.uuid() });
const JobIdParams = z.object({ jobId: z.uuid() });

type BudgetRow = typeof jobCostBudgets.$inferSelect;
type EntryRow = typeof jobCostEntries.$inferSelect;
type DrawRow = typeof drawRequests.$inferSelect;
type ApRow = typeof apInvoices.$inferSelect;
type LienRow = typeof lienReleases.$inferSelect;

function budgetDto(row: BudgetRow) {
  return {
    id: row.id,
    jobId: row.jobId,
    costCode: row.costCode,
    label: row.label,
    budgetMinor: row.budgetMinor,
    currency: row.currency,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function entryDto(row: EntryRow) {
  return {
    id: row.id,
    jobId: row.jobId,
    costCode: row.costCode,
    description: row.description,
    amountMinor: row.amountMinor,
    currency: row.currency,
    source: row.source,
    sourceId: row.sourceId,
    incurredOn: row.incurredOn,
    createdAt: row.createdAt.toISOString(),
  };
}

function drawDto(row: DrawRow, previouslyPaidMinor: number) {
  return {
    id: row.id,
    jobId: row.jobId,
    number: row.number,
    status: row.status,
    contractMinor: row.contractMinor,
    requestedMinor: row.requestedMinor,
    previouslyPaidMinor,
    retainagePct: Number(row.retainagePct),
    currency: row.currency,
    note: row.note,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    paidAt: row.paidAt?.toISOString() ?? null,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Sum of earlier-numbered paid draws on the same job (all of them, not just a list page). */
async function previouslyPaidMinor(
  tx: Tx,
  orgId: string,
  jobId: string,
  beforeNumber: number,
): Promise<number> {
  const [row] = await tx
    .select({ total: sql<string>`coalesce(sum(${drawRequests.requestedMinor}), 0)::text` })
    .from(drawRequests)
    .where(
      and(
        eq(drawRequests.orgId, orgId),
        eq(drawRequests.jobId, jobId),
        eq(drawRequests.status, 'paid'),
        sql`${drawRequests.number} < ${beforeNumber}`,
      ),
    );
  return Number(row?.total ?? 0);
}

type MilestoneRow = typeof milestonePayments.$inferSelect;

function milestoneDto(row: MilestoneRow, milestoneTitle: string | null) {
  return {
    id: row.id,
    orgId: row.orgId,
    jobId: row.jobId,
    scheduleTaskId: row.scheduleTaskId,
    milestoneTitle,
    title: row.title,
    amountMinor: row.amountMinor,
    currency: row.currency,
    dueOn: row.dueOn,
    status: row.status,
    drawRequestId: row.drawRequestId,
    progressApplicationId: row.progressApplicationId,
    invoiceId: row.invoiceId,
    paidAt: row.paidAt?.toISOString() ?? null,
    note: row.note,
    sortOrder: row.sortOrder,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Every linked record must belong to the caller's org (and the same job where it has one). */
async function assertMilestoneLinks(
  tx: Tx,
  orgId: string,
  jobId: string,
  links: {
    scheduleTaskId?: string | null;
    drawRequestId?: string | null;
    progressApplicationId?: string | null;
    invoiceId?: string | null;
  },
) {
  if (links.scheduleTaskId) {
    const [task] = await tx
      .select({ id: scheduleTasks.id })
      .from(scheduleTasks)
      .where(and(eq(scheduleTasks.orgId, orgId), eq(scheduleTasks.id, links.scheduleTaskId)))
      .limit(1);
    if (!task) throw problem('validation_failed', 'That schedule milestone is not in this company.');
  }
  if (links.drawRequestId) {
    const [draw] = await tx
      .select({ id: drawRequests.id, jobId: drawRequests.jobId })
      .from(drawRequests)
      .where(and(eq(drawRequests.orgId, orgId), eq(drawRequests.id, links.drawRequestId)))
      .limit(1);
    if (!draw || draw.jobId !== jobId) {
      throw problem('validation_failed', 'That draw does not belong to this job.');
    }
  }
  if (links.progressApplicationId) {
    const [app] = await tx
      .select({ id: progressBillingApplications.id, jobId: progressBillingApplications.jobId })
      .from(progressBillingApplications)
      .where(
        and(
          eq(progressBillingApplications.orgId, orgId),
          eq(progressBillingApplications.id, links.progressApplicationId),
        ),
      )
      .limit(1);
    if (!app || app.jobId !== jobId) {
      throw problem('validation_failed', 'That progress-billing application does not belong to this job.');
    }
  }
  if (links.invoiceId) {
    const [invoice] = await tx
      .select({ id: invoices.id })
      .from(invoices)
      .where(and(eq(invoices.orgId, orgId), eq(invoices.id, links.invoiceId)))
      .limit(1);
    if (!invoice) throw problem('validation_failed', 'That invoice is not in this company.');
  }
}

function apDto(row: ApRow) {
  return {
    id: row.id,
    vendorName: row.vendorName,
    invoiceNumber: row.invoiceNumber,
    jobId: row.jobId,
    costCode: row.costCode,
    amountMinor: row.amountMinor,
    currency: row.currency,
    dueOn: row.dueOn,
    status: row.status,
    source: row.source,
    sourceId: row.sourceId,
    approvalNote: row.approvalNote,
    approvedByUserId: row.approvedByUserId,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    paymentRecordedAt: row.paymentRecordedAt?.toISOString() ?? null,
    lienReleaseId: row.lienReleaseId,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function lienDto(row: LienRow) {
  return {
    id: row.id,
    jobId: row.jobId,
    apInvoiceId: row.apInvoiceId,
    claimantName: row.claimantName,
    kind: row.kind,
    status: row.status,
    amountMinor: row.amountMinor,
    currency: row.currency,
    throughOn: row.throughOn,
    receivedAt: row.receivedAt?.toISOString() ?? null,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const jobCostModule: FastifyPluginAsyncZod = async (app) => {
  // ---------------------------------------------------------- job cost

  app.get(
    '/job-cost/jobs/:jobId/summary',
    {
      config: { permission: COST_READ },
      schema: {
        tags: ['job-cost'],
        summary: 'Budget vs actual per cost code for one job (actuals from recorded entries only)',
        params: JobIdParams,
        response: { 200: JobCostSummarySchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const { jobId } = request.params;
      return tenantTx(request, async (tx) => {
        const [job] = await tx
          .select({ id: jobs.id })
          .from(jobs)
          .where(and(eq(jobs.orgId, orgId), eq(jobs.id, jobId)))
          .limit(1);
        if (!job) throw problem('not_found');
        const budgets = await tx
          .select()
          .from(jobCostBudgets)
          .where(and(eq(jobCostBudgets.orgId, orgId), eq(jobCostBudgets.jobId, jobId)))
          .orderBy(asc(jobCostBudgets.costCode));
        const entries = await tx
          .select()
          .from(jobCostEntries)
          .where(and(eq(jobCostEntries.orgId, orgId), eq(jobCostEntries.jobId, jobId)));
        const byCode = new Map<string, { label: string | null; budget: number | null; actual: number; count: number }>();
        for (const b of budgets) {
          byCode.set(b.costCode, { label: b.label, budget: b.budgetMinor, actual: 0, count: 0 });
        }
        for (const e of entries) {
          const line = byCode.get(e.costCode) ?? { label: null, budget: null, actual: 0, count: 0 };
          line.actual += e.amountMinor;
          line.count += 1;
          byCode.set(e.costCode, line);
        }
        const lines = [...byCode.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([costCode, v]) => ({
            costCode,
            label: v.label,
            budgetMinor: v.budget,
            actualMinor: v.actual,
            remainingMinor: v.budget === null ? null : v.budget - v.actual,
            entryCount: v.count,
          }));
        const totalBudget = budgets.length ? budgets.reduce((s, b) => s + b.budgetMinor, 0) : null;
        const totalActual = entries.reduce((s, e) => s + e.amountMinor, 0);
        return {
          jobId,
          lines,
          totalBudgetMinor: totalBudget,
          totalActualMinor: totalActual,
          currency: budgets[0]?.currency ?? entries[0]?.currency ?? 'USD',
        };
      });
    },
  );

  app.post(
    '/job-cost/jobs/:jobId/budgets',
    {
      config: { permission: COST_WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['job-cost'],
        summary: 'Set (or replace) the budget line for one cost code on a job',
        params: JobIdParams,
        body: UpsertJobCostBudgetRequestSchema,
        response: { 200: JobCostBudgetLineSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const { jobId } = request.params;
      const row = await tenantTx(request, async (tx) => {
        const [job] = await tx
          .select({ id: jobs.id })
          .from(jobs)
          .where(and(eq(jobs.orgId, orgId), eq(jobs.id, jobId)))
          .limit(1);
        if (!job) throw problem('not_found');
        const [upserted] = await tx
          .insert(jobCostBudgets)
          .values({
            orgId,
            jobId,
            costCode: request.body.costCode,
            label: request.body.label,
            budgetMinor: request.body.budgetMinor,
          })
          .onConflictDoUpdate({
            target: [jobCostBudgets.orgId, jobCostBudgets.jobId, jobCostBudgets.costCode],
            set: { label: request.body.label, budgetMinor: request.body.budgetMinor, updatedAt: new Date() },
          })
          .returning();
        if (!upserted) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'job_cost.budget_set',
          resourceType: 'job_cost_budget',
          resourceId: upserted.id,
          after: { jobId, costCode: upserted.costCode, budgetMinor: upserted.budgetMinor },
        });
        return upserted;
      });
      return budgetDto(row);
    },
  );

  app.get(
    '/job-cost/jobs/:jobId/entries',
    {
      config: { permission: COST_READ },
      schema: {
        tags: ['job-cost'],
        summary: 'Actual cost entries recorded against a job, newest first',
        params: JobIdParams,
        response: { 200: z.object({ items: z.array(JobCostEntrySchema) }) },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const rows = await tenantTx(request, (tx) =>
        tx
          .select()
          .from(jobCostEntries)
          .where(
            and(
              eq(jobCostEntries.orgId, orgId),
              eq(jobCostEntries.jobId, request.params.jobId),
            ),
          )
          .orderBy(desc(jobCostEntries.incurredOn), desc(jobCostEntries.createdAt))
          .limit(500),
      );
      return { items: rows.map(entryDto) };
    },
  );

  app.post(
    '/job-cost/jobs/:jobId/entries',
    {
      config: { permission: COST_WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['job-cost'],
        summary: 'Record an actual cost against a job and cost code',
        params: JobIdParams,
        body: CreateJobCostEntryRequestSchema,
        response: { 201: JobCostEntrySchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const { jobId } = request.params;
      const row = await tenantTx(request, async (tx) => {
        const [job] = await tx
          .select({ id: jobs.id })
          .from(jobs)
          .where(and(eq(jobs.orgId, orgId), eq(jobs.id, jobId)))
          .limit(1);
        if (!job) throw problem('not_found');
        const [created] = await tx
          .insert(jobCostEntries)
          .values({
            orgId,
            jobId,
            costCode: request.body.costCode,
            description: request.body.description,
            amountMinor: request.body.amountMinor,
            source: request.body.source,
            sourceId: request.body.sourceId ?? null,
            incurredOn: request.body.incurredOn,
          })
          .returning();
        if (!created) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'job_cost.entry_recorded',
          resourceType: 'job_cost_entry',
          resourceId: created.id,
          after: { jobId, costCode: created.costCode, amountMinor: created.amountMinor },
        });
        return created;
      });
      reply.code(201);
      return entryDto(row);
    },
  );

  // ---------------------------------------------------------- draws

  app.get(
    '/job-cost/draws',
    {
      config: { permission: DRAW_READ },
      schema: {
        tags: ['job-cost'],
        summary: 'Draw (progress billing) requests, newest first; filter by job or status',
        querystring: z.object({
          jobId: z.uuid().optional(),
          status: z.enum(['draft', 'submitted', 'approved', 'paid', 'rejected']).optional(),
        }),
        response: { 200: DrawRequestListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const q = request.query;
      return tenantTx(request, async (tx) => {
        const rows = await tx
          .select()
          .from(drawRequests)
          .where(
            and(
              eq(drawRequests.orgId, orgId),
              q.jobId ? eq(drawRequests.jobId, q.jobId) : undefined,
              q.status ? eq(drawRequests.status, q.status) : undefined,
            ),
          )
          .orderBy(desc(drawRequests.createdAt))
          .limit(200);
        // previouslyPaid per draw = sum of earlier-numbered paid draws on the
        // same job, queried separately so a status filter or the 200-row page
        // cannot drop paid draws from the sum.
        const jobIds = [...new Set(rows.map((r) => r.jobId))];
        const paidRows = jobIds.length
          ? await tx
              .select({
                jobId: drawRequests.jobId,
                number: drawRequests.number,
                requestedMinor: drawRequests.requestedMinor,
              })
              .from(drawRequests)
              .where(
                and(
                  eq(drawRequests.orgId, orgId),
                  eq(drawRequests.status, 'paid'),
                  inArray(drawRequests.jobId, jobIds),
                ),
              )
          : [];
        const paidByJob = new Map<string, { number: number; requestedMinor: number }[]>();
        for (const r of paidRows) {
          const list = paidByJob.get(r.jobId) ?? [];
          list.push({ number: r.number, requestedMinor: r.requestedMinor });
          paidByJob.set(r.jobId, list);
        }
        return {
          items: rows.map((r) =>
            drawDto(
              r,
              (paidByJob.get(r.jobId) ?? [])
                .filter((p) => p.number < r.number)
                .reduce((s, p) => s + p.requestedMinor, 0),
            ),
          ),
        };
      });
    },
  );

  app.post(
    '/job-cost/draws',
    {
      config: { permission: DRAW_WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['job-cost'],
        summary: 'Create a draw request against a job contract amount',
        body: CreateDrawRequestSchema,
        response: { 201: DrawRequestSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const row = await tenantTx(request, async (tx) => {
        const [job] = await tx
          .select({ id: jobs.id })
          .from(jobs)
          .where(and(eq(jobs.orgId, orgId), eq(jobs.id, request.body.jobId)))
          .limit(1);
        if (!job) throw problem('not_found');
        const [maxRow] = await tx
          .select({ max: sql<number>`coalesce(max(${drawRequests.number}), 0)` })
          .from(drawRequests)
          .where(and(eq(drawRequests.orgId, orgId), eq(drawRequests.jobId, request.body.jobId)));
        const number = Number(maxRow?.max ?? 0) + 1;
        const [created] = await tx
          .insert(drawRequests)
          .values({
            orgId,
            jobId: request.body.jobId,
            number,
            status: 'draft',
            contractMinor: request.body.contractMinor,
            requestedMinor: request.body.requestedMinor,
            retainagePct: String(request.body.retainagePct),
            note: request.body.note ?? null,
          })
          .returning();
        if (!created) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'draw.created',
          resourceType: 'draw_request',
          resourceId: created.id,
          after: { jobId: created.jobId, number, requestedMinor: created.requestedMinor },
        });
        return { created, previouslyPaid: await previouslyPaidMinor(tx, orgId, created.jobId, created.number) };
      });
      reply.code(201);
      return drawDto(row.created, row.previouslyPaid);
    },
  );

  app.patch(
    '/job-cost/draws/:id',
    {
      config: { permission: DRAW_WRITE },
      schema: {
        tags: ['job-cost'],
        summary: 'Move a draw through its workflow (submit, approve, pay, reject)',
        params: IdParams,
        body: UpdateDrawRequestSchema,
        response: { 200: DrawRequestSchema },
      },
    },
    async (request) => {
      const org = requireOrg(request);
      const next = request.body.status;
      // Approving or paying a draw is a finance decision.
      if (next === 'approved' || next === 'paid') assertCan(request, DRAW_APPROVE as never);
      const row = await tenantTx(request, async (tx) => {
        const [existing] = await tx
          .select()
          .from(drawRequests)
          .where(and(eq(drawRequests.orgId, org.orgId), eq(drawRequests.id, request.params.id)))
          .limit(1);
        if (!existing) throw problem('not_found');
        const now = new Date();
        const [updated] = await tx
          .update(drawRequests)
          .set({
            status: next,
            submittedAt: next === 'submitted' ? (existing.submittedAt ?? now) : existing.submittedAt,
            decidedAt: next === 'approved' || next === 'rejected' ? (existing.decidedAt ?? now) : existing.decidedAt,
            paidAt: next === 'paid' ? (existing.paidAt ?? now) : existing.paidAt,
            revision: existing.revision + 1,
            updatedAt: now,
          })
          .where(and(eq(drawRequests.orgId, org.orgId), eq(drawRequests.id, existing.id)))
          .returning();
        if (!updated) throw problem('internal');
        await auditRequest(request, tx, {
          orgId: org.orgId,
          action: 'draw.status_changed',
          resourceType: 'draw_request',
          resourceId: updated.id,
          before: { status: existing.status },
          after: { status: updated.status },
        });
        return {
          updated,
          previouslyPaid: await previouslyPaidMinor(tx, org.orgId, updated.jobId, updated.number),
        };
      });
      return drawDto(row.updated, row.previouslyPaid);
    },
  );

  // ---------------------------------------------------------- milestone payments

  app.get(
    '/job-cost/milestone-payments',
    {
      config: { permission: DRAW_READ },
      schema: {
        tags: ['job-cost'],
        summary: 'Milestone payment schedule for a job, in schedule order',
        querystring: z.object({ jobId: z.uuid() }),
        response: { 200: MilestonePaymentListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [job] = await tx
          .select({ id: jobs.id, currency: jobs.currency })
          .from(jobs)
          .where(and(eq(jobs.orgId, orgId), eq(jobs.id, request.query.jobId)))
          .limit(1);
        if (!job) throw problem('not_found');
        const rows = await tx
          .select()
          .from(milestonePayments)
          .where(
            and(
              eq(milestonePayments.orgId, orgId),
              eq(milestonePayments.jobId, request.query.jobId),
            ),
          )
          .orderBy(asc(milestonePayments.sortOrder), asc(milestonePayments.createdAt));
        const taskIds = rows
          .map((r) => r.scheduleTaskId)
          .filter((id): id is string => id !== null);
        const taskTitle = new Map<string, string>();
        if (taskIds.length) {
          const tasks = await tx
            .select({ id: scheduleTasks.id, title: scheduleTasks.title })
            .from(scheduleTasks)
            .where(and(eq(scheduleTasks.orgId, orgId)));
          for (const t of tasks) taskTitle.set(t.id, t.title);
        }
        const entered = rows.filter((r) => r.amountMinor !== null);
        const paid = rows.filter((r) => r.status === 'paid' && r.amountMinor !== null);
        return {
          items: rows.map((r) =>
            milestoneDto(r, r.scheduleTaskId ? (taskTitle.get(r.scheduleTaskId) ?? null) : null),
          ),
          enteredTotalMinor: entered.length
            ? entered.reduce((s, r) => s + (r.amountMinor ?? 0), 0)
            : null,
          paidTotalMinor: paid.length
            ? paid.reduce((s, r) => s + (r.amountMinor ?? 0), 0)
            : null,
          currency: job.currency,
        };
      });
    },
  );

  app.post(
    '/job-cost/milestone-payments',
    {
      config: { permission: DRAW_WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['job-cost'],
        summary: 'Add a payment tied to a schedule milestone (amounts/dates contractor-entered)',
        querystring: z.object({ jobId: z.uuid() }),
        body: CreateMilestonePaymentRequestSchema,
        response: { 201: MilestonePaymentSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const jobId = request.query.jobId;
      const { row, milestoneTitle } = await tenantTx(request, async (tx) => {
        const [job] = await tx
          .select({ id: jobs.id, currency: jobs.currency })
          .from(jobs)
          .where(and(eq(jobs.orgId, orgId), eq(jobs.id, jobId)))
          .limit(1);
        if (!job) throw problem('not_found');
        await assertMilestoneLinks(tx, orgId, jobId, request.body);
        const [maxRow] = await tx
          .select({ max: sql<number>`coalesce(max(${milestonePayments.sortOrder}), -1)` })
          .from(milestonePayments)
          .where(and(eq(milestonePayments.orgId, orgId), eq(milestonePayments.jobId, jobId)));
        const [created] = await tx
          .insert(milestonePayments)
          .values({
            orgId,
            jobId,
            scheduleTaskId: request.body.scheduleTaskId ?? null,
            title: request.body.title,
            amountMinor: request.body.amountMinor ?? null,
            currency: job.currency,
            dueOn: request.body.dueOn ?? null,
            drawRequestId: request.body.drawRequestId ?? null,
            progressApplicationId: request.body.progressApplicationId ?? null,
            invoiceId: request.body.invoiceId ?? null,
            note: request.body.note ?? null,
            sortOrder: Number(maxRow?.max ?? -1) + 1,
          })
          .returning();
        if (!created) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'milestone_payment.created',
          resourceType: 'milestone_payment',
          resourceId: created.id,
          after: { jobId, title: created.title, amountMinor: created.amountMinor, dueOn: created.dueOn },
        });
        let title: string | null = null;
        if (created.scheduleTaskId) {
          const [task] = await tx
            .select({ title: scheduleTasks.title })
            .from(scheduleTasks)
            .where(and(eq(scheduleTasks.orgId, orgId), eq(scheduleTasks.id, created.scheduleTaskId)))
            .limit(1);
          title = task?.title ?? null;
        }
        return { row: created, milestoneTitle: title };
      });
      reply.code(201);
      return milestoneDto(row, milestoneTitle);
    },
  );

  app.patch(
    '/job-cost/milestone-payments/:id',
    {
      config: { permission: DRAW_WRITE },
      schema: {
        tags: ['job-cost'],
        summary: 'Update a milestone payment (amount, due date, links, status)',
        params: IdParams,
        body: UpdateMilestonePaymentRequestSchema,
        response: { 200: MilestonePaymentSchema },
      },
    },
    async (request) => {
      const org = requireOrg(request);
      // Marking a payment paid is a finance decision, like paying a draw.
      if (request.body.status === 'paid') assertCan(request, DRAW_APPROVE as never);
      const { row, milestoneTitle } = await tenantTx(request, async (tx) => {
        const [existing] = await tx
          .select()
          .from(milestonePayments)
          .where(
            and(eq(milestonePayments.orgId, org.orgId), eq(milestonePayments.id, request.params.id)),
          )
          .limit(1);
        if (!existing) throw problem('not_found');
        await assertMilestoneLinks(tx, org.orgId, existing.jobId, request.body);
        const now = new Date();
        const nextStatus = request.body.status ?? existing.status;
        const [updated] = await tx
          .update(milestonePayments)
          .set({
            scheduleTaskId:
              request.body.scheduleTaskId === undefined
                ? existing.scheduleTaskId
                : request.body.scheduleTaskId,
            title: request.body.title ?? existing.title,
            amountMinor:
              request.body.amountMinor === undefined
                ? existing.amountMinor
                : request.body.amountMinor,
            dueOn: request.body.dueOn === undefined ? existing.dueOn : request.body.dueOn,
            status: nextStatus,
            drawRequestId:
              request.body.drawRequestId === undefined
                ? existing.drawRequestId
                : request.body.drawRequestId,
            progressApplicationId:
              request.body.progressApplicationId === undefined
                ? existing.progressApplicationId
                : request.body.progressApplicationId,
            invoiceId:
              request.body.invoiceId === undefined ? existing.invoiceId : request.body.invoiceId,
            note: request.body.note === undefined ? existing.note : request.body.note,
            sortOrder: request.body.sortOrder ?? existing.sortOrder,
            paidAt:
              nextStatus === 'paid' ? (existing.paidAt ?? now) : nextStatus === 'waived' ? existing.paidAt : null,
            revision: existing.revision + 1,
            updatedAt: now,
          })
          .where(and(eq(milestonePayments.orgId, org.orgId), eq(milestonePayments.id, existing.id)))
          .returning();
        if (!updated) throw problem('internal');
        await auditRequest(request, tx, {
          orgId: org.orgId,
          action: 'milestone_payment.updated',
          resourceType: 'milestone_payment',
          resourceId: updated.id,
          before: { status: existing.status, amountMinor: existing.amountMinor },
          after: { status: updated.status, amountMinor: updated.amountMinor },
        });
        let title: string | null = null;
        if (updated.scheduleTaskId) {
          const [task] = await tx
            .select({ title: scheduleTasks.title })
            .from(scheduleTasks)
            .where(and(eq(scheduleTasks.orgId, org.orgId), eq(scheduleTasks.id, updated.scheduleTaskId)))
            .limit(1);
          title = task?.title ?? null;
        }
        return { row: updated, milestoneTitle: title };
      });
      return milestoneDto(row, milestoneTitle);
    },
  );

  // ---------------------------------------------------------- AP invoices

  app.get(
    '/job-cost/ap-invoices',
    {
      config: { permission: AP_READ },
      schema: {
        tags: ['job-cost'],
        summary: 'Accounts-payable invoices, newest first; filter by status',
        querystring: z.object({
          status: z
            .enum(['captured', 'pending_approval', 'approved', 'payment_recorded', 'rejected', 'disputed'])
            .optional(),
        }),
        response: { 200: ApInvoiceListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const q = request.query;
      const rows = await tenantTx(request, (tx) =>
        tx
          .select()
          .from(apInvoices)
          .where(
            and(
              eq(apInvoices.orgId, orgId),
              q.status ? eq(apInvoices.status, q.status) : undefined,
            ),
          )
          .orderBy(desc(apInvoices.createdAt))
          .limit(200),
      );
      return { items: rows.map(apDto) };
    },
  );

  app.post(
    '/job-cost/ap-invoices',
    {
      config: { permission: AP_WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['job-cost'],
        summary: 'Capture an AP invoice (typed in, from Invoice Intelligence, or a network bill)',
        body: CreateApInvoiceRequestSchema,
        response: { 201: ApInvoiceSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const row = await tenantTx(request, async (tx) => {
        if (request.body.jobId) {
          const [job] = await tx
            .select({ id: jobs.id })
            .from(jobs)
            .where(and(eq(jobs.orgId, orgId), eq(jobs.id, request.body.jobId)))
            .limit(1);
          if (!job) throw problem('not_found', 'That job does not exist in this company.');
        }
        const [created] = await tx
          .insert(apInvoices)
          .values({
            orgId,
            vendorName: request.body.vendorName,
            invoiceNumber: request.body.invoiceNumber ?? null,
            jobId: request.body.jobId ?? null,
            costCode: request.body.costCode ?? null,
            amountMinor: request.body.amountMinor,
            dueOn: request.body.dueOn ?? null,
            status: 'captured',
            source: request.body.source,
            sourceId: request.body.sourceId ?? null,
          })
          .returning();
        if (!created) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'ap.invoice_captured',
          resourceType: 'ap_invoice',
          resourceId: created.id,
          after: { vendorName: created.vendorName, amountMinor: created.amountMinor },
        });
        return created;
      });
      reply.code(201);
      return apDto(row);
    },
  );

  app.post(
    '/job-cost/ap-invoices/:id/decide',
    {
      config: { permission: AP_WRITE },
      schema: {
        tags: ['job-cost'],
        summary: 'Route an AP invoice: submit for approval, approve, reject, dispute, or record payment',
        params: IdParams,
        body: DecideApInvoiceRequestSchema,
        response: { 200: ApInvoiceSchema },
      },
    },
    async (request) => {
      const org = requireOrg(request);
      const decision = request.body.decision;
      if (decision === 'approve' || decision === 'record_payment') {
        assertCan(request, AP_APPROVE as never);
      }
      const row = await tenantTx(request, async (tx) => {
        const [existing] = await tx
          .select()
          .from(apInvoices)
          .where(and(eq(apInvoices.orgId, org.orgId), eq(apInvoices.id, request.params.id)))
          .limit(1);
        if (!existing) throw problem('not_found');
        const now = new Date();
        // Three-way match gate (blueprint gap 4): when a match record exists for
        // this invoice, approval/payment requires the invoice to be matched or
        // its variance approved. Invoices with no match record keep the
        // existing flow unchanged.
        if (decision === 'approve' || decision === 'record_payment') {
          const [match] = await tx
            .select({ status: apInvoiceMatches.status })
            .from(apInvoiceMatches)
            .where(
              and(
                eq(apInvoiceMatches.orgId, org.orgId),
                eq(apInvoiceMatches.apInvoiceId, existing.id),
              ),
            )
            .limit(1);
          if (match && !['matched', 'variance_approved'].includes(match.status)) {
            throw problem(
              'conflict',
              `Three-way match is '${match.status}'. Resolve the match (or approve the variance with a reason) before approving this invoice.`,
            );
          }
        }
        const statusByDecision = {
          submit_for_approval: 'pending_approval',
          approve: 'approved',
          reject: 'rejected',
          dispute: 'disputed',
          record_payment: 'payment_recorded',
        } as const;
        // A recorded payment is terminal: without this guard a paid invoice
        // could be approved again and re-recorded, booking its amount into
        // job cost a second time.
        const allowedFrom: Record<typeof decision, string[]> = {
          submit_for_approval: ['captured', 'rejected', 'disputed'],
          approve: ['captured', 'pending_approval'],
          reject: ['captured', 'pending_approval'],
          dispute: ['captured', 'pending_approval', 'approved'],
          record_payment: ['approved'],
        };
        if (!allowedFrom[decision].includes(existing.status)) {
          throw problem(
            'conflict',
            decision === 'record_payment'
              ? 'Only an approved invoice can have payment recorded.'
              : `A ${existing.status.replaceAll('_', ' ')} invoice cannot move to ${statusByDecision[decision].replaceAll('_', ' ')}.`,
          );
        }
        const [updated] = await tx
          .update(apInvoices)
          .set({
            status: statusByDecision[decision],
            ...(request.body.note !== undefined && { approvalNote: request.body.note }),
            ...(decision === 'approve' && { approvedByUserId: org.userId, approvedAt: now }),
            ...(decision === 'record_payment' && {
              paymentRecordedAt: now,
              ...(request.body.lienReleaseId !== undefined && {
                lienReleaseId: request.body.lienReleaseId,
              }),
            }),
            revision: existing.revision + 1,
            updatedAt: now,
          })
          .where(and(eq(apInvoices.orgId, org.orgId), eq(apInvoices.id, existing.id)))
          .returning();
        if (!updated) throw problem('internal');
        // Recording payment against a job + cost code also books the actual into job cost.
        if (decision === 'record_payment' && updated.jobId && updated.costCode) {
          await tx.insert(jobCostEntries).values({
            orgId: org.orgId,
            jobId: updated.jobId,
            costCode: updated.costCode,
            description: `AP payment — ${updated.vendorName}${updated.invoiceNumber ? ` (${updated.invoiceNumber})` : ''}`,
            amountMinor: updated.amountMinor,
            source: 'ap_invoice',
            sourceId: updated.id,
            incurredOn: now.toISOString().slice(0, 10),
          });
        }
        await auditRequest(request, tx, {
          orgId: org.orgId,
          action: `ap.invoice_${decision}`,
          resourceType: 'ap_invoice',
          resourceId: updated.id,
          before: { status: existing.status },
          after: { status: updated.status },
        });
        return updated;
      });
      return apDto(row);
    },
  );

  // ---------------------------------------------------------- lien releases

  app.get(
    '/job-cost/lien-releases',
    {
      config: { permission: LIEN_READ },
      schema: {
        tags: ['job-cost'],
        summary: 'Lien-release documents tracked against jobs and payments, newest first',
        querystring: z.object({
          status: z.enum(['draft', 'requested', 'received', 'verified', 'void']).optional(),
          jobId: z.uuid().optional(),
        }),
        response: { 200: LienReleaseListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const q = request.query;
      const rows = await tenantTx(request, (tx) =>
        tx
          .select()
          .from(lienReleases)
          .where(
            and(
              eq(lienReleases.orgId, orgId),
              q.status ? eq(lienReleases.status, q.status) : undefined,
              q.jobId ? eq(lienReleases.jobId, q.jobId) : undefined,
            ),
          )
          .orderBy(desc(lienReleases.createdAt))
          .limit(200),
      );
      return { items: rows.map(lienDto) };
    },
  );

  app.post(
    '/job-cost/lien-releases',
    {
      config: { permission: LIEN_WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['job-cost'],
        summary: 'Start tracking a lien waiver (Texas statutory kinds; paperwork tracking, not legal advice)',
        body: CreateLienReleaseRequestSchema,
        response: { 201: LienReleaseSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const row = await tenantTx(request, async (tx) => {
        const [created] = await tx
          .insert(lienReleases)
          .values({
            orgId,
            claimantName: request.body.claimantName,
            kind: request.body.kind,
            status: 'draft',
            jobId: request.body.jobId ?? null,
            apInvoiceId: request.body.apInvoiceId ?? null,
            amountMinor: request.body.amountMinor ?? null,
            throughOn: request.body.throughOn ?? null,
            note: request.body.note ?? null,
          })
          .returning();
        if (!created) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'lien_release.created',
          resourceType: 'lien_release',
          resourceId: created.id,
          after: { claimantName: created.claimantName, kind: created.kind },
        });
        return created;
      });
      reply.code(201);
      return lienDto(row);
    },
  );

  app.patch(
    '/job-cost/lien-releases/:id',
    {
      config: { permission: LIEN_WRITE },
      schema: {
        tags: ['job-cost'],
        summary: 'Move a lien release through draft → requested → received → verified',
        params: IdParams,
        body: UpdateLienReleaseRequestSchema,
        response: { 200: LienReleaseSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const row = await tenantTx(request, async (tx) => {
        const [existing] = await tx
          .select()
          .from(lienReleases)
          .where(and(eq(lienReleases.orgId, orgId), eq(lienReleases.id, request.params.id)))
          .limit(1);
        if (!existing) throw problem('not_found');
        const now = new Date();
        const [updated] = await tx
          .update(lienReleases)
          .set({
            status: request.body.status,
            receivedAt:
              request.body.status === 'received' || request.body.status === 'verified'
                ? (existing.receivedAt ?? now)
                : existing.receivedAt,
            updatedAt: now,
          })
          .where(and(eq(lienReleases.orgId, orgId), eq(lienReleases.id, existing.id)))
          .returning();
        if (!updated) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'lien_release.status_changed',
          resourceType: 'lien_release',
          resourceId: updated.id,
          before: { status: existing.status },
          after: { status: updated.status },
        });
        return updated;
      });
      return lienDto(row);
    },
  );
};

export default jobCostModule;
