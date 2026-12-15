// `productLedger` module: the per-job budget ledger — budget worksheet,
// versioned estimates and actuals in one view. A budget version locks
// as the baseline only after both parties approve it (builder +
// customer, typed-name attestation with a content hash, same pattern
// as change orders). Once locked, lines change only through formal
// change orders: an accepted change order creates a new version, and
// prior versions stay readable. Plan/takeoff quantity changes surface
// as change-order prompts — the budget is never auto-adjusted. Every
// amount is contractor-entered or carried from a stored record; blank
// prices stay missing, never $0.
import {
  ApplyChangeOrderResultSchema,
  ApproveBudgetVersionRequestSchema,
  BudgetApprovalResultSchema,
  BudgetExportSchema,
  BudgetLedgerDetailSchema,
  BudgetLedgerListSchema,
  BudgetLedgerSchema,
  BudgetLineSchema,
  CreateBudgetLedgerRequestSchema,
  CreateBudgetLineRequestSchema,
  CreateLedgerChangeOrderRequestSchema,
  CreateLineFromMeasurementRequestSchema,
  LedgerChangeOrderAdjustmentSchema,
  LedgerChangeOrderListSchema,
  LedgerChangeOrderSchema,
  LedgerEstimateOptionListSchema,
  LedgerMeasurementOptionListSchema,
  LedgerTrailSchema,
  LedgerViewSchema,
  PlanChangesResultSchema,
  RecomputeBudgetRequestSchema,
  RecomputeBudgetResultSchema,
  UpdateBudgetLineRequestSchema,
  type BudgetLineConfidence,
} from '@fieldline/contracts';
import { renderToBuffer, type BudgetLedgerSnapshot } from '@fieldline/pdf';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  auditEvents,
  budgetApprovals,
  budgetLedgers,
  budgetLines,
  budgetVersions,
  changeOrders,
  estimateRevisions,
  estimates,
  jobCostBudgets,
  jobCostEntries,
  jobs,
  organizations,
  planTakeoffMeasurements,
  planTakeoffProjects,
} from '../../db/schema';
import type { Tx } from '../../db/runtime';
import { assertCan, requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch } from '../../http/revision';
import { auditRequest } from '../../services/audit';
import { typedSignatureMatches } from '../changeorders/attestation';
import {
  adjustmentsDelta,
  applyAdjustments,
  budgetVersionHash,
  buildLedgerCsv,
  computeLineAmount,
  groupByDivision,
  lineConfidence,
  planChanges,
  recomputeLines,
  seedFromJobCostBudgets,
  seedFromRevisionLines,
  versionTotals,
  type LedgerLineInput,
  type MeasurementNow,
} from './logic';

const READ = 'budget_ledger:read';
const WRITE = 'budget_ledger:write';
const APPROVE = 'budget_ledger:approve';

const IdParams = z.object({ id: z.uuid() });
const LineParams = z.object({ id: z.uuid() });
const ApplyParams = z.object({ id: z.uuid(), coId: z.uuid() });
const ExportParams = z.object({ id: z.uuid(), versionId: z.uuid() });

type LedgerRow = typeof budgetLedgers.$inferSelect;
type VersionRow = typeof budgetVersions.$inferSelect;
type LineRow = typeof budgetLines.$inferSelect;
type ApprovalRow = typeof budgetApprovals.$inferSelect;
type JobRow = typeof jobs.$inferSelect;
type CoRow = typeof changeOrders.$inferSelect;

const qty = (v: string | null): number | null => (v === null ? null : Number(v));

