import { createHash } from 'node:crypto';
import {
  IssueReviewedRfq,
  PrepareReviewedRfq,
  ReviewedRfqCostCode,
  ReviewedRfqDocument,
  ReviewedRfqDraft,
  ReviewedRfqOptions,
} from '@fieldline/contracts';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseBidPackages as packages } from '../../db/schema/enterpriseBidding';
import {
  enterpriseDocumentReviews as reviews,
  enterpriseDocumentSets as sets,
  enterpriseDocumentVersions as versions,
} from '../../db/schema/enterpriseDocuments';
import { enterprisePurchaseCostCodes as codes } from '../../db/schema/enterprisePurchasing';
import {
  enterpriseBidScopeTemplates as templates,
  enterpriseReviewedRfqs as drafts,
  enterpriseReviewedRfqIssues as issues,
} from '../../db/schema/enterpriseReviewedRfq';
import { organizations } from '../../db/schema/orgs';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { audit, checkEnabled, checkProject } from './access';
import { getPackage } from './bidding';
import { currentRfqTemplateChoice, rfqTemplateDto } from './rfqScopeTemplates';

const path = '/enterprise/projects/:projectId/reviewed-rfqs';
const params = z.object({ projectId: z.uuid() });
const packageParams = params.extend({ packageId: z.uuid() });
const tags = ['enterprise'];
const cache = 'private, no-store';
const write = {
  permission: 'org:settings_update',
  rateLimit: { max: 25, timeWindow: '1 minute' },
} as const;
type Scope = { orgId: string; projectId: string };
type Draft = typeof drafts.$inferSelect;
type Issue = typeof issues.$inferSelect;