function lineDto(row: LineRow) {
  return {
    id: row.id,
    ledgerId: row.ledgerId,
    versionId: row.versionId,
    costCode: row.costCode,
    division: row.division,
    trade: row.trade,
    label: row.label,
    kind: row.kind,
    quantity: qty(row.quantity),
    unit: row.unit,
    unitPriceMinor: row.unitPriceMinor,
    amountMinor: row.amountMinor,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    sourceLabel: row.sourceLabel,
    confidence: row.confidence,
    sortOrder: row.sortOrder,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function lineInput(row: LineRow): LedgerLineInput {
  return {
    costCode: row.costCode,
    division: row.division,
    trade: row.trade,
    label: row.label,
    kind: row.kind,
    quantity: qty(row.quantity),
    unit: row.unit,
    unitPriceMinor: row.unitPriceMinor,
    amountMinor: row.amountMinor,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    sourceLabel: row.sourceLabel,
    confidence: row.confidence,
    sortOrder: row.sortOrder,
  };
}

function versionDto(row: VersionRow, lines: LineRow[], coNumber: string | null) {
  const totals = versionTotals(lines.map((l) => ({ amountMinor: l.amountMinor })));
  return {
    id: row.id,
    ledgerId: row.ledgerId,
    versionNumber: row.versionNumber,
    status: row.status,
    changeOrderId: row.changeOrderId,
    changeOrderNumber: coNumber,
    totalMinor: totals.totalMinor,
    unpricedLineCount: totals.unpricedLineCount,
    lineCount: totals.lineCount,
    note: row.note,
    createdByUserId: row.createdByUserId,
    frozenAt: row.frozenAt?.toISOString() ?? null,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function approvalDto(row: ApprovalRow) {
  return {
    id: row.id,
    ledgerId: row.ledgerId,
    versionId: row.versionId,
    party: row.party,
    signerName: row.signerName,
    documentSha256: row.documentSha256,
    method: row.method,
    recordedByUserId: row.recordedByUserId,
    approvedAt: row.approvedAt.toISOString(),
  };
}

async function ledgerDto(tx: Tx, orgId: string, row: LedgerRow) {
  const [job] = await tx
    .select({ number: jobs.number, title: jobs.title })
    .from(jobs)
    .where(and(eq(jobs.orgId, orgId), eq(jobs.id, row.jobId)))
    .limit(1);
  let estimateNumber: string | null = null;
  if (row.estimateId) {
    const [est] = await tx
      .select({ number: estimates.number })
      .from(estimates)
      .where(and(eq(estimates.orgId, orgId), eq(estimates.id, row.estimateId)))
      .limit(1);
    estimateNumber = est?.number ?? null;
  }
  const versions = await tx
    .select()
    .from(budgetVersions)
    .where(and(eq(budgetVersions.orgId, orgId), eq(budgetVersions.ledgerId, row.id)))
    .orderBy(asc(budgetVersions.versionNumber));
  const baseline = versions.find((v) => v.id === row.baselineVersionId) ?? null;
  const approved = versions.filter((v) => v.status === 'approved');
  const currentApproved = approved[approved.length - 1] ?? null;
  return {
    id: row.id,
    jobId: row.jobId,
    jobNumber: job?.number ?? '',
    jobTitle: job?.title ?? '',
    label: row.label,
    status: row.status,
    currency: row.currency,
    estimateId: row.estimateId,
    estimateNumber,
    estimateRevisionId: row.estimateRevisionId,
    takeoffProjectId: row.takeoffProjectId,
    baselineVersionId: row.baselineVersionId,
    baselineVersionNumber: baseline?.versionNumber ?? null,
    currentApprovedVersionId: currentApproved?.id ?? null,
    currentApprovedVersionNumber: currentApproved?.versionNumber ?? null,
    latestVersionNumber: versions[versions.length - 1]?.versionNumber ?? 0,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function loadLedger(tx: Tx, orgId: string, id: string, lock = false): Promise<LedgerRow> {
  const query = tx
    .select()
    .from(budgetLedgers)
    .where(and(eq(budgetLedgers.orgId, orgId), eq(budgetLedgers.id, id)))
    .limit(1);
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw problem('not_found', 'That budget ledger is not in this company.');
  return row;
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

async function versionsOf(tx: Tx, orgId: string, ledgerId: string): Promise<VersionRow[]> {
  return tx
    .select()
    .from(budgetVersions)
    .where(and(eq(budgetVersions.orgId, orgId), eq(budgetVersions.ledgerId, ledgerId)))
    .orderBy(asc(budgetVersions.versionNumber));
}

async function linesOf(tx: Tx, orgId: string, versionId: string): Promise<LineRow[]> {
  return tx
    .select()
    .from(budgetLines)
    .where(and(eq(budgetLines.orgId, orgId), eq(budgetLines.versionId, versionId)))
    .orderBy(asc(budgetLines.sortOrder), asc(budgetLines.createdAt));
}

async function coNumbers(tx: Tx, orgId: string, versions: VersionRow[]): Promise<Map<string, string>> {
  const ids = versions.map((v) => v.changeOrderId).filter((v): v is string => Boolean(v));
  const map = new Map<string, string>();
  if (!ids.length) return map;
  const rows = await tx
    .select({ id: changeOrders.id, number: changeOrders.number })
    .from(changeOrders)
    .where(and(eq(changeOrders.orgId, orgId), inArray(changeOrders.id, ids)));
  for (const r of rows) map.set(r.id, r.number);
  return map;
}

async function insertLines(
  tx: Tx,
  orgId: string,
  ledgerId: string,
  versionId: string,
  inputs: readonly LedgerLineInput[],
): Promise<LineRow[]> {
  if (!inputs.length) return [];
  const rows = await tx
    .insert(budgetLines)
    .values(
      inputs.map((l) => ({
        orgId,
        ledgerId,
        versionId,
        costCode: l.costCode,
        division: l.division,
        trade: l.trade,
        label: l.label,
        kind: l.kind,
        quantity: l.quantity === null ? null : String(l.quantity),
        unit: l.unit,
        unitPriceMinor: l.unitPriceMinor,
        amountMinor: l.amountMinor,
        sourceType: l.sourceType,
        sourceId: l.sourceId,
        sourceLabel: l.sourceLabel,
        confidence: l.confidence,
        sortOrder: l.sortOrder,
      })),
    )
    .returning();
  return rows;
}

const LOCKED_REASON =
  'This budget baseline is locked. Lines change only through a formal change order — create one, get it signed, then apply it.';

/** Direct line edits are allowed only on a draft version of an open (unlocked) ledger. */
function assertEditable(ledger: LedgerRow, version: VersionRow): void {
  if (ledger.status === 'locked') throw problem('conflict', LOCKED_REASON);
  if (version.status !== 'draft') {
    throw problem(
      'conflict',
      `Version ${version.versionNumber} is ${version.status.replace('_', ' ')} and cannot be edited.`,
    );
  }
}

async function measurementsFor(
  tx: Tx,
  orgId: string,
  lines: readonly LineRow[],
): Promise<Map<string, MeasurementNow>> {
  const ids = [
    ...new Set(
      lines
        .filter((l) => l.sourceType === 'takeoff' && l.sourceId)
        .map((l) => l.sourceId as string),
    ),
  ];
  const map = new Map<string, MeasurementNow>();
  if (!ids.length) return map;
  const rows = await tx
    .select()
    .from(planTakeoffMeasurements)
    .where(and(eq(planTakeoffMeasurements.orgId, orgId), inArray(planTakeoffMeasurements.id, ids)));
  for (const r of rows) {
    map.set(r.id, { id: r.id, label: r.label, status: r.status, quantity: r.quantity, unit: r.unit });
  }
  return map;
}

function coDto(row: CoRow, applied: VersionRow | null) {
  const parsed = z.array(LedgerChangeOrderAdjustmentSchema).safeParse(row.lines);
  return {
    id: row.id,
    number: row.number,
    jobId: row.jobId,
    status: row.status,
    title: row.title,
    reason: row.reason,
    adjustments: parsed.success ? parsed.data : [],
    amountDeltaMinor: row.amountDeltaMinor,
    scheduleImpactDays: row.scheduleImpactDays,
    appliedVersionId: applied?.id ?? null,
    appliedVersionNumber: applied?.versionNumber ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const productLedgerModule: FastifyPluginAsyncZod = async (app) => {
  // ---------------------------------------------------------- ledgers

  app.get(
    '/ledger/ledgers',
    {
      config: { permission: READ },
      schema: {
        tags: ['product-ledger'],
        summary: 'Budget ledgers, newest first. Optionally filter by job.',
        querystring: z.object({ jobId: z.uuid().optional() }),
        response: { 200: BudgetLedgerListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const rows = await tx
          .select()
          .from(budgetLedgers)
          .where(
            and(
              eq(budgetLedgers.orgId, orgId),
              ...(request.query.jobId ? [eq(budgetLedgers.jobId, request.query.jobId)] : []),
            ),
          )
          .orderBy(desc(budgetLedgers.createdAt))
          .limit(200);
        const items = [];
        for (const row of rows) items.push(await ledgerDto(tx, orgId, row));
        return { items };
      });
    },
  );

  app.post(
    '/ledger/ledgers',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['product-ledger'],
        summary:
          'Create a budget ledger for a job with version 1 seeded from the linked estimate revision, the job-cost budgets, or nothing.',
        body: CreateBudgetLedgerRequestSchema,
        response: { 201: BudgetLedgerSchema },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const body = request.body;
      const detail = await tenantTx(request, async (tx) => {
        const job = await loadJob(tx, orgId, body.jobId);
        let estimateRevisionId: string | null = null;
        let seedLines: LedgerLineInput[] = [];
        let skipped = 0;

        if (body.estimateId) {
          const [estimate] = await tx
            .select()
            .from(estimates)
            .where(and(eq(estimates.orgId, orgId), eq(estimates.id, body.estimateId)))
            .limit(1);
          if (!estimate) throw problem('not_found', 'That estimate is not in this company.');
          if (estimate.jobId && estimate.jobId !== job.id) {
            throw problem('validation_failed', 'That estimate belongs to a different job.');
          }
          if (body.seedFrom === 'estimate') {
            if (!estimate.currentRevisionId) {
              throw problem('validation_failed', 'That estimate has no revision to seed from yet.');
            }
            const [revision] = await tx
              .select()
              .from(estimateRevisions)
              .where(
                and(
                  eq(estimateRevisions.orgId, orgId),
                  eq(estimateRevisions.id, estimate.currentRevisionId),
                ),
              )
              .limit(1);
            if (!revision) throw problem('not_found', 'That estimate revision is not in this company.');
            estimateRevisionId = revision.id;
            const seeded = seedFromRevisionLines(revision.lines);
            seedLines = seeded.lines;
            skipped = seeded.skipped;
          }
        } else if (body.seedFrom === 'estimate') {
          throw problem('validation_failed', 'Pick an estimate to seed from, or seed from job cost / nothing.');
        }

        if (body.takeoffProjectId) {
          const [project] = await tx
            .select({ id: planTakeoffProjects.id })
            .from(planTakeoffProjects)
            .where(
              and(eq(planTakeoffProjects.orgId, orgId), eq(planTakeoffProjects.id, body.takeoffProjectId)),
            )
            .limit(1);
          if (!project) throw problem('not_found', 'That plan takeoff project is not in this company.');
        }

        if (body.seedFrom === 'job_cost') {
          const budgets = await tx
            .select()
            .from(jobCostBudgets)
            .where(and(eq(jobCostBudgets.orgId, orgId), eq(jobCostBudgets.jobId, job.id)))
            .orderBy(asc(jobCostBudgets.costCode));
          seedLines = seedFromJobCostBudgets(budgets).lines;
        }

        const [ledger] = await tx
          .insert(budgetLedgers)
          .values({
            orgId,
            jobId: job.id,
            label: body.label,
            currency: job.currency,
            estimateId: body.estimateId ?? null,
            estimateRevisionId,
            takeoffProjectId: body.takeoffProjectId ?? null,
          })
          .returning();
        if (!ledger) throw problem('internal');
        const [version] = await tx
          .insert(budgetVersions)
          .values({ orgId, ledgerId: ledger.id, versionNumber: 1, createdByUserId: userId })
          .returning();
        if (!version) throw problem('internal');
        await insertLines(tx, orgId, ledger.id, version.id, seedLines);
        await auditRequest(request, tx, {
          orgId,
          action: 'ledger.created',
          resourceType: 'budget_ledger',
          resourceId: ledger.id,
          after: {
            label: ledger.label,
            jobId: job.id,
            seedFrom: body.seedFrom,
            seededLines: seedLines.length,
            skippedSeedLines: skipped,
            estimateId: body.estimateId ?? null,
            estimateRevisionId,
          },
        });
        return ledgerDto(tx, orgId, ledger);
      });
      reply.code(201);
      return detail;
    },
  );

  app.get(
    '/ledger/ledgers/:id',
    {
      config: { permission: READ },
      schema: {
        tags: ['product-ledger'],
        summary: 'One ledger with all versions, approvals, and the latest version lines.',
        params: IdParams,
        response: { 200: BudgetLedgerDetailSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const ledger = await loadLedger(tx, orgId, request.params.id);
        const versions = await versionsOf(tx, orgId, ledger.id);
        const numbers = await coNumbers(tx, orgId, versions);
        const versionDtos = [];
        for (const v of versions) {
          versionDtos.push(
            versionDto(v, await linesOf(tx, orgId, v.id), v.changeOrderId ? (numbers.get(v.changeOrderId) ?? null) : null),
          );
        }
        const approvals = await tx
          .select()
          .from(budgetApprovals)
          .where(and(eq(budgetApprovals.orgId, orgId), eq(budgetApprovals.ledgerId, ledger.id)))
          .orderBy(asc(budgetApprovals.approvedAt));
        const latest = versions[versions.length - 1];
        const lines = latest ? await linesOf(tx, orgId, latest.id) : [];
        const linesLocked = ledger.status === 'locked' || (latest ? latest.status !== 'draft' : false);
        return {
          ledger: await ledgerDto(tx, orgId, ledger),
          versions: versionDtos,
          approvals: approvals.map(approvalDto),
          lines: lines.map(lineDto),
          linesLocked,
          linesLockedReason: linesLocked
            ? ledger.status === 'locked'
              ? LOCKED_REASON
              : `Version ${latest?.versionNumber} is ${latest?.status.replace('_', ' ')} and cannot be edited.`
            : null,
        };
      });
    },
  );

  // ---------------------------------------------------------- ledger view (piece 1)

  app.get(
    '/ledger/ledgers/:id/view',
    {
      config: { permission: READ },
      schema: {
        tags: ['product-ledger'],
        summary:
          'The ledger view: one version grouped by division with budget, actuals from job-cost entries, remaining, the linked estimate revisions, and variance from baseline.',
        params: IdParams,
        querystring: z.object({ versionId: z.uuid().optional() }),
        response: { 200: LedgerViewSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const ledger = await loadLedger(tx, orgId, request.params.id);
        const versions = await versionsOf(tx, orgId, ledger.id);
        if (!versions.length) throw problem('not_found', 'That ledger has no versions.');
        const version =
          (request.query.versionId
            ? versions.find((v) => v.id === request.query.versionId)
            : (versions.filter((v) => v.status === 'approved').pop() ?? versions[versions.length - 1])) ??
          null;
        if (!version) throw problem('not_found', 'That budget version is not on this ledger.');
        const lines = await linesOf(tx, orgId, version.id);

        const entries = await tx
          .select()
          .from(jobCostEntries)
          .where(and(eq(jobCostEntries.orgId, orgId), eq(jobCostEntries.jobId, ledger.jobId)));
        const actualByCode = new Map<string, { actual: number; count: number }>();
        for (const e of entries) {
          const cur = actualByCode.get(e.costCode) ?? { actual: 0, count: 0 };
          cur.actual += e.amountMinor;
          cur.count += 1;
          actualByCode.set(e.costCode, cur);
        }
        const viewLines = lines.map((l) => {
          const actual = actualByCode.get(l.costCode) ?? { actual: 0, count: 0 };
          return {
            ...lineDto(l),
            actualMinor: actual.actual,
            actualEntryCount: actual.count,
            remainingMinor: l.amountMinor === null ? null : l.amountMinor - actual.actual,
          };
        });
        const budgetedCodes = new Set(lines.map((l) => l.costCode));
        const unbudgetedActuals = [...actualByCode.entries()]
          .filter(([code]) => !budgetedCodes.has(code))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([costCode, v]) => ({ costCode, actualMinor: v.actual, entryCount: v.count }));

        let estimateBlock: {
          id: string;
          number: string;
          status: string;
          revisions: {
            id: string;
            revisionNumber: number;
            status: string;
            totalMinor: number;
            isCurrent: boolean;
            isApproved: boolean;
            createdAt: string;
          }[];
        } | null = null;
        if (ledger.estimateId) {
          const [estimate] = await tx
            .select()
            .from(estimates)
            .where(and(eq(estimates.orgId, orgId), eq(estimates.id, ledger.estimateId)))
            .limit(1);
          if (estimate) {
            const revisions = await tx
              .select()
              .from(estimateRevisions)
              .where(and(eq(estimateRevisions.orgId, orgId), eq(estimateRevisions.estimateId, estimate.id)))
              .orderBy(asc(estimateRevisions.revisionNumber));
            estimateBlock = {
              id: estimate.id,
              number: estimate.number,
              status: estimate.status,
              revisions: revisions.map((r) => ({
                id: r.id,
                revisionNumber: r.revisionNumber,
                status: r.status,
                totalMinor: r.totalMinor,
                isCurrent: r.id === estimate.currentRevisionId,
                isApproved: r.id === estimate.approvedRevisionId,
                createdAt: r.createdAt.toISOString(),
              })),
            };
          }
        }

        const totals = versionTotals(lines.map((l) => ({ amountMinor: l.amountMinor })));
        let baselineTotalMinor: number | null = null;
        if (ledger.baselineVersionId) {
          const baselineLines = await linesOf(tx, orgId, ledger.baselineVersionId);
          baselineTotalMinor = versionTotals(
            baselineLines.map((l) => ({ amountMinor: l.amountMinor })),
          ).totalMinor;
        }
        const numbers = await coNumbers(tx, orgId, versions);
        return {
          ledger: await ledgerDto(tx, orgId, ledger),
          version: versionDto(
            version,
            lines,
            version.changeOrderId ? (numbers.get(version.changeOrderId) ?? null) : null,
          ),
          groups: groupByDivision(viewLines),
          totalBudgetMinor: totals.totalMinor,
          totalActualMinor: entries.reduce((s, e) => s + e.amountMinor, 0),
          unpricedLineCount: totals.unpricedLineCount,
          unbudgetedActuals,
          estimate: estimateBlock,
          baselineTotalMinor,
          varianceFromBaselineMinor:
            totals.totalMinor === null || baselineTotalMinor === null
              ? null
              : totals.totalMinor - baselineTotalMinor,
        };
      });
    },
  );

  // ---------------------------------------------------------- lines

  app.post(
    '/ledger/ledgers/:id/lines',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['product-ledger'],
        summary: 'Add a line to the latest draft version (open ledgers only).',
        params: IdParams,
        body: CreateBudgetLineRequestSchema,
        response: { 201: BudgetLineSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const body = request.body;
      const created = await tenantTx(request, async (tx) => {
        const ledger = await loadLedger(tx, orgId, request.params.id, true);
        const versions = await versionsOf(tx, orgId, ledger.id);
        const version = versions[versions.length - 1];
        if (!version) throw problem('not_found', 'That ledger has no versions.');
        assertEditable(ledger, version);
        const existing = await linesOf(tx, orgId, version.id);
        const amount = computeLineAmount(body.quantity ?? null, body.unitPriceMinor ?? null, body.amountMinor ?? null);
        const [row] = await insertLines(tx, orgId, ledger.id, version.id, [
          {
            costCode: body.costCode,
            division: body.division ?? null,
            trade: body.trade ?? null,
            label: body.label,
            kind: body.kind,
            quantity: body.quantity ?? null,
            unit: body.unit ?? null,
            unitPriceMinor: body.unitPriceMinor ?? null,
            amountMinor: amount,
            sourceType: 'manual',
            sourceId: null,
            sourceLabel: null,
            confidence: lineConfidence(amount, 'manual'),
            sortOrder: existing.length,
          },
        ]);
        if (!row) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'ledger.line_added',
          resourceType: 'budget_ledger',
          resourceId: ledger.id,
          after: { versionNumber: version.versionNumber, costCode: row.costCode, label: row.label, amountMinor: row.amountMinor },
        });
        return row;
      });
      reply.code(201);
      return lineDto(created);
    },
  );

  app.patch(
    '/ledger/lines/:id',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['product-ledger'],
        summary: 'Edit one draft line (If-Match revision). Locked baselines refuse with a plain reason.',
        params: LineParams,
        body: UpdateBudgetLineRequestSchema,
        response: { 200: BudgetLineSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const revision = parseIfMatch(request);
      const body = request.body;
      const updated = await tenantTx(request, async (tx) => {
        const [line] = await tx
          .select()
          .from(budgetLines)
          .where(and(eq(budgetLines.orgId, orgId), eq(budgetLines.id, request.params.id)))
          .for('update')
          .limit(1);
        if (!line) throw problem('not_found', 'That budget line is not in this company.');
        assertRevision(line.revision, revision);
        const ledger = await loadLedger(tx, orgId, line.ledgerId, true);
        const [version] = await tx
          .select()
          .from(budgetVersions)
          .where(and(eq(budgetVersions.orgId, orgId), eq(budgetVersions.id, line.versionId)))
          .limit(1);
        if (!version) throw problem('not_found', 'That budget version is not in this company.');
        assertEditable(ledger, version);

        const quantity = body.quantity === undefined ? qty(line.quantity) : body.quantity;
        const unitPriceMinor = body.unitPriceMinor === undefined ? line.unitPriceMinor : body.unitPriceMinor;
        const lump = body.amountMinor === undefined ? line.amountMinor : body.amountMinor;
        const amount = computeLineAmount(quantity, unitPriceMinor, lump);
        const [row] = await tx
          .update(budgetLines)
          .set({
            costCode: body.costCode ?? line.costCode,
            division: body.division === undefined ? line.division : body.division,
            trade: body.trade === undefined ? line.trade : body.trade,
            label: body.label ?? line.label,
            kind: body.kind ?? line.kind,
            quantity: quantity === null ? null : String(quantity),
            unit: body.unit === undefined ? line.unit : body.unit,
            unitPriceMinor,
            amountMinor: amount,
            confidence: lineConfidence(amount, line.sourceType) as BudgetLineConfidence,
            revision: line.revision + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(budgetLines.orgId, orgId), eq(budgetLines.id, line.id)))
          .returning();
        if (!row) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'ledger.line_updated',
          resourceType: 'budget_ledger',
          resourceId: ledger.id,
          before: { costCode: line.costCode, label: line.label, quantity: qty(line.quantity), unitPriceMinor: line.unitPriceMinor, amountMinor: line.amountMinor },
          after: { costCode: row.costCode, label: row.label, quantity: qty(row.quantity), unitPriceMinor: row.unitPriceMinor, amountMinor: row.amountMinor },
        });
        return row;
      });
      return lineDto(updated);
    },
  );

  app.post(
    '/ledger/ledgers/:id/lines/from-measurement',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['product-ledger'],
        summary: 'Add a budget line from a stored plan-takeoff measurement (quantity linked, price entered).',
        params: IdParams,
        body: CreateLineFromMeasurementRequestSchema,
        response: { 201: BudgetLineSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const body = request.body;
      const created = await tenantTx(request, async (tx) => {
        const ledger = await loadLedger(tx, orgId, request.params.id, true);
        const versions = await versionsOf(tx, orgId, ledger.id);
        const version = versions[versions.length - 1];
        if (!version) throw problem('not_found', 'That ledger has no versions.');
        assertEditable(ledger, version);
        const [measurement] = await tx
          .select()
          .from(planTakeoffMeasurements)
          .where(
            and(eq(planTakeoffMeasurements.orgId, orgId), eq(planTakeoffMeasurements.id, body.measurementId)),
          )
          .limit(1);
        if (!measurement) throw problem('not_found', 'That measurement is not in this company.');
        if (measurement.status !== 'active') {
          throw problem('validation_failed', 'That measurement is not active (proposed or removed), so it cannot price a budget line.');
        }
        if (ledger.takeoffProjectId && measurement.projectId !== ledger.takeoffProjectId) {
          throw problem('validation_failed', 'That measurement belongs to a different takeoff project than this ledger is linked to.');
        }
        const existing = await linesOf(tx, orgId, version.id);
        const amount = computeLineAmount(measurement.quantity, body.unitPriceMinor ?? null, null);
        const [row] = await insertLines(tx, orgId, ledger.id, version.id, [
          {
            costCode: body.costCode,
            division: body.division ?? null,
            trade: body.trade ?? measurement.trade,
            label: body.label ?? measurement.label,
            kind: body.kind,
            quantity: measurement.quantity,
            unit: measurement.unit,
            unitPriceMinor: body.unitPriceMinor ?? null,
            amountMinor: amount,
            sourceType: 'takeoff',
            sourceId: measurement.id,
            sourceLabel: `Plan measurement: ${measurement.label}`,
            confidence: lineConfidence(amount, 'takeoff'),
            sortOrder: existing.length,
          },
        ]);
        if (!row) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'ledger.line_added_from_measurement',
          resourceType: 'budget_ledger',
          resourceId: ledger.id,
          after: { measurementId: measurement.id, costCode: row.costCode, quantity: measurement.quantity, amountMinor: row.amountMinor },
        });
        return row;
      });
      reply.code(201);
      return lineDto(created);
    },
  );

  // ---------------------------------------------------------- approval (piece 2)

  app.post(
    '/ledger/ledgers/:id/submit',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['product-ledger'],
        summary: 'Submit the latest draft version for dual-party approval.',
        params: IdParams,
        response: { 200: BudgetLedgerDetailSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const ledger = await loadLedger(tx, orgId, request.params.id, true);
        const versions = await versionsOf(tx, orgId, ledger.id);
        const version = versions[versions.length - 1];
        if (!version) throw problem('not_found', 'That ledger has no versions.');
        if (version.status !== 'draft') {
          throw problem('conflict', `Version ${version.versionNumber} is ${version.status.replace('_', ' ')}, not a draft.`);
        }
        const lines = await linesOf(tx, orgId, version.id);
        if (!lines.length) {
          throw problem('validation_failed', 'Add at least one budget line before submitting for approval.');
        }
        await tx
          .update(budgetVersions)
          .set({ status: 'pending_approval', revision: version.revision + 1, updatedAt: new Date() })
          .where(and(eq(budgetVersions.orgId, orgId), eq(budgetVersions.id, version.id)));
        await auditRequest(request, tx, {
          orgId,
          action: 'ledger.version_submitted',
          resourceType: 'budget_ledger',
          resourceId: ledger.id,
          before: { versionNumber: version.versionNumber, status: 'draft' },
          after: { versionNumber: version.versionNumber, status: 'pending_approval' },
        });
        return detailFor(request, tx, orgId, ledger);
      });
    },
  );

  app.post(
    '/ledger/ledgers/:id/withdraw',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['product-ledger'],
        summary: 'Withdraw a pending version back to draft (recorded approvals for it are cleared).',
        params: IdParams,
        response: { 200: BudgetLedgerDetailSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const ledger = await loadLedger(tx, orgId, request.params.id, true);
        const versions = await versionsOf(tx, orgId, ledger.id);
        const version = versions[versions.length - 1];
        if (!version) throw problem('not_found', 'That ledger has no versions.');
        if (version.status !== 'pending_approval') {
          throw problem('conflict', `Version ${version.versionNumber} is not awaiting approval.`);
        }
        await tx
          .delete(budgetApprovals)
          .where(and(eq(budgetApprovals.orgId, orgId), eq(budgetApprovals.versionId, version.id)));
        await tx
          .update(budgetVersions)
          .set({ status: 'draft', revision: version.revision + 1, updatedAt: new Date() })
          .where(and(eq(budgetVersions.orgId, orgId), eq(budgetVersions.id, version.id)));
        await auditRequest(request, tx, {
          orgId,
          action: 'ledger.version_withdrawn',
          resourceType: 'budget_ledger',
          resourceId: ledger.id,
          before: { versionNumber: version.versionNumber, status: 'pending_approval' },
          after: { versionNumber: version.versionNumber, status: 'draft' },
        });
        return detailFor(request, tx, orgId, ledger);
      });
    },
  );

  app.post(
    '/ledger/ledgers/:id/approve',
    {
      config: { permission: APPROVE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['product-ledger'],
        summary:
          'Record one party approval (builder or customer) by typed-name attestation. When both parties have approved the same content, the version locks as the baseline (or supersedes the previous approved version).',
        params: IdParams,
        body: ApproveBudgetVersionRequestSchema,
        response: { 200: BudgetApprovalResultSchema },
      },
    },
    async (request) => {
      const { orgId, userId } = requireOrg(request);
      const body = request.body;
      return tenantTx(request, async (tx) => {
        const ledger = await loadLedger(tx, orgId, request.params.id, true);
        const versions = await versionsOf(tx, orgId, ledger.id);
        const version = versions[versions.length - 1];
        if (!version) throw problem('not_found', 'That ledger has no versions.');
        if (version.status !== 'pending_approval') {
          throw problem(
            'conflict',
            `Version ${version.versionNumber} is ${version.status.replace('_', ' ')}. Submit it for approval first.`,
          );
        }
        if (!typedSignatureMatches(body.signerName, body.typedSignature)) {
          throw problem('validation_failed', 'The typed signature must match the signer name exactly.');
        }
        const lines = await linesOf(tx, orgId, version.id);
        const hash = budgetVersionHash({
          ledgerId: ledger.id,
          versionNumber: version.versionNumber,
          currency: ledger.currency,
          lines: lines.map((l) => ({
            costCode: l.costCode,
            division: l.division,
            trade: l.trade,
            label: l.label,
            kind: l.kind,
            quantity: qty(l.quantity),
            unit: l.unit,
            unitPriceMinor: l.unitPriceMinor,
            amountMinor: l.amountMinor,
          })),
        });
        const existing = await tx
          .select()
          .from(budgetApprovals)
          .where(and(eq(budgetApprovals.orgId, orgId), eq(budgetApprovals.versionId, version.id)));
        const mine = existing.find((a) => a.party === body.party);
        if (mine && mine.documentSha256 === hash) {
          throw problem('conflict', `The ${body.party} party has already approved version ${version.versionNumber}.`);
        }
        if (mine) {
          // Content changed since that approval (withdraw + edit + resubmit): replace it.
          await tx
            .delete(budgetApprovals)
            .where(and(eq(budgetApprovals.orgId, orgId), eq(budgetApprovals.id, mine.id)));
        }
        const [approval] = await tx
          .insert(budgetApprovals)
          .values({
            orgId,
            ledgerId: ledger.id,
            versionId: version.id,
            party: body.party,
            signerName: body.signerName,
            documentSha256: hash,
            method: 'typed_name_attestation',
            recordedByUserId: userId,
          })
          .returning();
        if (!approval) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'ledger.version_party_approved',
          resourceType: 'budget_ledger',
          resourceId: ledger.id,
          after: { versionNumber: version.versionNumber, party: body.party, signerName: body.signerName },
        });

        const all = [...existing.filter((a) => a.id !== mine?.id), approval];
        const bothApproved =
          all.some((a) => a.party === 'builder' && a.documentSha256 === hash) &&
          all.some((a) => a.party === 'customer' && a.documentSha256 === hash);
        let locked = false;
        let finalVersion = version;
        let finalLedger = ledger;
        if (bothApproved) {
          const totals = versionTotals(lines.map((l) => ({ amountMinor: l.amountMinor })));
          const now = new Date();
          const [updatedVersion] = await tx
            .update(budgetVersions)
            .set({
              status: 'approved',
              totalMinor: totals.totalMinor,
              unpricedLineCount: totals.unpricedLineCount,
              frozenAt: now,
              revision: version.revision + 1,
              updatedAt: now,
            })
            .where(and(eq(budgetVersions.orgId, orgId), eq(budgetVersions.id, version.id)))
            .returning();
          if (!updatedVersion) throw problem('internal');
          finalVersion = updatedVersion;
          // Supersede any previously approved version (it stays readable).
          for (const v of versions) {
            if (v.status === 'approved' && v.id !== version.id) {
              await tx
                .update(budgetVersions)
                .set({ status: 'superseded', revision: v.revision + 1, updatedAt: now })
                .where(and(eq(budgetVersions.orgId, orgId), eq(budgetVersions.id, v.id)));
            }
          }
          if (!ledger.baselineVersionId) {
            const [updatedLedger] = await tx
              .update(budgetLedgers)
              .set({
                status: 'locked',
                baselineVersionId: version.id,
                revision: ledger.revision + 1,
                updatedAt: now,
              })
              .where(and(eq(budgetLedgers.orgId, orgId), eq(budgetLedgers.id, ledger.id)))
              .returning();
            if (!updatedLedger) throw problem('internal');
            finalLedger = updatedLedger;
            locked = true;
          }
          await auditRequest(request, tx, {
            orgId,
            action: 'ledger.version_approved',
            resourceType: 'budget_ledger',
            resourceId: ledger.id,
            after: {
              versionNumber: version.versionNumber,
              totalMinor: totals.totalMinor,
              unpricedLineCount: totals.unpricedLineCount,
              baseline: locked,
            },
          });
        }
        const numbers = await coNumbers(tx, orgId, versions);
        return {
          ledger: await ledgerDto(tx, orgId, finalLedger),
          version: versionDto(
            finalVersion,
            lines,
            finalVersion.changeOrderId ? (numbers.get(finalVersion.changeOrderId) ?? null) : null,
          ),
          approvals: all.map(approvalDto),
          locked,
        };
      });
    },
  );

  // ---------------------------------------------------------- change orders (piece 3)

  app.get(
    '/ledger/ledgers/:id/change-orders',
    {
      config: { permission: READ },
      schema: {
        tags: ['product-ledger'],
        summary: 'Change orders on this job with their ledger adjustments and applied state.',
        params: IdParams,
        response: { 200: LedgerChangeOrderListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const ledger = await loadLedger(tx, orgId, request.params.id);
        const rows = await tx
          .select()
          .from(changeOrders)
          .where(and(eq(changeOrders.orgId, orgId), eq(changeOrders.jobId, ledger.jobId)))
          .orderBy(desc(changeOrders.createdAt))
          .limit(200);
        const versions = await versionsOf(tx, orgId, ledger.id);
        const appliedByCo = new Map(
          versions.filter((v) => v.changeOrderId).map((v) => [v.changeOrderId as string, v]),
        );
        return { items: rows.map((r) => coDto(r, appliedByCo.get(r.id) ?? null)) };
      });
    },
  );

  app.post(
    '/ledger/ledgers/:id/change-orders',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['product-ledger'],
        summary:
          'Create a formal change order with budget-line adjustments (same change-order machinery: send and sign it there, then apply it here).',
        params: IdParams,
        body: CreateLedgerChangeOrderRequestSchema,
        response: { 201: LedgerChangeOrderSchema },
      },
    },
    async (request, reply) => {
      assertCan(request, 'change_order:write' as never);
      const { orgId } = requireOrg(request);
      const body = request.body;
      const created = await tenantTx(request, async (tx) => {
        const ledger = await loadLedger(tx, orgId, request.params.id, true);
        const versions = await versionsOf(tx, orgId, ledger.id);
        const base = versions.filter((v) => v.status === 'approved').pop() ?? versions[versions.length - 1];
        const baseLines = base ? await linesOf(tx, orgId, base.id) : [];
        const delta = adjustmentsDelta(
          baseLines.map((l) => ({
            costCode: l.costCode,
            amountMinor: l.amountMinor,
            quantity: qty(l.quantity),
            unitPriceMinor: l.unitPriceMinor,
          })),
          body.adjustments,
        );
        let number = body.number;
        if (!number) {
          const existing = await tx
            .select({ id: changeOrders.id })
            .from(changeOrders)
            .where(and(eq(changeOrders.orgId, orgId), eq(changeOrders.jobId, ledger.jobId)));
          number = `CO-${String(existing.length + 1).padStart(3, '0')}`;
        }
        const [co] = await tx
          .insert(changeOrders)
          .values({
            orgId,
            jobId: ledger.jobId,
            number,
            title: body.title,
            reason: body.reason,
            lines: body.adjustments,
            amountDeltaMinor: delta,
            scheduleImpactDays: body.scheduleImpactDays,
            status: 'draft',
          })
          .returning();
        if (!co) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'change_order.created',
          resourceType: 'change_order',
          resourceId: co.id,
          after: { number: co.number, amountDeltaMinor: co.amountDeltaMinor, viaLedgerId: ledger.id },
        });
        await auditRequest(request, tx, {
          orgId,
          action: 'ledger.change_order_created',
          resourceType: 'budget_ledger',
          resourceId: ledger.id,
          after: { changeOrderId: co.id, number: co.number, amountDeltaMinor: delta, adjustments: body.adjustments.length },
        });
        return co;
      });
      reply.code(201);
      return coDto(created, null);
    },
  );

  app.post(
    '/ledger/ledgers/:id/change-orders/:coId/apply',
    {
      config: { permission: WRITE, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['product-ledger'],
        summary:
          'Apply an accepted change order: creates the next budget version from the current approved version plus the adjustments. Idempotent per change order.',
        params: ApplyParams,
        response: { 200: ApplyChangeOrderResultSchema },
      },
    },
    async (request) => {
      const { orgId, userId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const ledger = await loadLedger(tx, orgId, request.params.id, true);
        const [co] = await tx
          .select()
          .from(changeOrders)
          .where(and(eq(changeOrders.orgId, orgId), eq(changeOrders.id, request.params.coId)))
          .limit(1);
        if (!co) throw problem('not_found', 'That change order is not in this company.');
        if (co.jobId !== ledger.jobId) {
          throw problem('validation_failed', 'That change order belongs to a different job.');
        }
        const versions = await versionsOf(tx, orgId, ledger.id);
        const already = versions.find((v) => v.changeOrderId === co.id);
        if (already) {
          const lines = await linesOf(tx, orgId, already.id);
          return {
            version: versionDto(already, lines, co.number),
            lines: lines.map(lineDto),
            created: false,
          };
        }
        if (co.status !== 'accepted') {
          throw problem(
            'conflict',
            `Change order ${co.number} is ${co.status.replace(/_/g, ' ')}. It must be signed and accepted before it can change the budget.`,
          );
        }
        const parsed = z.array(LedgerChangeOrderAdjustmentSchema).safeParse(co.lines);
        if (!parsed.success || !parsed.data.length) {
          throw problem(
            'validation_failed',
            `Change order ${co.number} has no budget-line adjustments, so there is nothing to apply to the ledger.`,
          );
        }
        const approved = versions.filter((v) => v.status === 'approved').pop();
        if (!approved) {
          throw problem('conflict', 'Approve a baseline budget version before applying change orders.');
        }
        const baseLines = await linesOf(tx, orgId, approved.id);
        const result = applyAdjustments(baseLines.map(lineInput), parsed.data);
        if (!result.ok) throw problem('validation_failed', result.reason);
        const nextNumber = (versions[versions.length - 1]?.versionNumber ?? 0) + 1;
        const [version] = await tx
          .insert(budgetVersions)
          .values({
            orgId,
            ledgerId: ledger.id,
            versionNumber: nextNumber,
            changeOrderId: co.id,
            note: `From change order ${co.number}: ${co.title}`,
            createdByUserId: userId,
          })
          .returning();
        if (!version) throw problem('internal');
        const inserted = await insertLines(
          tx,
          orgId,
          ledger.id,
          version.id,
          result.lines.map((l) => ({
            ...l,
            sourceId: l.sourceType === 'change_order' ? co.id : l.sourceId,
          })),
        );
        await auditRequest(request, tx, {
          orgId,
          action: 'ledger.change_order_applied',
          resourceType: 'budget_ledger',
          resourceId: ledger.id,
          after: {
            changeOrderId: co.id,
            number: co.number,
            newVersionNumber: nextNumber,
            totalDeltaMinor: result.totalDeltaMinor,
          },
        });
        return {
          version: versionDto(version, inserted, co.number),
          lines: inserted.map(lineDto),
          created: true,
        };
      });
    },
  );

  // ---------------------------------------------------------- plan changes (piece 4)

  app.get(
    '/ledger/ledgers/:id/plan-changes',
    {
      config: { permission: READ },
      schema: {
        tags: ['product-ledger'],
        summary:
          'Plan-update prompts: takeoff quantities that changed since the budget line was set, and newer estimate revisions. The budget is never auto-adjusted.',
        params: IdParams,
        response: { 200: PlanChangesResultSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const ledger = await loadLedger(tx, orgId, request.params.id);
        const versions = await versionsOf(tx, orgId, ledger.id);
        const version = versions.filter((v) => v.status === 'approved').pop() ?? versions[versions.length - 1];
        const lines = version ? await linesOf(tx, orgId, version.id) : [];
        const measurements = await measurementsFor(tx, orgId, lines);
        const changes = planChanges(
          lines.map((l) => ({
            id: l.id,
            costCode: l.costCode,
            label: l.label,
            quantity: qty(l.quantity),
            unit: l.unit,
            unitPriceMinor: l.unitPriceMinor,
            sourceType: l.sourceType,
            sourceId: l.sourceId,
          })),
          measurements,
        );

        let estimateUpdate: {
          estimateId: string;
          estimateNumber: string;
          seededRevisionNumber: number | null;
          currentRevisionNumber: number;
          seededTotalMinor: number | null;
          currentTotalMinor: number;
        } | null = null;
        if (ledger.estimateId && ledger.estimateRevisionId) {
          const [estimate] = await tx
            .select()
            .from(estimates)
            .where(and(eq(estimates.orgId, orgId), eq(estimates.id, ledger.estimateId)))
            .limit(1);
          if (estimate?.currentRevisionId && estimate.currentRevisionId !== ledger.estimateRevisionId) {
            const [seeded] = await tx
              .select()
              .from(estimateRevisions)
              .where(and(eq(estimateRevisions.orgId, orgId), eq(estimateRevisions.id, ledger.estimateRevisionId)))
              .limit(1);
            const [current] = await tx
              .select()
              .from(estimateRevisions)
              .where(and(eq(estimateRevisions.orgId, orgId), eq(estimateRevisions.id, estimate.currentRevisionId)))
              .limit(1);
            if (current) {
              estimateUpdate = {
                estimateId: estimate.id,
                estimateNumber: estimate.number,
                seededRevisionNumber: seeded?.revisionNumber ?? null,
                currentRevisionNumber: current.revisionNumber,
                seededTotalMinor: seeded?.totalMinor ?? null,
                currentTotalMinor: current.totalMinor,
              };
            }
          }
        }

        const prompts: string[] = [];
        for (const c of changes) {
          if (c.state === 'quantity_changed') {
            prompts.push(
              `Plan quantity changed on ${c.costCode} "${c.label}": budgeted ${c.budgetedQuantity ?? '—'} ${c.unit ?? ''}, now ${c.currentQuantity} ${c.unit ?? ''}. Create a change order to update the budget.`,
            );
          } else if (c.state === 'measurement_inactive') {
            prompts.push(
              `The plan measurement behind ${c.costCode} "${c.label}" is no longer active. Review the line before the next change order.`,
            );
          } else {
            prompts.push(
              `The plan measurement behind ${c.costCode} "${c.label}" has no measurable quantity now (sheet may need recalibration). The budgeted quantity is unchanged.`,
            );
          }
        }
        if (estimateUpdate) {
          prompts.push(
            `Estimate ${estimateUpdate.estimateNumber} moved from revision ${estimateUpdate.seededRevisionNumber ?? '—'} to revision ${estimateUpdate.currentRevisionNumber}. Review the differences and use a change order if the budget should follow.`,
          );
        }
        return { changes, estimateUpdate, prompts };
      });
    },
  );

  // ---------------------------------------------------------- recompute (piece 6)

  app.post(
    '/ledger/ledgers/:id/recompute',
    {
      config: { permission: READ, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['product-ledger'],
        summary:
          'Recompute line costs from stored quantities with entered unit-cost overrides (preview, or apply on an open draft). Locked baselines preview only.',
        params: IdParams,
        body: RecomputeBudgetRequestSchema,
        response: { 200: RecomputeBudgetResultSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const body = request.body;
      if (body.apply) assertCan(request, WRITE as never);
      return tenantTx(request, async (tx) => {
        const ledger = await loadLedger(tx, orgId, request.params.id, body.apply);
        const versions = await versionsOf(tx, orgId, ledger.id);
        const version = versions[versions.length - 1];
        if (!version) throw problem('not_found', 'That ledger has no versions.');
        const lines = await linesOf(tx, orgId, version.id);
        const measurements = await measurementsFor(tx, orgId, lines);
        const results = recomputeLines(
          lines.map((l) => ({
            id: l.id,
            costCode: l.costCode,
            label: l.label,
            quantity: qty(l.quantity),
            unitPriceMinor: l.unitPriceMinor,
            amountMinor: l.amountMinor,
            sourceType: l.sourceType,
            sourceId: l.sourceId,
            confidence: l.confidence,
          })),
          body.overrides,
          measurements,
          body.refreshQuantities,
        );
        const beforeTotals = versionTotals(results.map((r) => ({ amountMinor: r.before.amountMinor })));
        const afterTotals = versionTotals(results.map((r) => ({ amountMinor: r.after.amountMinor })));
        const notes: string[] = [];
        let applied = false;
        if (body.apply) {
          assertEditable(ledger, version);
          const byId = new Map(lines.map((l) => [l.id, l]));
          for (const r of results) {
            if (!r.changed) continue;
            const line = byId.get(r.lineId);
            if (!line) continue;
            await tx
              .update(budgetLines)
              .set({
                quantity: r.after.quantity === null ? null : String(r.after.quantity),
                unitPriceMinor: r.after.unitPriceMinor,
                amountMinor: r.after.amountMinor,
                confidence: r.after.confidence,
                revision: line.revision + 1,
                updatedAt: new Date(),
              })
              .where(and(eq(budgetLines.orgId, orgId), eq(budgetLines.id, line.id)));
          }
          applied = true;
          await auditRequest(request, tx, {
            orgId,
            action: 'ledger.recomputed',
            resourceType: 'budget_ledger',
            resourceId: ledger.id,
            before: { totalMinor: beforeTotals.totalMinor },
            after: {
              totalMinor: afterTotals.totalMinor,
              changedLines: results.filter((r) => r.changed).length,
              overrides: body.overrides.length,
              refreshQuantities: body.refreshQuantities,
            },
          });
        } else if (ledger.status === 'locked') {
          notes.push('Preview only: the baseline is locked, so recomputed amounts cannot be applied directly. Use a change order.');
        }
        if (afterTotals.unpricedLineCount > 0) {
          notes.push(`${afterTotals.unpricedLineCount} line(s) still have no price — the total covers priced lines only.`);
        }
        return {
          applied,
          lines: results,
          beforeTotalMinor: beforeTotals.totalMinor,
          afterTotalMinor: afterTotals.totalMinor,
          unpricedLineCount: afterTotals.unpricedLineCount,
          notes,
        };
      });
    },
  );

  // ---------------------------------------------------------- export + trail (piece 5)

  app.get(
    '/ledger/ledgers/:id/versions/:versionId/export',
    {
      config: { permission: READ, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['product-ledger'],
        summary: 'Export one budget version as CSV text or a PDF, labeled with version and approval state.',
        params: ExportParams,
        querystring: z.object({ format: z.enum(['csv', 'pdf']).default('csv') }),
        response: { 200: BudgetExportSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const format = request.query.format;
      return tenantTx(request, async (tx) => {
        const ledger = await loadLedger(tx, orgId, request.params.id);
        const [version] = await tx
          .select()
          .from(budgetVersions)
          .where(
            and(
              eq(budgetVersions.orgId, orgId),
              eq(budgetVersions.id, request.params.versionId),
              eq(budgetVersions.ledgerId, ledger.id),
            ),
          )
          .limit(1);
        if (!version) throw problem('not_found', 'That budget version is not on this ledger.');
        const job = await loadJob(tx, orgId, ledger.jobId);
        const lines = await linesOf(tx, orgId, version.id);
        const approvals = await tx
          .select()
          .from(budgetApprovals)
          .where(and(eq(budgetApprovals.orgId, orgId), eq(budgetApprovals.versionId, version.id)))
          .orderBy(asc(budgetApprovals.approvedAt));
        const exportedAt = new Date().toISOString();
        const base = `budget-${job.number}-v${version.versionNumber}`;
        if (format === 'csv') {
          return {
            format: 'csv' as const,
            filename: `${base}.csv`,
            csv: buildLedgerCsv({
              ledgerLabel: ledger.label,
              jobNumber: job.number,
              jobTitle: job.title,
              versionNumber: version.versionNumber,
              versionStatus: version.status,
              currency: ledger.currency,
              exportedAt,
              approvals: approvals.map((a) => ({
                party: a.party,
                signerName: a.signerName,
                approvedAt: a.approvedAt.toISOString(),
              })),
              lines: lines.map((l) => ({
                costCode: l.costCode,
                division: l.division,
                trade: l.trade,
                label: l.label,
                kind: l.kind,
                quantity: qty(l.quantity),
                unit: l.unit,
                unitPriceMinor: l.unitPriceMinor,
                amountMinor: l.amountMinor,
                sourceType: l.sourceType,
                confidence: l.confidence,
              })),
            }),
          };
        }
        const [org] = await tx
          .select({ name: organizations.displayName })
          .from(organizations)
          .where(eq(organizations.id, orgId))
          .limit(1);
        const totals = versionTotals(lines.map((l) => ({ amountMinor: l.amountMinor })));
        const snapshot: BudgetLedgerSnapshot = {
          kind: 'budget_ledger',
          meta: {
            documentId: `BL-${job.number}-V${version.versionNumber}`,
            revision: version.versionNumber,
            issuedAt: exportedAt,
            organization: { name: org?.name ?? 'Contractor' },
            productName: 'Field Pro',
          },
          jobNumber: job.number,
          jobTitle: job.title,
          ledgerLabel: ledger.label,
          versionNumber: version.versionNumber,
          versionStatus: version.status,
          currency: ledger.currency,
          lines: lines.map((l) => ({
            costCode: l.costCode,
            division: l.division,
            trade: l.trade,
            label: l.label,
            kind: l.kind,
            quantity: qty(l.quantity),
            unit: l.unit,
            unitPriceMinor: l.unitPriceMinor,
            amountMinor: l.amountMinor,
            sourceType: l.sourceType,
            confidence: l.confidence,
          })),
          totalMinor: totals.totalMinor,
          unpricedLineCount: totals.unpricedLineCount,
          approvals: approvals.map((a) => ({
            party: a.party,
            signerName: a.signerName,
            approvedAt: a.approvedAt.toISOString(),
          })),
        };
        const rendered = await renderToBuffer(snapshot);
        return {
          format: 'pdf' as const,
          filename: `${base}.pdf`,
          contentBase64: rendered.buffer.toString('base64'),
          sha256Hex: rendered.sha256,
          pages: rendered.pageCount,
        };
      });
    },
  );

  // ---------------------------------------------------------- pickers

  app.get(
    '/ledger/jobs/:jobId/estimates',
    {
      config: { permission: READ },
      schema: {
        tags: ['product-ledger'],
        summary: 'Estimates on a job, offered when creating a ledger.',
        params: z.object({ jobId: z.uuid() }),
        response: { 200: LedgerEstimateOptionListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        await loadJob(tx, orgId, request.params.jobId);
        const rows = await tx
          .select()
          .from(estimates)
          .where(and(eq(estimates.orgId, orgId), eq(estimates.jobId, request.params.jobId)))
          .orderBy(desc(estimates.createdAt))
          .limit(100);
        const items = [];
        for (const e of rows) {
          let currentRevisionNumber: number | null = null;
          let currentRevisionTotalMinor: number | null = null;
          if (e.currentRevisionId) {
            const [rev] = await tx
              .select()
              .from(estimateRevisions)
              .where(and(eq(estimateRevisions.orgId, orgId), eq(estimateRevisions.id, e.currentRevisionId)))
              .limit(1);
            currentRevisionNumber = rev?.revisionNumber ?? null;
            currentRevisionTotalMinor = rev?.totalMinor ?? null;
          }
          items.push({
            id: e.id,
            number: e.number,
            status: e.status,
            currentRevisionNumber,
            currentRevisionTotalMinor,
          });
        }
        return { items };
      });
    },
  );

  app.get(
    '/ledger/ledgers/:id/measurements',
    {
      config: { permission: READ },
      schema: {
        tags: ['product-ledger'],
        summary: 'Active plan-takeoff measurements on this ledger\u2019s linked project.',
        params: IdParams,
        response: { 200: LedgerMeasurementOptionListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const ledger = await loadLedger(tx, orgId, request.params.id);
        if (!ledger.takeoffProjectId) return { items: [] };
        const rows = await tx
          .select()
          .from(planTakeoffMeasurements)
          .where(
            and(
              eq(planTakeoffMeasurements.orgId, orgId),
              eq(planTakeoffMeasurements.projectId, ledger.takeoffProjectId),
              eq(planTakeoffMeasurements.status, 'active'),
            ),
          )
          .orderBy(asc(planTakeoffMeasurements.createdAt))
          .limit(500);
        return {
          items: rows.map((r) => ({
            id: r.id,
            label: r.label,
            kind: r.kind,
            trade: r.trade,
            quantity: r.quantity,
            unit: r.unit,
          })),
        };
      });
    },
  );

  app.get(
    '/ledger/ledgers/:id/trail',
    {
      config: { permission: READ },
      schema: {
        tags: ['product-ledger'],
        summary: 'Audit trail for one ledger: who changed what, when, with before/after.',
        params: IdParams,
        response: { 200: LedgerTrailSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const ledger = await loadLedger(tx, orgId, request.params.id);
        const rows = await tx
          .select()
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.orgId, orgId),
              eq(auditEvents.resourceType, 'budget_ledger'),
              eq(auditEvents.resourceId, ledger.id),
            ),
          )
          .orderBy(desc(auditEvents.occurredAt))
          .limit(200);
        return {
          items: rows.map((r) => ({
            id: r.id,
            occurredAt: r.occurredAt.toISOString(),
            action: r.action,
            actorLabel: r.actorLabel,
            actorUserId: r.actorUserId,
            before: r.before ?? null,
            after: r.after ?? null,
            reason: r.reason,
          })),
        };
      });
    },
  );
};