function draftScope({ orgId, projectId }: Scope) {
  return and(eq(drafts.orgId, orgId), eq(drafts.projectId, projectId));
}
function packageScope({ orgId, projectId }: Scope) {
  return and(eq(packages.orgId, orgId), eq(packages.projectId, projectId));
}
function templateGuard(tx: Tx, orgId: string) {
  return tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${'enterprise-rfq-templates:' + orgId}, 0))`,
  );
}
function hash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function dto({
  row,
  packageRevision,
  issue,
}: {
  row: Draft;
  packageRevision: number;
  issue: Issue | null;
}) {
  return ReviewedRfqDraft.parse({
    ...row,
    packageRevision,
    preparedAt: row.preparedAt.toISOString(),
    dueAt: row.dueAt.toISOString(),
    issue: issue
      ? {
          id: issue.id,
          issuedAt: issue.issuedAt.toISOString(),
          reason: issue.reason,
          packageRevision: issue.packageRevision,
        }
      : null,
  });
}

function documentChoices(tx: Tx, scope: Scope, selected?: string[]) {
  return tx
    .select({
      versionId: versions.id,
      documentSetId: sets.id,
      category: sets.category,
      version: versions.version,
      title: sets.title,
      filename: versions.filename,
      sha256: versions.sha256Hex,
    })
    .from(versions)
    .innerJoin(
      sets,
      and(
        eq(sets.orgId, versions.orgId),
        eq(sets.projectId, versions.projectId),
        eq(sets.id, versions.documentSetId),
      ),
    )
    .innerJoin(
      reviews,
      and(
        eq(reviews.orgId, versions.orgId),
        eq(reviews.projectId, versions.projectId),
        eq(reviews.versionId, versions.id),
        eq(reviews.decision, 'approved'),
      ),
    )
    .where(
      and(
        eq(versions.orgId, scope.orgId),
        eq(versions.projectId, scope.projectId),
        eq(versions.scanStatus, 'clean'),
        inArray(sets.category, ['plans', 'specifications']),
        selected ? inArray(versions.id, selected) : undefined,
      ),
    )
    .orderBy(desc(versions.createdAt), desc(versions.id))
    .limit(selected?.length ?? 100);
}
function costChoices(tx: Tx, scope: Scope, selected?: string[]) {
  return tx
    .select({ id: codes.id, code: codes.code, label: codes.label })
    .from(codes)
    .where(
      and(
        eq(codes.orgId, scope.orgId),
        eq(codes.projectId, scope.projectId),
        selected ? inArray(codes.id, selected) : undefined,
      ),
    )
    .orderBy(asc(codes.code), asc(codes.id));
}
function receipts(tx: Tx, scope: Scope, filter?: SQL) {
  return tx
    .select({ row: drafts, packageRevision: packages.revision, issue: issues })
    .from(drafts)
    .innerJoin(
      packages,
      and(
        eq(packages.orgId, drafts.orgId),
        eq(packages.projectId, drafts.projectId),
        eq(packages.id, drafts.packageId),
      ),
    )
    .leftJoin(
      issues,
      and(
        eq(issues.orgId, drafts.orgId),
        eq(issues.projectId, drafts.projectId),
        eq(issues.packageId, drafts.packageId),
      ),
    )
    .where(and(draftScope(scope), filter));
}

const reviewedRfqs: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path + '/options',
    { config: write, schema: { tags, params, response: { 200: ReviewedRfqOptions } } },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        const [allowedTemplates, documents, costCodes] = await Promise.all([
          currentRfqTemplateChoice(tx, orgId),
          documentChoices(tx, scope),
          costChoices(tx, scope),
        ]);
        return {
          templates: allowedTemplates.map(rfqTemplateDto),
          documents: documents.map((entry) => ReviewedRfqDocument.parse(entry)),
          costCodes,
        };
      });
      return reply.header('cache-control', cache).send(result);
    },
  );
  app.get(
    path,
    {
      config: { permission: 'job:read' },
      schema: { tags, params, response: { 200: z.object({ items: z.array(ReviewedRfqDraft) }) } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const rows = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        return receipts(tx, scope)
          .orderBy(desc(drafts.preparedAt), desc(drafts.packageId))
          .limit(100);
      });
      return reply.header('cache-control', cache).send({ items: rows.map(dto) });
    },
  );
  app.post(
    path,
    {
      config: write,
      schema: {
        tags,
        params,
        body: PrepareReviewedRfq,
        response: { 200: ReviewedRfqDraft, 201: ReviewedRfqDraft },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const { allowAlternates = false, siteVisitRequired = false, autoRemind = true, ...input } = request.body;
      const dueAt = new Date(input.dueAt);
      const requestHash = hash({
        ...input,
        dueAt: dueAt.toISOString(),
        planRevisionIds: [...input.planRevisionIds].sort(),
        costCodeIds: [...input.costCodeIds].sort(),
        ...(allowAlternates && { allowAlternates }),
        ...(siteVisitRequired && { siteVisitRequired }),
        ...(!autoRemind && { autoRemind }),
      });
      const saved = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, true);
        const [previous] = await receipts(
          tx,
          scope,
          eq(drafts.clientRequestId, input.clientRequestId),
        );
        if (previous) {
          if (previous.row.preparedByUserId !== userId || previous.row.requestHash !== requestHash)
            throw problem('conflict', 'This request already prepared a different RFQ.');
          return { created: false, value: dto(previous) };
        }
        if (dueAt.getTime() <= Date.now())
          throw problem('validation_failed', 'Choose a future response deadline.');
        await templateGuard(tx, orgId);
        const [template] = await tx
          .select()
          .from(templates)
          .where(and(eq(templates.orgId, orgId), eq(templates.tradeId, input.tradeId)))
          .orderBy(desc(templates.revision))
          .limit(1);
        if (!template || template.id !== input.templateRevisionId)
          throw problem(
            'precondition_failed',
            'Choose the current approved template for the selected trade.',
          );
        const [documents, costCodes, [profile], [legacy]] = await Promise.all([
          documentChoices(tx, scope, input.planRevisionIds),
          costChoices(tx, scope, input.costCodeIds),
          tx
            .select({
              dueOn: sql<string>`(${dueAt.toISOString()}::timestamptz at time zone case when exists (
          select 1 from pg_catalog.pg_timezone_names where name = ${organizations.timezone}
        ) then ${organizations.timezone} else 'UTC' end)::date::text`,
            })
            .from(organizations)
            .where(eq(organizations.id, orgId)),
          tx
            .select({ id: packages.id })
            .from(packages)
            .where(and(packageScope(scope), eq(packages.clientRequestId, input.clientRequestId))),
        ]);
        if (!profile) throw problem('not_found');
        if (legacy) throw problem('conflict', 'This request already created a bid package.');
        if (documents.length !== input.planRevisionIds.length)
          throw problem(
            'validation_failed',
            'Choose scanned and approved plan or specification revisions from this project.',
          );
        if (costCodes.length !== input.costCodeIds.length)
          throw problem('validation_failed', 'Choose cost codes from this project.');
        const [base] = await tx
          .insert(packages)
          .values({
            ...scope,
            title: input.title,
            scope: input.scope,
            dueOn: profile.dueOn,
            clientRequestId: input.clientRequestId,
            createdByUserId: userId,
          })
          .returning();
        if (!base) throw problem('internal');
        const [row] = await tx
          .insert(drafts)
          .values({
            ...scope,
            packageId: base.id,
            title: input.title,
            scope: input.scope,
            dueAt,
            allowAlternates,
            siteVisitRequired,
            autoRemind,
            tradeId: template.tradeId,
            trade: template.trade,
            templateRevisionId: template.id,
            templateName: template.name,
            templateRevision: template.revision,
            templateScope: template.scope,
            documents: documents.map((entry) => ReviewedRfqDocument.parse(entry)),
            costCodes: costCodes.map((entry) => ReviewedRfqCostCode.parse(entry)),
            preparedByUserId: userId,
            clientRequestId: input.clientRequestId,
            requestHash,
          })
          .returning();
        if (!row) throw problem('internal');
        await audit(tx, orgId, userId, 'bid_package', base.id, 'bid.rfq_prepared', null, {
          templateRevisionId: template.id,
          planRevisionIds: input.planRevisionIds,
          costCodeIds: input.costCodeIds,
          dueAt,
          allowAlternates,
          siteVisitRequired,
          autoRemind,
        });
        await enqueue(tx, {
          orgId,
          task: 'bid.rfq_prepared',
          aggregateType: 'bid_package',
          aggregateId: base.id,
          payload: { projectId: scope.projectId, packageId: base.id },
          correlationId: request.id,
          jobKey: 'bid.rfq_prepared:' + base.id,
        });
        return { created: true, value: dto({ row, packageRevision: base.revision, issue: null }) };
      });
      setEtag(reply, saved.value.packageRevision);
      return reply
        .header('cache-control', cache)
        .code(saved.created ? 201 : 200)
        .send(saved.value);
    },
  );
  app.post(
    path + '/:packageId/issue',
    {
      config: write,
      schema: {
        tags,
        params: packageParams,
        body: IssueReviewedRfq,
        response: { 200: ReviewedRfqDraft, 201: ReviewedRfqDraft },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { projectId, packageId } = request.params;
      const scope = { orgId, projectId };
      const expected = parseIfMatch(request);
      const input = request.body;
      const requestHash = hash([expected, input]);
      const saved = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, projectId, true);
        const pack = await getPackage(tx, orgId, projectId, packageId, true);
        const [record] = await receipts(tx, scope, eq(drafts.packageId, packageId));
        if (!record) throw problem('not_found');
        if (record.issue) {
          if (
            record.issue.clientRequestId !== input.clientRequestId ||
            record.issue.requestHash !== requestHash ||
            record.issue.issuedByUserId !== userId
          )
            throw problem('conflict', 'This reviewed RFQ already has a frozen issue.');
          return { created: false, value: dto(record) };
        }
        assertRevision(pack.revision, expected);
        if (pack.status !== 'collecting')
          throw problem('conflict', 'This bid package has a final decision.');
        if (record.row.dueAt.getTime() <= Date.now())
          throw problem('conflict', 'This RFQ response deadline has passed.');
        const packageRevision = expected + 1;
        const [issue] = await tx
          .insert(issues)
          .values({
            ...scope,
            packageId,
            packageRevision,
            issuedByUserId: userId,
            requestHash,
            ...input,
          })
          .returning();
        if (!issue) throw problem('internal');
        await tx
          .update(packages)
          .set({ revision: packageRevision })
          .where(and(packageScope(scope), eq(packages.id, packageId)));
        await audit(tx, orgId, userId, 'bid_package', packageId, 'bid.rfq_issue_frozen', null, {
          issueId: issue.id,
          templateRevisionId: record.row.templateRevisionId,
          allowAlternates: record.row.allowAlternates,
          siteVisitRequired: record.row.siteVisitRequired,
          autoRemind: record.row.autoRemind,
          reason: input.reason,
        });
        await enqueue(tx, {
          orgId,
          task: 'bid.rfq_issue_frozen',
          aggregateType: 'bid_package',
          aggregateId: packageId,
          payload: { projectId, packageId, issueId: issue.id },
          correlationId: request.id,
          jobKey: 'bid.rfq_issue_frozen:' + issue.id,
        });
        return { created: true, value: dto({ ...record, packageRevision, issue }) };
      });
      setEtag(reply, saved.value.packageRevision);
      return reply
        .header('cache-control', cache)
        .code(saved.created ? 201 : 200)
        .send(saved.value);
    },
  );
};

export default reviewedRfqs;