/** Shared detail assembly for submit/withdraw responses. */
async function detailFor(
  _request: unknown,
  tx: Tx,
  orgId: string,
  ledger: LedgerRow,
) {
  const versions = await versionsOf(tx, orgId, ledger.id);
  const numbers = await coNumbers(tx, orgId, versions);
  const versionDtos = [];
  for (const v of versions) {
    versionDtos.push(
      versionDto(v, await linesOf(tx, orgId, v.id), v.changeOrderId ? (numbers.get(v.changeOrderId) ?? null) : null),
    );
  }
  const approvals = await tx
    .select()
    .from(budgetApprovals)
    .where(and(eq(budgetApprovals.orgId, orgId), eq(budgetApprovals.ledgerId, ledger.id)))
    .orderBy(asc(budgetApprovals.approvedAt));
  const latest = versions[versions.length - 1];
  const lines = latest ? await linesOf(tx, orgId, latest.id) : [];
  const linesLocked = ledger.status === 'locked' || (latest ? latest.status !== 'draft' : false);
  return {
    ledger: await ledgerDto(tx, orgId, ledger),
    versions: versionDtos,
    approvals: approvals.map(approvalDto),
    lines: lines.map(lineDto),
    linesLocked,
    linesLockedReason: linesLocked
      ? ledger.status === 'locked'
        ? LOCKED_REASON
        : `Version ${latest?.versionNumber} is ${latest?.status.replace('_', ' ')} and cannot be edited.`
      : null,
  };
}

export default productLedgerModule;
