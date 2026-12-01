import { randomUUID } from 'node:crypto';
import { Logger, runOnce } from 'graphile-worker';
import sharp from 'sharp';
import { sha256Hex } from '@fieldline/pdf';
import { withPlanDocument } from '../../services/plan-pdf';
import { extractPlanGeometry } from '../../services/plan-geometry';
import { CAD_TAKEOFF_FIXTURE, CLASSIC_CAD_TAKEOFF_FIXTURE, CURVED_CAD_TAKEOFF_FIXTURE } from '../../../test/fixtures/takeoff-cad';
import { pdfFromContent, pdfFromPages } from '../../../test/fixtures/plan-pdf';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  call,
  createCompany,
  createTestContext,
  platformTestUrl,
  type Company,
  type TestContext,
  type TestSession,
} from '../../../test/helpers';
import { workerConnectionString } from '../../jobs/install';
import { buildTaskList } from '../../jobs/tasks';
import { createMailerClient } from '../../services/mailer-client';
import { purchaseSourceLineSnapshot } from './purchaseSourceLineSnapshot';

let ctx: TestContext;
const queue = '/v1/enterprise/change-orders';
const projectRoute = '/v1/enterprise/projects';

beforeAll(async () => {
  ctx = await createTestContext();
});

afterEach(async () => {
  const orgIds = [...ctx.tracked.orgIds];
  if (orgIds.length) {
    await ctx.owner.client.begin(async (sql) => {
      await sql`set local session_replication_role = replica`;
      await sql`delete from enterprise_suite.audit_events where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.change_pricing_revisions where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.change_orders where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.punch_items where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.finance_variance_rule_revisions where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.purchase_variance_decisions where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.purchase_variance_requests where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.finance_budget_approvals where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.finance_budget_lines where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.finance_budget_baselines where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.purchase_commitment_decisions where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.purchase_commitment_allocations where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.purchase_commitment_revisions where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.purchase_orders where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.purchase_cost_codes where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.bid_auto_purchase_policies where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.bid_approved_awards where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.bid_award_approvals where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.purchase_delivery_addresses where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.bid_quote_reviews where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.bid_quotes where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.bid_packages where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.daily_logs where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.schedule_template_applications where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.project_estimate_schedule_drafts where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.schedule_templates where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.schedule_baselines where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.schedule_tasks where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_raster_source_requests where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_raster_sources where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.document_reviews where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_markup_exports where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_comparison_notes where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.project_estimate_line_edits where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.project_estimate_transfer_mappings where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.project_estimate_transfers where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.project_estimate_lines where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.project_estimate_assembly_applications where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.estimate_assembly_revisions where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.project_estimate_proposal_approvals where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.sales_proposal_template_revisions where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.project_estimate_pricing_calculations where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.project_estimate_questionnaire_responses where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.project_estimate_questionnaires where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.media_homeowner_recipients where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.sales_estimate_template_revisions where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.project_estimate_revisions where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.project_estimates where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_measurement_reviews where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_condition_assignments where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_conditions where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_count_markers where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_count_sets where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_areas where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_lengths where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_categories where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_symbol_detection_revisions where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_calibration_change_requests where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_calibration_lock_revisions where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_calibrations where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_plan_sheets where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.takeoff_plan_sets where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.documents where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.document_sets where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.projects where org_id = any(${orgIds}::uuid[])`;
      await sql`delete from enterprise_suite.settings where org_id = any(${orgIds}::uuid[])`;
    });
  }
  await ctx.cleanup();
});

afterAll(async () => {
  await ctx?.close();
});

async function drainPurchaseEvents() {
  const handlers = buildTaskList({
    platformDb: ctx.platformDb.db,
    mail: ctx.mail,
    mailer: createMailerClient(null),
    config: ctx.config,
  });
  await runOnce({
    connectionString: workerConnectionString(platformTestUrl()),
    taskList: { 'cost.commitment_created': handlers['cost.commitment_created'] },
    noHandleSignals: true,
    logger: new Logger(() => () => {}),
  });
}

async function project(company: Company, name: string): Promise<string> {
  const enabled = await call(ctx, 'PUT', '/v1/enterprise/status', {
    as: company.owner,
    body: { enabled: true },
  });
  expect(enabled.statusCode, enabled.body).toBe(200);
  const created = await call(ctx, 'POST', projectRoute, {
    as: company.owner,
    body: { name, originalContractMinor: 100_000 },
  });
  expect(created.statusCode, created.body).toBe(201);
  return created.json().id;
}

async function approveScaleChange(
  path: string,
  input: object,
  revision: number,
  estimator: TestSession,
  lead: TestSession,
) {
  const request = await call(ctx, 'POST', path + '/change-requests', {
    as: estimator,
    headers: { 'if-match': '"' + revision + '"' },
    body: {
      input,
      reason: 'Update the checked reference dimension.',
      clientRequestId: randomUUID(),
    },
  });
  expect(request.statusCode, request.body).toBe(201);
  const decision = await call(
    ctx,
    'POST',
    path + '/change-requests/' + request.json().id + '/decide',
    {
      as: lead,
      headers: { 'if-match': '"1"' },
      body: { decision: 'approved', reason: 'Reviewed the proposed scale.' },
    },
  );
  expect(decision.statusCode, decision.body).toBe(200);
  return decision.json().appliedCalibrationId;
}

async function createOrder(company: Company, projectId: string, title: string): Promise<string> {
  const reply = await call(ctx, 'POST', projectRoute + '/' + projectId + '/change-orders', {
    as: company.owner,
    body: { number: 'PCO-01', title, description: 'New fixture scope', amountDeltaMinor: 24_000 },
  });
  expect(reply.statusCode, reply.body).toBe(201);
  return reply.json().id;
}

describe('Enterprise change orders', () => {
  it('paginates and filters tenant records and refuses cross-company links', async () => {
    const a = await createCompany(ctx);
    const b = await createCompany(ctx);
    const projectA = await project(a, 'North project');
    const secondProjectA = await project(a, 'South project');
    const projectB = await project(b, 'Private project');
    const first = await createOrder(a, projectA, 'Fixture walls');
    const second = await createOrder(a, secondProjectA, 'Fixture trim');
    const privateOrder = await createOrder(b, projectB, 'Private change');

    const page1 = await call(ctx, 'GET', queue + '?limit=1', { as: a.owner });
    expect(page1.statusCode, page1.body).toBe(200);
    const { items, nextCursor } = page1.json();
    expect(items).toHaveLength(1);
    expect(typeof nextCursor).toBe('string');
    const page2 = await call(ctx, 'GET', queue + '?limit=1&cursor=' + nextCursor, { as: a.owner });
    expect(page2.statusCode, page2.body).toBe(200);
    expect(page2.json().nextCursor).toBeNull();
    expect(new Set([items[0].order.id, page2.json().items[0].order.id])).toEqual(
      new Set([first, second]),
    );

    const filtered = await call(
      ctx,
      'GET',
      queue + '?projectId=' + projectA + '&search=NORTH&status=pco_draft',
      { as: a.owner },
    );
    expect(filtered.statusCode, filtered.body).toBe(200);
    expect(filtered.json().items).toMatchObject([
      { order: { id: first }, projectName: 'North project' },
    ]);
    expect((await call(ctx, 'GET', queue + '?search=%25', { as: a.owner })).json().items).toEqual(
      [],
    );
    expect((await call(ctx, 'GET', queue + '/' + privateOrder, { as: a.owner })).statusCode).toBe(
      404,
    );
    expect(
      (await call(ctx, 'GET', queue + '?projectId=' + projectB, { as: a.owner })).statusCode,
    ).toBe(404);
  });

  it('shows immutable decision history and counts the approved amount once', async () => {
    const company = await createCompany(ctx, { roles: ['estimator'] });
    const projectId = await project(company, 'Change history project');
    const id = await createOrder(company, projectId, 'Fixture update');
    const details = queue + '/' + id;
    const statusUrl = details + '/status';
    const stages = ['pricing_requested', 'priced', 'submitted_to_owner'];
    for (const [index, status] of stages.entries()) {
      const reply = await call(ctx, 'PATCH', statusUrl, {
        as: company.owner,
        headers: { 'if-match': '"' + (index + 1) + '"' },
        body: { status },
      });
      expect(reply.statusCode, reply.body).toBe(200);
    }
    const decision = { headers: { 'if-match': '"4"' }, body: { status: 'approved' } };
    expect(
      (await call(ctx, 'PATCH', statusUrl, { as: company.as('estimator'), ...decision }))
        .statusCode,
    ).toBe(403);
    expect(
      (await call(ctx, 'PATCH', statusUrl, { as: company.owner, ...decision })).statusCode,
    ).toBe(200);
    expect(
      (await call(ctx, 'PATCH', statusUrl, { as: company.owner, ...decision })).statusCode,
    ).toBe(412);

    const detail = await call(ctx, 'GET', details, { as: company.owner });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().order).toMatchObject({ status: 'approved', revision: 5 });
    expect(detail.json().history).toMatchObject([
      {
        previousStatus: 'submitted_to_owner',
        status: 'approved',
        revision: 5,
        actorUserId: company.owner.userId,
      },
      { previousStatus: 'priced', status: 'submitted_to_owner', revision: 4 },
      { previousStatus: 'pricing_requested', status: 'priced', revision: 3 },
      { previousStatus: 'pco_draft', status: 'pricing_requested', revision: 2 },
      { action: 'pco.created', previousStatus: null, status: 'pco_draft', revision: 1 },
    ]);
    const record = await call(ctx, 'GET', projectRoute + '/' + projectId + '/records', {
      as: company.owner,
    });
    expect(record.json().summary).toMatchObject({
      approvedChangeMinor: 24_000,
      revisedContractMinor: 124_000,
    });
  });
});

describe('Enterprise punch items', () => {
  it('keeps the punch list scoped to its project and deduplicates concurrent creates', async () => {
    const company = await createCompany(ctx);
    const outside = await createCompany(ctx);
    const projectId = await project(company, 'Room finish work');
    const outsideProject = await project(outside, 'Outside checklist');
    const url = projectRoute + '/' + projectId + '/punch-items';
    const payload = {
      title: 'Touch up finish',
      description: 'Repair wall finish beside the outlet',
      location: 'Kitchen',
      dueDate: '2026-12-15',
      clientRequestId: randomUUID(),
    };
    const [first, second] = await Promise.all([
      call(ctx, 'POST', url, { as: company.owner, body: payload }),
      call(ctx, 'POST', url, { as: company.owner, body: payload }),
    ]);
    expect([first.statusCode, second.statusCode].sort(), first.body + second.body).toEqual([
      200, 201,
    ]);
    expect(first.json().id).toBe(second.json().id);
    expect(first.json()).toMatchObject({ status: 'open', revision: 1, dueDate: '2026-12-15' });
    const list = await call(ctx, 'GET', url, { as: company.owner });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().items).toHaveLength(1);
    expect(
      (await call(ctx, 'GET', url + '?status=closed', { as: company.owner })).json().items,
    ).toEqual([]);
    expect(
      (
        await call(ctx, 'GET', projectRoute + '/' + outsideProject + '/punch-items', {
          as: company.owner,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await call(ctx, 'PATCH', '/v1/enterprise/punch-items/' + first.json().id + '/status', {
          as: outside.owner,
          headers: { 'if-match': '"1"' },
          body: { status: 'in_progress' },
        })
      ).statusCode,
    ).toBe(404);
  });

  it('requires a reviewer and a current revision to verify completed work', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const projectId = await project(company, 'Finish verification');
    const create = await call(ctx, 'POST', projectRoute + '/' + projectId + '/punch-items', {
      as: company.owner,
      body: {
        title: 'Replace trim',
        description: 'Replace the trim at the jamb',
        location: 'Hall',
        clientRequestId: randomUUID(),
      },
    });
    expect(create.statusCode, create.body).toBe(201);
    const url = '/v1/enterprise/punch-items/' + create.json().id + '/status';
    const start = await call(ctx, 'PATCH', url, {
      as: company.as('estimator'),
      headers: { 'if-match': '"1"' },
      body: { status: 'in_progress' },
    });
    expect(start.statusCode, start.body).toBe(200);
    const review = await call(ctx, 'PATCH', url, {
      as: company.as('estimator'),
      headers: { 'if-match': '"2"' },
      body: { status: 'ready_for_review' },
    });
    expect(review.statusCode, review.body).toBe(200);
    const close = { status: 'closed', reviewNote: 'Trim checked against the scope.' };
    expect(
      (
        await call(ctx, 'PATCH', url, {
          as: company.as('estimator'),
          headers: { 'if-match': '"3"' },
          body: close,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await call(ctx, 'PATCH', url, {
          as: company.as('reviewer'),
          headers: { 'if-match': '"2"' },
          body: close,
        })
      ).statusCode,
    ).toBe(412);
    expect(
      (
        await call(ctx, 'PATCH', url, {
          as: company.as('reviewer'),
          headers: { 'if-match': '"3"' },
          body: { status: 'closed' },
        })
      ).statusCode,
    ).toBe(400);
    const closed = await call(ctx, 'PATCH', url, {
      as: company.as('reviewer'),
      headers: { 'if-match': '"3"' },
      body: close,
    });
    expect(closed.statusCode, closed.body).toBe(200);
    expect(closed.json()).toMatchObject({
      status: 'closed',
      revision: 4,
      reviewNote: close.reviewNote,
    });
    const [audit] = await ctx.owner.client<{ total: number }[]>`
      select count(*)::int as total from enterprise_suite.audit_events
      where org_id = ${company.orgId}::uuid and object_id = ${create.json().id}::uuid
    `;
    expect(audit?.total).toBe(4);
  });
});

describe('Enterprise construction scheduling', () => {
  it('previews downstream work, rejects stale previews and cycles, and preserves the baseline', async () => {
    const company = await createCompany(ctx, { roles: ['estimator'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Other company');
    const projectId = await project(company, 'Construction schedule');
    const base = projectRoute + '/' + projectId + '/schedule';
    const as = company.owner;
    const excavation = {
      title: 'Excavate',
      phase: 'Site',
      startsOn: '2027-01-04',
      endsOn: '2027-01-08',
      predecessorId: null,
      lagDays: 0,
      progressPercent: 0,
    };
    const create = async (task: object) => {
      const request = { as, body: { ...task, clientRequestId: randomUUID() } };
      const reply = await call(ctx, 'POST', base + '/tasks', request);
      expect(reply.statusCode, reply.body).toBe(201);
      const retry = await call(ctx, 'POST', base + '/tasks', request);
      expect(retry.statusCode, retry.body).toBe(200);
      expect(retry.json().id).toBe(reply.json().id);
      return reply.json().id as string;
    };
    const id = await create(excavation);
    const framing = {
      ...excavation,
      title: 'Set forms',
      phase: 'Foundation',
      startsOn: '2027-01-05',
      endsOn: '2027-01-07',
      predecessorId: id,
      lagDays: 1,
    };
    const successor = await create(framing);
    const savedTemplate = await call(ctx, 'POST', base + '/templates', {
      as,
      body: { label: 'Slab and foundation', clientRequestId: randomUUID() },
    });
    expect(savedTemplate.statusCode, savedTemplate.body).toBe(201);
    const templates = await call(ctx, 'GET', '/v1/enterprise/schedule/templates', { as });
    expect(templates.json().items).toMatchObject([{ id: savedTemplate.json().id, taskCount: 2 }]);
    const copiedProject = await project(company, 'Template project');
    const copiedSchedule = projectRoute + '/' + copiedProject + '/schedule';
    const placement = { templateId: savedTemplate.json().id, startsOn: '2027-02-01' };
    const templatePreview = await call(ctx, 'POST', copiedSchedule + '/templates/preview', {
      as,
      body: placement,
    });
    expect(templatePreview.statusCode, templatePreview.body).toBe(200);
    expect(templatePreview.json().items).toMatchObject([
      { title: 'Excavate', startOn: '2027-02-01', endOn: '2027-02-05' },
      { title: 'Set forms', startOn: '2027-02-07', endOn: '2027-02-09' },
    ]);
    const applyTemplate = {
      as,
      body: {
        ...placement,
        previewToken: templatePreview.json().token,
        clientRequestId: randomUUID(),
      },
    };
    expect(
      (await call(ctx, 'POST', copiedSchedule + '/templates/apply', applyTemplate)).statusCode,
    ).toBe(201);
    expect(
      (await call(ctx, 'POST', copiedSchedule + '/templates/apply', applyTemplate)).statusCode,
    ).toBe(200);
    const copied = await call(ctx, 'GET', copiedSchedule, { as });
    const [parent, child] = copied.json().items;
    expect(copied.json().items).toHaveLength(2);
    expect(parent.id).not.toBe(id);
    expect(child.predecessorId).toBe(parent.id);
    expect(child.progressPercent).toBe(0);
    const baselineOptions = { body: { label: 'Approved plan', clientRequestId: randomUUID() } };
    expect(
      (
        await call(ctx, 'POST', base + '/baselines', {
          ...baselineOptions,
          as: company.as('estimator'),
        })
      ).statusCode,
    ).toBe(403);
    const baseline = await call(ctx, 'POST', base + '/baselines', { ...baselineOptions, as });
    expect(baseline.statusCode, baseline.body).toBe(201);
    expect((await call(ctx, 'GET', base, { as: outsider.owner })).statusCode).toBe(404);
    const change = { ...excavation, endsOn: '2027-01-11' };
    const target = base + '/tasks/' + id;
    const headers = { 'if-match': '"1"' };
    const preview = await call(ctx, 'POST', target + '/preview', { as, headers, body: change });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().affected).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: successor,
          beforeStartOn: '2027-01-10',
          afterStartOn: '2027-01-13',
        }),
      ]),
    );
    const cycle = await call(ctx, 'POST', target + '/preview', {
      as,
      headers,
      body: { ...change, predecessorId: successor },
    });
    expect(cycle.statusCode, cycle.body).toBe(409);

    const apply = (previewToken: string) =>
      call(ctx, 'PATCH', target, {
        as,
        headers,
        body: { task: change, previewToken, reason: 'Rain delayed earthwork' },
      });
    await create({ ...excavation, title: 'Separate permit task' });
    expect((await apply(preview.json().token)).statusCode).toBe(409);
    const refreshed = await call(ctx, 'POST', target + '/preview', { as, headers, body: change });
    expect((await apply(refreshed.json().token)).statusCode).toBe(200);
    expect((await apply(refreshed.json().token)).statusCode).toBe(412);
    const schedule = await call(ctx, 'GET', base + '?baselineId=' + baseline.json().id, { as });
    expect(schedule.statusCode, schedule.body).toBe(200);
    expect(schedule.json().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: successor,
          forecastEndOn: '2027-01-15',
          baselineEndOn: '2027-01-12',
          varianceDays: 3,
        }),
      ]),
    );
  });
});

describe('Enterprise document vault', () => {
  it('stores private PDF versions, preserves old bytes, and checks current reviewer authority', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Outside project');
    const projectId = await project(company, 'Drawing vault');
    const base = projectRoute + '/' + projectId;
    const docs = base + '/documents';
    const as = company.owner;
    const original = Buffer.from('%PDF-1.4\n% original plan\n%%EOF\n');
    const update = Buffer.from('%PDF-1.4\n% revised plan\n%%EOF\n');
    const request = {
      as,
      body: {
        title: 'Roof and framing plans',
        category: 'plans',
        filename: 'plans.pdf',
        contentBase64: original.toString('base64'),
        clientRequestId: randomUUID(),
      },
    };
    const forged = await call(ctx, 'POST', docs, {
      ...request,
      body: { ...request.body, contentBase64: 'bm90IGEgcGRm' },
    });
    expect(forged.statusCode, forged.body).toBe(415);
    const uploaded = await call(ctx, 'POST', docs, request);
    expect(uploaded.statusCode, uploaded.body).toBe(201);
    const first = uploaded.json();
    expect(first).toMatchObject({
      version: 1,
      byteSize: original.length,
      scanStatus: 'not_scanned',
    });
    expect(first).not.toHaveProperty('storageKey');
    const retried = await call(ctx, 'POST', docs, request);
    expect(retried.statusCode).toBe(200);
    expect(retried.json().id).toBe(first.id);

    const versions = docs + '/' + first.documentSetId + '/versions';
    const newFile = {
      as,
      headers: { 'if-match': '"1"' },
      body: {
        filename: 'plans-v2.pdf',
        contentBase64: update.toString('base64'),
        revisionNote: 'Corrected ridge detail',
        clientRequestId: randomUUID(),
      },
    };
    const changed = await call(ctx, 'POST', versions, newFile);
    expect(changed.statusCode, changed.body).toBe(201);
    const second = changed.json();
    expect(second).toMatchObject({ version: 2, revisionNote: 'Corrected ridge detail' });
    expect(
      (
        await call(ctx, 'POST', versions, {
          ...newFile,
          body: { ...newFile.body, clientRequestId: randomUUID() },
        })
      ).statusCode,
    ).toBe(412);
    const review = (id: string) => base + '/document-versions/' + id + '/review';
    const decision = { decision: 'approved', note: 'Signed drawing set reviewed.' };
    expect((await call(ctx, 'POST', review(first.id), { as, body: decision })).statusCode).toBe(
      409,
    );
    expect(
      (await call(ctx, 'POST', review(second.id), { as: company.as('estimator'), body: decision }))
        .statusCode,
    ).toBe(403);
    const approved = await call(ctx, 'POST', review(second.id), {
      as: company.as('reviewer'),
      body: decision,
    });
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.json().review).toMatchObject(decision);

    const detail = await call(ctx, 'GET', docs + '/' + first.documentSetId, { as });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().versions).toMatchObject([
      { id: second.id, review: decision },
      { id: first.id, review: null },
    ]);
    const download = base + '/document-versions/' + first.id + '/download';
    const read = await call(ctx, 'GET', download, { as });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.headers['content-disposition']).toBe('attachment; filename="plans.pdf"');
    expect(read.rawPayload).toEqual(original);
    expect((await call(ctx, 'GET', download, { as: outsider.owner })).statusCode).toBe(404);
    expect((await call(ctx, 'GET', docs, { as: outsider.owner })).statusCode).toBe(404);
  });
});

describe('Enterprise change order pricing', () => {
  it('calculates signed lines, locks submitted pricing, and rolls the approved amount into costing', async () => {
    const company = await createCompany(ctx);
    const projectId = await project(company, 'Change order project');
    const id = await createOrder(company, projectId, 'Additional cabinets');
    const as = company.owner;
    const path = queue + '/' + id;
    const body = {
      scope: 'Add cabinet pull-out and credit the replaced shelving.',
      scheduleImpactDays: 2,
      revisionNote: 'Priced owner selection',
      evidenceVersionId: null,
      clientRequestId: randomUUID(),
      lines: [
        {
          description: 'Install cabinet pull-out',
          unit: 'hour',
          direction: 'add',
          quantityMilli: 1250,
          unitCostMinor: 10005,
          markupBps: 1000,
          taxBps: 825,
        },
        {
          description: 'Shelving credit',
          unit: 'each',
          direction: 'deduct',
          quantityMilli: 2000,
          unitCostMinor: 2500,
          markupBps: 0,
          taxBps: 0,
        },
      ],
    };
    const options = { as, body, headers: { 'if-match': '"1"' } };
    const missingEvidence = await call(ctx, 'POST', path + '/pricing', {
      ...options,
      body: { ...body, evidenceVersionId: randomUUID() },
    });
    expect(missingEvidence.statusCode, missingEvidence.body).toBe(400);
    const pricing = await call(ctx, 'POST', path + '/pricing', options);
    expect(pricing.statusCode, pricing.body).toBe(201);
    expect(pricing.json()).toMatchObject({
      totalMinor: 9892,
      orderRevision: 2,
      scheduleImpactDays: 2,
      lines: [
        { costMinor: 12506, markupMinor: 1251, taxMinor: 1135, totalMinor: 14892 },
        { costMinor: -5000, totalMinor: -5000 },
      ],
    });
    const retry = await call(ctx, 'POST', path + '/pricing', options);
    expect(retry.statusCode).toBe(200);
    expect(retry.json().id).toBe(pricing.json().id);
    expect(
      (
        await call(ctx, 'POST', path + '/pricing', {
          ...options,
          body: { ...body, clientRequestId: randomUUID() },
        })
      ).statusCode,
    ).toBe(412);

    for (const [index, status] of [
      'pricing_requested',
      'priced',
      'submitted_to_owner',
      'approved',
    ].entries()) {
      const result = await call(ctx, 'PATCH', path + '/status', {
        as,
        headers: { 'if-match': '"' + (index + 2) + '"' },
        body: { status },
      });
      expect(result.statusCode, result.body).toBe(200);
    }
    const locked = await call(ctx, 'POST', path + '/pricing', {
      as,
      headers: { 'if-match': '"6"' },
      body: { ...body, clientRequestId: randomUUID() },
    });
    expect(locked.statusCode, locked.body).toBe(409);
    const records = await call(ctx, 'GET', projectRoute + '/' + projectId + '/records', { as });
    expect(records.json().summary).toMatchObject({
      approvedChangeMinor: 9892,
      revisedContractMinor: 109892,
    });
    const history = await call(ctx, 'GET', path + '/pricing', { as });
    expect(history.json().items).toMatchObject([{ id: pricing.json().id, totalMinor: 9892 }]);
  });
});

describe('Enterprise daily site reports', () => {
  it('limits daily reports by project and date and locks the approved revision', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Outside daily log project');
    const projectId = await project(company, 'Site records');
    const as = company.as('estimator');
    const reviewer = company.as('reviewer');
    const root = projectRoute + '/' + projectId;
    const task = await call(ctx, 'POST', root + '/schedule/tasks', {
      as,
      body: {
        title: 'Site grading',
        phase: 'Site',
        startsOn: '2027-01-05',
        endsOn: '2027-01-06',
        predecessorId: null,
        lagDays: 0,
        progressPercent: 0,
        clientRequestId: randomUUID(),
      },
    });
    expect(task.statusCode, task.body).toBe(201);
    const path = root + '/daily-logs';
    const body = {
      workDate: '2027-01-06',
      weather: 'Light rain',
      crewCount: 2,
      laborMinutes: 900,
      workPerformed: 'Finished the rough grade.',
      safetyAndDelays: 'Stopped for rain after lunch.',
      scheduleTaskId: task.json().id,
    };
    const request = { as, body: { ...body, clientRequestId: randomUUID() } };
    const draft = await call(ctx, 'POST', path, request);
    expect(draft.statusCode, draft.body).toBe(201);
    const log = draft.json();
    expect(log).toMatchObject({ status: 'draft', revision: 1, scheduleTaskId: task.json().id });
    expect((await call(ctx, 'POST', path, request)).statusCode).toBe(200);
    expect(
      (
        await call(ctx, 'POST', path, {
          ...request,
          body: { ...request.body, clientRequestId: randomUUID() },
        })
      ).statusCode,
    ).toBe(409);
    expect((await call(ctx, 'GET', path, { as: outsider.owner })).statusCode).toBe(404);

    const report = path + '/' + log.id;
    const header = (revision: number) => ({ 'if-match': '"' + revision + '"' });
    const submit = (revision: number) =>
      call(ctx, 'POST', report + '/submit', { as, headers: header(revision) });
    expect((await submit(1)).statusCode).toBe(200);
    const note = { decision: 'changes_requested', note: 'Add rain stoppage time.' };
    expect(
      (await call(ctx, 'POST', report + '/review', { as, headers: header(2), body: note }))
        .statusCode,
    ).toBe(403);
    const returned = await call(ctx, 'POST', report + '/review', {
      as: reviewer,
      headers: header(2),
      body: note,
    });
    expect(returned.statusCode, returned.body).toBe(200);
    expect(returned.json()).toMatchObject({ status: 'changes_requested', revision: 3 });
    const correction = { ...body, safetyAndDelays: 'Rain stoppage from 1 pm to 2 pm.' };
    expect(
      (await call(ctx, 'PUT', report, { as, headers: header(2), body: correction })).statusCode,
    ).toBe(412);
    expect(
      (await call(ctx, 'PUT', report, { as, headers: header(3), body: correction })).statusCode,
    ).toBe(200);
    expect((await submit(4)).statusCode).toBe(200);
    const approved = await call(ctx, 'POST', report + '/review', {
      as: reviewer,
      headers: header(5),
      body: { decision: 'approved', note: 'Verified site report.' },
    });
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.json()).toMatchObject({ status: 'approved', revision: 6 });
    expect(
      (await call(ctx, 'PUT', report, { as, headers: header(6), body: correction })).statusCode,
    ).toBe(409);
    const filtered = await call(ctx, 'GET', path + '?workDate=2027-01-06&status=approved', { as });
    expect(filtered.json().items).toMatchObject([{ id: log.id, status: 'approved' }]);
  });
});

describe('Enterprise vendor bidding', () => {
  it('normalizes reviewed bid scope without modifying source quote terms or treating missing values as zero', async () => {
    const company = await createCompany(ctx, { roles: ['estimator'] });
    const foreign = await createCompany(ctx);
    await project(foreign, 'Unrelated vendor bid project');
    const projectId = await project(company, 'Structured vendor quotes');
    const as = company.owner;
    const target = projectRoute + '/' + projectId + '/bid-packages';
    const created = await call(ctx, 'POST', target, {
      as,
      body: {
        title: 'Flooring price',
        scope: 'Install flooring and add any alternate separately.',
        dueOn: '2099-01-10',
        clientRequestId: randomUUID(),
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().id as string;
    const path = target + '/' + id;
    const base = {
      scopeCode: 'FLOOR',
      label: 'Install finish flooring',
      unit: 'sq_ft',
      quantity: '18',
      unitPriceMinor: 1200,
    };
    const detail = (
      sourceBaseMinor: number,
      lines: (Omit<typeof base, 'quantity'> & { quantity: string | null })[] = [base],
    ) => ({
      sourceCurrency: 'USD',
      sourceBaseMinor,
      baseLines: lines,
      taxMinor: 1200,
      alternates: [{ scopeCode: 'ALT', label: 'Alternate finish', amountMinor: 1500, leadDays: 2 }],
      exclusions: ['Subfloor repairs'],
    });
    async function quote(
      revision: number,
      name: string,
      amountMinor: number,
      comparisonDetails?: object,
    ) {
      const recorded = await call(ctx, 'POST', path + '/quotes', {
        as,
        headers: { 'if-match': '"' + revision + '"' },
        body: {
          vendorName: name,
          amountMinor,
          leadDays: 8,
          validThrough: '2099-01-31',
          qualifications: 'Includes labor.',
          comparisonDetails,
          clientRequestId: randomUUID(),
        },
      });
      expect(recorded.statusCode, recorded.body).toBe(201);
      return recorded.json().id as string;
    }
    const yardQuote = {
      vendorName: 'Yards vendor',
      amountMinor: 20_000,
      leadDays: 8,
      validThrough: '2099-01-31',
      qualifications: 'Includes labor.',
      comparisonDetails: detail(20_000, [{ ...base, unit: 'sq_yd', quantity: '2', unitPriceMinor: 10_000 }]),
      clientRequestId: randomUUID(),
    };
    const recordYards = (body: object) => call(ctx, 'POST', path + '/quotes', {
      as, headers: { 'if-match': '"1"' }, body,
    });
    const original = await recordYards(yardQuote);
    expect(original.statusCode, original.body).toBe(201);
    const retry = await recordYards(yardQuote);
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.json()).toEqual(original.json());
    expect((await recordYards({ ...yardQuote, amountMinor: 22_000 })).statusCode).toBe(409);
    const yards = original.json().id as string;
    const feet = await quote(2, 'Feet vendor', 21_600, detail(21_600));
    const missing = await quote(3, 'Missing quantity vendor', 21_600, {
      ...detail(21_600, [{ ...base, quantity: null }]),
      taxMinor: null,
      alternates: [
        {
          scopeCode: 'ALT',
          label: 'Quoted alternate without price',
          amountMinor: null,
          leadDays: null,
        },
      ],
    });
    const foreignCurrency = await quote(4, 'Euro vendor', 24_000, {
      ...detail(21_600),
      sourceCurrency: 'EUR',
    });
    const historical = await quote(5, 'Lump sum vendor', 23_000);
    const readSource = () =>
      ctx.owner
        .client`select id, amount_minor, comparison_details from enterprise_suite.bid_quotes where package_id = ${id} order by id`;
    const before = await readSource();
    const request = {
      bidPackageId: id,
      responseRevisionIds: [yards, feet, missing, foreignCurrency, historical],
      normalizeCurrency: 'USD',
    };
    const compare = (body = request, actor = as) =>
      call(ctx, 'POST', path + '/compare', { as: actor, body });
    const view = await compare();
    expect(view.statusCode, view.body).toBe(200);
    expect(view.json()).toMatchObject({
      bidPackageId: id,
      packageRevision: 6,
      normalizeCurrency: 'USD',
      responses: [
        {
          responseRevisionId: yards,
          sourceAmountMinor: 20_000,
          comparableBaseMinor: 20_000,
          taxMinor: 1200,
          quoteTotalWithTaxMinor: 21_200,
          lines: [
            {
              quantity: '2',
              unit: 'sq_yd',
              normalizedQuantity: '18',
              normalizedUnit: 'sq_ft',
              lineMinor: '20000',
            },
          ],
          alternates: [{ label: 'Alternate finish', amountMinor: 1500 }],
          exclusions: ['Subfloor repairs'],
          risks: [],
        },
        {
          responseRevisionId: feet,
          comparableBaseMinor: 21_600,
          lines: [{ normalizedQuantity: '18', normalizedUnit: 'sq_ft' }],
          risks: [],
        },
        {
          responseRevisionId: missing,
          comparableBaseMinor: null,
          taxMinor: null,
          quoteTotalWithTaxMinor: null,
          lines: [{ normalizedQuantity: null, lineMinor: null }],
          risks: expect.arrayContaining([
            { code: 'quantity_missing', scopeCode: 'FLOOR' },
            { code: 'tax_missing' },
            { code: 'alternate_price_missing', scopeCode: 'ALT' },
          ]),
        },
        {
          responseRevisionId: foreignCurrency,
          sourceCurrency: 'EUR',
          sourceAmountMinor: 21_600,
          comparableBaseMinor: null,
          risks: [{ code: 'currency_unavailable' }],
        },
        {
          responseRevisionId: historical,
          sourceCurrency: null,
          sourceAmountMinor: 23_000,
          comparableBaseMinor: null,
          risks: [{ code: 'breakdown_missing' }],
        },
      ],
    });
    expect((await compare(request, company.as('estimator'))).statusCode).toBe(403);
    expect((await compare(request, foreign.owner)).statusCode).toBe(404);
    expect((await compare({ ...request, responseRevisionIds: [yards, yards] })).statusCode).toBe(
      400,
    );
    expect(
      (await compare({ ...request, responseRevisionIds: [yards, randomUUID()] })).statusCode,
    ).toBe(404);
    const normal = await call(ctx, 'GET', path, { as: company.as('estimator') });
    expect(normal.statusCode, normal.body).toBe(200);
    expect(normal.json().quotes.find((row: { id: string }) => row.id === yards)).not.toHaveProperty(
      'comparisonDetails',
    );
    expect(await readSource()).toEqual(before);
    const checks = [
      { criterion: 'scope', result: 'meets', evidence: 'Vendor provided all flooring.' },
      { criterion: 'schedule', result: 'meets', evidence: 'Lead time fits the schedule.' },
      { criterion: 'qualifications', result: 'meets', evidence: 'Bidder qualifications verified.' },
    ];
    const review = (checklist: object[], exceptionNote: string | null) =>
      call(ctx, 'POST', path + '/quotes/' + missing + '/reviews', {
        as,
        headers: { 'if-match': '"6"' },
        body: {
          outcome: 'responsive',
          checklist,
          rationale: 'Reviewed pricing and project scope.',
          exceptionNote,
          clientRequestId: randomUUID(),
        },
      });
    expect((await review(checks, null)).statusCode).toBe(409);
    const recorded = await review(
      [{ ...checks[0], result: 'does_not_meet' }, ...checks.slice(1)],
      'Purchasing approved a written exception for the missing floor quantity.',
    );
    expect(recorded.statusCode, recorded.body).toBe(201);
    expect(await readSource()).toEqual(before);
  });

  it('compares actual quotes, checks stale and expired decisions, and freezes the award', async () => {
    const company = await createCompany(ctx, { roles: ['estimator'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Outside bidding project');
    const projectId = await project(company, 'Framing bid');
    const buyer = company.as('estimator');
    const as = company.owner;
    const path = projectRoute + '/' + projectId + '/bid-packages';
    const create = {
      as: buyer,
      body: {
        title: 'Rough carpentry',
        scope: 'Install framing per current plan',
        dueOn: '2099-01-10',
        clientRequestId: randomUUID(),
      },
    };
    const packageReply = await call(ctx, 'POST', path, create);
    expect(packageReply.statusCode, packageReply.body).toBe(201);
    expect((await call(ctx, 'POST', path, create)).statusCode).toBe(200);
    const detailPath = path + '/' + packageReply.json().id;
    const append = async (
      revision: number,
      vendorName: string,
      amountMinor: number,
      validThrough: string,
    ) => {
      const options = {
        as: buyer,
        headers: { 'if-match': '"' + revision + '"' },
        body: {
          vendorName,
          amountMinor,
          validThrough,
          qualifications: 'Includes framing fasteners',
          leadDays: 7,
          clientRequestId: randomUUID(),
        },
      };
      const result = await call(ctx, 'POST', detailPath + '/quotes', options);
      expect(result.statusCode, result.body).toBe(201);
      expect((await call(ctx, 'POST', detailPath + '/quotes', options)).statusCode).toBe(200);
      return result.json().id;
    };
    const higher = await append(1, 'North framing', 640000, '2099-02-01');
    const lower = await append(2, 'South framing', 590000, '2099-02-01');
    const expired = await append(3, 'Earlier framing', 510000, '2020-01-02');
    const comparison = await call(ctx, 'GET', detailPath, { as });
    expect(comparison.statusCode, comparison.body).toBe(200);
    expect(comparison.json().quotes.map((quote: { id: string }) => quote.id)).toEqual([
      expired,
      lower,
      higher,
    ]);
    expect((await call(ctx, 'GET', detailPath, { as: outsider.owner })).statusCode).toBe(404);
    const award = (quoteId: string, revision: number, actor = as) =>
      call(ctx, 'POST', detailPath + '/decision', {
        as: actor,
        headers: { 'if-match': '"' + revision + '"' },
        body: { quoteId, note: 'Selected best qualifying bid.' },
      });
    expect((await award(lower, 4, buyer)).statusCode).toBe(403);
    expect((await award(lower, 3)).statusCode).toBe(412);
    expect((await award(expired, 4)).statusCode).toBe(409);
    const decision = await award(lower, 4);
    expect(decision.statusCode, decision.body).toBe(200);
    expect(decision.json()).toMatchObject({
      status: 'awarded',
      awardedQuoteId: lower,
      revision: 5,
    });
    expect((await award(higher, 5)).statusCode).toBe(409);
    const lateQuote = await call(ctx, 'POST', detailPath + '/quotes', {
      as: buyer,
      headers: { 'if-match': '"5"' },
      body: {
        vendorName: 'Late bid',
        amountMinor: 450000,
        validThrough: '2099-03-01',
        qualifications: '',
        leadDays: 6,
        clientRequestId: randomUUID(),
      },
    });
    expect(lateQuote.statusCode).toBe(409);
  });
});

describe('Enterprise purchase orders', () => {
  it('converts an award once, issues against the reviewed revision, and posts committed cost once', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'finance', 'reviewer'] });
    const outsider = await createCompany(ctx);
    const projectId = await project(company, 'Commercial roof replacement');
    const otherProjectId = await project(company, 'Other purchasing project');
    await project(outsider, 'Outside purchasing project');
    const as = company.owner;
    const base = projectRoute + '/' + projectId;
    const packages = base + '/bid-packages';
    const orders = base + '/purchase-orders';
    const created = await call(ctx, 'POST', packages, {
      as,
      body: {
        title: 'Membrane replacement',
        scope: 'Replace membrane per approved drawing A-102',
        dueOn: '2099-08-09',
        clientRequestId: randomUUID(),
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const bidPackageId = created.json().id;
    const packagePath = packages + '/' + bidPackageId;
    const convertPath = packagePath + '/purchase-order';
    const body = {
      costCode: '07-54',
      deliveryAddress: '220 North Service Road',
      requestedDeliveryOn: null,
    };
    const revision = (value: number) => ({ 'if-match': '"' + value + '"' });
    const convert = (value: number) =>
      call(ctx, 'POST', convertPath, { as, body, headers: revision(value) });
    expect((await convert(1)).statusCode).toBe(409);

    const quote = await call(ctx, 'POST', packagePath + '/quotes', {
      as,
      headers: revision(1),
      body: {
        vendorName: 'Commercial Membranes',
        amountMinor: 460125,
        validThrough: '2099-09-01',
        qualifications: '',
        leadDays: 7,
        clientRequestId: randomUUID(),
      },
    });
    expect(quote.statusCode, quote.body).toBe(201);
    const quoteId = quote.json().id;
    const award = await call(ctx, 'POST', packagePath + '/decision', {
      as,
      headers: revision(2),
      body: { quoteId, note: 'Approved complete base scope.' },
    });
    expect(award.statusCode, award.body).toBe(200);
    expect((await convert(3)).statusCode).toBe(400);

    const code = { code: body.costCode, label: 'Membrane roofing' };
    const addCode = (member = as, target = base, values = code) =>
      call(ctx, 'POST', target + '/purchase-cost-codes', { as: member, body: values });
    expect((await addCode(company.as('estimator'))).statusCode).toBe(403);
    expect((await addCode(as, projectRoute + '/' + otherProjectId)).statusCode).toBe(201);
    expect((await convert(3)).statusCode).toBe(400);
    expect((await addCode()).statusCode).toBe(201);
    expect((await addCode()).statusCode).toBe(200);
    expect((await addCode(as, base, { ...code, label: 'Duplicate label' })).statusCode).toBe(409);
    expect((await convert(2)).statusCode).toBe(412);
    expect(
      (
        await call(ctx, 'POST', convertPath, {
          as: company.as('estimator'),
          body,
          headers: revision(3),
        })
      ).statusCode,
    ).toBe(403);
    expect((await call(ctx, 'GET', convertPath, { as: company.as('finance') })).json()).toEqual({
      order: null,
    });

    const [first, duplicate] = await Promise.all([convert(3), convert(3)]);
    expect([first.statusCode, duplicate.statusCode].sort(), first.body + duplicate.body).toEqual([
      200, 201,
    ]);
    const draft = first.json();
    expect(duplicate.json()).toEqual(draft);
    expect(draft).toMatchObject({
      bidPackageId,
      quoteId,
      title: 'Membrane replacement',
      vendorName: 'Commercial Membranes',
      amountMinor: 460125,
      quoteValidThrough: '2099-09-01',
      status: 'draft',
      revision: 1,
      issuedAt: null,
      ...body,
    });
    expect(first.headers.etag).toBe('"1"');
    const read = async (url = orders) => {
      const response = await call(ctx, 'GET', url, { as: company.as('finance') });
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    };
    expect(await read()).toMatchObject({
      items: [draft],
      committedTotalMinor: '0',
      commitments: [],
    });

    const orderPath = orders + '/' + draft.id;
    const change = {
      ...body,
      deliveryAddress: '221 North Service Road',
      requestedDeliveryOn: '2099-08-20',
    };
    const changeDraft = (value: number, member = as) =>
      call(ctx, 'PATCH', orderPath, { as: member, headers: revision(value), body: change });
    expect((await changeDraft(1, company.as('finance'))).statusCode).toBe(403);
    const edited = await changeDraft(1);
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json()).toMatchObject({ ...change, revision: 2, amountMinor: 460125 });
    expect((await changeDraft(1)).statusCode).toBe(412);
    const issue = (value: number, member = as, target = orderPath) =>
      call(ctx, 'POST', target + '/issue', { as: member, headers: revision(value), body: {} });
    expect((await issue(2, company.as('finance'))).statusCode).toBe(403);
    expect((await issue(2, outsider.owner)).statusCode).toBe(404);
    expect(
      (await issue(2, as, projectRoute + '/' + otherProjectId + '/purchase-orders/' + draft.id))
        .statusCode,
    ).toBe(404);
    expect((await call(ctx, 'GET', orders, { as: outsider.owner })).statusCode).toBe(404);
    expect((await call(ctx, 'GET', orders, { as: company.as('reviewer') })).statusCode).toBe(403);
    expect((await issue(1)).statusCode).toBe(412);

    const [issued, retried] = await Promise.all([issue(2), issue(2)]);
    expect(issued.statusCode, issued.body).toBe(200);
    expect(retried.statusCode, retried.body).toBe(200);
    expect(issued.json()).toEqual(retried.json());
    expect(issued.json()).toMatchObject({ id: draft.id, status: 'issued', revision: 3, ...change });
    expect(issued.json().issuedAt).toEqual(expect.any(String));
    expect((await changeDraft(3)).statusCode).toBe(409);
    expect((await convert(3)).json()).toEqual(issued.json());
    const commitment = { costCode: code.code, amountMinor: '460125' };
    expect(await read(orders + '?costCode=07-54')).toMatchObject({
      items: [issued.json()],
      committedTotalMinor: '460125',
      commitments: [commitment],
    });
    expect(await read(orders + '?costCode=00')).toMatchObject({
      items: [],
      committedTotalMinor: '460125',
      commitments: [commitment],
    });
    await expect(
      ctx.owner
        .client`update enterprise_suite.purchase_orders set revision = 4 where id = ${draft.id}`,
    ).rejects.toMatchObject({ code: 'FL001' });
    const events = await ctx.owner.client`
      select action from enterprise_suite.audit_events
      where org_id = ${company.orgId} and object_id = ${draft.id} and object_type = 'purchase_order'
    `;
    expect(events.map(({ action }) => action).sort()).toEqual([
      'purchase_order.drafted',
      'purchase_order.issued',
      'purchase_order.updated',
    ]);
  });

  it('adds only the approved purchase amendment delta and keeps the original issued order', async () => {
    const company = await createCompany(ctx, { roles: ['admin', 'finance'] });
    const foreign = await createCompany(ctx);
    await project(foreign, 'Other company purchasing project');
    const as = company.owner;
    const manager = company.as('admin');
    const projectId = await project(company, 'Cost-code split commitment');
    const otherProjectId = await project(company, 'Unrelated cost-code split');
    const base = projectRoute + '/' + projectId;
    const orderList = base + '/purchase-orders';
    const bids = base + '/bid-packages';
    const setCode = (url: string, code: string, label: string) =>
      call(ctx, 'POST', url + '/purchase-cost-codes', { as, body: { code, label } });
    for (const response of [
      await setCode(base, '03-30', 'Concrete'),
      await setCode(base, '06-10', 'Framing'),
      await setCode(projectRoute + '/' + otherProjectId, '09-10', 'Unrelated'),
    ])
      expect(response.statusCode, response.body).toBe(201);
    const ids = await ctx.owner.client`
      select id, code from enterprise_suite.purchase_cost_codes where org_id = ${company.orgId}
    `;
    const code = (value: string) => ids.find((row) => row.code === value)?.id as string;
    const version = (value: number) => ({ 'if-match': String(value) });
    const created = await call(ctx, 'POST', bids, {
      as,
      body: {
        title: 'Concrete slab and framing supports',
        scope: 'Approved plans and scope',
        dueOn: '2099-08-09',
        clientRequestId: randomUUID(),
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const packagePath = bids + '/' + created.json().id;
    const quote = await call(ctx, 'POST', packagePath + '/quotes', {
      as,
      headers: version(1),
      body: {
        vendorName: 'Synthetic project vendor',
        amountMinor: 1_000_000,
        validThrough: '2099-09-01',
        qualifications: '',
        leadDays: 7,
        clientRequestId: randomUUID(),
      },
    });
    expect(quote.statusCode, quote.body).toBe(201);
    const award = await call(ctx, 'POST', packagePath + '/decision', {
      as,
      headers: version(2),
      body: { quoteId: quote.json().id, note: 'Approved base scope.' },
    });
    expect(award.statusCode, award.body).toBe(200);
    const draft = await call(ctx, 'POST', packagePath + '/purchase-order', {
      as,
      headers: version(3),
      body: {
        costCode: '03-30',
        deliveryAddress: '120 Synthetic Road',
        requestedDeliveryOn: null,
      },
    });
    expect(draft.statusCode, draft.body).toBe(201);
    const orderPath = orderList + '/' + draft.json().id;
    const url = orderPath + '/commitments';
    const issue = () =>
      call(ctx, 'POST', orderPath + '/issue', { as, headers: version(1), body: {} });
    expect((await call(ctx, 'GET', url, { as })).statusCode).toBe(409);
    const [initial, initialRetry] = await Promise.all([issue(), issue()]);
    expect(initial.statusCode, initial.body).toBe(200);
    expect(initial.json()).toEqual(initialRetry.json());
    const read = () => call(ctx, 'GET', url, { as: manager });
    expect((await read()).json()).toMatchObject({
      active: { totalMinor: 1_000_000, decision: { activatedVersion: 1 } },
    });
    expect((await call(ctx, 'GET', url, { as: foreign.owner })).statusCode).toBe(404);

    const amendment = {
      allocations: [
        { costCodeId: code('03-30'), amountMinor: 700_000 },
        { costCodeId: code('06-10'), amountMinor: 500_000 },
      ],
      reason: 'Approved additional framing scope.',
      clientRequestId: randomUUID(),
    };
    const propose = (body: typeof amendment, match = 1, actor = as) =>
      call(ctx, 'POST', url, { as: actor, body, headers: version(match) });
    expect((await propose(amendment, 1, company.as('finance'))).statusCode).toBe(403);
    expect((await propose(amendment, 0)).statusCode).toBe(412);
    expect(
      (
        await propose({
          ...amendment,
          allocations: [{ costCodeId: code('09-10'), amountMinor: 250_000 }],
        })
      ).statusCode,
    ).toBe(400);
    const [first, retry] = await Promise.all([propose(amendment), propose(amendment)]);
    expect([first.statusCode, retry.statusCode].sort()).toEqual([200, 201]);
    expect(first.json()).toEqual(retry.json());
    const proposal = first.json();
    expect(proposal).toMatchObject({
      state: 'pending',
      canDecide: false,
      totalMinor: 1_200_000,
      allocations: [
        { deltaMinor: -300_000, priorMinor: 1_000_000, revisedMinor: 700_000 },
        { deltaMinor: 500_000, priorMinor: 0, revisedMinor: 500_000 },
      ],
    });
    const second = await propose({
      ...amendment,
      reason: 'Superseded alternate estimate.',
      clientRequestId: randomUUID(),
    });
    expect(second.statusCode, second.body).toBe(201);
    const report = (query = '') =>
      call(ctx, 'GET', orderList + query, { as: company.as('finance') });
    expect((await report()).json()).toMatchObject({
      committedTotalMinor: '1000000',
      commitments: [{ costCode: '03-30', amountMinor: '1000000' }],
    });
    const body = {
      outcome: 'approved',
      reason: 'Approved the revised schedule of costs.',
      clientRequestId: randomUUID(),
    };
    const decide = (id: string, input: typeof body, actor = manager) =>
      call(ctx, 'POST', url + '/' + id + '/decision', {
        as: actor,
        body: input,
        headers: version(1),
      });
    expect((await decide(proposal.id, body, as)).statusCode).toBe(403);
    const [accepted, acceptedRetry] = await Promise.all([
      decide(proposal.id, body),
      decide(proposal.id, body),
    ]);
    expect([accepted.statusCode, acceptedRetry.statusCode].sort(), accepted.body).toEqual([
      200, 201,
    ]);
    expect(accepted.json()).toEqual(acceptedRetry.json());
    expect(accepted.json()).toMatchObject({ state: 'approved', decision: { activatedVersion: 2 } });
    expect(
      (await decide(second.json().id, { ...body, clientRequestId: randomUUID() })).statusCode,
    ).toBe(412);
    expect((await read()).json()).toMatchObject({
      active: { id: proposal.id, totalMinor: 1_200_000 },
      items: expect.arrayContaining([
        expect.objectContaining({ state: 'stale' }),
        expect.objectContaining({ kind: 'issuance', totalMinor: 1_000_000 }),
      ]),
    });
    const revised = (await report('?costCode=06-10')).json();
    expect(revised).toMatchObject({
      committedTotalMinor: '1200000',
      commitments: [
        { costCode: '03-30', amountMinor: '700000' },
        { costCode: '06-10', amountMinor: '500000' },
      ],
      items: [initial.json()],
    });
    expect(BigInt(revised.committedTotalMinor) - BigInt(initial.json().amountMinor)).toBe(200_000n);
    const budget = await call(ctx, 'GET', base + '/budget?costCodeId=' + code('06-10'), { as });
    expect(budget.statusCode, budget.body).toBe(200);
    const { asOf, purchaseCommitments } = budget.json();
    expect(purchaseCommitments).toMatchObject({
      currency: 'USD',
      totalMinor: '1200000',
      rows: [
        { costCodeId: code('03-30'), costCode: '03-30', amountMinor: '700000' },
        { costCodeId: code('06-10'), costCode: '06-10', amountMinor: '500000' },
      ],
    });
    const earlier = new Date(asOf + 'T00:00:00Z');
    earlier.setUTCDate(earlier.getUTCDate() - 1);
    const historical = await call(
      ctx,
      'GET',
      base + '/budget?asOf=' + earlier.toISOString().slice(0, 10),
      { as },
    );
    expect(historical.statusCode, historical.body).toBe(200);
    expect(historical.json().purchaseCommitments).toEqual({
      currency: 'USD',
      totalMinor: '0',
      rows: [],
    });
    expect((await call(ctx, 'GET', packagePath + '/purchase-order', { as })).json().order).toEqual(
      initial.json(),
    );

    await drainPurchaseEvents();
    const posted = await ctx.owner.client`
      select aggregate_id, event_type, status from public.domain_events
      where org_id = ${company.orgId} and aggregate_type = 'enterprise_purchase_commitment'
    `;
    expect(posted).toEqual(
      expect.arrayContaining([
        { aggregate_id: proposal.id, event_type: 'cost.commitment_created', status: 'dispatched' },
      ]),
    );
    expect(posted).toHaveLength(2);
    const notices = await ctx.owner.client`
      select recipient_membership_id from public.notifications
      where org_id = ${company.orgId} and dedupe_key like 'cost.commitment_created:%'
    `;
    expect(notices).toEqual(
      Array.from({ length: 2 }, () => ({
        recipient_membership_id: as.membershipId,
      })),
    );
  }, 60_000);
  it('keeps pending bids separate from approved commitments and removes them after award', async () => {
    const company = await createCompany(ctx, { roles: ['finance'] });
    const outside = await createCompany(ctx);
    const projectId = await project(company, 'Budget pending bid view');
    await project(outside, 'Outside pending bid view');
    const as = company.owner;
    const finance = company.as('finance');
    const path = projectRoute + '/' + projectId;
    const budget = path + '/budget';
    const pendingPath = budget + '/pending-bids';
    const version = (revision: number) => ({ 'if-match': String(revision) });
    const load = (route = pendingPath, actor = as) => call(ctx, 'GET', route, { as: actor });
    const code = await call(ctx, 'POST', path + '/purchase-cost-codes', {
      as,
      body: { code: '03-30', label: 'Concrete' },
    });
    expect(code.statusCode, code.body).toBe(201);
    const created = await call(ctx, 'POST', path + '/bid-packages', {
      as,
      body: {
        title: 'Concrete scope',
        scope: 'Provide and install the concrete for the project.',
        dueOn: '2099-08-09',
        clientRequestId: randomUUID(),
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const packageId = created.json().id as string;
    const packagePath = path + '/bid-packages/' + packageId;
    const quoteIds = [];
    for (const [index, [vendorName, amountMinor, validThrough]] of [
      ['Primary bidder', 950_000, '2099-09-01'],
      ['Alternate bidder', 1_025_000, '2099-09-01'],
      ['Expired bidder', 500_000, '2000-01-01'],
    ].entries()) {
      const quote = await call(ctx, 'POST', packagePath + '/quotes', {
        as,
        headers: version(index + 1),
        body: {
          vendorName,
          amountMinor,
          validThrough,
          leadDays: 5,
          qualifications: '',
          clientRequestId: randomUUID(),
        },
      });
      expect(quote.statusCode, quote.body).toBe(201);
      quoteIds.push(quote.json().id);
    }
    expect((await load(pendingPath, outside.owner)).statusCode).toBe(404);
    expect((await load(pendingPath, finance)).statusCode).toBe(404);
    const granted = await call(ctx, 'PUT', budget + '/grants/' + finance.membershipId, {
      as,
      headers: version(0),
      body: { active: true, reason: 'Review the project bids.', clientRequestId: randomUUID() },
    });
    expect(granted.statusCode, granted.body).toBe(200);
    const first = await load(pendingPath + '?limit=1', finance);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().nextCursor).toEqual(expect.any(String));
    const next = await load(
      pendingPath + '?limit=1&cursor=' + encodeURIComponent(first.json().nextCursor),
      finance,
    );
    expect(next.json().nextCursor).toBeNull();
    expect([...first.json().items, ...next.json().items]).toEqual(
      expect.arrayContaining([
        {
          id: quoteIds[0],
          packageId,
          packageTitle: 'Concrete scope',
          vendorName: 'Primary bidder',
          amountMinor: 950_000,
          validThrough: '2099-09-01',
        },
        {
          id: quoteIds[1],
          packageId,
          packageTitle: 'Concrete scope',
          vendorName: 'Alternate bidder',
          amountMinor: 1_025_000,
          validThrough: '2099-09-01',
        },
      ]),
    );
    expect((await load(budget)).json().purchaseCommitments.totalMinor).toBe('0');
    const award = await call(ctx, 'POST', packagePath + '/decision', {
      as,
      headers: version(4),
      body: { quoteId: quoteIds[0], note: 'Confirmed concrete scope and terms.' },
    });
    expect(award.statusCode, award.body).toBe(200);
    expect((await load()).json()).toEqual({ items: [], nextCursor: null });
    const order = await call(ctx, 'POST', packagePath + '/purchase-order', {
      as,
      headers: version(5),
      body: { costCode: '03-30', deliveryAddress: '10 Synthetic Way', requestedDeliveryOn: null },
    });
    expect(order.statusCode, order.body).toBe(201);
    const issued = await call(
      ctx,
      'POST',
      path + '/purchase-orders/' + order.json().id + '/issue',
      {
        as,
        headers: version(1),
        body: {},
      },
    );
    expect(issued.statusCode, issued.body).toBe(200);
    expect((await load(budget)).json().purchaseCommitments.totalMinor).toBe('950000');
  });

  it('blocks purchase issuance after rejection and releases only a current owner waiver', async () => {
    const company = await createCompany(ctx, { roles: ['admin', 'estimator', 'finance'] });
    const outside = await createCompany(ctx);
    const projectId = await project(company, 'Purchase order under overrun review');
    await project(outside, 'Other company variance requests');
    const as = company.owner;
    const purchaser = company.as('admin');
    const projectPath = projectRoute + '/' + projectId;
    const version = (revision: number) => ({ 'if-match': String(revision) });
    const configured = await call(ctx, 'POST', projectPath + '/purchase-cost-codes', {
      as,
      body: { code: '03-30', label: 'Concrete' },
    });
    expect(configured.statusCode, configured.body).toBe(201);
    const budgetPath = projectPath + '/budget';
    const readBudget = () => call(ctx, 'GET', budgetPath, { as });
    const {
      asOf,
      availableCostCodes: [concrete],
    } = (await readBudget()).json();
    const draftBudget = await call(ctx, 'POST', budgetPath, {
      as,
      headers: version(0),
      body: { currency: 'USD', effectiveOn: asOf, clientRequestId: randomUUID() },
    });
    expect(draftBudget.statusCode, draftBudget.body).toBe(201);
    const budgetId = draftBudget.json().id as string;
    const baselinePath = budgetPath + '/' + budgetId;
    const line = await call(ctx, 'POST', baselinePath + '/lines', {
      as,
      headers: version(1),
      body: {
        costCodeId: concrete.id,
        amountMinor: 800_000,
        currency: 'USD',
        description: 'Original concrete allowance',
        unit: 'lump_sum',
        phase: 'Structure',
        fundingSource: 'Base contract',
        clientRequestId: randomUUID(),
      },
    });
    expect(line.statusCode, line.body).toBe(201);
    const approvedBudget = await call(ctx, 'POST', baselinePath + '/approval', {
      as,
      headers: version(2),
      body: { reason: 'Confirmed base allowances.', clientRequestId: randomUUID() },
    });
    expect(approvedBudget.statusCode, approvedBudget.body).toBe(201);
    const original = (await readBudget()).json();
    const created = await call(ctx, 'POST', projectPath + '/bid-packages', {
      as,
      body: {
        title: 'Concrete slab',
        scope: 'Install the approved foundation design',
        dueOn: '2099-08-09',
        clientRequestId: randomUUID(),
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const packagePath = projectPath + '/bid-packages/' + created.json().id;
    const quote = await call(ctx, 'POST', packagePath + '/quotes', {
      as,
      headers: version(1),
      body: {
        vendorName: 'Synthetic concrete vendor',
        amountMinor: 1_000_000,
        validThrough: '2099-09-01',
        qualifications: '',
        leadDays: 5,
        clientRequestId: randomUUID(),
      },
    });
    expect(quote.statusCode, quote.body).toBe(201);
    const award = await call(ctx, 'POST', packagePath + '/decision', {
      as,
      headers: version(2),
      body: { quoteId: quote.json().id, note: 'Award technical scope.' },
    });
    expect(award.statusCode, award.body).toBe(200);
    const policyPath = '/v1/enterprise/finance/variance-policy';
    const controller = company.as('finance');
    const readPolicy = (actor = controller) => call(ctx, 'GET', policyPath, { as: actor });
    const unloaded = await readPolicy();
    expect(unloaded.statusCode, unloaded.body).toBe(200);
    expect(unloaded.json()).toMatchObject({
      current: null,
      history: [],
      recipients: expect.arrayContaining([
        { id: purchaser.membershipId, name: expect.any(String) },
      ]),
    });
    expect((await readPolicy(company.as('estimator'))).statusCode).toBe(403);
    expect((await readPolicy(outside.owner)).json().current).toBeNull();
    const policyInput = {
      rule: { kind: 'amount', amountMinor: 200_000 },
      ownerMembershipId: purchaser.membershipId,
      reason: 'Approve the company alert amount.',
      clientRequestId: randomUUID(),
    };
    const setPolicy = (saved: object, expected: number, actor = controller) =>
      call(ctx, 'PUT', policyPath, {
        as: actor,
        headers: version(expected),
        body: saved,
      });
    expect((await setPolicy(policyInput, 0, company.as('estimator'))).statusCode).toBe(403);
    expect(
      (await setPolicy({ ...policyInput, ownerMembershipId: outside.owner.membershipId }, 0))
        .statusCode,
    ).toBe(400);
    const amountPolicy = await setPolicy(policyInput, 0);
    expect(amountPolicy.statusCode, amountPolicy.body).toBe(200);
    expect((await setPolicy(policyInput, 0)).json()).toEqual(amountPolicy.json());
    const percentPolicy = {
      ...policyInput,
      rule: { kind: 'percent', percentBps: 2500 },
      reason: 'Approve an exact threshold at twenty-five percent.',
      clientRequestId: randomUUID(),
    };
    expect((await setPolicy(percentPolicy, 0)).statusCode).toBe(412);
    const activePolicy = await setPolicy(percentPolicy, 1);
    expect(activePolicy.statusCode, activePolicy.body).toBe(200);
    expect(activePolicy.json()).toMatchObject({
      revision: 2,
      rule: percentPolicy.rule,
      ownerMembershipId: purchaser.membershipId,
    });

    const details = {
      costCode: '03-30',
      deliveryAddress: '123 Synthetic Lane',
      requestedDeliveryOn: null,
    };
    const draft = await call(ctx, 'POST', packagePath + '/purchase-order', {
      as,
      headers: version(3),
      body: details,
    });
    expect(draft.statusCode, draft.body).toBe(201);
    const orderId = draft.json().id as string;
    const orderPath = projectPath + '/purchase-orders/' + orderId;
    const previewInput = { projectId, orderId, rule: { kind: 'amount', amountMinor: 200_001 } };
    const preview = (actor = as) =>
      call(ctx, 'POST', policyPath + '/preview', { as: actor, body: previewInput });
    const expectedImpact = {
      projectId,
      orderId,
      orderRevision: 1,
      budgetVersion: 3,
      allocationMinor: '800000',
      committedMinor: '0',
      proposedMinor: '1000000',
      currentAlert: true,
      proposedAlert: false,
    };
    const reviewedImpact = await preview();
    expect(reviewedImpact.statusCode, reviewedImpact.body).toBe(200);
    expect(reviewedImpact.json()).toEqual(expectedImpact);
    expect((await preview(controller)).statusCode).toBe(404);
    expect((await preview(outside.owner)).statusCode).toBe(404);
    const variancePath = orderPath + '/variances';
    const activity = (actor = as) =>
      call(ctx, 'GET', '/v1/enterprise/finance/projects/' + projectId + '/activity', { as: actor });
    const issue = (revision: number) =>
      call(ctx, 'POST', orderPath + '/issue', { as, headers: version(revision), body: {} });
    const view = (actor = as) => call(ctx, 'GET', variancePath, { as: actor });
    expect((await view(outside.owner)).statusCode).toBe(404);
    expect((await view(purchaser)).json()).toMatchObject({
      canRequest: true,
      current: {
        budgetId,
        budgetVersion: 3,
        allocationMinor: '800000',
        orderRevision: 1,
        orderMinor: '1000000',
        overrunMinor: '200000',
        committedMinor: '0',
      },
    });
    expect((await view()).json().canRequest).toBe(false);
    const body = {
      reason: 'Review the concrete quote variance.',
      reviewedBudgetVersion: 3,
      reviewedCommittedMinor: '0',
      clientRequestId: randomUUID(),
    };
    const submit = (input = body, expected = 1, actor = purchaser) =>
      call(ctx, 'POST', variancePath, { as: actor, headers: version(expected), body: input });
    expect((await submit(body, 1, as)).statusCode).toBe(403);
    expect((await submit({ ...body, reviewedBudgetVersion: 2 })).statusCode).toBe(412);
    expect((await submit({ ...body, reviewedCommittedMinor: '1000' })).statusCode).toBe(412);
    const first = await Promise.all([submit(), submit()]);
    expect(first.map((response) => response.statusCode).sort()).toEqual([200, 201]);
    expect(first[0]!.json()).toEqual(first[1]!.json());
    const firstId = first[0]!.json().id as string;
    expect((await view()).json()).toMatchObject({
      gate: 'review_required',
      items: [{ id: firstId, status: 'awaiting_review', canDecide: true }],
    });
    const ownerActivity = await activity();
    expect(ownerActivity.statusCode, ownerActivity.body).toBe(200);
    expect(ownerActivity.json().currentVariances).toEqual([
      {
        id: firstId,
        orderId,
        orderRevision: 1,
        budgetVersion: 3,
        overrunMinor: '200000',
        canDecide: true,
      },
    ]);
    expect((await activity(purchaser)).json().currentVariances).toMatchObject([
      { id: firstId, canDecide: false },
    ]);
    expect((await activity(outside.owner)).statusCode).toBe(404);
    expect((await issue(1)).statusCode).toBe(409);
    const handlers = buildTaskList({
      platformDb: ctx.platformDb.db,
      mail: ctx.mail,
      mailer: createMailerClient(null),
      config: ctx.config,
    });
    async function drainVarianceEvents() {
      await runOnce({
        connectionString: workerConnectionString(platformTestUrl()),
        taskList: {
          'variance.threshold_crossed': handlers['variance.threshold_crossed'],
          'variance.advisory_triggered': handlers['variance.advisory_triggered'],
          'variance.approved': handlers['variance.approved'],
          'variance.rejected': handlers['variance.rejected'],
        },
        noHandleSignals: true,
        logger: new Logger(() => () => {}),
      });
    }
    await drainVarianceEvents();
    const advisoryNotices = () => ctx.owner.client`
      select recipient_membership_id, link, title from public.notifications
      where org_id = ${company.orgId} and dedupe_key like 'variance.advisory_triggered:%:in_app'
    `;
    expect(await advisoryNotices()).toEqual([
      {
        recipient_membership_id: purchaser.membershipId,
        link: '/enterprise/projects/' + projectId + '/purchase-orders/' + orderId + '/variance',
        title: 'A draft purchase order reached your variance alert threshold',
      },
    ]);
    const rejection = {
      decision: 'rejected',
      authorizedDeltaMinor: 0,
      reason: 'Request a delivery scope correction.',
      clientRequestId: randomUUID(),
    };
    const decide = (id: string, input = rejection, expected = 1, actor = as) =>
      call(ctx, 'POST', variancePath + '/' + id + '/decision', {
        as: actor,
        headers: version(expected),
        body: input,
      });
    expect((await decide(firstId, rejection, 1, purchaser)).statusCode).toBe(403);
    const rejected = await decide(firstId);
    expect(rejected.statusCode, rejected.body).toBe(201);
    expect((await decide(firstId)).json()).toEqual(rejected.json());
    const afterRejection = await activity();
    expect(afterRejection.json().currentVariances).toEqual([]);
    expect(afterRejection.json().activity).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'variance_decided', recordId: firstId }),
      ]),
    );
    expect((await issue(1)).statusCode).toBe(409);
    expect((await readBudget()).json()).toMatchObject({
      baseline: original.baseline,
      allocation: original.allocation,
      purchaseCommitments: { totalMinor: '0' },
    });

    const edit = await call(ctx, 'PATCH', orderPath, {
      as: purchaser,
      headers: version(1),
      body: { ...details, deliveryAddress: '124 Synthetic Lane' },
    });
    expect(edit.statusCode, edit.body).toBe(200);
    const off = await setPolicy(
      {
        rule: { kind: 'off' },
        ownerMembershipId: null,
        reason: 'Stop advisory alerts during budget review.',
        clientRequestId: randomUUID(),
      },
      2,
    );
    expect(off.statusCode, off.body).toBe(200);
    const retained = await readPolicy();
    expect(retained.json().history).toEqual([off.json(), activePolicy.json(), amountPolicy.json()]);
    expect((await preview()).json()).toEqual({
      ...expectedImpact,
      orderRevision: 2,
      currentAlert: false,
    });
    expect((await issue(2)).statusCode).toBe(409);
    expect((await view(purchaser)).json()).toMatchObject({
      gate: 'review_required',
      canRequest: true,
      items: [{ id: firstId, status: 'rejected' }],
    });
    const second = await submit(
      {
        ...body,
        reason: 'Revised delivery scope ready.',
        clientRequestId: randomUUID(),
      },
      2,
    );
    expect(second.statusCode, second.body).toBe(201);
    const secondId = second.json().id as string;
    await drainVarianceEvents();
    const waiver = {
      decision: 'approved',
      authorizedDeltaMinor: 200_000,
      reason: 'Approved this delivery overrun.',
      clientRequestId: randomUUID(),
    };
    expect((await decide(secondId, waiver, 1)).statusCode).toBe(412);
    expect(
      (await decide(secondId, { ...waiver, authorizedDeltaMinor: 200_001 }, 2)).statusCode,
    ).toBe(400);
    const savedWaiver = await decide(secondId, waiver, 2);
    expect(savedWaiver.statusCode, savedWaiver.body).toBe(201);
    expect((await view()).json().gate).toBe('approved');
    const issued = await issue(2);
    expect(issued.statusCode, issued.body).toBe(200);
    expect(issued.json()).toMatchObject({ id: orderId, status: 'issued', amountMinor: 1_000_000 });
    expect((await issue(2)).json()).toEqual(issued.json());
    expect((await readBudget()).json()).toMatchObject({
      baseline: original.baseline,
      allocation: original.allocation,
      purchaseCommitments: { totalMinor: '1000000' },
    });
    await drainVarianceEvents();
    const events = await ctx.owner.client`
      select event_type, status from public.domain_events
      where org_id = ${company.orgId} and aggregate_type = 'enterprise_purchase_variance'
    `;
    expect(events).toHaveLength(4);
    expect(events.every(({ status }) => status === 'dispatched')).toBe(true);
    const advisoryEvents = await ctx.owner.client`
      select status from public.domain_events
      where org_id = ${company.orgId} and event_type = 'variance.advisory_triggered'
    `;
    expect(advisoryEvents).toEqual([{ status: 'dispatched' }, { status: 'dispatched' }]);
    expect(await advisoryNotices()).toHaveLength(1);
    const notices = await ctx.owner.client`
      select recipient_membership_id, link from public.notifications
      where org_id = ${company.orgId} and dedupe_key like 'variance.%:in_app' and dedupe_key not like 'variance.advisory_triggered:%'
    `;
    expect(notices.map(({ recipient_membership_id }) => recipient_membership_id).sort()).toEqual(
      [as.membershipId, as.membershipId, purchaser.membershipId, purchaser.membershipId].sort(),
    );
    expect(new Set(notices.map(({ link }) => link))).toEqual(
      new Set(['/enterprise/projects/' + projectId + '/purchase-orders/' + orderId + '/variance']),
    );
  }, 60_000);
});

describe('Enterprise approved vendor awards', () => {
  it('checks exact qualification and available budget before committing one structured winner', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'admin'] });
    const outsider = await createCompany(ctx);
    const projectId = await project(company, 'Structured award target');
    await project(outsider, 'Unrelated award target');
    const owner = company.owner;
    const manager = company.as('admin');
    const root = projectRoute + '/' + projectId;
    const post = (path: string, body: object, as = owner, revision?: number) =>
      call(ctx, 'POST', path, {
        as, body, ...(revision === undefined ? {} : { headers: { 'if-match': '"' + revision + '"' } }),
      });
    const configured = await post(root + '/purchase-cost-codes', { code: '09', label: 'Floor finishes' });
    expect(configured.statusCode, configured.body).toBe(201);
    const budgetPath = root + '/budget';
    const initial = await call(ctx, 'GET', budgetPath, { as: owner });
    const { asOf, availableCostCodes: [costCode] } = initial.json();
    async function bid(title: string) {
      const result = await post(root + '/bid-packages', {
        title, scope: 'Furnish and install approved flooring.', dueOn: '2099-11-09',
        clientRequestId: randomUUID(),
      });
      expect(result.statusCode, result.body).toBe(201);
      return root + '/bid-packages/' + result.json().id;
    }
    async function quote(path: string, vendorName: string, amountMinor: number, revision: number) {
      const response = await post(path + '/quotes', {
        vendorName, amountMinor, leadDays: 3, validThrough: '2099-12-01', qualifications: 'Approved flooring installer.',
        comparisonDetails: {
          sourceCurrency: 'USD', sourceBaseMinor: amountMinor, taxMinor: 0,
          baseLines: [{ scopeCode: 'FLR', label: 'Installed flooring', quantity: '1', unit: 'ea', unitPriceMinor: amountMinor }],
          alternates: [], exclusions: [],
        },
        clientRequestId: randomUUID(),
      }, owner, revision);
      expect(response.statusCode, response.body).toBe(201);
      return response.json().id as string;
    }
    async function review(path: string, quoteId: string, revision: number, qualified = true) {
      const reply = await post(path + '/quotes/' + quoteId + '/reviews', {
        outcome: 'responsive',
        checklist: [
          { criterion: 'scope', result: 'meets', evidence: 'Complete installation scope.' },
          { criterion: 'schedule', result: 'meets', evidence: 'The stated dates fit the current plan.' },
          { criterion: 'qualifications', result: qualified ? 'meets' : 'does_not_meet', evidence: 'Reviewed vendor documents.' },
        ],
        rationale: 'Reviewed the exact submitted quote.',
        exceptionNote: qualified ? null : 'Vendor must provide missing coverage.',
        clientRequestId: randomUUID(),
      }, owner, revision);
      expect(reply.statusCode, reply.body).toBe(201);
      return reply.json().id as string;
    }
    const awardInput = (quoteId: string) => ({
      responseRevisionId: quoteId,
      costCodeId: costCode.id,
      reason: 'Approved under the current floor finish allowance.',
      clientRequestId: randomUUID(),
    });
    const path = await bid('Main floor finish');
    const first = await quote(path, 'First flooring installer', 45_000, 1);
    const second = await quote(path, 'Second flooring installer', 43_000, 2);
    const approve = (body: object, revision: number, as = manager) =>
      post(path + '/award-approvals', body, as, revision);
    const note = 'Select qualified vendor with approved budget.';
    expect((await post(path + '/decision', { quoteId: first, note }, manager, 3)).statusCode).toBe(409);
    expect((await approve(awardInput(first), 3)).statusCode).toBe(409);
    await review(path, first, 3, false);
    expect((await approve(awardInput(first), 4)).statusCode).toBe(409);
    const signoff = await review(path, first, 4);
    await review(path, second, 5);
    expect((await approve(awardInput(first), 6)).statusCode).toBe(409);

    const draft = await post(budgetPath, { currency: 'USD', effectiveOn: asOf, clientRequestId: randomUUID() }, owner, 0);
    expect(draft.statusCode, draft.body).toBe(201);
    const budget = budgetPath + '/' + draft.json().id;
    const allocation = await post(budget + '/lines', {
      currency: 'USD', costCodeId: costCode.id, amountMinor: 100_000, description: 'Finish allowance',
      unit: 'lump_sum', phase: 'Finish', fundingSource: 'Base contract', clientRequestId: randomUUID(),
    }, owner, 1);
    expect(allocation.statusCode, allocation.body).toBe(201);
    const approval = await post(budget + '/approval', {
      reason: 'Confirmed the floor finish budget.', clientRequestId: randomUUID(),
    }, owner, 2);
    expect(approval.statusCode, approval.body).toBe(201);
    const request = awardInput(first);
    expect((await approve(request, 6, outsider.owner)).statusCode).toBe(404);
    expect((await approve(request, 6, company.as('estimator'))).statusCode).toBe(403);
    const approvals = await Promise.all([approve(request, 6), approve(request, 6)]);
    expect(approvals.map(({ statusCode }) => statusCode).sort(), approvals.map(({ body }) => body).join('\n')).toEqual([200, 201]);
    const reviewed = approvals[0]!.json();
    expect(approvals[1]!.json()).toEqual(reviewed);
    expect(reviewed).toMatchObject({
      responseRevisionId: first, checkedPackageRevision: 6, reviewId: signoff, amountMinor: '45000',
      budget: { budgetVersion: 3, allocationMinor: '100000', committedMinor: '0', openAwardsMinor: '0' },
    });
    const secondReview = await approve(awardInput(second), 6);
    expect(secondReview.statusCode, secondReview.body).toBe(201);
    expect((await post(path + '/decision', { quoteId: second, note, approvalId: reviewed.id }, manager, 6)).statusCode).toBe(404);
    const winners = await Promise.all([
      post(path + '/decision', { quoteId: first, note, approvalId: reviewed.id }, manager, 6),
      post(path + '/decision', { quoteId: second, note, approvalId: secondReview.json().id }, manager, 6),
    ]);
    expect(winners.map(({ statusCode }) => statusCode).sort(), winners.map(({ body }) => body).join('\n')).toEqual([200, 412]);
    const winner = winners.find(({ statusCode }) => statusCode === 200)!.json();
    expect(winner.award.outcomes).toHaveLength(2);
    expect(winner.award.outcomes).toContainEqual({ responseRevisionId: winner.awardedQuoteId, outcome: 'selected' });
    expect(winner.award.outcomes).toContainEqual({ responseRevisionId: winner.awardedQuoteId === first ? second : first, outcome: 'declined' });
    const collection = await call(ctx, 'GET', path, { as: manager });
    expect(collection.json().package.award).toEqual(winner.award);
    const taskList = buildTaskList({
      platformDb: ctx.platformDb.db, mail: ctx.mail, mailer: createMailerClient(null), config: ctx.config,
    });
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      taskList: {
        'bid.award_approved': taskList['bid.award_approved']!,
        'bid.award_awarded': taskList['bid.award_awarded']!,
      },
      noHandleSignals: true,
      logger: new Logger(() => () => {}),
    });
    const awards = await ctx.owner.client`
      select event_type, status from public.domain_events where org_id = ${company.orgId}
        and event_type in ('bid.award_approved','bid.award_awarded') order by event_type
    `;
    expect(awards).toEqual([
      { event_type: 'bid.award_approved', status: 'dispatched' },
      { event_type: 'bid.award_approved', status: 'dispatched' },
      { event_type: 'bid.award_awarded', status: 'dispatched' },
    ]);
    const notified = await ctx.owner.client`
      select recipient_membership_id, channel from public.notifications where org_id = ${company.orgId}
        and dedupe_key like 'bid.award_%'
    `;
    expect(notified).toEqual(Array.from({ length: 3 }, () => ({
      recipient_membership_id: manager.membershipId, channel: 'in_app',
    })));


    const next = await bid('Second floor finish');
    const more = await quote(next, 'Additional floor work', 60_000, 1);
    await review(next, more, 2);
    const overBudget = await post(next + '/award-approvals', awardInput(more), manager, 3);
    expect(overBudget.statusCode, overBudget.body).toBe(409);
    expect(overBudget.json().detail).toContain('insufficient available budget');
    const saved = await ctx.owner.client`
      select count(*)::int as count from enterprise_suite.bid_approved_awards where org_id = ${company.orgId}
    `;
    expect(saved).toEqual([{ count: 1 }]);
  });
});

describe('Enterprise purchase delivery addresses', () => {
  it('pins a scoped saved address to one award purchase order and preserves the issued address', async () => {
    const company = await createCompany(ctx, { roles: ['estimator'] });
    const outsider = await createCompany(ctx);
    const projectId = await project(company, 'Receiving yard project');
    const another = await project(company, 'Separate receiving project');
    await project(outsider, 'Unrelated receiving project');
    const owner = company.owner;
    const root = projectRoute + '/' + projectId;
    const directory = root + '/purchase-delivery-addresses';
    const post = (path: string, body: object, revision?: number, as = owner) => call(ctx, 'POST', path, {
      as, body, ...(revision === undefined ? {} : { headers: { 'if-match': '"' + revision + '"' } }),
    });
    const address = {
      label: 'North loading dock',
      address: '120 Fixture Road, North Gate, Springfield, IL 62704',
      clientRequestId: randomUUID(),
    };
    expect((await post(directory, address, undefined, company.as('estimator'))).statusCode).toBe(403);
    expect((await call(ctx, 'GET', directory, { as: outsider.owner })).statusCode).toBe(404);
    const locations = await Promise.all([post(directory, address), post(directory, address)]);
    expect(locations.map(({ statusCode }) => statusCode).sort(), locations.map(({ body }) => body).join('\n')).toEqual([200, 201]);
    expect(locations[0]!.json()).toEqual(locations[1]!.json());
    const saved = locations[0]!.json();
    expect((await post(directory, { ...address, address: 'Different fixture address' })).statusCode).toBe(409);
    const outside = await post(projectRoute + '/' + another + '/purchase-delivery-addresses', {
      ...address, address: '201 Unrelated Fixture Road', clientRequestId: randomUUID(),
    });
    expect(outside.statusCode, outside.body).toBe(201);
    const listing = await call(ctx, 'GET', directory, { as: owner });
    expect(listing.json()).toEqual({ items: [saved] });
    const code = await post(root + '/purchase-cost-codes', { code: '06', label: 'Framing' });
    expect(code.statusCode, code.body).toBe(201);
    const bid = await post(root + '/bid-packages', {
      title: 'Frame delivery', scope: 'Deliver approved framing supplies', dueOn: '2099-08-01', clientRequestId: randomUUID(),
    });
    expect(bid.statusCode, bid.body).toBe(201);
    const path = root + '/bid-packages/' + bid.json().id;
    const quote = await post(path + '/quotes', {
      vendorName: 'Fixture framing supplier', amountMinor: 60000, validThrough: '2099-08-15',
      leadDays: 5, qualifications: '', clientRequestId: randomUUID(),
    }, 1);
    expect(quote.statusCode, quote.body).toBe(201);
    const decision = await post(path + '/decision', {
      quoteId: quote.json().id, note: 'Approved the supplier and installation scope.',
    }, 2);
    expect(decision.statusCode, decision.body).toBe(200);
    const orderPath = path + '/purchase-order';
    const input = { costCode: '06', deliveryAddressId: saved.id, requestedDeliveryOn: null };
    expect((await post(orderPath, { ...input, deliveryAddressId: outside.json().id }, 3)).statusCode).toBe(404);
    expect((await post(orderPath, { ...input, deliveryAddress: address.address }, 3)).statusCode).toBe(400);
    const drafts = await Promise.all([post(orderPath, input, 3), post(orderPath, input, 3)]);
    expect(drafts.map(({ statusCode }) => statusCode).sort(), drafts.map(({ body }) => body).join('\n')).toEqual([200, 201]);
    expect(drafts[0]!.json()).toEqual(drafts[1]!.json());
    const order = drafts[0]!.json();
    expect(order).toMatchObject({ quoteId: quote.json().id, deliveryAddressId: saved.id, deliveryAddress: address.address, amountMinor: 60000 });
    const changed = await post(directory, { ...address, address: '25 East Fixture Avenue', clientRequestId: randomUUID() });
    expect(changed.statusCode, changed.body).toBe(201);
    expect((await call(ctx, 'GET', orderPath, { as: owner })).json().order).toEqual(order);
    const orderResource = root + '/purchase-orders/' + order.id;
    const legacyPatch = await call(ctx, 'PATCH', orderResource, {
      as: owner, headers: { 'if-match': '"1"' },
      body: { costCode: '06', deliveryAddress: address.address, requestedDeliveryOn: '2099-08-04' },
    });
    expect(legacyPatch.statusCode, legacyPatch.body).toBe(200);
    expect(legacyPatch.json().deliveryAddressId).toBe(saved.id);
    const issued = await post(orderResource + '/issue', {}, 2);
    expect(issued.statusCode, issued.body).toBe(200);
    expect(issued.json()).toMatchObject({ status: 'issued', deliveryAddress: address.address, deliveryAddressId: saved.id });
    const costs = await call(ctx, 'GET', root + '/purchase-orders', { as: owner });
    expect(costs.json().committedTotalMinor).toBe('60000');
    const tasks = buildTaskList({
      platformDb: ctx.platformDb.db, mail: ctx.mail, mailer: createMailerClient(null), config: ctx.config,
    });
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      taskList: { 'purchase.delivery_linked': tasks['purchase.delivery_linked']! },
      noHandleSignals: true,
      logger: new Logger(() => () => {}),
    });
    const events = await ctx.owner.client`
      select status, payload from public.domain_events
      where org_id = ${company.orgId} and event_type = 'purchase.delivery_linked' and aggregate_id = ${order.id}
    `;
    expect(events).toEqual([{
      status: 'dispatched', payload: { projectId, orderId: order.id, deliveryAddressId: saved.id },
    }]);
    const receipts = await ctx.owner.client`
      select title from public.notifications where org_id = ${company.orgId}
        and dedupe_key = ${'purchase.delivery_linked:' + order.id + ':in_app'}
    `;
    expect(receipts).toEqual([{ title: 'Purchase draft saved with a project delivery address' }]);

  });
});

describe('Enterprise purchase awarded source lines', () => {
  it('rejects missing amounts and a source total that differs from the winning amount', () => {
    const quote = {
      id: randomUUID(),
      amountMinor: 12_600,
      comparisonDetails: {
        sourceCurrency: 'USD',
        sourceBaseMinor: 12_500,
        taxMinor: 900,
        baseLines: [{
          scopeCode: 'MAT', label: 'Framing materials', quantity: '1.25', unit: 'ea' as const,
          unitPriceMinor: 10_000,
        }],
        alternates: [],
        exclusions: [],
      },
    };
    const award = { id: randomUUID(), approvalId: randomUUID(), costCode: '06' };
    expect(() => purchaseSourceLineSnapshot(quote, award)).toThrow('must reconcile');
    expect(() => purchaseSourceLineSnapshot({
      ...quote, comparisonDetails: { ...quote.comparisonDetails, taxMinor: null },
    }, award)).toThrow('a recorded tax amount');
    expect(() => purchaseSourceLineSnapshot({
      ...quote, comparisonDetails: { ...quote.comparisonDetails,
        baseLines: [{ ...quote.comparisonDetails.baseLines[0]!, quantity: null }] },
    }, award)).toThrow('quantity and unit price for MAT');
  });

  it.each([
    { currency: 'USD', selected: false, automatic: 'manual' },
    { currency: 'JPY', selected: false, automatic: 'manual' },
    { currency: 'USD', selected: true, automatic: 'manual' },
    { currency: 'JPY', selected: true, automatic: 'manual' },
    { currency: 'USD', selected: true, automatic: 'enabled' },
    { currency: 'USD', selected: true, automatic: 'paused' },
  ])(
    'copies $currency winning lines and tax, commits the exact total, and uses selected alternates $selected with draft policy $automatic',
    async ({ currency, selected, automatic }) => {
      const company = await createCompany(ctx, { roles: ['estimator'] });
      const projectId = await project(company, 'Approved line purchase');
      const owner = company.owner;
      const root = projectRoute + '/' + projectId;
      const post = (path: string, body: object, revision?: number) => call(ctx, 'POST', path, {
        as: owner, body, ...(revision === undefined ? {} : { headers: { 'if-match': '"' + revision + '"' } }),
      });
      const costCode = await post(root + '/purchase-cost-codes', { code: '06', label: 'Framing' });
      expect(costCode.statusCode, costCode.body).toBe(201);
      expect((await post(root + '/purchase-cost-codes', { code: '07', label: 'Other scope' })).statusCode).toBe(201);
      const budgetRoot = root + '/budget';
      const settings = await call(ctx, 'GET', budgetRoot, { as: owner });
      const { asOf, availableCostCodes } = settings.json();
      const configured = availableCostCodes.find((code: { code: string }) => code.code === '06');
      const budget = await post(budgetRoot, { currency: 'USD', effectiveOn: asOf, clientRequestId: randomUUID() }, 0);
      expect(budget.statusCode, budget.body).toBe(201);
      const budgetUrl = budgetRoot + '/' + budget.json().id;
      const funded = await post(budgetUrl + '/lines', {
        costCodeId: configured.id, amountMinor: 100000, currency: 'USD', description: 'Frame and decking allowance',
        unit: 'lump_sum', phase: 'Structure', fundingSource: 'Base contract', clientRequestId: randomUUID(),
      }, 1);
      expect(funded.statusCode, funded.body).toBe(201);
      expect((await post(budgetUrl + '/approval', { reason: 'Approved framing funds.', clientRequestId: randomUUID() }, 2)).statusCode).toBe(201);

      const bid = await post(root + '/bid-packages', {
        title: 'Framing supplies', scope: 'Deliver the approved framing and hardware scope.',
        dueOn: '2099-08-01', clientRequestId: randomUUID(),
      });
      expect(bid.statusCode, bid.body).toBe(201);
      const path = root + '/bid-packages/' + bid.json().id;
      const source = {
        sourceCurrency: currency, sourceBaseMinor: 35_001, taxMinor: 2625,
        baseLines: [
          { scopeCode: 'DECK', label: 'Decking package', unit: 'sq_yd', quantity: '1.25', unitPriceMinor: 12_001 },
          { scopeCode: 'HARD', label: 'Fastener pack', unit: 'ea', quantity: '2', unitPriceMinor: 10_000 },
        ],
        alternates: [
          { scopeCode: 'ALT', label: 'Optional finish', amountMinor: 5500, leadDays: null, inclusion: 'optional' },
          { scopeCode: 'CREDIT', label: 'Reusable pallet credit', amountMinor: -1501, leadDays: null },
          { scopeCode: 'UNPRICED', label: 'Unpriced extra', amountMinor: null, leadDays: null },
          { scopeCode: 'INCLUDED', label: 'Included decking', amountMinor: 500, leadDays: null, inclusion: 'included' },
        ],
        exclusions: ['Installation by others.'],
      };
      const quote = await post(path + '/quotes', {
        vendorName: 'Fixture framing supplier', amountMinor: 37_626, leadDays: 3, validThrough: '2099-08-15',
        qualifications: '', comparisonDetails: source, clientRequestId: randomUUID(),
      }, 1);
      expect(quote.statusCode, quote.body).toBe(201);
      const quoteId = quote.json().id;
      const review = await post(path + '/quotes/' + quoteId + '/reviews', {
        outcome: 'responsive', checklist: [
          { criterion: 'scope', result: 'meets', evidence: 'Includes the two requested material lines.' },
          { criterion: 'schedule', result: 'meets', evidence: 'Delivery is within our work window.' },
          { criterion: 'qualifications', result: 'meets', evidence: 'Supplier credentials approved.' },
        ],
        rationale: 'Reviewed complete supply scope.', exceptionNote: null, clientRequestId: randomUUID(),
      }, 2);
      expect(review.statusCode, review.body).toBe(201);
      const address = await post(root + '/purchase-delivery-addresses', {
        label: 'North dock', address: '120 Fixture Road, Springfield, IL', clientRequestId: randomUUID(),
      });
      expect(address.statusCode, address.body).toBe(201);
      const draftPolicyPath = '/v1/enterprise/bidding/automatic-purchase-drafts';
      const configuredAddress = automatic === 'manual' ? undefined : address.json().id as string;
      if (configuredAddress) {
        const initial = await call(ctx, 'GET', draftPolicyPath, { as: owner });
        expect(initial.json()).toEqual({ enabled: true, revision: 0, history: [] });
        expect((await call(ctx, 'GET', draftPolicyPath, { as: company.as('estimator') })).statusCode).toBe(403);
        const options = await call(ctx, 'GET', path + '/award-approvals?quoteId=' + quoteId, { as: owner });
        expect(options.json().automaticDrafts).toMatchObject({ enabled: true, addresses: [
          { id: configuredAddress, label: 'North dock' },
        ] });
      }
      const prepare = (codes = selected ? ['CREDIT', 'ALT'] : []) => post(path + '/award-approvals', {
        responseRevisionId: quoteId, costCodeId: configured.id,
        reason: 'Approved against the framing allowance.', clientRequestId: randomUUID(),
        ...(codes.length && { alternateCodes: codes }),
        ...(configuredAddress && { autoDraftDeliveryAddressId: configuredAddress }),
      }, 3);
      if (selected) {
        for (const blocked of ['UNPRICED', 'INCLUDED', 'UNKNOWN'])
          expect((await prepare([blocked])).statusCode).toBe(400);
      }
      const recordRate = async (rate: string, expectedRevision: number) => {
        const reply = await post('/v1/enterprise/bidding/exchange-rates', {
          sourceCurrency: 'JPY', targetCurrency: 'USD', effectiveOn: asOf, rate, expectedRevision,
          sourceReference: 'Checked treasury reference ' + expectedRevision,
          approvalReason: 'Approved the effective treasury reference for purchasing.',
          clientRequestId: randomUUID(),
        });
        expect(reply.statusCode, reply.body).toBe(201);
        return reply.json();
      };
      if (currency === 'JPY') {
        const missing = await prepare();
        expect(missing.statusCode).toBe(409);
        expect(missing.json().detail).toContain('approved exchange rate');
        await recordRate('0.00675', 0);
        const earlier = await prepare();
        expect(earlier.statusCode, earlier.body).toBe(201);
        expect(earlier.json().amountMinor).toBe(selected ? '28097' : '25398');
        await recordRate('0.00672', 1);
        const stale = await post(path + '/decision', {
          quoteId, approvalId: earlier.json().id, note: 'Previous approval used a different rate.',
        }, 3);
        expect(stale.statusCode, stale.body).toBe(412);
      }
      const approval = await prepare();
      expect(approval.statusCode, approval.body).toBe(201);
      const fx = approval.json().fxConversion;
      const expectedTotal = currency === 'JPY' ? (selected ? 27972 : 25285) : (selected ? 41625 : 37626);
      if (selected)
        expect(approval.json().selectedAlternates).toMatchObject([
          { scopeCode: 'ALT', amountMinor: 5500 }, { scopeCode: 'CREDIT', amountMinor: -1501 },
        ]);
      if (currency === 'JPY') {
        expect(fx).toMatchObject({
          rate: { sourceCurrency: 'JPY', targetCurrency: 'USD', rate: '0.00672', revision: 2 },
          sourceAmountMinor: selected ? '41625' : '37626', budgetAmountMinor: String(expectedTotal),
        });
      }
      if (configuredAddress) expect(approval.json().autoDraftDeliveryAddressId).toBe(configuredAddress);
      if (automatic === 'paused') {
        const change = {
          enabled: false, expectedRevision: 0, reason: 'Pause automatic creation during purchasing review.',
          clientRequestId: randomUUID(),
        };
        const writePolicy = (body: object, as = owner) => call(ctx, 'PUT', draftPolicyPath, { as, body });
        expect((await writePolicy(change, company.as('estimator'))).statusCode).toBe(403);
        const saves = await Promise.all([writePolicy(change), writePolicy(change)]);
        expect(saves.map(({ statusCode }) => statusCode).sort()).toEqual([200, 201]);
        expect(saves[0]!.json()).toEqual(saves[1]!.json());
        expect((await writePolicy({ ...change, enabled: true, clientRequestId: randomUUID() })).statusCode).toBe(412);
        expect((await prepare()).statusCode).toBe(409);
      }
      const decision = await post(path + '/decision', {
        quoteId, approvalId: approval.json().id, note: 'Selected the approved two-line supply quote.',
      }, 3);
      expect(decision.statusCode, decision.body).toBe(200);
      const award = decision.json().award;
      expect(award.selectedAlternates).toEqual(approval.json().selectedAlternates);
      if (currency === 'JPY') {
        expect(award.fxConversion).toEqual(fx);
        await recordRate('0.007', 2);
      }
      const order = path + '/purchase-order';
      const input = {
        awardId: award.id, costCode: '06', deliveryAddressId: address.json().id,
        requestedDeliveryOn: '2099-08-04',
      };
      const snapshot = await call(ctx, 'GET', order, { as: owner });
      if (automatic === 'enabled') {
        expect(snapshot.json().order).toMatchObject({
          status: 'draft', amountMinor: expectedTotal, deliveryAddressId: configuredAddress,
          awardSource: { awardId: award.id, quoteRevisionId: quoteId, totalMinor: String(expectedTotal) },
        });
      } else {
        expect(snapshot.json().order).toBeNull();
        const manualAddress = await post(order, {
          awardId: award.id, costCode: '06', deliveryAddress: '120 Fixture Road, Springfield, IL',
        }, 4);
        expect(manualAddress.statusCode, manualAddress.body).toBe(400);
        expect((await post(order, { ...input, awardId: randomUUID() }, 4)).statusCode).toBe(404);
        if (currency === 'JPY' || selected)
          expect((await post(order, { ...input, awardId: undefined }, 4)).statusCode).toBe(400);
        expect((await post(order, { ...input, costCode: '07' }, 4)).statusCode).toBe(400);
      }
      const converted = await Promise.all([post(order, input, 4), post(order, input, 4)]);
      expect(converted.map(({ statusCode }) => statusCode).sort(), converted.map(({ body }) => body).join('\n')).toEqual(automatic === 'enabled' ? [200, 200] : [200, 201]);
      const drafted = converted[0]!.json();
      expect(converted[1]!.json()).toEqual(drafted);
      if (automatic === 'enabled') expect(drafted).toEqual(snapshot.json().order);
      if (currency === 'JPY') {
        expect(drafted).toMatchObject({ amountMinor: expectedTotal, awardSource: {
          awardId: award.id, quoteRevisionId: quoteId, approvalId: approval.json().id,
          sourceTaxMinor: '2625', fxConversion: fx, baseMinor: '23521', taxMinor: '1764', totalMinor: String(expectedTotal),
          lines: [
            { scopeCode: 'DECK', unitPriceMinor: '8065', extendedMinor: '10081',
              sourceUnitPriceMinor: '12001', sourceExtendedMinor: '15001', costCode: '06' },
            { scopeCode: 'HARD', unitPriceMinor: '6720', extendedMinor: '13440',
              sourceUnitPriceMinor: '10000', sourceExtendedMinor: '20000', costCode: '06' },
          ],
        } });
      } else expect(drafted).toMatchObject({ amountMinor: expectedTotal, awardSource: {
        awardId: award.id, quoteRevisionId: quoteId, approvalId: approval.json().id,
        baseMinor: '35001', taxMinor: '2625', totalMinor: String(expectedTotal),
        lines: [
          { scopeCode: 'DECK', quantity: '1.25', unitPriceMinor: '12001', extendedMinor: '15001', costCode: '06' },
          { scopeCode: 'HARD', quantity: '2', unitPriceMinor: '10000', extendedMinor: '20000', costCode: '06' },
        ],
      } });
      if (selected) {
        expect(drafted.awardSource.alternateAdjustments).toMatchObject([
          { scopeCode: 'ALT', costCode: '06', amountMinor: currency === 'JPY' ? '3696' : '5500' },
          { scopeCode: 'CREDIT', costCode: '06', amountMinor: currency === 'JPY' ? '-1009' : '-1501' },
        ]);
      } else expect(drafted.awardSource.alternateAdjustments).toBeUndefined();
      const before = await call(ctx, 'GET', root + '/purchase-orders', { as: owner });
      expect(before.json().committedTotalMinor).toBe('0');
      const issued = await post(root + '/purchase-orders/' + drafted.id + '/issue', {}, 1);
      expect(issued.statusCode, issued.body).toBe(200);
      expect(issued.json().awardSource).toEqual(drafted.awardSource);
      const after = await call(ctx, 'GET', root + '/purchase-orders', { as: owner });
      expect(after.json().committedTotalMinor).toBe(String(expectedTotal));
      expect(after.json().items[0].awardSource).toEqual(drafted.awardSource);
    },
  );
});

describe('Enterprise vendor bid responsiveness', () => {
  it('requires evidence and an exception for unmet scope, deduplicates reviews, and keeps reviewed quotes unchanged', async () => {
    const company = await createCompany(ctx, { roles: ['admin', 'estimator'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Outside review project');
    const projectId = await project(company, 'Commercial roofing procurement');
    const as = company.owner;
    const admin = company.as('admin');
    const packages = projectRoute + '/' + projectId + '/bid-packages';
    const created = await call(ctx, 'POST', packages, {
      as,
      body: {
        title: 'Roofing materials for east wing',
        scope: 'Provide membrane, adhesive, and flashing',
        dueOn: '2099-08-09',
        clientRequestId: randomUUID(),
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const packageId = created.json().id;
    const detailPath = packages + '/' + packageId;
    const revision = (value: number) => ({ 'if-match': '"' + value + '"' });
    const record = async (value: number, vendorName: string, amountMinor: number) => {
      const result = await call(ctx, 'POST', detailPath + '/quotes', {
        as,
        headers: revision(value),
        body: {
          vendorName,
          amountMinor,
          validThrough: '2099-09-01',
          qualifications: '',
          leadDays: 7,
          clientRequestId: randomUUID(),
        },
      });
      expect(result.statusCode, result.body).toBe(201);
      return result.json();
    };
    const low = await record(1, 'Low Price Materials', 382000);
    const high = await record(2, 'Complete Materials', 430000);
    const reviewPath = detailPath + '/quotes/' + low.id + '/reviews';
    const checklist = [
      { criterion: 'scope', result: 'does_not_meet', evidence: 'Flashing is excluded.' },
      { criterion: 'schedule', result: 'meets', evidence: 'Delivery fits the work window.' },
      {
        criterion: 'qualifications',
        result: 'meets',
        evidence: 'Submittals meet specified product criteria.',
      },
    ];
    const attempted = {
      outcome: 'responsive',
      checklist,
      rationale: 'Reviewed quote against package requirements.',
      exceptionNote: null,
      clientRequestId: randomUUID(),
    };
    const review = (value: number, body: unknown, member = admin, path = reviewPath) =>
      call(ctx, 'POST', path, { as: member, headers: revision(value), body });
    expect((await review(3, attempted)).statusCode).toBe(400);
    const rejected = { ...attempted, outcome: 'nonresponsive' };
    expect(
      (await review(3, { ...rejected, checklist: [checklist[0], checklist[1], checklist[1]] }))
        .statusCode,
    ).toBe(400);
    expect((await review(2, rejected)).statusCode).toBe(412);
    expect((await review(3, rejected, company.as('estimator'))).statusCode).toBe(403);
    expect((await review(3, rejected, outsider.owner)).statusCode).toBe(404);
    expect(
      (await review(3, rejected, admin, detailPath + '/quotes/' + randomUUID() + '/reviews'))
        .statusCode,
    ).toBe(404);

    const [first, retry] = await Promise.all([review(3, rejected), review(3, rejected)]);
    expect([first.statusCode, retry.statusCode].sort(), first.body + retry.body).toEqual([
      200, 201,
    ]);
    expect(first.json()).toEqual(retry.json());
    expect(first.json()).toMatchObject({
      quoteId: low.id,
      outcome: 'nonresponsive',
      checklist,
      packageRevision: 4,
    });
    expect(first.headers.etag).toBe('"4"');
    const award = (value: number, quoteId: string) =>
      call(ctx, 'POST', detailPath + '/decision', {
        as,
        headers: revision(value),
        body: { quoteId, note: 'Reviewed scope and documented qualifications.' },
      });
    expect((await award(4, low.id)).statusCode).toBe(409);

    const exception = {
      ...attempted,
      exceptionNote: 'Flashing will be furnished under the approved existing material order.',
      clientRequestId: randomUUID(),
    };
    const accepted = await review(4, exception);
    expect(accepted.statusCode, accepted.body).toBe(201);
    expect(accepted.json()).toMatchObject({
      quoteId: low.id,
      outcome: 'responsive',
      checklist,
      rationale: exception.rationale,
      exceptionNote: exception.exceptionNote,
      packageRevision: 5,
    });
    const collection = await call(ctx, 'GET', detailPath, { as: company.as('estimator') });
    expect(collection.statusCode, collection.body).toBe(200);
    expect(collection.json()).toMatchObject({
      package: { status: 'collecting', revision: 5, awardedQuoteId: null },
      quotes: [low, high],
      reviews: [accepted.json()],
    });
    expect((await award(5, high.id)).statusCode).toBe(200);
    expect((await review(6, { ...rejected, clientRequestId: randomUUID() })).statusCode).toBe(409);
    const audit = await ctx.owner.client`
      select actor_user_id, after_state from enterprise_suite.audit_events
      where org_id = ${company.orgId}
        and object_id = ${packageId}
        and action = 'bid_package.quote_reviewed'
      order by (after_state->>'packageRevision')::int
    `;
    expect(audit).toMatchObject([
      {
        actor_user_id: admin.userId,
        after_state: { id: first.json().id, outcome: 'nonresponsive' },
      },
      {
        actor_user_id: admin.userId,
        after_state: { id: accepted.json().id, outcome: 'responsive' },
      },
    ]);
  });

  it('commits only one winner across simultaneous exclusive award decisions', async () => {
    const company = await createCompany(ctx);
    const projectId = await project(company, 'Exclusive canopy procurement');
    const as = company.owner;
    const url = projectRoute + '/' + projectId + '/bid-packages';
    const opened = await call(ctx, 'POST', url, {
      as,
      body: {
        title: 'Canopy scope',
        scope: 'Supply the complete entrance canopy',
        dueOn: '2099-08-09',
        clientRequestId: randomUUID(),
      },
    });
    expect(opened.statusCode, opened.body).toBe(201);
    const bid = url + '/' + opened.json().id;
    const candidates = [];
    for (const number of [1, 2]) {
      const quote = await call(ctx, 'POST', bid + '/quotes', {
        as,
        headers: { 'if-match': '"' + number + '"' },
        body: {
          vendorName: 'Canopy Vendor ' + number,
          amountMinor: 700000 + number * 10000,
          validThrough: '2099-09-01',
          qualifications: '',
          leadDays: 7,
          clientRequestId: randomUUID(),
        },
      });
      expect(quote.statusCode, quote.body).toBe(201);
      candidates.push(quote.json().id);
    }
    const outcomes = await Promise.all(
      candidates.map((quoteId) =>
        call(ctx, 'POST', bid + '/decision', {
          as,
          headers: { 'if-match': '"3"' },
          body: { quoteId, note: 'Reviewed complete scope and price.' },
        }),
      ),
    );
    expect(
      outcomes.map(({ statusCode }) => statusCode).sort(),
      outcomes.map(({ body }) => body).join(' '),
    ).toEqual([200, 412]);
    const accepted = outcomes.find(({ statusCode }) => statusCode === 200)?.json();
    expect(accepted.status).toBe('awarded');
    const detail = await call(ctx, 'GET', bid, { as });
    expect(detail.json().package).toMatchObject({
      awardedQuoteId: accepted.awardedQuoteId,
      status: 'awarded',
      revision: 4,
    });
    const awards = await ctx.owner.client`
      select id from enterprise_suite.audit_events
      where org_id = ${company.orgId} and object_id = ${opened.json().id} and action = 'bid_package.awarded'
    `;
    expect(awards).toHaveLength(1);
  });
});

describe('Enterprise Takeoff plan sets', () => {
  it('imports every PDF sheet from the selected vault revisions, preserves prior versions, and deduplicates imports', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Outside takeoff project');
    const projectId = await project(company, 'Plan takeoff fixture');
    const secondProject = await project(company, 'Separate plans');
    const base = projectRoute + '/' + projectId;
    const as = company.owner;
    const estimator = company.as('estimator');
    const docs = base + '/documents';
    const route = base + '/takeoff/plan-sets';
    const threePages = pdfFromPages([
      { width: 1224, height: 792 },
      { width: 612, height: 792, rotation: 90 },
      { width: 1000, height: 1000 },
    ]);
    const onePage = pdfFromPages([{ width: 600, height: 600 }]);
    const planUpload = {
      title: 'Canopy drawings',
      category: 'plans',
      filename: 'canopy-IFB.pdf',
      contentBase64: Buffer.from(threePages).toString('base64'),
      clientRequestId: randomUUID(),
    };
    const original = await call(ctx, 'POST', docs, { as, body: planUpload });
    expect(original.statusCode, original.body).toBe(201);
    const version1 = original.json();
    const replacement = await call(ctx, 'POST', docs + '/' + version1.documentSetId + '/versions', {
      as,
      headers: { 'if-match': '"1"' },
      body: {
        filename: 'canopy-addendum.pdf',
        contentBase64: Buffer.from(onePage).toString('base64'),
        revisionNote: 'Added revised canopy details.',
        clientRequestId: randomUUID(),
      },
    });
    expect(replacement.statusCode, replacement.body).toBe(201);
    const version2 = replacement.json();
    const unrelated = await call(ctx, 'POST', docs, {
      as,
      body: { ...planUpload, category: 'contract', clientRequestId: randomUUID() },
    });
    expect(unrelated.statusCode, unrelated.body).toBe(201);

    const sources = await call(ctx, 'GET', base + '/takeoff/sources', { as: estimator });
    expect(sources.statusCode, sources.body).toBe(200);
    expect(
      new Set(sources.json().items.map((item: { versionId: string }) => item.versionId)),
    ).toEqual(new Set([version1.id, version2.id]));
    const input = {
      title: 'Entry canopy issued for bid',
      revisionLabel: 'IFB R1',
      versionIds: [version1.id],
      clientRequestId: randomUUID(),
    };
    const submit = (body = input, member = estimator, target = route) =>
      call(ctx, 'POST', target, { as: member, body });
    expect((await submit(input, company.as('reviewer'))).statusCode).toBe(403);
    expect((await submit(input, outsider.owner)).statusCode).toBe(404);
    expect(
      (await submit(input, estimator, projectRoute + '/' + secondProject + '/takeoff/plan-sets'))
        .statusCode,
    ).toBe(404);
    expect((await submit({ ...input, versionIds: [unrelated.json().id] })).statusCode).toBe(404);
    expect((await submit({ ...input, versionIds: [version1.id, version1.id] })).statusCode).toBe(
      400,
    );

    const [first, retry] = await Promise.all([submit(), submit()]);
    expect([first.statusCode, retry.statusCode].sort(), first.body + retry.body).toEqual([
      200, 201,
    ]);
    expect(first.json()).toEqual(retry.json());
    const plan = first.json();
    expect(plan).toMatchObject({
      title: input.title,
      revisionLabel: 'IFB R1',
      sourceCount: 1,
      sheetCount: 3,
    });
    expect((await submit({ ...input, revisionLabel: 'Changed request' })).statusCode).toBe(409);
    const detailPath = route + '/' + plan.id;
    const detail = await call(ctx, 'GET', detailPath, { as: estimator });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().plan).toEqual(plan);

    const requestedSheet = detail.json().sheets[1].id;
    const contextPath =
      '/v1/enterprise/takeoff/plan-sets/' + plan.id + '/sheets/' + requestedSheet + '/context';
    const context = await call(ctx, 'GET', contextPath, { as: estimator });
    expect(context.statusCode, context.body).toBe(200);
    expect(context.json()).toEqual({ projectId });
    expect((await call(ctx, 'GET', contextPath, { as: outsider.owner })).statusCode).toBe(404);
    expect(
      (await call(ctx, 'GET', contextPath.replace(plan.id, randomUUID()), { as: estimator }))
        .statusCode,
    ).toBe(404);
    expect((await call(ctx, 'GET', contextPath)).statusCode).toBe(401);
    expect((await call(ctx, 'GET', route, { as: outsider.owner })).statusCode).toBe(404);
    expect(detail.json().sheets).toMatchObject([
      {
        sourceVersionId: version1.id,
        sourceRevision: 1,
        pageNumber: 1,
        pageLabel: '1',
        widthPoints: 1224,
        heightPoints: 792,
        rotation: 0,
      },
      {
        sourceVersionId: version1.id,
        sourceRevision: 1,
        pageNumber: 2,
        pageLabel: '2',
        widthPoints: 612,
        heightPoints: 792,
        rotation: 90,
      },
      {
        sourceVersionId: version1.id,
        sourceRevision: 1,
        pageNumber: 3,
        pageLabel: '3',
        widthPoints: 1000,
        heightPoints: 1000,
        rotation: 0,
      },
    ]);
    expect((await call(ctx, 'GET', detailPath, { as: outsider.owner })).statusCode).toBe(404);
    const combined = await submit({
      ...input,
      revisionLabel: 'Bid and addendum',
      versionIds: [version1.id, version2.id],
      clientRequestId: randomUUID(),
    });
    expect(combined.statusCode, combined.body).toBe(201);
    expect(combined.json()).toMatchObject({ sourceCount: 2, sheetCount: 4 });
    const list = await call(ctx, 'GET', route, { as: estimator });
    expect(list.statusCode, list.body).toBe(200);
    expect(new Set(list.json().items.map((item: { id: string }) => item.id))).toEqual(
      new Set([plan.id, combined.json().id]),
    );
    const events = await ctx.owner.client`
      select actor_user_id, after_state from enterprise_suite.audit_events
      where org_id = ${company.orgId} and object_id = ${plan.id} and action = 'takeoff_plan_set.imported'
    `;
    expect(events).toMatchObject([
      {
        actor_user_id: estimator.userId,
        after_state: { sheetCount: 3, sourceVersionIds: [version1.id] },
      },
    ]);
  });

  it('rejects an unreadable plan PDF without saving a set or partial sheets', async () => {
    const company = await createCompany(ctx);
    const projectId = await project(company, 'Unreadable PDF fixture');
    const as = company.owner;
    const base = projectRoute + '/' + projectId;
    const register = async (title: string, bytes: Uint8Array) => {
      const upload = await call(ctx, 'POST', base + '/documents', {
        as,
        body: {
          title,
          category: 'plans',
          filename: title + '.pdf',
          contentBase64: Buffer.from(bytes).toString('base64'),
          clientRequestId: randomUUID(),
        },
      });
      expect(upload.statusCode, upload.body).toBe(201);
      return upload.json().id;
    };
    const valid = await register('Canopy detail', pdfFromPages([{ width: 600, height: 600 }]));
    const damaged = await register(
      'Unreadable detail',
      Buffer.from('%PDF-1.7\nBroken catalog\n%%EOF'),
    );
    const route = base + '/takeoff/plan-sets';
    const result = await call(ctx, 'POST', route, {
      as,
      body: {
        title: 'Two sources',
        revisionLabel: 'Draft',
        versionIds: [valid, damaged],
        clientRequestId: randomUUID(),
      },
    });
    expect(result.statusCode, result.body).toBe(400);
    expect(result.json().detail).toMatch(/Could not read the sheets/);
    const list = await call(ctx, 'GET', route, { as });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().items).toEqual([]);
    const rows = await ctx.owner.client`
      select id from enterprise_suite.takeoff_plan_sheets
      where org_id = ${company.orgId} and project_id = ${projectId}
    `;
    expect(rows).toEqual([]);
  });
});

describe('Enterprise Takeoff scale calibration', () => {
  it('maps a 100-point reference to 10 feet, verifies a 250-point check at 25 feet, and keeps scale history', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Outside scale project');
    const projectId = await project(company, 'Scale calibration fixture');
    const base = projectRoute + '/' + projectId;
    const as = company.owner;
    const estimator = company.as('estimator');
    const document = await call(ctx, 'POST', base + '/documents', {
      as,
      body: {
        title: 'Calibration sheet',
        category: 'plans',
        filename: 'scale.pdf',
        contentBase64: Buffer.from(pdfFromPages([{ width: 600, height: 600 }])).toString('base64'),
        clientRequestId: randomUUID(),
      },
    });
    expect(document.statusCode, document.body).toBe(201);
    const importPath = base + '/takeoff/plan-sets';
    const plan = await call(ctx, 'POST', importPath, {
      as: estimator,
      body: {
        title: 'Scale check plan',
        revisionLabel: 'A',
        versionIds: [document.json().id],
        clientRequestId: randomUUID(),
      },
    });
    expect(plan.statusCode, plan.body).toBe(201);
    const planPath = importPath + '/' + plan.json().id;
    const detail = await call(ctx, 'GET', planPath, { as: estimator });
    expect(detail.statusCode, detail.body).toBe(200);
    const sheetId = detail.json().sheets[0].id;
    const path = planPath + '/sheets/' + sheetId + '/calibration';

    const unset = await call(ctx, 'GET', path, { as: estimator });
    expect(unset.statusCode, unset.body).toBe(200);
    expect(unset.json()).toEqual({ revision: 0, calibration: null });
    expect(unset.headers.etag).toBe('"0"');
    const pointA = { x: 10, y: 15 };
    const pointB = { x: 110, y: 15 };
    const input = {
      pointA,
      pointB,
      knownLength: 10,
      unit: 'ft',
      verification: { pointA, pointB: { x: 260, y: 15 }, knownLength: 25 },
      clientRequestId: randomUUID(),
    };
    const save = (revision: number, body = input, actor = estimator) =>
      call(ctx, 'POST', path, { as: actor, headers: { 'if-match': '"' + revision + '"' }, body });
    expect((await save(0, input, company.as('reviewer'))).statusCode).toBe(403);
    expect((await save(0, input, outsider.owner)).statusCode).toBe(404);
    expect((await call(ctx, 'GET', path, { as: outsider.owner })).statusCode).toBe(404);
    expect((await save(0, { ...input, pointB: pointA })).statusCode).toBe(400);
    expect((await save(0, { ...input, unit: 'unknown' })).statusCode).toBe(400);
    expect((await save(0, { ...input, pointB: { ...pointB, x: 601 } })).statusCode).toBe(400);

    const [created, retried] = await Promise.all([save(0), save(0)]);
    expect([created.statusCode, retried.statusCode].sort(), created.body + retried.body).toEqual([
      200, 201,
    ]);
    expect(created.json()).toEqual(retried.json());
    const first = created.json();
    expect(first).toMatchObject({
      sheetId,
      revision: 1,
      pointA,
      pointB,
      unit: 'ft',
      knownLength: 10,
      drawingLength: 100,
      scale: 0.1,
      verificationResult: { drawingLength: 250, calculatedLength: 25, errorPercent: 0 },
    });
    expect(created.headers.etag).toBe('"1"');
    expect((await save(0, { ...input, knownLength: 20 })).statusCode).toBe(409);
    const nextInput = { ...input, knownLength: 12, clientRequestId: randomUUID() };
    expect((await save(0, nextInput)).statusCode).toBe(412);
    const revised = await save(1, nextInput);
    expect(revised.statusCode, revised.body).toBe(201);
    expect(revised.json()).toMatchObject({
      revision: 2,
      scale: 0.12,
      verificationResult: { drawingLength: 250, calculatedLength: 30, errorPercent: 20 },
    });

    const latest = await call(ctx, 'GET', path, { as: estimator });
    expect(latest.json()).toEqual({ revision: 2, calibration: revised.json() });
    const history = await ctx.owner.client`
      select revision, result from enterprise_suite.takeoff_calibrations
      where org_id = ${company.orgId} and sheet_id = ${sheetId} order by revision
    `;
    expect(history).toMatchObject([
      { revision: 1, result: { scale: 0.1 } },
      { revision: 2, result: { scale: 0.12 } },
    ]);
    const events = await ctx.owner.client`
      select actor_user_id from enterprise_suite.audit_events
      where org_id = ${company.orgId} and object_id = ${sheetId} and action = 'takeoff_sheet.calibrated'
    `;
    expect(events).toEqual([
      { actor_user_id: estimator.userId },
      { actor_user_id: estimator.userId },
    ]);
  });
});

describe('Enterprise Takeoff length measurements', () => {
  it('saves a calibrated 3-4-5 length once and flags its unchanged quantity after recalibration', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Outside length project');
    const projectId = await project(company, 'Measure canopy beams');
    const otherProjectId = await project(company, 'Unrelated categories');
    const root = projectRoute + '/' + projectId;
    const as = company.owner;
    const estimator = company.as('estimator');
    const upload = await call(ctx, 'POST', root + '/documents', {
      as,
      body: {
        title: 'Beam plan',
        category: 'plans',
        filename: 'beam.pdf',
        contentBase64: Buffer.from(pdfFromPages([{ width: 600, height: 600 }])).toString('base64'),
        clientRequestId: randomUUID(),
      },
    });
    expect(upload.statusCode, upload.body).toBe(201);
    const plans = root + '/takeoff/plan-sets';
    const plan = await call(ctx, 'POST', plans, {
      as: estimator,
      body: {
        title: 'Beam dimension reference',
        revisionLabel: 'A',
        versionIds: [upload.json().id],
        clientRequestId: randomUUID(),
      },
    });
    expect(plan.statusCode, plan.body).toBe(201);
    const planPath = plans + '/' + plan.json().id;
    const detail = await call(ctx, 'GET', planPath, { as: estimator });
    const sheetId = detail.json().sheets[0].id;
    const sheet = planPath + '/sheets/' + sheetId;
    const lengths = sheet + '/lengths';
    const newCategory = (name: string, project = projectId, member = estimator) =>
      call(ctx, 'POST', projectRoute + '/' + project + '/takeoff/categories', {
        as: member,
        body: { name },
      });
    expect((await newCategory('Steel beams', projectId, company.as('reviewer'))).statusCode).toBe(
      403,
    );
    const category = await newCategory('Steel beams');
    expect(category.statusCode, category.body).toBe(201);
    const duplicate = await newCategory('steel beams');
    expect(duplicate.statusCode, duplicate.body).toBe(200);
    expect(duplicate.json()).toEqual(category.json());
    const unrelated = await newCategory('Outside work', otherProjectId);
    expect(unrelated.statusCode, unrelated.body).toBe(201);
    const firstVertex = { x: 80, y: 80 };
    const vertices = [firstVertex, { x: 110, y: 120 }];
    const base = {
      categoryId: category.json().id,
      calibrationId: randomUUID(),
      vertices,
      clientRequestId: randomUUID(),
    };
    const measure = (body = base, member = estimator) =>
      call(ctx, 'POST', lengths, { as: member, body });
    expect((await measure()).statusCode).toBe(409);

    const calibrate = (revision: number, knownLength: number) =>
      call(ctx, 'POST', sheet + '/calibration', {
        as: estimator,
        headers: { 'if-match': '"' + revision + '"' },
        body: {
          pointA: { x: 10, y: 15 },
          pointB: { x: 110, y: 15 },
          knownLength,
          unit: 'ft',
          verification: null,
          clientRequestId: randomUUID(),
        },
      });
    const calibrated = await calibrate(0, 10);
    expect(calibrated.statusCode, calibrated.body).toBe(201);
    const input = { ...base, calibrationId: calibrated.json().id };
    expect((await measure(input, company.as('reviewer'))).statusCode).toBe(403);
    expect((await measure(input, outsider.owner)).statusCode).toBe(404);
    expect((await call(ctx, 'GET', lengths, { as: outsider.owner })).statusCode).toBe(404);
    expect((await measure({ ...input, categoryId: unrelated.json().id })).statusCode).toBe(404);
    expect((await measure({ ...input, vertices: [firstVertex, firstVertex] })).statusCode).toBe(
      400,
    );
    expect(
      (await measure({ ...input, vertices: [firstVertex, { x: 800, y: 10 }] })).statusCode,
    ).toBe(400);

    const [first, retry] = await Promise.all([measure(input), measure(input)]);
    expect([first.statusCode, retry.statusCode].sort(), first.body + retry.body).toEqual([
      200, 201,
    ]);
    const recorded = first.json();
    expect(retry.json()).toEqual(recorded);
    expect(recorded).toMatchObject({
      sheetId,
      vertices,
      categoryId: category.json().id,
      calibrationId: calibrated.json().id,
      drawingLength: 50,
      length: 5,
      unit: 'ft',
      requiresReview: false,
    });
    const list = await call(ctx, 'GET', lengths, { as: estimator });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json()).toEqual({
      items: [recorded],
      categories: [category.json()],
      nextCursor: null,
    });

    const newScale = await calibrate(1, 20);
    expect(newScale.statusCode, newScale.body).toBe(201);
    expect((await measure({ ...input, clientRequestId: randomUUID() })).statusCode).toBe(409);
    const stale = await call(ctx, 'GET', lengths, { as: estimator });
    expect(stale.json().items).toEqual([{ ...recorded, requiresReview: true }]);
    const remeasured = await measure({
      ...input,
      calibrationId: newScale.json().id,
      clientRequestId: randomUUID(),
    });
    expect(remeasured.statusCode, remeasured.body).toBe(201);
    expect(remeasured.json()).toMatchObject({ length: 10, requiresReview: false });
    const audit = await ctx.owner.client`
      select actor_user_id from enterprise_suite.audit_events
      where org_id = ${company.orgId} and object_id = ${recorded.id} and action = 'takeoff_length.created'
    `;
    expect(audit).toEqual([{ actor_user_id: estimator.userId }]);
  });
});

describe('Enterprise Takeoff area measurements', () => {
  it('persists a calibrated 114 sq ft area with deductions and rejects invalid boundaries', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Outside area project');
    const projectId = await project(company, 'Measure canopy panels');
    const root = projectRoute + '/' + projectId;
    const as = company.owner;
    const estimator = company.as('estimator');
    const upload = await call(ctx, 'POST', root + '/documents', {
      as,
      body: {
        title: 'Panel plan',
        category: 'plans',
        filename: 'panel.pdf',
        contentBase64: Buffer.from(pdfFromPages([{ width: 600, height: 600 }])).toString('base64'),
        clientRequestId: randomUUID(),
      },
    });
    expect(upload.statusCode, upload.body).toBe(201);
    const plan = await call(ctx, 'POST', root + '/takeoff/plan-sets', {
      as: estimator,
      body: {
        title: 'Panel areas',
        revisionLabel: 'A',
        versionIds: [upload.json().id],
        clientRequestId: randomUUID(),
      },
    });
    expect(plan.statusCode, plan.body).toBe(201);
    const planPath = root + '/takeoff/plan-sets/' + plan.json().id;
    const detail = await call(ctx, 'GET', planPath, { as: estimator });
    expect(detail.statusCode, detail.body).toBe(200);
    const sheetId = detail.json().sheets[0].id;
    const path = planPath + '/sheets/' + sheetId;
    const areas = path + '/areas';
    const calibrate = (revision: number, knownLength: number) =>
      call(ctx, 'POST', path + '/calibration', {
        as: estimator,
        headers: { 'if-match': '"' + revision + '"' },
        body: {
          pointA: { x: 10, y: 15 },
          pointB: { x: 110, y: 15 },
          knownLength,
          unit: 'ft',
          verification: null,
          clientRequestId: randomUUID(),
        },
      });
    const originalScale = await calibrate(0, 10);
    expect(originalScale.statusCode, originalScale.body).toBe(201);
    const rectangle = (x: number, y: number, width: number, height: number) =>
      [
        { x, y },
        { x: x + width, y },
        { x: x + width, y: y + height },
        { x, y: y + height },
      ] as const;
    const exterior = rectangle(10, 20, 100, 120);
    const holes = [rectangle(30, 40, 20, 30)];
    const input = {
      calibrationId: originalScale.json().id,
      exterior,
      holes,
      clientRequestId: randomUUID(),
    };
    const save = (body = input, member = estimator) =>
      call(ctx, 'POST', areas, { as: member, body });
    expect((await save(input, company.as('reviewer'))).statusCode).toBe(403);
    expect((await save(input, outsider.owner)).statusCode).toBe(404);
    expect((await call(ctx, 'GET', areas, { as: outsider.owner })).statusCode).toBe(404);
    expect(
      (
        await save({
          ...input,
          exterior: [exterior[0], exterior[2], exterior[1], exterior[3]],
        })
      ).statusCode,
    ).toBe(400);
    expect((await save({ ...input, holes: [rectangle(90, 50, 40, 30)] })).statusCode).toBe(400);
    expect(
      (await save({ ...input, holes: [rectangle(30, 40, 40, 40), rectangle(50, 50, 30, 30)] }))
        .statusCode,
    ).toBe(400);
    expect((await save({ ...input, calibrationId: randomUUID() })).statusCode).toBe(409);

    const [stored, retry] = await Promise.all([save(), save()]);
    expect([stored.statusCode, retry.statusCode].sort(), stored.body + retry.body).toEqual([
      200, 201,
    ]);
    expect(stored.json()).toEqual(retry.json());
    const measurement = stored.json();
    expect(measurement).toMatchObject({
      sheetId,
      exterior,
      holes,
      exteriorArea: 120,
      deductedArea: 6,
      netArea: 114,
      exteriorPerimeter: 44,
      deductionPerimeter: 10,
      unit: 'ft',
      requiresReview: false,
    });
    const newScale = await calibrate(1, 20);
    expect(newScale.statusCode, newScale.body).toBe(201);
    const list = await call(ctx, 'GET', areas, { as: estimator });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json()).toEqual({
      items: [{ ...measurement, requiresReview: true }],
      nextCursor: null,
    });
    const events = await ctx.owner.client`
      select actor_user_id from enterprise_suite.audit_events
      where org_id = ${company.orgId} and object_id = ${measurement.id} and action = 'takeoff_area.created'
    `;
    expect(events).toEqual([{ actor_user_id: estimator.userId }]);
  });
});

describe('Enterprise Takeoff count markers', () => {
  it('retains individual markers and decreases the count exactly once on concurrent removals', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Outside count project');
    const projectId = await project(company, 'Count canopy fasteners');
    const root = projectRoute + '/' + projectId;
    const as = company.owner;
    const estimator = company.as('estimator');
    const upload = await call(ctx, 'POST', root + '/documents', {
      as,
      body: {
        title: 'Fastener plan',
        category: 'plans',
        filename: 'fasteners.pdf',
        contentBase64: Buffer.from(pdfFromPages([{ width: 600, height: 600 }])).toString('base64'),
        clientRequestId: randomUUID(),
      },
    });
    expect(upload.statusCode, upload.body).toBe(201);
    const plan = await call(ctx, 'POST', root + '/takeoff/plan-sets', {
      as: estimator,
      body: {
        title: 'Fastener locations',
        revisionLabel: 'A',
        versionIds: [upload.json().id],
        clientRequestId: randomUUID(),
      },
    });
    expect(plan.statusCode, plan.body).toBe(201);
    const planPath = root + '/takeoff/plan-sets/' + plan.json().id;
    const detail = await call(ctx, 'GET', planPath, { as: estimator });
    expect(detail.statusCode, detail.body).toBe(200);
    const sheetId = detail.json().sheets[0].id;
    const counts = planPath + '/sheets/' + sheetId + '/counts';
    const category = await call(ctx, 'POST', root + '/takeoff/categories', {
      as: estimator,
      body: { name: 'Fasteners' },
    });
    expect(category.statusCode, category.body).toBe(201);
    const points = [
      { x: 10, y: 20 },
      { x: 50, y: 25 },
      { x: 80, y: 25 },
    ];
    const input = {
      categoryId: category.json().id,
      symbol: 'triangle',
      points,
      clientRequestId: randomUUID(),
    };
    const save = (body = input, member = estimator) =>
      call(ctx, 'POST', counts, { as: member, body });
    expect((await save({ ...input, symbol: 'unknown' })).statusCode).toBe(400);
    expect((await save({ ...input, points: [{ x: 620, y: 25 }] })).statusCode).toBe(400);
    expect((await save(input, company.as('reviewer'))).statusCode).toBe(403);
    expect((await save(input, outsider.owner)).statusCode).toBe(404);
    expect((await call(ctx, 'GET', counts, { as: outsider.owner })).statusCode).toBe(404);
    const [first, retry] = await Promise.all([save(), save()]);
    expect([first.statusCode, retry.statusCode].sort(), first.body + retry.body).toEqual([
      200, 201,
    ]);
    const count = first.json();
    expect(retry.json()).toEqual(count);
    expect(count).toMatchObject({
      sheetId,
      categoryId: category.json().id,
      symbol: 'triangle',
      total: 3,
      revision: 1,
      markers: points.map((point) => ({ point, removedAt: null })),
    });
    const [marker, another] = count.markers.map(({ id }: { id: string }) => id);
    const remove = (id: string, revision: number, who = estimator) =>
      call(ctx, 'POST', counts + '/' + count.id + '/markers/' + id + '/remove', {
        as: who,
        headers: { 'if-match': '"' + revision + '"' },
        body: {},
      });
    expect((await remove(marker, 1, company.as('reviewer'))).statusCode).toBe(403);
    expect((await remove(marker, 1, outsider.owner)).statusCode).toBe(404);
    expect((await remove(randomUUID(), 1)).statusCode).toBe(404);
    const [removed, repeated] = await Promise.all([remove(marker, 1), remove(marker, 1)]);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(repeated.statusCode, repeated.body).toBe(200);
    expect(repeated.json()).toEqual(removed.json());
    expect(removed.json()).toMatchObject({
      id: count.id,
      total: 2,
      revision: 2,
      markers: [
        { id: marker, removedAt: expect.any(String) },
        { id: another, removedAt: null },
        { removedAt: null },
      ],
    });
    expect((await remove(another, 1)).statusCode).toBe(412);
    const list = await call(ctx, 'GET', counts, { as: estimator });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json()).toEqual({
      items: [removed.json()],
      categories: [category.json()],
      nextCursor: null,
    });
    const saved = await ctx.owner.client`
      select active_count, revision from enterprise_suite.takeoff_count_sets where id = ${count.id}
    `;
    expect(saved).toEqual([{ active_count: 2, revision: 2 }]);
    const events = await ctx.owner.client`
      select actor_user_id from enterprise_suite.audit_events
      where org_id = ${company.orgId} and object_id = ${count.id} and action = 'takeoff_count.marker_removed'
    `;
    expect(events).toEqual([{ actor_user_id: estimator.userId }]);
  });
});

describe('Enterprise Takeoff measurement conditions', () => {
  it('groups only tagged measurements by floor and refuses a room in another project', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Outside measurement taxonomy');
    const projectId = await project(company, 'Classify canopy measurements');
    const otherProject = await project(company, 'Alternate project taxonomy');
    const root = projectRoute + '/' + projectId;
    const as = company.owner;
    const estimator = company.as('estimator');
    const upload = await call(ctx, 'POST', root + '/documents', {
      as,
      body: {
        title: 'Grouped plan',
        category: 'plans',
        filename: 'grouped.pdf',
        contentBase64: Buffer.from(pdfFromPages([{ width: 600, height: 600 }])).toString('base64'),
        clientRequestId: randomUUID(),
      },
    });
    expect(upload.statusCode, upload.body).toBe(201);
    const plan = await call(ctx, 'POST', root + '/takeoff/plan-sets', {
      as: estimator,
      body: {
        title: 'Grouped quantities',
        revisionLabel: 'A',
        versionIds: [upload.json().id],
        clientRequestId: randomUUID(),
      },
    });
    expect(plan.statusCode, plan.body).toBe(201);
    const path = root + '/takeoff/plan-sets/' + plan.json().id;
    const detail = await call(ctx, 'GET', path, { as: estimator });
    expect(detail.statusCode, detail.body).toBe(200);
    const sheet = path + '/sheets/' + detail.json().sheets[0].id;
    const cond = sheet + '/conditions';
    const taxonomy = (body: object, target = projectId, who = estimator) =>
      call(ctx, 'POST', projectRoute + '/' + target + '/takeoff/conditions', { as: who, body });
    const newFloor = async (name: string, target = projectId) => {
      const result = await taxonomy({ kind: 'floor', name, parentFloorId: null }, target);
      expect(result.statusCode, result.body).toBe(201);
      return result.json().id;
    };
    const north = await newFloor('North floor');
    const south = await newFloor('South floor');
    const outside = await newFloor('Outside floor', otherProject);
    const lobby = { kind: 'room', name: 'Lobby', parentFloorId: north };
    const room = await taxonomy(lobby);
    expect(room.statusCode, room.body).toBe(201);
    const sameRoom = await taxonomy({ ...lobby, name: 'lobby' });
    expect(sameRoom.statusCode, sameRoom.body).toBe(200);
    expect(sameRoom.json()).toEqual(room.json());
    const outsideRoom = await taxonomy({ ...lobby, parentFloorId: outside }, otherProject);
    expect(outsideRoom.statusCode, outsideRoom.body).toBe(201);
    const material = { kind: 'material', name: 'Steel', parentFloorId: null };
    expect((await taxonomy(material, projectId, company.as('reviewer'))).statusCode).toBe(403);
    expect((await taxonomy({ ...lobby, parentFloorId: outside })).statusCode).toBe(404);
    const made = await taxonomy(material);
    expect(made.statusCode, made.body).toBe(201);

    for (const kind of ['phase', 'trade', 'alternate']) {
      const option = await taxonomy({ kind, name: 'Project ' + kind, parentFloorId: null });
      expect(option.statusCode, option.body).toBe(201);
      expect(option.json()).toMatchObject({ kind, name: 'Project ' + kind });
    }

    const category = await call(ctx, 'POST', root + '/takeoff/categories', {
      as: estimator,
      body: { name: 'Posts' },
    });
    expect(category.statusCode, category.body).toBe(201);
    async function count(points: { x: number; y: number }[]) {
      const result = await call(ctx, 'POST', sheet + '/counts', {
        as: estimator,
        body: {
          categoryId: category.json().id,
          symbol: 'square',
          points,
          clientRequestId: randomUUID(),
        },
      });
      expect(result.statusCode, result.body).toBe(201);
      return result.json();
    }
    const northCount = await count([
      { x: 12, y: 20 },
      { x: 25, y: 20 },
    ]);
    const southCount = await count([{ x: 80, y: 80 }]);
    const untagged = await count([{ x: 120, y: 20 }]);
    const assignment = {
      measurementKind: 'count',
      measurementId: northCount.id,
      conditionId: made.json().id,
      floorId: north,
      roomId: room.json().id,
    };
    const apply = (body = assignment, revision = 1, who = estimator) =>
      call(ctx, 'POST', cond, { as: who, headers: { 'if-match': '"' + revision + '"' }, body });
    expect((await apply({ ...assignment, roomId: outsideRoom.json().id })).statusCode).toBe(404);
    expect((await apply({ ...assignment, floorId: south })).statusCode).toBe(400);
    expect((await apply(assignment, 0)).statusCode).toBe(412);
    expect((await apply(assignment, 1, company.as('reviewer'))).statusCode).toBe(403);
    expect((await apply(assignment, 1, outsider.owner)).statusCode).toBe(404);
    const [first, repeat] = await Promise.all([apply(), apply()]);
    expect([first.statusCode, repeat.statusCode].sort(), first.body + repeat.body).toEqual([
      200, 201,
    ]);
    expect(first.json()).toEqual(repeat.json());
    expect(first.json()).toMatchObject(assignment);

    const southTagged = await apply({
      ...assignment,
      measurementId: southCount.id,
      conditionId: south,
      floorId: null,
      roomId: null,
    });
    expect(southTagged.statusCode, southTagged.body).toBe(201);
    expect(southTagged.json()).toMatchObject({ floorId: south });
    const all = await call(ctx, 'GET', cond, { as: estimator });
    expect(all.statusCode, all.body).toBe(200);
    expect(new Set(all.json().measurements.map(({ id }: { id: string }) => id))).toEqual(
      new Set([northCount.id, southCount.id, untagged.id]),
    );
    const filtered = await call(ctx, 'GET', cond + '?floorId=' + north, { as: estimator });
    expect(filtered.statusCode, filtered.body).toBe(200);
    expect(filtered.json().measurements).toMatchObject([
      { id: northCount.id, kind: 'count', value: 2, unit: null, conditions: [first.json()] },
    ]);
    expect(filtered.json().measurements).toHaveLength(1);
    expect(
      (await call(ctx, 'GET', cond + '?floorId=' + outside, { as: estimator })).statusCode,
    ).toBe(404);
    expect((await call(ctx, 'GET', cond, { as: outsider.owner })).statusCode).toBe(404);
    const events = await ctx.owner.client`
      select actor_user_id from enterprise_suite.audit_events
      where org_id = ${company.orgId} and object_id = ${northCount.id}
        and action = 'takeoff_measurement.condition_applied'
    `;
    expect(events).toEqual([{ actor_user_id: estimator.userId }]);
  });
});

describe('Enterprise Takeoff measurement review', () => {
  it('locks a reviewed quantity to its measurement and scale, rejects stale or incorrect approval, and audits one decision', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Outside takeoff review');
    const projectId = await project(company, 'Canopy quantity sign-off');
    const estimator = company.as('estimator');
    const reviewer = company.as('reviewer');
    const root = projectRoute + '/' + projectId;
    const post = (path: string, body: object, revision?: number, as = estimator) =>
      call(ctx, 'POST', path, {
        as,
        body,
        headers: revision === undefined ? {} : { 'if-match': '"' + revision + '"' },
      });
    const upload = await post(root + '/documents', {
      title: 'Panel dimensions for review',
      category: 'plans',
      filename: 'review.pdf',
      contentBase64: Buffer.from(pdfFromPages([{ width: 600, height: 600 }])).toString('base64'),
      clientRequestId: randomUUID(),
    });
    expect(upload.statusCode, upload.body).toBe(201);
    const plan = await post(root + '/takeoff/plan-sets', {
      title: 'Quantity review',
      revisionLabel: 'A',
      versionIds: [upload.json().id],
      clientRequestId: randomUUID(),
    });
    expect(plan.statusCode, plan.body).toBe(201);
    const planPath = root + '/takeoff/plan-sets/' + plan.json().id;
    const detail = await call(ctx, 'GET', planPath, { as: estimator });
    expect(detail.statusCode, detail.body).toBe(200);
    const sheet = planPath + '/sheets/' + detail.json().sheets[0].id;
    const calibrationInput = (checkLength: number) => ({
      pointA: { x: 0, y: 30 },
      pointB: { x: 100, y: 30 },
      knownLength: 10,
      unit: 'ft',
      verification: {
        pointA: { x: 0, y: 50 },
        pointB: { x: 250, y: 50 },
        knownLength: checkLength,
      },
    });
    async function calibrate(revision: number, checkLength: number) {
      const result = await post(
        sheet + '/calibration',
        {
          ...calibrationInput(checkLength),
          clientRequestId: randomUUID(),
        },
        revision,
      );
      expect(result.statusCode, result.body).toBe(201);
      return result.json().id;
    }
    async function areaReviews(calibrationId: string) {
      const result = await post(sheet + '/areas', {
        calibrationId,
        exterior: [
          { x: 10, y: 20 },
          { x: 110, y: 20 },
          { x: 110, y: 140 },
          { x: 10, y: 140 },
        ],
        holes: [],
        clientRequestId: randomUUID(),
      });
      expect(result.statusCode, result.body).toBe(201);
      return sheet + '/measurements/area/' + result.json().id + '/reviews';
    }
    const draft = {
      note: 'Review against the plan reference dimension.',
      clientRequestId: randomUUID(),
    };
    const approve = { decision: 'approved', note: 'Compared quantity and scale against sheet.' };
    const changes = {
      decision: 'changes_requested',
      note: 'The check dimension needs correction.',
    };
    const invalid = await areaReviews(await calibrate(0, 24));
    expect((await post(invalid, draft, 1, reviewer)).statusCode).toBe(403);
    const submitted = await post(invalid, draft, 1);
    expect(submitted.statusCode, submitted.body).toBe(201);
    expect(submitted.json()).toMatchObject({
      status: 'review_required',
      quantity: 120,
      unit: 'ft',
      submittedByUserId: estimator.userId,
    });
    const retry = await post(invalid, draft, 1);
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.json()).toEqual(submitted.json());
    expect((await post(invalid, { ...draft, note: 'Different request' }, 1)).statusCode).toBe(409);
    const invalidDecision = invalid + '/' + submitted.json().id + '/decide';
    expect((await post(invalidDecision, approve, 1)).statusCode).toBe(403);
    expect((await post(invalidDecision, approve, 1, outsider.owner)).statusCode).toBe(404);
    const wrong = await post(invalidDecision, approve, 1, reviewer);
    expect(wrong.statusCode, wrong.body).toBe(400);
    expect(wrong.json().detail).toContain('incorrect scale');
    const blocked = await call(ctx, 'GET', invalid, { as: reviewer });
    expect(blocked.statusCode, blocked.body).toBe(200);
    expect(blocked.json()).toMatchObject({
      approvalBlock: 'incorrect_scale',
      reviews: [{ status: 'review_required', revision: 1 }],
    });
    const changed = await post(invalidDecision, changes, 1, reviewer);
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json()).toMatchObject({
      status: 'changes_requested',
      reviewNote: changes.note,
      revision: 2,
    });

    const correctScale = await calibrate(1, 25);
    const good = await areaReviews(correctScale);
    const goodSubmission = await post(good, { ...draft, clientRequestId: randomUUID() }, 1);
    expect(goodSubmission.statusCode, goodSubmission.body).toBe(201);
    const decision = good + '/' + goodSubmission.json().id + '/decide';
    expect((await post(decision, approve, 4, reviewer)).statusCode).toBe(412);
    const simultaneous = await Promise.all([
      post(decision, approve, 1, reviewer),
      post(decision, approve, 1, reviewer),
    ]);
    for (const result of simultaneous) {
      expect(result.statusCode, result.body).toBe(200);
      expect(result.headers.etag).toBe('"2"');
      expect(result.json()).toMatchObject({
        status: 'approved',
        revision: 2,
        quantity: 120,
        unit: 'ft',
        calibrationId: correctScale,
        reviewedByUserId: reviewer.userId,
        reviewNote: approve.note,
      });
    }
    expect(simultaneous[0]?.json()).toEqual(simultaneous[1]?.json());
    expect((await post(decision, changes, 2, reviewer)).statusCode).toBe(409);
    const outsiderRead = await call(ctx, 'GET', good, { as: outsider.owner });
    expect(outsiderRead.statusCode, outsiderRead.body).toBe(404);

    const superseded = await areaReviews(correctScale);
    const supersededSubmission = await post(
      superseded,
      { ...draft, clientRequestId: randomUUID() },
      1,
    );
    expect(supersededSubmission.statusCode, supersededSubmission.body).toBe(201);
    await approveScaleChange(
      sheet + '/calibration',
      calibrationInput(25),
      2,
      estimator,
      company.owner,
    );
    const stale = await post(
      superseded + '/' + supersededSubmission.json().id + '/decide',
      approve,
      1,
      reviewer,
    );
    expect(stale.statusCode, stale.body).toBe(409);
    const history = await call(ctx, 'GET', good, { as: reviewer });
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json()).toMatchObject({
      approvalBlock: 'stale_calibration',
      reviews: [{ status: 'approved', calibrationId: correctScale, quantity: 120 }],
    });

    const category = await post(root + '/takeoff/categories', { name: 'Canopy footings' });
    expect(category.statusCode, category.body).toBe(201);
    const count = await post(sheet + '/counts', {
      categoryId: category.json().id,
      symbol: 'square',
      points: [
        { x: 12, y: 20 },
        { x: 25, y: 20 },
      ],
      clientRequestId: randomUUID(),
    });
    expect(count.statusCode, count.body).toBe(201);
    const countRoot = sheet + '/measurements/count/' + count.json().id + '/reviews';
    const countReview = await post(countRoot, { ...draft, clientRequestId: randomUUID() }, 1);
    expect(countReview.statusCode, countReview.body).toBe(201);
    const removed = await post(
      sheet + '/counts/' + count.json().id + '/markers/' + count.json().markers[0].id + '/remove',
      {},
      1,
    );
    expect(removed.statusCode, removed.body).toBe(200);
    expect(
      (await post(countRoot + '/' + countReview.json().id + '/decide', approve, 1, reviewer))
        .statusCode,
    ).toBe(412);
    const newRequest = { ...draft, clientRequestId: randomUUID() };
    expect((await post(countRoot, newRequest, 1)).statusCode).toBe(412);
    const newCount = await post(countRoot, newRequest, 2);
    expect(newCount.statusCode, newCount.body).toBe(201);
    expect(newCount.json()).toMatchObject({ measurementRevision: 2, quantity: 1, unit: null });

    const audit = await ctx.owner.client`
      select actor_user_id, before_state, after_state from enterprise_suite.audit_events
      where org_id = ${company.orgId} and object_id = ${goodSubmission.json().id} and action = 'takeoff.approved'
    `;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_user_id: reviewer.userId,
      before_state: { status: 'review_required', revision: 1 },
      after_state: { status: 'approved', revision: 2, reviewNote: approve.note },
    });
  });
});

describe('Enterprise commercial estimate drafts', () => {
  it('pins approved template and catalog labor inputs when creating a project estimate', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    const projectId = await project(company, 'Template estimate target');
    await project(outsider, 'Other company template estimate');
    const estimator = company.as('estimator');
    const reviewer = company.as('reviewer');
    const root = projectRoute + '/' + projectId + '/estimates';
    const options = () => call(ctx, 'GET', root + '/create-options', { as: estimator });
    const post = (path: string, body: object, as = estimator, revision?: number) =>
      call(ctx, 'POST', path, {
        as,
        body,
        ...(revision === undefined ? {} : { headers: { 'if-match': '"' + revision + '"' } }),
      });
    const empty = await options();
    expect(empty.statusCode, empty.body).toBe(200);
    expect(empty.json()).toMatchObject({ approvedTemplates: [], catalogs: [] });
    expect((await call(ctx, 'GET', root + '/create-options', { as: reviewer })).statusCode).toBe(403);
    expect((await call(ctx, 'GET', root + '/create-options', { as: outsider.owner })).statusCode).toBe(404);
    const input = {
      title: 'Approved framing scope',
      currency: 'USD',
      clientRequestId: randomUUID(),
    };
    expect((await post(root, { ...input, templateRevisionId: randomUUID() })).statusCode).toBe(404);
    const source = await post('/v1/estimate-templates', {
      name: 'Framing takeoff scope',
      budgetLines: [{ costCode: '06', label: 'Framing', budgetMinor: 180_000 }],
    }, company.owner);
    expect(source.statusCode, source.body).toBe(201);
    const approvalPath = '/v1/enterprise/sales/estimate-templates/approval';
    const approve = (revision: number, assumptions: string) => post(approvalPath, {
      sourceTemplateId: source.json().id,
      laborAssumptions: assumptions,
      reason: 'Approved for this design.',
      clientRequestId: randomUUID(),
    }, company.owner, revision);
    const approved = await approve(0, 'Base framing crew is two people.');
    expect(approved.statusCode, approved.body).toBe(201);
    const templateRevisionId = approved.json().id;
    const [book] = await ctx.owner.client`
      insert into public.price_books (org_id, name, product_line, currency)
      values (${company.orgId}, 'Building rates', 'commercial', 'USD') returning id
    `;
    if (!book) throw new Error('Missing fixture catalog.');
    async function approveCatalog(number: number, rate: string) {
      const [revision] = await ctx.owner.client`
        insert into public.price_book_revisions (org_id, price_book_id, revision_number, effective_from)
        values (${company.orgId}, ${book!.id}, ${number}, '2025-01-01') returning id
      `;
      if (!revision) throw new Error('Missing fixture catalog revision.');
      await ctx.owner.client`
        insert into public.production_rates (org_id, price_book_revision_id, code, label, unit, units_per_hour, crew_size)
        values (${company.orgId}, ${revision.id}, 'FR-06', 'Framing crew', 'sq_ft', ${rate}, 2)
      `;
      await ctx.owner.client`
        update public.price_book_revisions
        set status = 'approved', approved_at = now(), approved_by_user_id = ${company.owner.userId}
        where id = ${revision.id}
      `;
      return revision.id;
    }
    const catalogId = await approveCatalog(1, '12.5');
    const choices = await options();
    expect(choices.statusCode, choices.body).toBe(200);
    expect(choices.json()).toMatchObject({
      currency: 'USD',
      approvedTemplates: [{ id: templateRevisionId, revision: 1 }],
      catalogs: [{ revisionId: catalogId, revisionNumber: 1 }],
    });
    expect((await post(root, { ...input, currency: 'CAD', catalogRevisionId: catalogId })).statusCode).toBe(404);
    const body = { ...input, templateRevisionId, catalogRevisionId: catalogId };
    const drafts = await Promise.all([post(root, body), post(root, body)]);
    expect(drafts.map(({ statusCode }) => statusCode).sort(), drafts.map(({ body }) => body).join('\n'))
      .toEqual([200, 201]);
    expect(drafts[0]!.json()).toEqual(drafts[1]!.json());
    const saved = drafts[0]!.json();
    expect(saved.pricingSnapshot).toMatchObject({
      pricingAsOf: choices.json().pricingAsOf,
      catalog: { name: 'Building rates', revisionId: catalogId, revisionNumber: 1 },
      template: { id: templateRevisionId, laborAssumptions: 'Base framing crew is two people.' },
      defaultLaborRates: [{ code: 'FR-06', unitsPerHour: expect.stringMatching(/^12\.50*$/), crewSize: 2 }],
    });
    const newerCatalog = await approveCatalog(2, '30');
    const edited = await call(ctx, 'PATCH', '/v1/estimate-templates/' + source.json().id, {
      as: company.owner,
      body: { budgetLines: [{ costCode: '06', label: 'Changed framing', budgetMinor: 480_000 }] },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    const newerTemplate = await approve(1, 'Future framing crew is three people.');
    expect(newerTemplate.statusCode, newerTemplate.body).toBe(201);
    const response = await call(ctx, 'GET', root + '/' + saved.id, { as: estimator });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      pricingSnapshot: saved.pricingSnapshot,
      lines: [{ description: '06 · Framing', quantity: null, unitPriceMinor: null }],
    });
    expect((await post(root, body)).json()).toEqual(saved);
    expect((await post(root, { ...body, catalogRevisionId: newerCatalog })).statusCode).toBe(409);
    const revised = await post(root + '/' + saved.id + '/revise', {
      reason: 'Review the inherited scope.',
      clientRequestId: randomUUID(),
    }, estimator, 1);
    expect(revised.statusCode, revised.body).toBe(201);
    expect(revised.json()).toMatchObject({
      pricingSnapshot: saved.pricingSnapshot,
      lines: [{ description: '06 · Framing' }],
    });
    const blank = await post(root, { ...input, clientRequestId: randomUUID() });
    expect(blank.statusCode, blank.body).toBe(201);
    expect(blank.json().pricingSnapshot).toMatchObject({
      template: null, catalog: { revisionId: newerCatalog },
    });
    const tasks = buildTaskList({
      platformDb: ctx.platformDb.db, mail: ctx.mail, mailer: createMailerClient(null), config: ctx.config,
    });
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      taskList: { 'estimating.draft_created': tasks['estimating.draft_created']! },
      noHandleSignals: true,
      logger: new Logger(() => () => {}),
    });
    const events = await ctx.owner.client`
      select status, payload from public.domain_events
      where org_id = ${company.orgId} and event_type = 'estimating.draft_created'
        and aggregate_id = ${saved.estimateId}
    `;
    expect(events).toEqual([{ status: 'dispatched', payload: { projectId, estimateId: saved.estimateId } }]);
    const [notice] = await ctx.owner.client`
      select title, link from public.notifications
      where org_id = ${company.orgId} and dedupe_key = ${'estimating.draft_created:' + saved.estimateId + ':in_app'}
    `;
    expect(notice).toMatchObject({
      title: 'Project estimate draft saved', link: '/enterprise/projects/' + projectId + '/estimate',
    });
  });

  it('creates a scoped blank estimate, keeps decimal line quantities, and freezes the approved revision', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    const projectId = await project(company, 'Commercial estimate target');
    const otherProject = await project(company, 'Different estimate target');
    await project(outsider, 'Unrelated company estimate');
    const root = projectRoute + '/' + projectId + '/estimates';
    const estimator = company.as('estimator');
    const reviewer = company.as('reviewer');
    const post = (path: string, body: object, expected?: number, as = estimator) =>
      call(ctx, 'POST', path, {
        as,
        body,
        headers: expected === undefined ? {} : { 'if-match': '"' + expected + '"' },
      });
    const form = {
      title: 'Canopy quantities',
      currency: 'CAD',
      quantityPrecision: 4,
      clientRequestId: randomUUID(),
    };
    expect((await post(root, form, undefined, reviewer)).statusCode).toBe(403);
    expect((await post(root, form, undefined, outsider.owner)).statusCode).toBe(404);
    const [first, second] = await Promise.all([post(root, form), post(root, form)]);
    expect(
      [first.statusCode, second.statusCode].sort(),
      [first.body, second.body].join('\n'),
    ).toEqual([200, 201]);
    expect(first.json()).toEqual(second.json());
    const revision = first.json();
    expect(revision).toMatchObject({
      title: form.title,
      status: 'draft',
      revision: 1,
      currency: 'CAD',
      quantityPrecision: 4,
    });
    expect((await post(root, { ...form, currency: 'USD' })).statusCode).toBe(409);
    const path = root + '/' + revision.id;
    const reason = { reason: 'Quantities checked against reviewed drawings.' };
    const emptyApproval = await post(path + '/approve', reason, 1, reviewer);
    expect(emptyApproval.statusCode, emptyApproval.body).toBe(400);
    const manual = {
      description: 'Canopy deck surface',
      unit: 'sq_yd',
      quantity: '12.5000',
      clientRequestId: randomUUID(),
    };
    expect((await post(path + '/lines', manual, 1, reviewer)).statusCode).toBe(403);
    expect((await post(path + '/lines', manual, 6)).statusCode).toBe(412);
    const added = await post(path + '/lines', manual, 1);
    expect(added.statusCode, added.body).toBe(201);
    expect(added.headers.etag).toBe('"2"');
    expect(added.json().lines).toMatchObject([
      { description: manual.description, unit: 'sq_yd', quantity: '12.5' },
    ]);
    const repeated = await post(path + '/lines', manual, 1);
    expect(repeated.statusCode, repeated.body).toBe(200);
    expect(repeated.json()).toEqual(added.json());
    expect((await post(path + '/approve', reason, 2)).statusCode).toBe(403);
    const approved = await post(path + '/approve', reason, 2, reviewer);
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.json()).toMatchObject({
      status: 'approved',
      revision: 3,
      approvedByUserId: reviewer.userId,
      approvalReason: reason.reason,
    });
    expect((await post(path + '/approve', reason, 2, reviewer)).json()).toEqual(approved.json());
    const blocked = await post(path + '/lines', { ...manual, clientRequestId: randomUUID() }, 3);
    expect(blocked.statusCode, blocked.body).toBe(409);
    expect(blocked.json().detail).toContain('Approved estimates require a new revision');
    const list = await call(ctx, 'GET', root, { as: estimator });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().items).toMatchObject([{ id: revision.id, status: 'approved' }]);
    expect(
      (
        await call(ctx, 'GET', projectRoute + '/' + otherProject + '/estimates/' + revision.id, {
          as: estimator,
        })
      ).statusCode,
    ).toBe(404);
    expect((await call(ctx, 'GET', path, { as: outsider.owner })).statusCode).toBe(404);
    const detail = await call(ctx, 'GET', path, { as: reviewer });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json()).toEqual(approved.json());
    const events = await ctx.owner.client`
      select actor_user_id, after_state from enterprise_suite.audit_events
      where org_id = ${company.orgId} and object_id = ${revision.id}
      and action = 'estimating.quantity_revision_approved'
    `;
    expect(events).toMatchObject([
      {
        actor_user_id: reviewer.userId,
        after_state: { approvalReason: reason.reason, revision: 3 },
      },
    ]);
  });
});

describe('Enterprise estimate assembly revisions', () => {
  it('previews waste and inserts one immutable published assembly with a documented override', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    const projectId = await project(company, 'Assembly project');
    await project(outsider, 'Unrelated assembly project');
    const estimator = company.as('estimator');
    const reviewer = company.as('reviewer');
    const library = '/v1/enterprise/estimating/assemblies';
    const root = projectRoute + '/' + projectId + '/estimates';
    const post = (path: string, body: object, as = estimator, revision?: number) =>
      call(ctx, 'POST', path, {
        as, body, ...(revision === undefined ? {} : { headers: { 'if-match': '"' + revision + '"' } }),
      });
    const published = {
      name: 'Flooring scope',
      currency: 'USD',
      driverUnit: 'ea',
      components: [
        { code: 'MAT', label: 'Flooring panel', kind: 'material', unit: 'ea', quantityPerDriver: '2', wastePercent: '10', unitPriceMinor: 1000 },
        { code: 'LAB', label: 'Installer crew', kind: 'labor', unit: 'hr', quantityPerDriver: '0.75', wastePercent: '0', unitPriceMinor: 6000 },
        { code: 'EQ', label: 'Panel lift', kind: 'equipment', unit: 'day', quantityPerDriver: '0.05', wastePercent: '0', unitPriceMinor: null },
      ],
      reason: 'Reviewed material allowances and hours.',
      clientRequestId: randomUUID(),
    };
    expect((await post(library, published, estimator, 0)).statusCode).toBe(403);
    const saved = await post(library, published, reviewer, 0);
    expect(saved.statusCode, saved.body).toBe(201);
    const source = saved.json();
    const retry = await post(library, published, reviewer, 0);
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.json()).toEqual(source);
    const updated = {
      ...published,
      previousRevisionId: source.id,
      components: [{ ...published.components[0], quantityPerDriver: '3', packageQuantity: '6' }, ...published.components.slice(1)],
      clientRequestId: randomUUID(),
    };
    const second = await post(library, updated, reviewer, 1);
    expect(second.statusCode, second.body).toBe(201);
    expect(second.json()).toMatchObject({ previousRevisionId: source.id, revisionNumber: 2 });
    expect((await post(library, { ...updated, clientRequestId: randomUUID() }, reviewer, 1)).statusCode).toBe(412);
    expect((await post(library, updated, outsider.owner, 1)).statusCode).toBe(404);

    const created = await post(root, {
      title: 'Flooring estimate', currency: 'USD', clientRequestId: randomUUID(),
    });
    expect(created.statusCode, created.body).toBe(201);
    const current = root + '/' + created.json().id;
    const path = current + '/assemblies';
    const choices = await call(ctx, 'GET', path, { as: estimator });
    expect(choices.statusCode, choices.body).toBe(200);
    expect(choices.json().items).toMatchObject([{ revisionNumber: 2 }, { revisionNumber: 1 }]);
    expect((await call(ctx, 'GET', path, { as: outsider.owner })).statusCode).toBe(404);
    const previewInput = {
      assemblyRevisionId: source.id,
      driverQuantity: '10',
      unit: 'ea',
      overrides: [{ componentCode: 'LAB', quantity: '8', reason: 'Allow a full crew shift.' }],
    };
    const preview = (body: object, revision: number, as = estimator) =>
      post(path + '/preview', body, as, revision);
    expect((await preview({ ...previewInput, unit: 'ft' }, 1)).statusCode).toBe(400);
    expect((await preview({ ...previewInput, overrides: [{ componentCode: 'LAB', quantity: '8' }] }, 1)).statusCode).toBe(400);
    expect((await preview(previewInput, 2)).statusCode).toBe(412);
    expect((await preview(previewInput, 1, reviewer)).statusCode).toBe(403);
    const drafted = await preview(previewInput, 1);
    expect(drafted.statusCode, drafted.body).toBe(200);
    const plan = drafted.json();
    expect(plan.lines).toMatchObject([
      { calculatedQuantity: '22', quantity: '22', overrideReason: null },
      { calculatedQuantity: '7.5', quantity: '8', overrideReason: 'Allow a full crew shift.' },
      { calculatedQuantity: '0.5', quantity: '0.5', overrideReason: null },
    ]);
    expect((await preview(previewInput, 1)).json()).toEqual(plan);
    const packaged = await preview({ ...previewInput, assemblyRevisionId: second.json().id }, 1);
    expect(packaged.statusCode, packaged.body).toBe(200);
    expect(packaged.json().lines[0]).toMatchObject({
      calculatedQuantity: '33', quantity: '36', component: { packageQuantity: '6' },
    });

    expect((await call(ctx, 'GET', current, { as: estimator })).json().lines).toEqual([]);
    const request = { ...previewInput, fingerprint: plan.fingerprint, clientRequestId: randomUUID() };
    expect((await post(path, { ...request, fingerprint: '0'.repeat(64) }, estimator, 1)).statusCode).toBe(412);
    const results = await Promise.all([post(path, request, estimator, 1), post(path, request, estimator, 1)]);
    expect(results.map(({ statusCode }) => statusCode).sort(), results.map(({ body }) => body).join('\n')).toEqual([200, 201]);
    const [first, replay] = results;
    expect(first!.json()).toEqual(replay!.json());
    const draft = first!.json();
    expect(draft).toMatchObject({
      revision: 2,
      lines: [
        { quantity: '22', extendedPriceMinor: '22000', assemblySource: { assemblyRevisionId: source.id, componentKind: 'material' } },
        { quantity: '8', unit: 'hr', assemblySource: { calculatedQuantity: '7.5', overrideReason: 'Allow a full crew shift.' } },
        { quantity: '0.5', unit: 'day', unitPriceMinor: null, assemblySource: { componentKind: 'equipment' } },
      ],
    });
    expect((await post(path, { ...request, driverQuantity: '11' }, estimator, 1)).statusCode).toBe(409);
    const revised = await post(current + '/revise', {
      reason: 'Carry forward approved assembly components.', clientRequestId: randomUUID(),
    }, estimator, 2);
    expect(revised.statusCode, revised.body).toBe(201);
    expect(revised.json().lines.map((line: { assemblySource: object }) => line.assemblySource))
      .toEqual(draft.lines.map((line: { assemblySource: object }) => line.assemblySource));
    const applications = await ctx.owner.client`
      select assembly_revision_id from enterprise_suite.project_estimate_assembly_applications where org_id = ${company.orgId}
    `;
    expect(applications).toEqual([{ assembly_revision_id: source.id }]);
    const tasks = buildTaskList({
      platformDb: ctx.platformDb.db, mail: ctx.mail, mailer: createMailerClient(null), config: ctx.config,
    });
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      taskList: {
        'estimating.assembly_published': tasks['estimating.assembly_published']!,
        'estimating.assembly_applied': tasks['estimating.assembly_applied']!,
      },
      noHandleSignals: true,
      logger: new Logger(() => () => {}),
    });
    const events = await ctx.owner.client`
      select event_type, status from public.domain_events where org_id = ${company.orgId}
        and event_type in ('estimating.assembly_published', 'estimating.assembly_applied')
      order by event_type, created_at
    `;
    expect(events).toEqual([
      { event_type: 'estimating.assembly_applied', status: 'dispatched' },
      { event_type: 'estimating.assembly_published', status: 'dispatched' },
      { event_type: 'estimating.assembly_published', status: 'dispatched' },
    ]);
    const notifications = await ctx.owner.client`
      select title from public.notifications where org_id = ${company.orgId}
        and dedupe_key like 'estimating.assembly_%'
      order by title
    `;
    expect(notifications).toEqual([
      { title: 'Estimate assembly lines added' },
      { title: 'Estimate assembly published' },
      { title: 'Estimate assembly published' },
    ]);
  });
});

describe('Enterprise estimate recalculation', () => {
  it('rounds each calculation stage deterministically and saves a reviewed estimate once', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    const projectId = await project(company, 'Pricing project');
    await project(outsider, 'Unrelated pricing project');
    const estimator = company.as('estimator');
    const reviewer = company.as('reviewer');
    const root = projectRoute + '/' + projectId + '/estimates';
    const post = (path: string, body: object, as = estimator, revision?: number) =>
      call(ctx, 'POST', path, {
        as, body, ...(revision === undefined ? {} : { headers: { 'if-match': '"' + revision + '"' } }),
      });

    const created = await post(root, {
      title: 'Finish pricing', currency: 'USD', clientRequestId: randomUUID(),
    });
    expect(created.statusCode, created.body).toBe(201);
    const estimate = root + '/' + created.json().id;
    const path = estimate + '/recalculation';
    const policy = {
      overheadPercent: '10',
      pricingMode: { kind: 'markup', percent: '20.0000' },
      tax: { kind: 'whole_subtotal', percent: '7.50', ruleReference: 'Fixture rule 17' },
    };
    const preview = (body: object, revision: number, as = estimator) =>
      post(path + '/preview', body, as, revision);
    expect((await preview(policy, 1)).statusCode).toBe(400);
    expect((await preview(policy, 1, reviewer)).statusCode).toBe(403);
    expect((await preview(policy, 1, outsider.owner)).statusCode).toBe(404);
    const panel = await post(estimate + '/lines', {
      description: 'Panel material', unit: 'ea', quantity: '2.5', unitPriceMinor: 101,
      clientRequestId: randomUUID(),
    }, estimator, 1);
    expect(panel.statusCode, panel.body).toBe(201);
    const hardware = await post(estimate + '/lines', {
      description: 'Fastener pack', unit: 'ea', quantity: '1', clientRequestId: randomUUID(),
    }, estimator, 2);
    expect(hardware.statusCode, hardware.body).toBe(201);
    const hardwareId = hardware.json().lines[1].id;
    const missingRate = await preview(policy, 3);
    expect(missingRate.statusCode, missingRate.body).toBe(400);
    expect(missingRate.json().detail).toContain('Fastener pack');

    function edit(quantity: string, revision: number) {
      return call(ctx, 'PATCH', estimate + '/lines/' + hardwareId, {
        as: estimator, headers: { 'if-match': '"' + revision + '"' },
        body: {
          description: 'Fastener pack', unit: 'ea', quantity, unitPriceMinor: 299,
          reason: 'Confirmed quantity and current material cost.', clientRequestId: randomUUID(),
        },
      });
    }
    const updated = await edit('1', 3);
    expect(updated.statusCode, updated.body).toBe(200);
    expect((await preview({ ...policy, tax: { kind: 'tiered_by_region' } }, 4)).statusCode).toBe(400);
    expect((await preview(policy, 3)).statusCode).toBe(412);
    const first = await preview(policy, 4);
    expect(first.statusCode, first.body).toBe(200);
    const exact = first.json();
    expect(exact).toMatchObject({
      estimateVersion: 4,
      calculation: {
        currency: 'USD',
        totals: {
          directMinor: '552', overheadMinor: '55', costBasisMinor: '607',
          markupMinor: '121', subtotalMinor: '728', taxMinor: '55', totalMinor: '783',
          grossMarginPercent: '16.6209',
        },
        rounding: [
          { operation: 'line_extension', exactMinor: '252.5', roundedMinor: '253' },
          { operation: 'overhead', exactMinor: '55.2', roundedMinor: '55' },
          { operation: 'sell_subtotal', exactMinor: '728.4', roundedMinor: '728' },
          { operation: 'tax', exactMinor: '54.6', roundedMinor: '55' },
        ],
      },
      changes: [{ change: 'added' }, { change: 'added' }],
    });
    expect((await preview({ ...policy, overheadPercent: '10.00' }, 4)).json()).toEqual(exact);
    const input = { ...policy, fingerprint: exact.calculation.fingerprint, clientRequestId: randomUUID() };
    expect((await post(path, { ...input, fingerprint: '0'.repeat(64) }, estimator, 4)).statusCode).toBe(412);
    const receipts = await Promise.all([post(path, input, estimator, 4), post(path, input, estimator, 4)]);
    expect(receipts.map(({ statusCode }) => statusCode).sort(), receipts.map(({ body }) => body).join('\n')).toEqual([200, 201]);
    expect(receipts[0]!.json()).toEqual(receipts[1]!.json());
    const saved = receipts[0]!.json();
    expect(saved.calculation).toEqual(exact.calculation);
    const again = await preview(policy, 5);
    expect(again.json()).toMatchObject({ calculation: exact.calculation, changes: [] });
    const changed = await edit('2', 5);
    expect(changed.statusCode, changed.body).toBe(200);
    const next = await preview(policy, 6);
    expect(next.statusCode, next.body).toBe(200);
    expect(next.json().changes).toMatchObject([
      { lineId: hardwareId, change: 'edited', before: { extensionMinor: '299' }, after: { extensionMinor: '598' } },
    ]);
    expect((await post(path, { ...input, clientRequestId: randomUUID() }, estimator, 6)).statusCode).toBe(412);
    const reopened = await call(ctx, 'GET', path, { as: reviewer });
    expect(reopened.statusCode, reopened.body).toBe(200);
    expect(reopened.json()).toEqual({ estimateVersion: 6, current: saved });
    const rows = await ctx.owner.client`
      select saved_estimate_version from enterprise_suite.project_estimate_pricing_calculations
      where org_id = ${company.orgId}
    `;
    expect(rows).toEqual([{ saved_estimate_version: 5 }]);
    const tasks = buildTaskList({
      platformDb: ctx.platformDb.db, mail: ctx.mail, mailer: createMailerClient(null), config: ctx.config,
    });
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      taskList: { 'estimating.price_calculated': tasks['estimating.price_calculated']! },
      noHandleSignals: true,
      logger: new Logger(() => () => {}),
    });
    const events = await ctx.owner.client`
      select status from public.domain_events where org_id = ${company.orgId}
        and event_type = 'estimating.price_calculated'
    `;
    expect(events).toEqual([{ status: 'dispatched' }]);
    const receiptsInApp = await ctx.owner.client`
      select title from public.notifications where org_id = ${company.orgId}
        and dedupe_key = ${'estimating.price_calculated:' + saved.id + ':in_app'}
    `;
    expect(receiptsInApp).toEqual([{ title: 'Estimate pricing calculation saved' }]);

  });
});

describe('Enterprise estimate schedule drafts', () => {
  it('pins mapped estimate scope and keeps the schedule private until authorized publication', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'crew_manager'] });
    const outsider = await createCompany(ctx);
    const sourceProject = await project(company, 'Schedule template source');
    const targetProject = await project(company, 'Schedule estimate target');
    await project(outsider, 'Unrelated schedule target');
    const owner = company.owner;
    const estimator = company.as('estimator');
    const manager = company.as('crew_manager');
    const post = (path: string, body: object, as = owner, revision?: number) =>
      call(ctx, 'POST', path, {
        as, body, ...(revision === undefined ? {} : { headers: { 'if-match': '"' + revision + '"' } }),
      });
    const source = projectRoute + '/' + sourceProject + '/schedule';
    const first = await post(source + '/tasks', {
      title: 'Prepare framing', phase: 'Framing', startsOn: '2030-01-02', endsOn: '2030-01-03',
      predecessorId: null, lagDays: 0, progressPercent: 0, clientRequestId: randomUUID(),
    });
    expect(first.statusCode, first.body).toBe(201);
    const firstKey = first.json().id;
    const second = await post(source + '/tasks', {
      title: 'Install framing', phase: 'Framing', startsOn: '2030-01-03', endsOn: '2030-01-04',
      predecessorId: firstKey, lagDays: 2, progressPercent: 0, clientRequestId: randomUUID(),
    });
    expect(second.statusCode, second.body).toBe(201);
    const secondKey = second.json().id;
    const template = await post(source + '/templates', {
      label: 'Framing scope template', clientRequestId: randomUUID(),
    });
    expect(template.statusCode, template.body).toBe(201);

    const target = projectRoute + '/' + targetProject;
    const saved = await post(target + '/estimates', {
      title: 'Framing estimate', currency: 'USD', clientRequestId: randomUUID(),
    }, estimator);
    expect(saved.statusCode, saved.body).toBe(201);
    const estimate = target + '/estimates/' + saved.json().id;
    const prepared = await post(estimate + '/lines', {
      description: 'Framing materials', unit: 'ea', quantity: '2.5', unitPriceMinor: 4000, clientRequestId: randomUUID(),
    }, estimator, 1);
    expect(prepared.statusCode, prepared.body).toBe(201);
    const lineId = prepared.json().lines[0].id;
    const path = estimate + '/schedule-drafts';
    const choices = await call(ctx, 'GET', path + '/options', { as: estimator });
    expect(choices.statusCode, choices.body).toBe(200);
    expect(choices.json().items).toMatchObject([{ id: template.json().id, tasks: [
      { key: firstKey, predecessorKey: null }, { key: secondKey, predecessorKey: firstKey },
    ] }]);
    const input = {
      templateRevisionId: template.json().id, plannedStart: '2031-02-03',
      mappings: [{ taskKey: firstKey, estimateLineIds: [lineId] }, { taskKey: secondKey, estimateLineIds: [lineId] }],
      clientRequestId: randomUUID(),
    };
    expect((await post(path, { ...input, mappings: input.mappings.slice(1) }, estimator, 2)).statusCode).toBe(400);
    const cycle = [
      { key: firstKey, title: 'First task', phase: 'Framing', startOffset: 0, endOffset: 0, predecessorKey: secondKey, lagDays: 0 },
      { key: secondKey, title: 'Second task', phase: 'Framing', startOffset: 0, endOffset: 0, predecessorKey: firstKey, lagDays: 0 },
    ];
    const [malformed] = await ctx.owner.client`
      insert into enterprise_suite.schedule_templates
        (org_id, source_project_id, label, tasks, client_request_id, created_by_user_id)
      values (${company.orgId}, ${sourceProject}, 'Cyclic legacy fixture', ${JSON.stringify(cycle)}::jsonb,
        ${randomUUID()}, ${owner.userId}) returning id
    `;
    expect((await post(path, { ...input, templateRevisionId: malformed!.id }, estimator, 2)).statusCode).toBe(409);

    expect((await post(path, input, estimator, 1)).statusCode).toBe(412);
    expect((await post(path, input, outsider.owner, 2)).statusCode).toBe(404);
    const quotes = await Promise.all([post(path, input, estimator, 2), post(path, input, estimator, 2)]);
    expect(quotes.map(({ statusCode }) => statusCode).sort(), quotes.map(({ body }) => body).join('\n')).toEqual([200, 201]);
    const draft = quotes[0]!.json();
    expect(quotes[1]!.json()).toEqual(draft);
    expect(draft).toMatchObject({
      estimateVersion: 2, status: 'draft', templateRevisionId: template.json().id,
      tasks: [
        { title: 'Prepare framing', startOn: '2031-02-03', endOn: '2031-02-04', durationDays: 2,
          sources: [{ estimateLineId: lineId, extendedPriceMinor: '10000' }] },
        { title: 'Install framing', startOn: '2031-02-07', endOn: '2031-02-08', predecessorKey: firstKey },
      ],
    });
    const before = await call(ctx, 'GET', target + '/schedule', { as: manager });
    expect(before.statusCode, before.body).toBe(200);
    expect(before.json().items).toEqual([]);
    const tasks = buildTaskList({
      platformDb: ctx.platformDb.db, mail: ctx.mail, mailer: createMailerClient(null), config: ctx.config,
    });
    const worker = () => runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      taskList: {
        'estimating.schedule_drafted': tasks['estimating.schedule_drafted']!,
        'estimating.schedule_published': tasks['estimating.schedule_published']!,
      },
      noHandleSignals: true,
      logger: new Logger(() => () => {}),
    });
    await worker();
    const notices = await ctx.owner.client`
      select recipient_membership_id, channel, title from public.notifications where org_id = ${company.orgId}
        and dedupe_key like 'estimating.schedule_%'
    `;
    expect(notices).toEqual([{
      recipient_membership_id: estimator.membershipId, channel: 'in_app', title: 'Estimate schedule draft saved',
    }]);

    const publishPath = path + '/' + draft.id + '/publish';
    const decision = { reason: 'Review complete and framing scope is ready.', clientRequestId: randomUUID() };
    expect((await post(publishPath, decision, estimator, 1)).statusCode).toBe(403);
    expect((await post(publishPath, decision, manager, 2)).statusCode).toBe(412);
    const publication = await Promise.all([post(publishPath, decision, manager, 1), post(publishPath, decision, manager, 1)]);
    expect(publication.map(({ statusCode }) => statusCode), publication.map(({ body }) => body).join('\n')).toEqual([200, 200]);
    expect(publication[0]!.json()).toEqual(publication[1]!.json());
    expect(publication[0]!.json()).toMatchObject({ status: 'published', publicationReason: decision.reason });
    await worker();
    const events = await ctx.owner.client`
      select event_type, status from public.domain_events where org_id = ${company.orgId}
        and aggregate_id = ${draft.id} order by event_type
    `;
    expect(events).toEqual([
      { event_type: 'estimating.schedule_drafted', status: 'dispatched' },
      { event_type: 'estimating.schedule_published', status: 'dispatched' },
    ]);

    const live = await call(ctx, 'GET', target + '/schedule', { as: manager });
    expect(live.json().items).toMatchObject([
      { title: 'Prepare framing', forecastStartOn: '2031-02-03', forecastEndOn: '2031-02-04' },
      { title: 'Install framing', forecastStartOn: '2031-02-07', forecastEndOn: '2031-02-08' },
    ]);
    const afterReview = await post(path, { ...input, clientRequestId: randomUUID() }, estimator, 2);
    expect(afterReview.statusCode, afterReview.body).toBe(201);
    const updateEstimate = await post(estimate + '/lines', {
      description: 'Different scope', unit: 'ea', quantity: '1', clientRequestId: randomUUID(),
    }, estimator, 2);
    expect(updateEstimate.statusCode, updateEstimate.body).toBe(201);
    expect((await post(path + '/' + afterReview.json().id + '/publish', decision, manager, 1)).statusCode)
      .toBe(412);
  });
});

describe('Enterprise project estimate questionnaires', () => {
  it('revisions homeowner answers for scoped review and preserves estimate pricing', async () => {
    const company = await createCompany(ctx, { roles: ['salesperson', 'reviewer', 'estimator'] });
    const outsider = await createCompany(ctx);
    const projectId = await project(company, 'Questionnaire project');
    const outsideId = await project(outsider, 'Unrelated private project');
    const owner = company.owner;
    const reviewer = company.as('reviewer');
    const sales = company.as('salesperson');
    const post = (path: string, body: object, as = owner, revision?: number) =>
      call(ctx, 'POST', path, {
        as, body, ...(revision === undefined ? {} : { headers: { 'if-match': '"' + revision + '"' } }),
      });
    const flag = await call(ctx, 'PUT', '/v1/flags/enterprise.jobsite_media', {
      as: owner, body: { enabled: true, rolloutNote: 'Test project contact access.' },
    });
    expect(flag.statusCode, flag.body).toBe(200);
    const customer = await post('/v1/customers', { kind: 'person', displayName: 'Fixture household' });
    expect(customer.statusCode, customer.body).toBe(201);
    const contact = await post('/v1/customers/' + customer.json().id + '/contacts', { displayName: 'Private household member' });
    expect(contact.statusCode, contact.body).toBe(201);
    const recipientId = contact.json().id;
    const root = projectRoute + '/' + projectId;
    const grant = (active: boolean, base: number) => call(ctx, 'PUT', root + '/media/homeowner-shares/recipients/' + recipientId, {
      as: owner, headers: { 'if-match': '"' + base + '"' },
      body: { active, reason: 'Current homeowner contact access.', clientRequestId: randomUUID() },
    });
    const template = await post('/v1/estimate-templates', {
      name: 'Finish questionnaire', questionnaire: [
        { key: 'surface', prompt: 'Which surface finish?', kind: 'choice', choices: ['Oak', 'Tile'] },
        { key: 'pets', prompt: 'Do pets need accommodation?', kind: 'yes_no' },
      ],
    });
    expect(template.statusCode, template.body).toBe(201);
    const approval = await post('/v1/enterprise/sales/estimate-templates/approval', {
      sourceTemplateId: template.json().id, laborAssumptions: 'Reviewed normal fit-out scope.',
      reason: 'Approved prompts for this project.', clientRequestId: randomUUID(),
    }, owner, 0);
    expect(approval.statusCode, approval.body).toBe(201);
    const created = await post(root + '/estimates', {
      title: 'Approved finish costs', currency: 'USD', clientRequestId: randomUUID(),
    });
    expect(created.statusCode, created.body).toBe(201);
    const estimate = root + '/estimates/' + created.json().id;
    const priced = await post(estimate + '/lines', {
      description: 'Floor finish allowance', unit: 'ea', quantity: '1', unitPriceMinor: 30_000,
      clientRequestId: randomUUID(),
    }, owner, 1);
    expect(priced.statusCode, priced.body).toBe(201);
    const pricedLine = priced.json().lines[0];
    const approved = await post(estimate + '/approve', { reason: 'Verified price and quantity.' }, reviewer, 2);
    expect(approved.statusCode, approved.body).toBe(200);
    const base = approved.json();

    const path = estimate + '/questionnaires';
    const input = { questionnaireRevisionId: approval.json().id, recipientId, clientRequestId: randomUUID() };
    expect((await post(path, input, sales, 3)).statusCode).toBe(404);
    expect((await grant(true, 0)).statusCode).toBe(200);
    const options = await call(ctx, 'GET', path + '/options', { as: sales });
    expect(options.statusCode, options.body).toBe(200);
    expect(options.json()).toMatchObject({ recipients: [{ id: recipientId }], approvedTemplates: [{ id: approval.json().id, questionCount: 2 }] });
    expect((await post(path, input, company.as('estimator'), 3)).statusCode).toBe(403);
    const prepared = await Promise.all([post(path, input, sales, 3), post(path, input, sales, 3)]);
    expect(prepared.map(({ statusCode }) => statusCode).sort(), prepared.map(({ body }) => body).join('\n')).toEqual([200, 201]);
    expect(prepared[0]!.json()).toEqual(prepared[1]!.json());
    const invitation = prepared[0]!.json();
    const url = new URL(invitation.shareUrl);
    const token = new URLSearchParams(url.hash.slice(1)).get('t');
    const publicUrl = '/v1' + url.pathname;
    expect((await call(ctx, 'POST', publicUrl, { body: { token: 'a'.repeat(43) } })).statusCode).toBe(404);
    expect((await call(ctx, 'POST', publicUrl.replace(projectId, outsideId), { body: { token } })).statusCode).toBe(404);
    const read = await call(ctx, 'POST', publicUrl, { body: { token } });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json()).toMatchObject({ name: 'Finish questionnaire', questions: [{ key: 'surface' }, { key: 'pets' }] });
    expect(read.json()).not.toHaveProperty('recipientName');
    expect(read.body).not.toContain('30000');
    const answer = (value: string, revision: number, clientRequestId = randomUUID()) =>
      call(ctx, 'POST', publicUrl + '/answers', {
        headers: { 'if-match': '"' + revision + '"' },
        body: { token, answers: [{ key: 'surface', value }], clientRequestId },
      });
    expect((await answer('Unauthorized choice', 1)).statusCode).toBe(400);
    const requestId = randomUUID();
    const first = await answer('Oak', 1, requestId);
    expect(first.statusCode, first.body).toBe(200);
    expect((await answer('Oak', 1, requestId)).json()).toEqual(first.json());
    expect(first.json()).toMatchObject({ revision: 2, state: 'review_required', currentResponse: { missingRequiredKeys: ['pets'] } });
    const second = await answer('Tile', 2);
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json()).toMatchObject({ revision: 3, state: 'review_required' });
    expect((await answer('Oak', 2)).statusCode).toBe(412);
    const complete = path + '/' + invitation.id + '/complete';
    const decision = { responseRevisionId: second.json().currentResponse.id,
      reason: 'Scope reviewed with the household.', clientRequestId: randomUUID() };
    expect((await post(complete, decision, sales, 3)).statusCode).toBe(403);
    expect((await post(complete, decision, reviewer, 3)).statusCode).toBe(409);
    const scope = await post(complete, {
      ...decision, missingRequiredException: 'Property manager will confirm pet access separately.',
      suggestions: [{ questionKey: 'surface', estimateLineId: pricedLine.id }],
    }, reviewer, 3);
    expect(scope.statusCode, scope.body).toBe(200);
    expect(scope.json()).toMatchObject({
      state: 'released', revision: 4, scopeSuggestions: [{ questionKey: 'surface', answer: 'Tile', estimateLineId: pricedLine.id }],
    });
    expect((await answer('Oak', 4)).statusCode).toBe(409);
    const estimateAfter = await call(ctx, 'GET', estimate, { as: owner });
    expect(estimateAfter.json()).toEqual(base);
    expect((await grant(false, 1)).statusCode).toBe(200);
    expect((await call(ctx, 'POST', publicUrl, { body: { token } })).statusCode).toBe(404);
    const history = await ctx.owner.client`
      select revision, answers from enterprise_suite.project_estimate_questionnaire_responses
      where org_id = ${company.orgId} and questionnaire_id = ${invitation.id} order by revision
    `;
    expect(history).toEqual([
      { revision: 2, answers: [{ key: 'surface', value: 'Oak' }] },
      { revision: 3, answers: [{ key: 'surface', value: 'Tile' }] },
    ]);
    const tasks = buildTaskList({
      platformDb: ctx.platformDb.db, mail: ctx.mail, mailer: createMailerClient(null), config: ctx.config,
    });
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      taskList: {
        'estimating.questionnaire_prepared': tasks['estimating.questionnaire_prepared']!,
        'estimating.questionnaire_answers_submitted': tasks['estimating.questionnaire_answers_submitted']!,
        'estimating.questionnaire_scope_released': tasks['estimating.questionnaire_scope_released']!,
      },
      noHandleSignals: true,
      logger: new Logger(() => () => {}),
    });
    const events = await ctx.owner.client`
      select status, event_type, payload from public.domain_events where org_id = ${company.orgId}
        and aggregate_id = ${invitation.id} order by created_at
    `;
    expect(events.map(({ event_type, status }) => ({ event_type, status }))).toEqual([
      { event_type: 'estimating.questionnaire_prepared', status: 'dispatched' },
      { event_type: 'estimating.questionnaire_answers_submitted', status: 'dispatched' },
      { event_type: 'estimating.questionnaire_answers_submitted', status: 'dispatched' },
      { event_type: 'estimating.questionnaire_scope_released', status: 'dispatched' },
    ]);
    expect(JSON.stringify(events)).not.toContain('Oak');
    expect(JSON.stringify(events)).not.toContain('Tile');
    const notices = await ctx.owner.client`
      select recipient_membership_id, channel from public.notifications where org_id = ${company.orgId}
        and dedupe_key like 'estimating.questionnaire_%'
    `;
    expect(notices).toEqual(Array.from({ length: 4 }, () => ({
      recipient_membership_id: sales.membershipId, channel: 'in_app',
    })));

  });
});

describe('Enterprise project estimate proposal scope approvals', () => {
  it('pins customer scope to approved pricing, preserves source privacy and blocks stale revisions', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'salesperson', 'reviewer'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Unrelated proposal project');
    const projectId = await project(company, 'Finish proposal project');
    const estimator = company.as('estimator');
    const sales = company.as('salesperson');
    const reviewer = company.as('reviewer');
    const root = projectRoute + '/' + projectId + '/estimates';
    const post = (path: string, body: object, as = estimator, revision?: number) =>
      call(ctx, 'POST', path, {
        as, body, ...(revision === undefined ? {} : { headers: { 'if-match': '"' + revision + '"' } }),
      });
    const created = await post(root, { title: 'Finish pricing', currency: 'USD', clientRequestId: randomUUID() });
    expect(created.statusCode, created.body).toBe(201);
    const estimate = root + '/' + created.json().id;
    const line = await post(estimate + '/lines', {
      description: 'Internal staff rate and notes', unit: 'ea', quantity: '2',
      unitPriceMinor: 10000, clientRequestId: randomUUID(),
    }, estimator, 1);
    expect(line.statusCode, line.body).toBe(201);
    const pricing = {
      overheadPercent: '0', pricingMode: { kind: 'markup', percent: '20' },
      tax: { kind: 'whole_subtotal', percent: '5', ruleReference: 'Fixture township applicable rate' },
    };
    const calculation = await post(estimate + '/recalculation/preview', pricing, estimator, 2);
    expect(calculation.statusCode, calculation.body).toBe(200);
    const saved = await post(estimate + '/recalculation', {
      ...pricing, fingerprint: calculation.json().calculation.fingerprint, clientRequestId: randomUUID(),
    }, estimator, 2);
    expect(saved.statusCode, saved.body).toBe(201);
    const termsRoute = '/v1/enterprise/sales/proposal-templates/approval';
    const template = {
      name: 'Finish work terms', terms: ['Materials subject to availability.'],
      paymentTerms: ['Final payment on completion.'], taxTreatment: 'Tax listed separately.',
      reason: 'Checked terms for residential use.', clientRequestId: randomUUID(),
    };
    const published = await post(termsRoute, template, reviewer, 0);
    expect(published.statusCode, published.body).toBe(201);
    const currentTerms = await post(termsRoute, {
      ...template, terms: ['Written change orders are required.'], clientRequestId: randomUUID(),
    }, reviewer, 1);
    expect(currentTerms.statusCode, currentTerms.body).toBe(201);
    const path = estimate + '/proposal-approval';
    const input = {
      pricingCalculationId: saved.json().id, templateRevisionId: currentTerms.json().id,
      title: 'Finish work proposal', inclusions: ['Install flooring in approved rooms.'],
      exclusions: ['Electrical work.'], allowances: [{ label: 'Door trim allowance', amountMinor: 3000 }],
      approvalReason: 'Approved customer language and the reviewed sell amount.', clientRequestId: randomUUID(),
    };
    expect((await post(path, input, reviewer, 3)).statusCode).toBe(412);
    const quantities = await post(estimate + '/approve', { reason: 'Checked measured quantities.' }, reviewer, 3);
    expect(quantities.statusCode, quantities.body).toBe(200);
    expect((await post(path, input, sales, 4)).statusCode).toBe(403);
    expect((await call(ctx, 'GET', path, { as: outsider.owner })).statusCode).toBe(404);
    expect((await post(path, { ...input, templateRevisionId: published.json().id }, reviewer, 4)).statusCode).toBe(412);
    expect((await post(path, { ...input, pricingCalculationId: randomUUID() }, reviewer, 4)).statusCode).toBe(412);
    expect((await post(path, { ...input, allowances: [{ label: 'Too high', amountMinor: 25000 }] }, reviewer, 4)).statusCode).toBe(400);
    const results = await Promise.all([post(path, input, reviewer, 4), post(path, input, reviewer, 4)]);
    expect(results.map(({ statusCode }) => statusCode).sort(), results.map(({ body }) => body).join('\n')).toEqual([200, 201]);
    const approval = results[0]!.json();
    expect(results[1]!.json()).toEqual(approval);
    expect(approval).toMatchObject({
      estimateVersion: 4, pricingCalculationId: saved.json().id, templateRevisionId: currentTerms.json().id,
      scope: { title: input.title, inclusions: input.inclusions, exclusions: input.exclusions,
        allowances: input.allowances, currency: 'USD', scopeMinor: 21000, taxMinor: 1200, totalMinor: 25200,
        terms: ['Written change orders are required.'], paymentTerms: template.paymentTerms },
    });
    expect(JSON.stringify(approval.scope)).not.toMatch(/Internal staff rate|Fixture township|grossMargin|directMinor|unitPrice/);
    expect((await post(path, { ...input, exclusions: [] }, reviewer, 4)).statusCode).toBe(409);
    const read = await call(ctx, 'GET', path, { as: sales });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json()).toMatchObject({ approved: approval, templates: [] });
    const reviewerRead = await call(ctx, 'GET', path, { as: reviewer });
    expect(reviewerRead.statusCode, reviewerRead.body).toBe(200);
    expect(reviewerRead.json().templates).toMatchObject([{ id: currentTerms.json().id, revision: 2 }]);
    expect((await call(ctx, 'GET', estimate, { as: reviewer })).json()).toEqual(quantities.json());
    const revised = await post(estimate + '/revise', {
      reason: 'Review a fresh alternate project scope.', clientRequestId: randomUUID(),
    }, estimator, 4);
    expect(revised.statusCode, revised.body).toBe(201);
    expect((await call(ctx, 'GET', path, { as: sales })).json()).toMatchObject({ approved: null, pricing: null });
    expect((await post(path, { ...input, clientRequestId: randomUUID() }, reviewer, 4)).statusCode).toBe(412);
    expect((await post(path, input, reviewer, 4)).json()).toEqual(approval);
    const tasks = buildTaskList({ platformDb: ctx.platformDb.db, mail: ctx.mail, mailer: createMailerClient(null), config: ctx.config });
    await runOnce({ connectionString: workerConnectionString(platformTestUrl()),
      taskList: { 'estimating.proposal_scope_approved': tasks['estimating.proposal_scope_approved']! },
      noHandleSignals: true, logger: new Logger(() => () => {}),
    });
    expect(await ctx.owner.client`
      select status from public.domain_events where org_id = ${company.orgId}
        and aggregate_id = ${approval.id} and event_type = 'estimating.proposal_scope_approved'
    `).toEqual([{ status: 'dispatched' }]);
    expect(await ctx.owner.client`
      select recipient_membership_id, channel from public.notifications where org_id = ${company.orgId}
        and dedupe_key = ${'estimating.proposal_scope_approved:' + approval.id + ':in_app'}
    `).toEqual([{ recipient_membership_id: reviewer.membershipId, channel: 'in_app' }]);
  });
});

describe('Enterprise project estimate proposal delivery and acceptance', () => {
  it('delivers one exact approved project proposal and keeps the accepted PDF after estimate revision', async () => {
    const delivery = await createTestContext({ env: { SMTP_URL: 'smtp://127.0.0.1:2598', MAIL_FROM: 'proposal@example.com' } });
    try {
      const company = await createCompany(delivery, { roles: ['estimator', 'reviewer', 'salesperson'] });
      const outsider = await createCompany(delivery);
      const owner = company.owner;
      const estimator = company.as('estimator');
      const reviewer = company.as('reviewer');
      const sales = company.as('salesperson');
      const get = (path: string, as = owner) => call(delivery, 'GET', path, { as });
      const post = (path: string, body: object, as = owner, version?: number) => call(delivery, 'POST', path, {
        as, body, ...(version === undefined ? {} : { headers: { 'if-match': '"' + version + '"' } }),
      });
      const enabled = await call(delivery, 'PUT', '/v1/enterprise/status', { as: owner, body: { enabled: true } });
      expect(enabled.statusCode, enabled.body).toBe(200);
      expect((await call(delivery, 'PUT', '/v1/enterprise/status', { as: outsider.owner, body: { enabled: true } })).statusCode).toBe(200);
      const project = await post(projectRoute, { name: 'Project proposal fixture' });
      expect(project.statusCode, project.body).toBe(201);
      const projectId = project.json().id;
      const root = projectRoute + '/' + projectId;
      const media = await call(delivery, 'PUT', '/v1/flags/enterprise.jobsite_media', {
        as: owner, body: { enabled: true, rolloutNote: 'Fixture scoped proposal grant.' },
      });
      expect(media.statusCode, media.body).toBe(200);
      const household = await post('/v1/customers', { kind: 'person', displayName: 'Dale fixture household' });
      expect(household.statusCode, household.body).toBe(201);
      const email = 'receives-proposal@example.com';
      const contact = await post('/v1/customers/' + household.json().id + '/contacts', { displayName: 'Dale Fixture', email });
      expect(contact.statusCode, contact.body).toBe(201);
      const recipientId = contact.json().id;
      const grant = (active: boolean, version: number) => call(delivery, 'PUT', root + '/media/homeowner-shares/recipients/' + recipientId, {
        as: owner, body: { active, reason: 'Current authorized project contact.', clientRequestId: randomUUID() },
        headers: { 'if-match': '"' + version + '"' },
      });
      const granted = await grant(true, 0);
      expect(granted.statusCode, granted.body).toBe(200);
      const draft = await post(root + '/estimates', { title: 'Proposal estimate', currency: 'USD', clientRequestId: randomUUID() }, estimator);
      expect(draft.statusCode, draft.body).toBe(201);
      const estimate = root + '/estimates/' + draft.json().id;
      const line = await post(estimate + '/lines', {
        description: 'Hidden internal installation costs', unit: 'ea', quantity: '2', unitPriceMinor: 10000, clientRequestId: randomUUID(),
      }, estimator, 1);
      expect(line.statusCode, line.body).toBe(201);
      const pricing = { overheadPercent: '0', pricingMode: { kind: 'markup', percent: '20' },
        tax: { kind: 'whole_subtotal', percent: '5', ruleReference: 'Private tax policy fixture' } };
      const preview = await post(estimate + '/recalculation/preview', pricing, estimator, 2);
      expect(preview.statusCode, preview.body).toBe(200);
      const calculation = await post(estimate + '/recalculation', {
        ...pricing, fingerprint: preview.json().calculation.fingerprint, clientRequestId: randomUUID(),
      }, estimator, 2);
      expect(calculation.statusCode, calculation.body).toBe(201);
      const quantities = await post(estimate + '/approve', { reason: 'Checked all measured dimensions.' }, reviewer, 3);
      expect(quantities.statusCode, quantities.body).toBe(200);
      const template = await post('/v1/enterprise/sales/proposal-templates/approval', {
        name: 'Project customer terms', terms: ['Written approval is required for changes.'], paymentTerms: ['Due on completion.'],
        taxTreatment: 'Sales tax is shown separately.', reason: 'Reviewed customer terms.', clientRequestId: randomUUID(),
      }, reviewer, 0);
      expect(template.statusCode, template.body).toBe(201);
      const path = estimate + '/proposal';
      const input = { approvalId: randomUUID(), recipientId, validUntil: '2099-12-31', clientRequestId: randomUUID() };
      expect((await post(path, input, sales, 4)).statusCode).toBe(412);
      const approval = await post(estimate + '/proposal-approval', {
        pricingCalculationId: calculation.json().id, templateRevisionId: template.json().id,
        title: 'Floor installation proposal', inclusions: ['Install the approved flooring.'], exclusions: ['Painting is excluded.'],
        allowances: [{ label: 'Trim allowance', amountMinor: 3000 }], approvalReason: 'Approved the reviewed proposal.', clientRequestId: randomUUID(),
      }, reviewer, 4);
      expect(approval.statusCode, approval.body).toBe(201);
      input.approvalId = approval.json().id;
      const options = await get(path, sales);
      expect(options.statusCode, options.body).toBe(200);
      expect(options.json()).toMatchObject({ approvalId: input.approvalId, recipients: [{ id: recipientId, name: 'Dale Fixture' }], packet: null });
      expect((await post(path, input, estimator, 4)).statusCode).toBe(403);
      expect((await post(path, input, outsider.owner, 4)).statusCode).toBe(404);
      expect((await post(path, { ...input, recipientId: randomUUID() }, sales, 4)).statusCode).toBe(404);
      expect((await post(path, { ...input, validUntil: '2000-01-01' }, sales, 4)).statusCode).toBe(400);
      const results = await Promise.all([post(path, input, sales, 4), post(path, input, sales, 4)]);
      expect(results.map(({ statusCode }) => statusCode).sort(), results.map(({ body }) => body).join('\n')).toEqual([200, 201]);
      const packet = results[0]!.json();
      expect(results[1]!.json()).toEqual(packet);
      expect(packet).toMatchObject({ approvalId: input.approvalId, totalMinor: 25200, currency: 'USD', delivery: 'queued', acceptedAt: null });
      const url = new URL(packet.accessUrl);
      const token = new URLSearchParams(url.hash.slice(1)).get('t');
      const portal = '/v1/portal/homeowner/projects/' + projectId + '/proposal';
      const guest = (target: string, body: object) => call(delivery, 'POST', target, { body });
      expect((await guest(portal.replace(projectId, randomUUID()), { token })).statusCode).toBe(404);
      const open = await guest(portal, { token });
      expect(open.statusCode, open.body).toBe(200);
      expect(open.json()).toMatchObject({ pdfSha256: packet.pdfSha256, recipientName: 'Dale Fixture', scope: { currency: 'USD', totalMinor: 25200 } });
      expect(open.body).not.toMatch(/Hidden internal|Private tax policy|directMinor|unitPrice|margin|reviewed proposal/i);
      const doc = await guest(portal + '/pdf', { token });
      expect(doc.statusCode, doc.body.slice(0, 130)).toBe(200);
      expect(sha256Hex(doc.rawPayload)).toBe(packet.pdfSha256);
      expect(doc.headers).toMatchObject({ etag: '"' + packet.pdfSha256 + '"', 'cache-control': 'private, no-store' });
      const same = await get(path + '/pdf', sales);
      expect(same.rawPayload).toEqual(doc.rawPayload);
      const text = await withPlanDocument(new Uint8Array(doc.rawPayload), 10_000, true, async (pdf) => {
        const collected = await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
          const page = await pdf.getPage(index + 1);
          return (await page.getTextContent()).items.flatMap((item) => 'str' in item ? [item.str] : []).join(' ');
        }));
        return collected.join(' ');
      });
      for (const expected of ['Dale Fixture', 'Trim allowance', 'Painting is excluded.', '252.00']) expect(text).toContain(expected);
      expect(text).not.toMatch(/Hidden internal|Private tax policy|unitPrice|margin/i);
      const tasks = buildTaskList({ platformDb: delivery.platformDb.db, mail: delivery.mail, mailer: createMailerClient(null), config: delivery.config });
      const runWorker = () => runOnce({ connectionString: workerConnectionString(platformTestUrl()),
        taskList: { 'estimating.proposal_issued': tasks['estimating.proposal_issued']!, 'estimating.proposal_accepted': tasks['estimating.proposal_accepted']! },
        noHandleSignals: true, logger: new Logger(() => () => {}),
      });
      await runWorker();
      expect(delivery.mail.sent).toHaveLength(1);
      expect(delivery.mail.sent[0]).toMatchObject({ to: email, idempotencyKey: 'project-estimate-proposal-' + packet.id });
      expect(delivery.mail.sent[0]!.text).toContain(packet.accessUrl);
      expect((await get(path, sales)).json().packet).toMatchObject({ id: packet.id, delivery: 'confirmed' });
      const acceptance = { token, pdfSha256: packet.pdfSha256, confirm: true, clientRequestId: randomUUID() };
      expect((await guest(portal + '/accept', { ...acceptance, pdfSha256: '9'.repeat(64) })).statusCode).toBe(412);
      const approvals = await Promise.all([guest(portal + '/accept', acceptance), guest(portal + '/accept', acceptance)]);
      expect(approvals.map(({ statusCode }) => statusCode), approvals.map(({ body }) => body).join('\n')).toEqual([200, 200]);
      expect(approvals[0]!.json()).toEqual(approvals[1]!.json());
      const acceptedAt = approvals[0]!.json().acceptedAt;
      expect(acceptedAt).toBeTruthy();
      expect((await guest(portal + '/accept', { ...acceptance, clientRequestId: randomUUID() })).statusCode).toBe(409);
      await runWorker();
      expect(delivery.mail.sent).toHaveLength(1);
      expect(await delivery.owner.client`
        select event_type, status from public.domain_events where org_id = ${company.orgId} and aggregate_id = ${packet.id} order by event_type
      `).toEqual([{ event_type: 'estimating.proposal_accepted', status: 'dispatched' }, { event_type: 'estimating.proposal_issued', status: 'dispatched' }]);
      const revised = await post(estimate + '/revise', { reason: 'New scope requested after acceptance.', clientRequestId: randomUUID() }, estimator, 4);
      expect(revised.statusCode, revised.body).toBe(201);
      const other = await get((root + '/estimates/' + revised.json().id) + '/proposal', sales);
      expect(other.json()).toMatchObject({ approvalId: null, packet: null });
      expect((await grant(false, 1)).statusCode).toBe(200);
      expect((await guest(portal, { token })).statusCode).toBe(404);
      expect((await get(path, sales)).json().packet).toMatchObject({ id: packet.id, acceptedAt, accessUrl: null });
      expect((await get(path + '/pdf', sales)).rawPayload).toEqual(doc.rawPayload);
    } finally {
      const ids = [...delivery.tracked.orgIds];
      await delivery.owner.client.begin(async (sql) => {
        await sql`set local session_replication_role = replica`;
        for (const table of ['project_estimate_proposal_packets', 'project_estimate_proposal_approvals',
          'project_estimate_pricing_calculations', 'project_estimate_lines', 'project_estimate_revisions', 'project_estimates',
          'sales_proposal_template_revisions', 'media_homeowner_recipients', 'audit_events', 'projects', 'settings']) {
          await sql`delete from enterprise_suite.${sql(table)} where org_id = any(${ids}::uuid[])`;
        }
      });
      await delivery.close();
    }
  });
});

describe('Enterprise project estimate budget baseline conversion', () => {
  it('delivers and accepts one project proposal and converts its reviewed cost to one approved baseline', async () => {
    const delivery = await createTestContext({ env: { SMTP_URL: 'smtp://127.0.0.1:2598', MAIL_FROM: 'proposal@example.com' } });
    try {
      const company = await createCompany(delivery, { roles: ['estimator', 'reviewer', 'salesperson'] });
      const outsider = await createCompany(delivery);
      const owner = company.owner;
      const estimator = company.as('estimator');
      const reviewer = company.as('reviewer');
      const sales = company.as('salesperson');
      const get = (path: string, as = owner) => call(delivery, 'GET', path, { as });
      const post = (path: string, body: object, as = owner, version?: number) => call(delivery, 'POST', path, {
        as, body, ...(version === undefined ? {} : { headers: { 'if-match': '"' + version + '"' } }),
      });
      const enabled = await call(delivery, 'PUT', '/v1/enterprise/status', { as: owner, body: { enabled: true } });
      expect(enabled.statusCode, enabled.body).toBe(200);
      expect((await call(delivery, 'PUT', '/v1/enterprise/status', { as: outsider.owner, body: { enabled: true } })).statusCode).toBe(200);
      const project = await post(projectRoute, { name: 'Project proposal fixture' });
      expect(project.statusCode, project.body).toBe(201);
      const projectId = project.json().id;
      const root = projectRoute + '/' + projectId;
      const media = await call(delivery, 'PUT', '/v1/flags/enterprise.jobsite_media', {
        as: owner, body: { enabled: true, rolloutNote: 'Fixture scoped proposal grant.' },
      });
      expect(media.statusCode, media.body).toBe(200);
      const household = await post('/v1/customers', { kind: 'person', displayName: 'Dale fixture household' });
      expect(household.statusCode, household.body).toBe(201);
      const email = 'receives-proposal@example.com';
      const contact = await post('/v1/customers/' + household.json().id + '/contacts', { displayName: 'Dale Fixture', email });
      expect(contact.statusCode, contact.body).toBe(201);
      const recipientId = contact.json().id;
      const grant = (active: boolean, version: number) => call(delivery, 'PUT', root + '/media/homeowner-shares/recipients/' + recipientId, {
        as: owner, body: { active, reason: 'Current authorized project contact.', clientRequestId: randomUUID() },
        headers: { 'if-match': '"' + version + '"' },
      });
      const granted = await grant(true, 0);
      expect(granted.statusCode, granted.body).toBe(200);
      const draft = await post(root + '/estimates', { title: 'Proposal estimate', currency: 'USD', clientRequestId: randomUUID() }, estimator);
      expect(draft.statusCode, draft.body).toBe(201);
      const estimate = root + '/estimates/' + draft.json().id;
      const line = await post(estimate + '/lines', {
        description: 'Hidden internal installation costs', unit: 'ea', quantity: '2', unitPriceMinor: 10000, clientRequestId: randomUUID(),
      }, estimator, 1);
      expect(line.statusCode, line.body).toBe(201);
      const pricing = { overheadPercent: '10', pricingMode: { kind: 'markup', percent: '20' },
        tax: { kind: 'whole_subtotal', percent: '5', ruleReference: 'Private tax policy fixture' } };
      const preview = await post(estimate + '/recalculation/preview', pricing, estimator, 2);
      expect(preview.statusCode, preview.body).toBe(200);
      const calculation = await post(estimate + '/recalculation', {
        ...pricing, fingerprint: preview.json().calculation.fingerprint, clientRequestId: randomUUID(),
      }, estimator, 2);
      expect(calculation.statusCode, calculation.body).toBe(201);
      const quantities = await post(estimate + '/approve', { reason: 'Checked all measured dimensions.' }, reviewer, 3);
      expect(quantities.statusCode, quantities.body).toBe(200);
      const template = await post('/v1/enterprise/sales/proposal-templates/approval', {
        name: 'Project customer terms', terms: ['Written approval is required for changes.'], paymentTerms: ['Due on completion.'],
        taxTreatment: 'Sales tax is shown separately.', reason: 'Reviewed customer terms.', clientRequestId: randomUUID(),
      }, reviewer, 0);
      expect(template.statusCode, template.body).toBe(201);
      const finishCode = await post(root + '/purchase-cost-codes', { code: '06', label: 'Finish installation' });
      const overheadCode = await post(root + '/purchase-cost-codes', { code: 'OH', label: 'Project overhead' });
      expect(finishCode.statusCode, finishCode.body).toBe(201);
      expect(overheadCode.statusCode, overheadCode.body).toBe(201);
      const available = await get(root + '/budget', owner);
      expect(available.statusCode, available.body).toBe(200);
      const codeId = (code: string) => available.json().availableCostCodes.find((item: { code: string }) => item.code === code)?.id;
      const finishCodeId = codeId('06');
      const overheadCodeId = codeId('OH');
      expect(finishCodeId).toBeTruthy();
      expect(overheadCodeId).toBeTruthy();
      const budgetPath = estimate + '/budget-conversion';
      const estimateLineId = line.json().lines[0].id;
      const path = estimate + '/proposal';
      const input = { approvalId: randomUUID(), recipientId, validUntil: '2099-12-31', clientRequestId: randomUUID() };
      expect((await post(path, input, sales, 4)).statusCode).toBe(412);
      const approval = await post(estimate + '/proposal-approval', {
        pricingCalculationId: calculation.json().id, templateRevisionId: template.json().id,
        title: 'Floor installation proposal', inclusions: ['Install the approved flooring.'], exclusions: ['Painting is excluded.'],
        allowances: [{ label: 'Trim allowance', amountMinor: 3000 }], approvalReason: 'Approved the reviewed proposal.', clientRequestId: randomUUID(),
      }, reviewer, 4);
      expect(approval.statusCode, approval.body).toBe(201);
      input.approvalId = approval.json().id;
      const options = await get(path, sales);
      expect(options.statusCode, options.body).toBe(200);
      expect(options.json()).toMatchObject({ approvalId: input.approvalId, recipients: [{ id: recipientId, name: 'Dale Fixture' }], packet: null });
      expect((await post(path, input, estimator, 4)).statusCode).toBe(403);
      expect((await post(path, input, outsider.owner, 4)).statusCode).toBe(404);
      expect((await post(path, { ...input, recipientId: randomUUID() }, sales, 4)).statusCode).toBe(404);
      expect((await post(path, { ...input, validUntil: '2000-01-01' }, sales, 4)).statusCode).toBe(400);
      const results = await Promise.all([post(path, input, sales, 4), post(path, input, sales, 4)]);
      expect(results.map(({ statusCode }) => statusCode).sort(), results.map(({ body }) => body).join('\n')).toEqual([200, 201]);
      const packet = results[0]!.json();
      expect(results[1]!.json()).toEqual(packet);
      expect(packet).toMatchObject({ approvalId: input.approvalId, totalMinor: 27720, currency: 'USD', delivery: 'queued', acceptedAt: null });
      const url = new URL(packet.accessUrl);
      const token = new URLSearchParams(url.hash.slice(1)).get('t');
      const portal = '/v1/portal/homeowner/projects/' + projectId + '/proposal';
      const guest = (target: string, body: object) => call(delivery, 'POST', target, { body });
      expect((await guest(portal.replace(projectId, randomUUID()), { token })).statusCode).toBe(404);
      const open = await guest(portal, { token });
      expect(open.statusCode, open.body).toBe(200);
      expect(open.json()).toMatchObject({ pdfSha256: packet.pdfSha256, recipientName: 'Dale Fixture', scope: { currency: 'USD', totalMinor: 27720 } });
      expect(open.body).not.toMatch(/Hidden internal|Private tax policy|directMinor|unitPrice|margin|reviewed proposal/i);
      const doc = await guest(portal + '/pdf', { token });
      expect(doc.statusCode, doc.body.slice(0, 130)).toBe(200);
      expect(sha256Hex(doc.rawPayload)).toBe(packet.pdfSha256);
      expect(doc.headers).toMatchObject({ etag: '"' + packet.pdfSha256 + '"', 'cache-control': 'private, no-store' });
      const same = await get(path + '/pdf', sales);
      expect(same.rawPayload).toEqual(doc.rawPayload);
      const text = await withPlanDocument(new Uint8Array(doc.rawPayload), 10_000, true, async (pdf) => {
        const collected = await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
          const page = await pdf.getPage(index + 1);
          return (await page.getTextContent()).items.flatMap((item) => 'str' in item ? [item.str] : []).join(' ');
        }));
        return collected.join(' ');
      });
      for (const expected of ['Dale Fixture', 'Trim allowance', 'Painting is excluded.', '277.20']) expect(text).toContain(expected);
      expect(text).not.toMatch(/Hidden internal|Private tax policy|unitPrice|margin/i);
      const tasks = buildTaskList({ platformDb: delivery.platformDb.db, mail: delivery.mail, mailer: createMailerClient(null), config: delivery.config });
      const runWorker = () => runOnce({ connectionString: workerConnectionString(platformTestUrl()),
        taskList: { 'estimating.proposal_issued': tasks['estimating.proposal_issued']!, 'estimating.proposal_accepted': tasks['estimating.proposal_accepted']!, 'budget.estimate_converted': tasks['budget.estimate_converted']! },
        noHandleSignals: true, logger: new Logger(() => () => {}),
      });
      await runWorker();
      expect(delivery.mail.sent).toHaveLength(1);
      expect(delivery.mail.sent[0]).toMatchObject({ to: email, idempotencyKey: 'project-estimate-proposal-' + packet.id });
      expect(delivery.mail.sent[0]!.text).toContain(packet.accessUrl);
      expect((await get(path, sales)).json().packet).toMatchObject({ id: packet.id, delivery: 'confirmed' });
      const conversion = {
        proposalId: packet.id, mappings: [{ estimateLineId, costCodeId: finishCodeId }],
        overheadCostCodeId: overheadCodeId, reason: 'Approve this cost-code mapping from the accepted estimate.',
        clientRequestId: randomUUID(),
      };
      const beforeAcceptance = await post(budgetPath, conversion, owner, 4);
      expect(beforeAcceptance.statusCode, beforeAcceptance.body).toBe(412);
      const acceptance = { token, pdfSha256: packet.pdfSha256, confirm: true, clientRequestId: randomUUID() };
      expect((await guest(portal + '/accept', { ...acceptance, pdfSha256: '9'.repeat(64) })).statusCode).toBe(412);
      const approvals = await Promise.all([guest(portal + '/accept', acceptance), guest(portal + '/accept', acceptance)]);
      expect(approvals.map(({ statusCode }) => statusCode), approvals.map(({ body }) => body).join('\n')).toEqual([200, 200]);
      expect(approvals[0]!.json()).toEqual(approvals[1]!.json());
      const acceptedAt = approvals[0]!.json().acceptedAt;
      expect(acceptedAt).toBeTruthy();
      expect((await guest(portal + '/accept', { ...acceptance, clientRequestId: randomUUID() })).statusCode).toBe(409);
      expect((await post(budgetPath, conversion, sales, 4)).statusCode).toBe(403);
      expect((await post(budgetPath, conversion, outsider.owner, 4)).statusCode).toBe(404);
      expect((await post(budgetPath, { ...conversion, overheadCostCodeId: null }, owner, 4)).statusCode).toBe(400);
      expect((await post(budgetPath, { ...conversion, mappings: [{ estimateLineId, costCodeId: randomUUID() }] }, owner, 4)).statusCode).toBe(400);
      const converted = await Promise.all([post(budgetPath, conversion, owner, 4), post(budgetPath, conversion, owner, 4)]);
      expect(converted.map(({ statusCode }) => statusCode).sort(), converted.map(({ body }) => body).join('\n')).toEqual([200, 201]);
      const budget = converted[0]!.json();
      expect(converted[1]!.json()).toEqual(budget);
      expect(budget).toMatchObject({ proposalId: packet.id, currency: 'USD', totalMinor: '22000', budgetRevision: 4,
        lines: [{ costCodeId: finishCodeId, amountMinor: '20000', sourceEstimateLineIds: [estimateLineId], overheadMinor: '0' },
          { costCodeId: overheadCodeId, amountMinor: '2000', sourceEstimateLineIds: [], overheadMinor: '2000' }],
      });
      expect((await post(budgetPath, { ...conversion, clientRequestId: randomUUID() }, owner, 4)).statusCode).toBe(409);
      const budgetView = await get(root + '/budget', owner);
      expect(budgetView.statusCode, budgetView.body).toBe(200);
      expect(budgetView.json()).toMatchObject({ allocation: { baselineMinor: '22000', currentMinor: '22000' },
        baseline: { id: budget.budgetId, status: 'approved', revision: 4 }, });
      expect((await get(budgetPath, owner)).json()).toMatchObject({ existingBudget: true, receipt: budget });
      await runWorker();
      expect(delivery.mail.sent).toHaveLength(1);
      expect(await delivery.owner.client`
        select event_type, status from public.domain_events where org_id = ${company.orgId} and aggregate_id = ${packet.id} order by event_type
      `).toEqual([{ event_type: 'estimating.proposal_accepted', status: 'dispatched' }, { event_type: 'estimating.proposal_issued', status: 'dispatched' }]);
      expect(await delivery.owner.client`
        select event_type, status from public.domain_events where org_id = ${company.orgId} and aggregate_id = ${budget.budgetId}
      `).toEqual([{ event_type: 'budget.estimate_converted', status: 'dispatched' }]);
      expect(await delivery.owner.client`
        select recipient_membership_id, channel from public.notifications where org_id = ${company.orgId}
          and dedupe_key = ${'budget.estimate_converted:' + budget.id + ':in_app'}
      `).toEqual([{ recipient_membership_id: owner.membershipId, channel: 'in_app' }]);
      const revised = await post(estimate + '/revise', { reason: 'New scope requested after acceptance.', clientRequestId: randomUUID() }, estimator, 4);
      expect(revised.statusCode, revised.body).toBe(201);
      const other = await get((root + '/estimates/' + revised.json().id) + '/proposal', sales);
      expect(other.json()).toMatchObject({ approvalId: null, packet: null });
      expect((await grant(false, 1)).statusCode).toBe(200);
      expect((await guest(portal, { token })).statusCode).toBe(404);
      expect((await get(path, sales)).json().packet).toMatchObject({ id: packet.id, acceptedAt, accessUrl: null });
      expect((await get(path + '/pdf', sales)).rawPayload).toEqual(doc.rawPayload);
    } finally {
      const ids = [...delivery.tracked.orgIds];
      await delivery.owner.client.begin(async (sql) => {
        await sql`set local session_replication_role = replica`;
        for (const table of ['project_estimate_budget_conversions', 'finance_budget_approvals', 'finance_budget_lines', 'finance_budget_baselines', 'purchase_cost_codes', 'project_estimate_proposal_packets', 'project_estimate_proposal_approvals',
          'project_estimate_pricing_calculations', 'project_estimate_lines', 'project_estimate_revisions', 'project_estimates',
          'sales_proposal_template_revisions', 'media_homeowner_recipients', 'audit_events', 'projects', 'settings']) {
          await sql`delete from enterprise_suite.${sql(table)} where org_id = any(${ids}::uuid[])`;
        }
      });
      await delivery.close();
    }
  });
});

describe('Enterprise takeoff raster plan sources', () => {
  it('scans, deduplicates and converts one scoped raster source into a measurable Vault sheet', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Outside company raster source');
    const projectId = await project(company, 'Raster takeoff project');
    const estimator = company.as('estimator');
    const reviewer = company.as('reviewer');
    const root = projectRoute + '/' + projectId;
    const path = root + '/takeoff/image-sources';
    const post = (url: string, body: object, as = estimator, expected?: number) => call(ctx, 'POST', url, {
      as, body, ...(expected === undefined ? {} : { headers: { 'if-match': '"' + expected + '"' } }),
    });
    const list = async () => (await call(ctx, 'GET', path, { as: estimator })).json().items;
    const image = await sharp({ create: { width: 480, height: 320, channels: 3, background: '#e7e5e4' } }).png().toBuffer();
    const input = { title: 'Fixture raster plan', filename: 'field plan.png', contentBase64: image.toString('base64'), clientRequestId: randomUUID() };
    expect((await post(path, input, outsider.owner)).statusCode).toBe(404);
    expect((await post(path, input, reviewer)).statusCode).toBe(403);
    const pdf = pdfFromPages([{ width: 300, height: 300 }]);
    expect((await post(path, { ...input, contentBase64: Buffer.from(pdf).toString('base64') })).statusCode).toBe(415);
    const first = await Promise.all([post(path, input), post(path, input)]);
    expect(first.map(({ statusCode }) => statusCode).sort(), first.map(({ body }) => body).join('\n')).toEqual([200, 201]);
    const source = first[0]!.json();
    expect(first[1]!.json()).toEqual(source);
    expect(source).toMatchObject({ state: 'queued', revision: 1, filename: 'field_plan.png', documentVersionId: null });
    const duplicate = { ...input, title: 'Same image elsewhere on the plan', clientRequestId: randomUUID() };
    expect((await post(path, duplicate)).json()).toEqual(source);
    expect((await post(path, { ...duplicate, title: 'Changed upload request' })).statusCode).toBe(409);
    const initialVault = await call(ctx, 'GET', root + '/takeoff/sources', { as: estimator });
    expect(initialVault.json().items).toEqual([]);
    const runWorker = async (scanner: { name: string; scan: (bytes: Buffer) => Promise<'clean' | 'infected'> } | null) => {
      const tasks = buildTaskList({ platformDb: ctx.platformDb.db, mail: ctx.mail,
        mailer: createMailerClient(null), config: ctx.config, jobsiteMedia: { storage: ctx.storage, scanner } });
      await runOnce({ connectionString: workerConnectionString(platformTestUrl()),
        taskList: { 'takeoff.image_source_process': tasks['takeoff.image_source_process']! },
        noHandleSignals: true, logger: new Logger(() => () => {}),
      });
    };
    await runWorker(null);
    expect(await list()).toMatchObject([{ id: source.id, state: 'failed', errorCode: 'scanner_unavailable', revision: 3, documentVersionId: null }]);
    const retry = { clientRequestId: randomUUID() };
    expect((await post(path + '/' + source.id + '/retry', retry, estimator, 2)).statusCode).toBe(412);
    const retried = await post(path + '/' + source.id + '/retry', retry, estimator, 3);
    expect(retried.statusCode, retried.body).toBe(200);
    expect(retried.json()).toMatchObject({ state: 'queued', revision: 4 });
    expect((await post(path + '/' + source.id + '/retry', retry, estimator, 3)).json()).toEqual(retried.json());
    const scanned: string[] = [];
    await runWorker({ name: 'fixture-scan', async scan(bytes) { scanned.push(sha256Hex(bytes)); return 'clean'; } });
    expect(scanned).toEqual([sha256Hex(image)]);
    expect(await list()).toMatchObject([{ id: source.id, state: 'ready', errorCode: null, widthPixels: 480, heightPixels: 320, revision: 6, documentVersionId: source.id }]);
    const ready = await call(ctx, 'GET', root + '/takeoff/sources', { as: estimator });
    expect(ready.json().items).toMatchObject([{ versionId: source.id, filename: 'field_plan.pdf', scanStatus: 'clean' }]);
    const plan = await post(root + '/takeoff/plan-sets', {
      title: 'One raster sheet', revisionLabel: 'Scan A', versionIds: [source.id], clientRequestId: randomUUID(),
    });
    expect(plan.statusCode, plan.body).toBe(201);
    expect(plan.json()).toMatchObject({ sheetCount: 1, revisionLabel: 'Scan A' });
    const detail = await call(ctx, 'GET', root + '/takeoff/plan-sets/' + plan.json().id, { as: estimator });
    expect(detail.json().sheets).toMatchObject([{ sourceVersionId: source.id, pageNumber: 1, widthPoints: 480, heightPoints: 320 }]);
    const reject = await sharp({ create: { width: 12, height: 12, channels: 3, background: '#ef4444' } }).png().toBuffer();
    const untrusted = await post(path, { ...input, title: 'Rejected fixture raster', contentBase64: reject.toString('base64'), clientRequestId: randomUUID() });
    expect(untrusted.statusCode, untrusted.body).toBe(201);
    await runWorker({ name: 'fixture-scan', async scan() { return 'infected'; } });
    expect((await list()).find((row: { id: string }) => row.id === untrusted.json().id)).toMatchObject({ state: 'rejected', errorCode: 'infected', documentVersionId: null });
    expect((await call(ctx, 'GET', root + '/takeoff/sources', { as: estimator })).json().items).toHaveLength(1);
    expect((await post(path + '/' + untrusted.json().id + '/retry', { clientRequestId: randomUUID() }, estimator, 3)).statusCode).toBe(409);
    const jobs = await ctx.owner.client`
      select status from public.domain_events where org_id = ${company.orgId}
        and aggregate_id = ${source.id} and event_type = 'takeoff.image_source_process'
    `;
    expect(jobs).toEqual([{ status: 'dispatched' }, { status: 'dispatched' }]);

    const jpeg = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#f5f5f4' } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const imageResult = await post(path, {
      title: 'Rotated JPEG plan', filename: 'elevation.jpg', contentBase64: jpeg.toString('base64'),
      clientRequestId: randomUUID(),
    });
    expect(imageResult.statusCode, imageResult.body).toBe(201);
    await runWorker({
      name: 'fixture-scan',
      async scan(bytes) {
        return bytes.equals(jpeg) ? 'clean' : 'infected';
      },
    });
    const jpegSourceId = imageResult.json().id;
    const scannedJpeg = (await list()).find((row: { id: string }) => row.id === jpegSourceId);
    expect(scannedJpeg).toMatchObject({
      state: 'ready', widthPixels: 480, heightPixels: 640, documentVersionId: jpegSourceId,
    });
    const jpegPlan = await post(root + '/takeoff/plan-sets', {
      title: 'JPEG plan set', revisionLabel: 'JPEG A', versionIds: [jpegSourceId], clientRequestId: randomUUID(),
    });
    expect(jpegPlan.statusCode, jpegPlan.body).toBe(201);
    const jpegDetail = await call(ctx, 'GET', root + '/takeoff/plan-sets/' + jpegPlan.json().id, { as: estimator });
    expect(jpegDetail.json().sheets).toMatchObject([
      { sourceVersionId: jpegSourceId, widthPoints: 480, heightPoints: 640 },
    ]);
  });
});

describe('Enterprise takeoff CAD plan sources', () => {
  it('imports one scanned DXF as a measurable vector sheet and rejects unsupported geometry', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Unrelated CAD plan project');
    const projectId = await project(company, 'CAD takeoff project');
    const estimator = company.as('estimator');
    const reviewer = company.as('reviewer');
    const root = projectRoute + '/' + projectId;
    const route = root + '/takeoff/cad-sources';
    const after = (pathname: string, body: object, as = estimator) => call(ctx, 'POST', pathname, { as, body });
    const bytes = Buffer.from(CAD_TAKEOFF_FIXTURE);
    const input = { title: 'Structural CAD vector plan', filename: 'cad-a.dxf',
      clientRequestId: randomUUID(), contentBase64: bytes.toString('base64') };
    expect((await after(route, input, outsider.owner)).statusCode).toBe(404);
    expect((await after(route, input, reviewer)).statusCode).toBe(403);
    expect((await after(root + '/takeoff/image-sources', input)).statusCode).toBe(415);
    const attempts = await Promise.all([after(route, input), after(route, input)]);
    expect(attempts.map(({ statusCode }) => statusCode).sort(),
      attempts.map(({ body }) => body).join('\n')).toEqual([200, 201]);
    const queued = attempts[0]!.json();
    expect(attempts[1]!.json()).toEqual(queued);
    expect(queued).toMatchObject({ mediaType: 'application/dxf', state: 'queued', cadUnits: null });
    const unsupported = CAD_TAKEOFF_FIXTURE.replace('CIRCLE', 'SPLINE');
    const malformed = CAD_TAKEOFF_FIXTURE.replace(/0\nEOF\n$/, '');
    const malformedResponse = await after(route, { ...input, title: 'Truncated CAD',
      contentBase64: Buffer.from(malformed).toString('base64'), clientRequestId: randomUUID() });
    const unsupportedResponse = await after(route, { ...input, title: 'Unsupported CAD',
      contentBase64: Buffer.from(unsupported).toString('base64'), clientRequestId: randomUUID() });
    expect(malformedResponse.statusCode, malformedResponse.body).toBe(201);
    expect(unsupportedResponse.statusCode, unsupportedResponse.body).toBe(201);
    const classic = Buffer.from(CLASSIC_CAD_TAKEOFF_FIXTURE);
    const truncated = Buffer.from(CLASSIC_CAD_TAKEOFF_FIXTURE.replace('SEQEND\n', 'LINE\n'));
    const curved = Buffer.from(CURVED_CAD_TAKEOFF_FIXTURE);
    const uploadClassic = (payload: Buffer, title: string) => after(route, {
      ...input, title, filename: 'cad-legacy.dxf',
      contentBase64: payload.toString('base64'), clientRequestId: randomUUID(),
    });
    const classicResponse = await uploadClassic(classic, 'Closed classic polyline');
    const truncatedResponse = await uploadClassic(truncated, 'Classic polyline missing its terminator');
    const curvedResponse = await uploadClassic(curved, 'Classic polyline with a curved edge');
    expect(classicResponse.statusCode, classicResponse.body).toBe(201);
    expect(truncatedResponse.statusCode, truncatedResponse.body).toBe(201);
    expect(curvedResponse.statusCode, curvedResponse.body).toBe(201);
    const seen: string[] = [];
    const tasks = buildTaskList({
      platformDb: ctx.platformDb.db, mail: ctx.mail, mailer: createMailerClient(null),
      config: ctx.config, jobsiteMedia: { storage: ctx.storage, scanner: {
        name: 'isolated CAD fixture', async scan(payload) { seen.push(sha256Hex(payload)); return 'clean'; },
      } },
    });
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      taskList: { 'takeoff.cad_source_process': tasks['takeoff.cad_source_process']! },
      concurrency: 1, noHandleSignals: true, logger: new Logger(() => () => {}),
    });
    expect(seen).toEqual(expect.arrayContaining([sha256Hex(bytes), sha256Hex(Buffer.from(unsupported)),
      sha256Hex(Buffer.from(malformed)), sha256Hex(classic), sha256Hex(truncated), sha256Hex(curved)]));
    const results = (await call(ctx, 'GET', route, { as: estimator })).json().items;
    expect(results).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: queued.id, state: 'ready', documentVersionId: queued.id,
        cadWidthPoints: 1248, cadHeightPoints: 648, cadUnits: 'feet' }),
      expect.objectContaining({ id: malformedResponse.json().id, state: 'rejected', errorCode: 'invalid_cad' }),
      expect.objectContaining({ id: unsupportedResponse.json().id, state: 'rejected', errorCode: 'unsupported_cad' }),
      expect.objectContaining({ id: classicResponse.json().id, state: 'ready',
        documentVersionId: classicResponse.json().id, cadWidthPoints: 1248, cadHeightPoints: 648, cadUnits: 'feet' }),
      expect.objectContaining({ id: truncatedResponse.json().id, state: 'rejected', errorCode: 'invalid_cad' }),
      expect.objectContaining({ id: curvedResponse.json().id, state: 'ready',
        documentVersionId: curvedResponse.json().id, cadWidthPoints: 1248, cadHeightPoints: 1248,
        cadUnits: 'feet' }),
    ]));
    expect((await call(ctx, 'GET', root + '/takeoff/image-sources', { as: estimator })).json().items).toEqual([]);
    const source = (await call(ctx, 'GET', root + '/takeoff/sources', { as: estimator })).json().items;
    expect(source).toHaveLength(3);
    expect(source).toEqual(expect.arrayContaining([
      expect.objectContaining({ filename: 'cad-a.pdf', scanStatus: 'clean', versionId: queued.id }),
      expect.objectContaining({ filename: 'cad-legacy.pdf', scanStatus: 'clean', versionId: classicResponse.json().id }),
      expect.objectContaining({ filename: 'cad-legacy.pdf', scanStatus: 'clean', versionId: curvedResponse.json().id }),
    ]));
    const classicPdf = await call(ctx, 'GET',
      root + '/document-versions/' + classicResponse.json().id + '/download', { as: estimator });
    expect(classicPdf.statusCode, classicPdf.body).toBe(200);
    const classicVector = await extractPlanGeometry(new Uint8Array(classicPdf.rawPayload));
    expect(classicVector[0]?.segments.some(({ x1, y1, x2, y2 }) =>
      Math.abs(Math.abs(x1 - x2) - 1200) < 0.01 && Math.abs(Math.abs(y1 - y2) - 600) < 0.01,
    )).toBe(true);
    const pdf = await call(ctx, 'GET', root + '/document-versions/' + queued.id + '/download', { as: estimator });
    expect(pdf.statusCode, pdf.body).toBe(200);
    const vector = await extractPlanGeometry(new Uint8Array(pdf.rawPayload));
    expect(vector[0]?.segments.some(({x1, y1, x2, y2}) => Math.abs(y1 - y2) < 0.01 && Math.abs(Math.abs(x1 - x2) - 1200) < 0.01)).toBe(true);
    const imported = await after(root + '/takeoff/plan-sets', { title: 'Measured CAD plan', revisionLabel: 'CAD A',
      versionIds: [queued.id], clientRequestId: randomUUID() });
    expect(imported.statusCode, imported.body).toBe(201);
    const sheets = (await call(ctx, 'GET', root + '/takeoff/plan-sets/' + imported.json().id, { as: estimator })).json();
    expect(sheets.sheets).toMatchObject([{ sourceVersionId: queued.id, widthPoints: 1248, heightPoints: 648 }]);
  });
});

describe('Enterprise takeoff quantity transfers', () => {
  it('previews 120 square feet as unrounded square yards and transfers approved draft mappings exactly once', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Outside takeoff transfer');
    const projectId = await project(company, 'Canopy takeoff transfer');
    const otherProjectId = await project(company, 'Unrelated takeoff project');
    const estimator = company.as('estimator');
    const reviewer = company.as('reviewer');
    const projectPath = projectRoute + '/' + projectId;
    const post = (path: string, body: object, revision?: number, as = estimator) =>
      call(ctx, 'POST', path, {
        as,
        body,
        headers: revision === undefined ? {} : { 'if-match': '"' + revision + '"' },
      });
    const create = async (path: string, form: object, revision?: number) => {
      const result = await post(path, { ...form, clientRequestId: randomUUID() }, revision);
      expect(result.statusCode, result.body).toBe(201);
      return result.json();
    };
    const vault = await create(projectPath + '/documents', {
      title: 'Quantity transfer drawing',
      category: 'plans',
      filename: 'canopy-transfer.pdf',
      contentBase64: Buffer.from(pdfFromPages([{ width: 600, height: 600 }])).toString('base64'),
    });
    const plan = await create(projectPath + '/takeoff/plan-sets', {
      title: 'Canopy',
      revisionLabel: 'A',
      versionIds: [vault.id],
    });
    const planPath = projectPath + '/takeoff/plan-sets/' + plan.id;
    const planDetail = await call(ctx, 'GET', planPath, { as: estimator });
    expect(planDetail.statusCode, planDetail.body).toBe(200);
    const sheet = planPath + '/sheets/' + planDetail.json().sheets[0].id;
    const calibration = {
      pointA: { x: 0, y: 30 },
      pointB: { x: 100, y: 30 },
      knownLength: 10,
      unit: 'ft',
      verification: { pointA: { x: 0, y: 50 }, pointB: { x: 250, y: 50 }, knownLength: 25 },
    };
    const scale = await create(sheet + '/calibration', calibration, 0);
    const source = await create(sheet + '/areas', {
      calibrationId: scale.id,
      exterior: [
        { x: 10, y: 20 },
        { x: 110, y: 20 },
        { x: 110, y: 140 },
        { x: 10, y: 140 },
      ],
      holes: [],
    });
    const history = sheet + '/measurements/area/' + source.id + '/reviews';
    const review = await create(history, { note: 'Confirm the deck area against the plan.' }, 1);
    const approvedSources = projectPath + '/takeoff/approved-measurements';
    const pendingSources = await call(ctx, 'GET', approvedSources, { as: estimator });
    expect(pendingSources.statusCode, pendingSources.body).toBe(200);
    expect(pendingSources.json()).toEqual({ items: [], nextCursor: null });
    expect((await call(ctx, 'GET', approvedSources, { as: reviewer })).statusCode).toBe(403);
    expect((await call(ctx, 'GET', approvedSources, { as: outsider.owner })).statusCode).toBe(404);
    const target = await create(projectPath + '/estimates', {
      title: 'Canopy estimate',
      currency: 'USD',
      quantityPrecision: 3,
    });
    const targetPath = projectPath + '/estimates/' + target.id;
    const firstLine = await create(
      targetPath + '/lines',
      { description: 'Deck material', unit: 'sq_yd', quantity: null },
      1,
    );
    const secondLine = await create(
      targetPath + '/lines',
      { description: 'Existing deck allowance', unit: 'sq_yd', quantity: '10.5' },
      2,
    );
    const thirdLine = await create(
      targetPath + '/lines',
      { description: 'Unrelated bracket', unit: 'ea', quantity: '1' },
      3,
    );
    const deck = firstLine.lines[0].id;
    const manual = secondLine.lines[1].id;
    const bracket = thirdLine.lines[2].id;
    const root = targetPath + '/takeoff-transfers';
    const proposed = {
      takeoffRevisionId: review.id,
      mappings: [{ estimateLineId: deck }, { estimateLineId: manual }],
    };
    expect((await post(root + '/preview', proposed, 4)).statusCode).toBe(409);
    expect((await post(root + '/preview', proposed, 4, reviewer)).statusCode).toBe(403);
    expect((await post(root + '/preview', proposed, 4, outsider.owner)).statusCode).toBe(404);
    expect(
      (await post(root.replace(projectId, otherProjectId) + '/preview', proposed, 4)).statusCode,
    ).toBe(404);
    const signoff = await post(
      history + '/' + review.id + '/decide',
      { decision: 'approved', note: 'The calibrated canopy measures 120 square feet.' },
      1,
      reviewer,
    );
    expect(signoff.statusCode, signoff.body).toBe(200);
    const eligible = await call(ctx, 'GET', approvedSources, { as: estimator });
    expect(eligible.statusCode, eligible.body).toBe(200);
    expect(eligible.json()).toMatchObject({
      items: [
        {
          id: review.id,
          planTitle: 'Canopy',
          revisionLabel: 'A',
          measurementKind: 'area',
          quantity: 120,
          unit: 'ft',
        },
      ],
      nextCursor: null,
    });
    expect(
      (await post(root + '/preview', { ...proposed, mappings: [{ estimateLineId: bracket }] }, 4))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await post(
          root + '/preview',
          { ...proposed, mappings: [{ estimateLineId: randomUUID() }] },
          4,
        )
      ).statusCode,
    ).toBe(404);
    const preview = await post(root + '/preview', proposed, 4);
    expect(preview.statusCode, preview.body).toBe(200);
    const exact = '13.' + '3'.repeat(38);
    expect(preview.json()).toMatchObject({
      sourceQuantity: 120,
      sourceUnit: 'ft',
      quantityPrecision: 3,
      mappings: [
        {
          estimateLineId: deck,
          targetUnit: 'sq_yd',
          unroundedQuantity: exact,
          roundedQuantity: '13.333',
          disposition: 'ready',
        },
        { estimateLineId: manual, oldQuantity: '10.5', disposition: 'requires_replacement' },
      ],
    });
    const command = {
      ...proposed,
      clientRequestId: randomUUID(),
      previewDigest: preview.json().previewDigest,
      confirmed: true,
    };
    const protectedQuantity = await post(root + '/confirm', command, 4);
    expect(protectedQuantity.statusCode, protectedQuantity.body).toBe(409);
    const before = await call(ctx, 'GET', targetPath, { as: estimator });
    expect(before.statusCode, before.body).toBe(200);
    expect(before.json()).toMatchObject({
      revision: 4,
      lines: [{ quantity: null }, { quantity: '10.5' }, { quantity: '1' }],
    });

    const reason = 'Replace the allowance with the reviewed area.';
    const allowed = {
      ...proposed,
      mappings: [{ estimateLineId: deck }, { estimateLineId: manual, replacementReason: reason }],
    };
    const corrected = await post(root + '/preview', allowed, 4);
    expect(corrected.statusCode, corrected.body).toBe(200);
    expect(corrected.json().mappings[1]).toMatchObject({
      disposition: 'ready',
      replacementReason: reason,
    });
    const confirm = {
      ...allowed,
      confirmed: true,
      previewDigest: corrected.json().previewDigest,
      clientRequestId: randomUUID(),
    };
    expect((await post(root + '/confirm', { ...confirm, confirmed: false }, 4)).statusCode).toBe(
      400,
    );
    expect(
      (await post(root + '/confirm', { ...confirm, previewDigest: '0'.repeat(64) }, 4)).statusCode,
    ).toBe(409);
    const results = await Promise.all([
      post(root + '/confirm', confirm, 4),
      post(root + '/confirm', confirm, 4),
    ]);
    expect(
      results.map((entry) => entry.statusCode).sort(),
      results.map((entry) => entry.body).join('\n'),
    ).toEqual([200, 201]);
    const recorded = results[0]!.json();
    expect(results[1]!.json()).toEqual(recorded);
    expect(recorded).toMatchObject({
      applied: true,
      revision: 5,
      sourceReviewId: review.id,
      mappings: [
        { estimateLineId: deck, roundedQuantity: '13.333' },
        { estimateLineId: manual, oldQuantity: '10.5', replacementReason: reason },
      ],
    });
    expect(
      (await post(root + '/confirm', { ...confirm, clientRequestId: randomUUID() }, 4)).statusCode,
    ).toBe(412);
    const after = await call(ctx, 'GET', targetPath, { as: estimator });
    expect(after.statusCode, after.body).toBe(200);
    expect(after.json()).toMatchObject({
      revision: 5,
      lines: [
        { quantity: '13.333', sourceReviewId: review.id },
        { quantity: '13.333', sourceReviewId: review.id },
        { quantity: '1', sourceReviewId: null },
      ],
    });
    const repeat = await post(root + '/preview', proposed, 5);
    expect(repeat.statusCode, repeat.body).toBe(200);
    expect(
      repeat.json().mappings.map(({ disposition }: { disposition: string }) => disposition),
    ).toEqual(['already_applied', 'already_applied']);
    const noop = await post(
      root + '/confirm',
      {
        ...proposed,
        confirmed: true,
        previewDigest: repeat.json().previewDigest,
        clientRequestId: randomUUID(),
      },
      5,
    );
    expect(noop.statusCode, noop.body).toBe(200);
    expect(noop.json()).toMatchObject({ applied: false, transferId: null, revision: 5 });

    await approveScaleChange(sheet + '/calibration', calibration, 1, estimator, company.owner);
    const superseded = await call(ctx, 'GET', approvedSources, { as: estimator });
    expect(superseded.statusCode, superseded.body).toBe(200);
    expect(superseded.json()).toEqual({ items: [], nextCursor: null });
    expect((await post(root + '/preview', proposed, 5)).statusCode).toBe(409);
    const approve = await post(
      targetPath + '/approve',
      { reason: 'Checked the transferred area and allowance.' },
      5,
      reviewer,
    );
    expect(approve.statusCode, approve.body).toBe(200);
    const locked = await post(root + '/preview', proposed, 6);
    expect(locked.statusCode, locked.body).toBe(409);
    expect(locked.json().detail).toContain('Approved estimates require a new draft revision');
    expect((await post(root + '/confirm', confirm, 4)).json()).toEqual(recorded);
    const revised = await create(
      targetPath + '/revise',
      { reason: 'Retain the reviewed source while adjusting scope.' },
      6,
    );
    expect(revised).toMatchObject({
      sourceRevisionId: target.id,
      status: 'draft',
      lines: [
        { quantity: '13.333', sourceReviewId: review.id },
        { quantity: '13.333', sourceReviewId: review.id },
        { quantity: '1', sourceReviewId: null },
      ],
    });

    const trace = await ctx.owner.client`
      select count(*)::int as entries, min(replacement_reason) as reason
      from enterprise_suite.project_estimate_transfer_mappings
      where org_id = ${company.orgId} and transfer_id = ${recorded.transferId}
    `;
    expect(trace).toEqual([{ entries: 2, reason }]);
    const events = await ctx.owner.client`
      select actor_user_id, after_state from enterprise_suite.audit_events
      where org_id = ${company.orgId} and object_id = ${target.id} and action = 'takeoff.quantity_transferred'
    `;
    expect(events).toEqual([{ actor_user_id: estimator.userId, after_state: recorded }]);
  });
});

describe('Enterprise estimate revision history', () => {
  it('creates one draft from an approved estimate and preserves each prior quantity snapshot', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Outside estimate revision');
    const projectId = await project(company, 'Estimate revision fixture');
    const as = company.as('estimator');
    const reviewer = company.as('reviewer');
    const root = projectRoute + '/' + projectId + '/estimates';
    const post = (path: string, body: object, revision?: number, actor = as) =>
      call(ctx, 'POST', path, {
        as: actor,
        body,
        headers: revision === undefined ? {} : { 'if-match': '"' + revision + '"' },
      });
    const made = await post(root, {
      title: 'Canopy alternatives',
      currency: 'CAD',
      quantityPrecision: 4,
      clientRequestId: randomUUID(),
    });
    expect(made.statusCode, made.body).toBe(201);
    const baseline = made.json();
    const basePath = root + '/' + baseline.id;
    const line = await post(
      basePath + '/lines',
      {
        description: 'Deck covering',
        unit: 'sq_yd',
        quantity: '12.75',
        clientRequestId: randomUUID(),
      },
      1,
    );
    expect(line.statusCode, line.body).toBe(201);
    const approval = await post(
      basePath + '/approve',
      { reason: 'Preserve the initial measured scope.' },
      2,
      reviewer,
    );
    expect(approval.statusCode, approval.body).toBe(200);
    const approved = approval.json();
    const input = { reason: 'Add a separate finish allowance.', clientRequestId: randomUUID() };
    const command = basePath + '/revise';
    expect((await post(command, input)).statusCode).toBe(428);
    expect((await post(command, input, 2)).statusCode).toBe(412);
    expect((await post(command, input, 3, reviewer)).statusCode).toBe(403);
    expect((await post(command, input, 3, outsider.owner)).statusCode).toBe(404);
    const responses = await Promise.all([post(command, input, 3), post(command, input, 3)]);
    expect(
      responses.map((entry) => entry.statusCode).sort(),
      responses.map((entry) => entry.body).join('\n'),
    ).toEqual([200, 201]);
    const draft = responses[0]!.json();
    expect(responses[1]!.json()).toEqual(draft);
    expect(draft).toMatchObject({
      estimateId: baseline.estimateId,
      sourceRevisionId: baseline.id,
      revisionReason: input.reason,
      status: 'draft',
      revisionNumber: 2,
      revision: 1,
      currency: 'CAD',
      quantityPrecision: 4,
      lines: [{ description: 'Deck covering', quantity: '12.75' }],
    });
    expect(draft.lines[0].id).not.toBe(approved.lines[0].id);
    expect((await post(command, { ...input, reason: 'Different terms' }, 3)).statusCode).toBe(409);
    const draftPath = root + '/' + draft.id;
    const changed = await post(
      draftPath + '/lines',
      {
        description: 'Additional fasteners',
        unit: 'ea',
        quantity: '15',
        clientRequestId: randomUUID(),
      },
      1,
    );
    expect(changed.statusCode, changed.body).toBe(201);
    const original = await call(ctx, 'GET', basePath, { as });
    expect(original.statusCode, original.body).toBe(200);
    expect(original.json()).toEqual(approved);
    const latest = await post(
      draftPath + '/revise',
      { reason: 'Preserve the draft before the final change.', clientRequestId: randomUUID() },
      2,
    );
    expect(latest.statusCode, latest.body).toBe(201);
    expect(latest.json()).toMatchObject({
      sourceRevisionId: draft.id,
      revisionNumber: 3,
      status: 'draft',
      lines: [{ quantity: '12.75' }, { quantity: '15' }],
    });
    const retained = await call(ctx, 'GET', draftPath, { as });
    expect(retained.statusCode, retained.body).toBe(200);
    expect(retained.json()).toMatchObject({
      status: 'superseded',
      revision: 3,
      lines: changed.json().lines,
    });
    expect(
      (
        await post(
          draftPath + '/lines',
          { description: 'Late change', unit: 'ea', quantity: '1', clientRequestId: randomUUID() },
          3,
        )
      ).statusCode,
    ).toBe(409);
    await expect(ctx.owner.client`
      update enterprise_suite.project_estimate_lines set quantity = 99
      where id = ${approved.lines[0].id}
    `).rejects.toMatchObject({ code: '23514' });
    const lineage = await ctx.owner.client`
      select id, lineage_id from enterprise_suite.project_estimate_lines
      where org_id = ${company.orgId} and id = ${latest.json().lines[0].id}
    `;
    expect(lineage).toMatchObject([{ lineage_id: approved.lines[0].id }]);
  });
});

describe('Enterprise estimate price and scope comparison', () => {
  it('compares revised scope and exact line costs while preserving the approved prices', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outside = await createCompany(ctx);
    await project(outside, 'Outside comparison');
    const projectId = await project(company, 'Commercial scope comparison');
    const as = company.as('estimator');
    const reviewer = company.as('reviewer');
    const root = projectRoute + '/' + projectId + '/estimates';
    const post = (path: string, body: object, revision?: number, actor = as) =>
      call(ctx, 'POST', path, {
        as: actor,
        body,
        headers: revision === undefined ? {} : { 'if-match': '"' + revision + '"' },
      });
    const created = await post(root, {
      title: 'Deck upgrade',
      currency: 'CAD',
      clientRequestId: randomUUID(),
    });
    expect(created.statusCode, created.body).toBe(201);
    const basePath = root + '/' + created.json().id;
    const line = await post(
      basePath + '/lines',
      {
        description: 'Canopy deck',
        unit: 'sq_yd',
        quantity: '12.75',
        unitPriceMinor: 2500,
        clientRequestId: randomUUID(),
      },
      1,
    );
    expect(line.statusCode, line.body).toBe(201);
    const original = line.json().lines[0];
    expect(original).toMatchObject({ unitPriceMinor: 2500, extendedPriceMinor: '31875' });
    const approve = await post(
      basePath + '/approve',
      { reason: 'Approved original scope and rate.' },
      2,
      reviewer,
    );
    expect(approve.statusCode, approve.body).toBe(200);
    const revised = await post(
      basePath + '/revise',
      { reason: 'Review the stronger decking option.', clientRequestId: randomUUID() },
      3,
    );
    expect(revised.statusCode, revised.body).toBe(201);
    const draft = revised.json();
    const draftPath = root + '/' + draft.id;
    const compare = async (path = draftPath + '/comparison', actor = as) =>
      call(ctx, 'GET', path, { as: actor });
    const initial = await compare();
    expect(initial.statusCode, initial.body).toBe(200);
    expect(initial.json().rows).toMatchObject([
      {
        lineageId: original.id,
        change: 'unchanged',
        before: { extendedPriceMinor: '31875' },
        after: { extendedPriceMinor: '31875' },
      },
    ]);
    expect((await compare(draftPath + '/comparison', outside.owner)).statusCode).toBe(404);
    const other = await post(root, {
      title: 'Different estimate',
      currency: 'CAD',
      clientRequestId: randomUUID(),
    });
    expect(other.statusCode, other.body).toBe(201);
    expect(
      (await compare(draftPath + '/comparison?sourceRevisionId=' + other.json().id)).statusCode,
    ).toBe(404);

    const edits = {
      description: 'Reinforced canopy deck',
      unit: 'sq_yd',
      quantity: '14.5',
      unitPriceMinor: 2875,
      reason: 'Customer selected reinforced decking and a longer span.',
      clientRequestId: randomUUID(),
    };
    const patch = (path: string, body: object, revision: number, actor = as) =>
      call(ctx, 'PATCH', path, {
        as: actor,
        body,
        headers: { 'if-match': '"' + revision + '"' },
      });
    const draftLine = draftPath + '/lines/' + draft.lines[0].id;
    expect((await patch(basePath + '/lines/' + original.id, edits, 3)).statusCode).toBe(409);
    expect((await patch(draftLine, edits, 1, reviewer)).statusCode).toBe(403);
    expect((await patch(draftLine, edits, 7)).statusCode).toBe(412);
    expect((await patch(draftLine, { ...edits, reason: '' }, 1)).statusCode).toBe(400);
    expect(
      (await patch(draftLine, { ...edits, unit: 'sq_ft', quantity: undefined }, 1)).statusCode,
    ).toBe(400);
    const [saved, retry] = await Promise.all([
      patch(draftLine, edits, 1),
      patch(draftLine, edits, 1),
    ]);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.json()).toEqual(saved.json());
    expect(saved.json()).toMatchObject({
      revision: 2,
      line: {
        description: edits.description,
        unitPriceMinor: 2875,
        extendedPriceMinor: '41688',
        lastChangeReason: edits.reason,
      },
    });
    const newLine = await post(
      draftPath + '/lines',
      {
        description: 'Sealant allowance',
        unit: 'ea',
        quantity: '1',
        unitPriceMinor: 1500,
        clientRequestId: randomUUID(),
      },
      2,
    );
    expect(newLine.statusCode, newLine.body).toBe(201);
    const comparison = await compare();
    expect(comparison.statusCode, comparison.body).toBe(200);
    expect(comparison.json()).toMatchObject({
      source: { revisionNumber: 1, status: 'approved' },
      target: { revisionNumber: 2, status: 'draft' },
      rows: [
        {
          lineageId: original.id,
          change: 'changed',
          before: {
            description: 'Canopy deck',
            quantity: '12.75',
            unitPriceMinor: 2500,
            extendedPriceMinor: '31875',
          },
          after: {
            description: edits.description,
            quantity: '14.5',
            unitPriceMinor: 2875,
            extendedPriceMinor: '41688',
            lastChangeReason: edits.reason,
          },
        },
        {
          change: 'added',
          before: null,
          after: { description: 'Sealant allowance', extendedPriceMinor: '1500' },
        },
      ],
    });
    const unchanged = await call(ctx, 'GET', basePath, { as });
    expect(unchanged.statusCode, unchanged.body).toBe(200);
    expect(unchanged.json()).toEqual(approve.json());
    const audit = await ctx.owner.client`
      select after_state from enterprise_suite.audit_events
      where org_id = ${company.orgId} and object_id = ${draft.id} and action = 'estimating.line_edited'
    `;
    expect(audit).toMatchObject([{ after_state: { reason: edits.reason, revision: 2 } }]);
  });
});

describe('Enterprise plan revision comparison', () => {
  it('requires reviewed alignment for differing scales without modifying the approved measurement', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outside = await createCompany(ctx);
    await project(outside, 'Outside drawing comparison');
    const projectId = await project(company, 'Revision comparison');
    const otherProject = await project(company, 'Other drawing comparison');
    const as = company.as('estimator');
    const reviewer = company.as('reviewer');
    const root = projectRoute + '/' + projectId;
    const post = (path: string, body: object, revision?: number, actor = as) =>
      call(ctx, 'POST', path, {
        as: actor,
        body,
        headers: revision === undefined ? {} : { 'if-match': '"' + revision + '"' },
      });
    async function create(path: string, body: object, revision?: number) {
      const response = await post(path, { ...body, clientRequestId: randomUUID() }, revision);
      expect(response.statusCode, response.body).toBe(201);
      return response.json();
    }
    const original = await create(root + '/documents', {
      title: 'Canopy details',
      filename: 'canopy-a.pdf',
      category: 'plans',
      contentBase64: Buffer.from(pdfFromContent('10 10 30 30 re S')).toString('base64'),
    });
    const updated = await create(
      root + '/documents/' + original.documentSetId + '/versions',
      {
        filename: 'canopy-b.pdf',
        revisionNote: 'Moves the detail south.',
        contentBase64: Buffer.from(pdfFromContent('50 50 30 30 re S')).toString('base64'),
      },
      1,
    );
    async function makePlan(versionId: string, revisionLabel: string, knownLength: number) {
      const plan = await create(root + '/takeoff/plan-sets', {
        title: 'Canopy scope',
        revisionLabel,
        versionIds: [versionId],
      });
      const planPath = root + '/takeoff/plan-sets/' + plan.id;
      const detail = await call(ctx, 'GET', planPath, { as });
      expect(detail.statusCode, detail.body).toBe(200);
      const sheetId = detail.json().sheets[0].id;
      const sheet = planPath + '/sheets/' + sheetId;
      const scale = await create(
        sheet + '/calibration',
        {
          unit: 'ft',
          knownLength,
          pointA: { x: 10, y: 10 },
          pointB: { x: 110, y: 10 },
          verification: null,
        },
        0,
      );
      return { planId: plan.id, sheetId, sheet, scale };
    }
    const earlier = await makePlan(original.id, 'Issue A', 10);
    const current = await makePlan(updated.id, 'Issue B', 20);
    const area = await create(earlier.sheet + '/areas', {
      calibrationId: earlier.scale.id,
      exterior: [
        { x: 10, y: 20 },
        { x: 110, y: 20 },
        { x: 110, y: 140 },
        { x: 10, y: 140 },
      ],
      holes: [],
    });
    const reviews = earlier.sheet + '/measurements/area/' + area.id + '/reviews';
    const review = await create(reviews, { note: 'Review the area on Issue A.' }, 1);
    const approval = await post(
      reviews + '/' + review.id + '/decide',
      { decision: 'approved', note: 'Checked the 120 square feet.' },
      1,
      reviewer,
    );
    expect(approval.statusCode, approval.body).toBe(200);
    const historyBefore = await call(ctx, 'GET', reviews, { as });
    const scaleBefore = await call(ctx, 'GET', earlier.sheet + '/calibration', { as });
    expect(historyBefore.statusCode, historyBefore.body).toBe(200);
    expect(scaleBefore.statusCode, scaleBefore.body).toBe(200);
    const previewPath = root + '/takeoff/compare';
    const request = {
      oldRevisionId: earlier.planId,
      oldSheetId: earlier.sheetId,
      newRevisionId: current.planId,
      newSheetId: current.sheetId,
      alignment: {},
    };
    expect((await post(previewPath, request, undefined, reviewer)).statusCode).toBe(403);
    expect((await post(previewPath, request, undefined, outside.owner)).statusCode).toBe(404);
    expect((await post(previewPath.replace(projectId, otherProject), request)).statusCode).toBe(
      404,
    );
    expect(
      (
        await post(previewPath, {
          ...request,
          newRevisionId: earlier.planId,
          newSheetId: earlier.sheetId,
        })
      ).statusCode,
    ).toBe(400);
    expect((await post(previewPath, { ...request, newSheetId: earlier.sheetId })).statusCode).toBe(
      404,
    );
    const unreviewed = await post(previewPath, request);
    expect(unreviewed.statusCode, unreviewed.body).toBe(200);
    expect(unreviewed.json()).toMatchObject({
      status: 'alignment_review',
      alignmentIssues: ['different_scale'],
      earlier: { sourceVersionId: original.id, revisionLabel: 'Issue A', sheetId: earlier.sheetId },
      current: { sourceVersionId: updated.id, revisionLabel: 'Issue B', sheetId: current.sheetId },
    });
    const alignment = { offsetX: 15, offsetY: -5, scale: 2, rotation: 90, reviewed: true };
    const accepted = await post(previewPath, { ...request, alignment });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.json()).toMatchObject({
      status: 'ready',
      alignment,
      alignmentIssues: ['different_scale'],
    });
    const renderPath = previewPath + '/raster';
    const renderInput = { ...request, alignment, comparisonKey: accepted.json().comparisonKey };
    expect(
      (await post(renderPath, { ...renderInput, alignment: { ...alignment, reviewed: false } }))
        .statusCode,
    ).toBe(409);
    expect((await post(renderPath, renderInput, undefined, outside.owner)).statusCode).toBe(404);
    expect(
      (await post(renderPath, { ...renderInput, comparisonKey: '0'.repeat(64) })).statusCode,
    ).toBe(409);
    const raster = await post(renderPath, renderInput);
    expect(raster.statusCode, raster.body).toBe(200);
    expect(raster.headers['cache-control']).toBe('private, no-store');
    const image = raster.json();
    expect(image.width).toBeGreaterThan(0);
    expect(image.width).toBeLessThanOrEqual(1200);
    expect(image.height).toBeGreaterThan(0);
    expect(image.height).toBeLessThanOrEqual(1200);
    expect(image.addedPixels).toBeGreaterThan(0);
    expect(image.removedPixels).toBeGreaterThan(0);
    const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    for (const png of [image.earlierPng, image.currentPng, image.overlayPng]) {
      expect(Buffer.from(png, 'base64').subarray(0, 8)).toEqual(pngSignature);
    }
    expect(image.earlierPng).not.toEqual(image.currentPng);
    expect(image.overlayPng).not.toEqual(image.currentPng);
    const notesPath = root + '/takeoff/comparison-notes';
    const note = {
      ...renderInput,
      x: 0.38,
      y: 0.62,
      body: 'Review this relocated canopy edge.',
      clientRequestId: randomUUID(),
    };
    const noteList = notesPath + '?comparisonKey=' + note.comparisonKey;
    expect((await post(notesPath, note, undefined, reviewer)).statusCode).toBe(403);
    expect((await post(notesPath, note, undefined, outside.owner)).statusCode).toBe(404);
    expect((await post(notesPath, { ...note, x: 1.2 })).statusCode).toBe(400);
    expect((await post(notesPath, { ...note, comparisonKey: '0'.repeat(64) })).statusCode).toBe(
      409,
    );
    expect(
      (await post(notesPath, { ...note, alignment: { ...alignment, reviewed: false } })).statusCode,
    ).toBe(409);
    const repeatedNotes = await Promise.all([post(notesPath, note), post(notesPath, note)]);
    expect(
      repeatedNotes.map((entry) => entry.statusCode).sort(),
      repeatedNotes.map((entry) => entry.body).join('\n'),
    ).toEqual([200, 201]);
    const savedNote = repeatedNotes[0]!.json();
    expect(repeatedNotes[1]!.json()).toEqual(savedNote);
    expect(savedNote).toMatchObject({
      comparisonKey: note.comparisonKey,
      x: 0.38,
      y: 0.62,
      body: note.body,
      createdByUserId: as.userId,
    });
    expect((await post(notesPath, { ...note, body: 'Different note' })).statusCode).toBe(409);
    const listedNotes = await call(ctx, 'GET', noteList, { as });
    expect(listedNotes.statusCode, listedNotes.body).toBe(200);
    expect(listedNotes.json()).toEqual({ items: [savedNote], nextCursor: null });
    expect((await call(ctx, 'GET', noteList, { as: outside.owner })).statusCode).toBe(404);
    const otherNotes = await call(ctx, 'GET', noteList.replace(projectId, otherProject), { as });
    expect(otherNotes.statusCode, otherNotes.body).toBe(200);
    expect(otherNotes.json()).toEqual({ items: [], nextCursor: null });
    const noteAudit = await ctx.owner.client`
      select actor_user_id, after_state from enterprise_suite.audit_events
      where org_id = ${company.orgId} and object_id = ${savedNote.id} and action = 'takeoff.comparison_annotated'
    `;
    expect(noteAudit).toMatchObject([
      {
        actor_user_id: as.userId,
        after_state: {
          x: 0.38,
          y: 0.62,
          oldSheetId: earlier.sheetId,
          newSheetId: current.sheetId,
          alignment,
        },
      },
    ]);
    expect(noteAudit).toHaveLength(1);
    await create(
      current.sheet + '/calibration',
      {
        unit: 'ft',
        knownLength: 20,
        pointA: { x: 10, y: 10 },
        pointB: { x: 110, y: 10 },
        verification: null,
      },
      1,
    );
    expect((await post(renderPath, renderInput)).statusCode).toBe(409);
    const fresh = await post(previewPath, { ...request, alignment });
    expect(fresh.statusCode, fresh.body).toBe(200);
    expect(fresh.json().comparisonKey).not.toBe(renderInput.comparisonKey);
    expect((await post(notesPath, { ...note, clientRequestId: randomUUID() })).statusCode).toBe(
      409,
    );
    expect((await post(notesPath, note)).json()).toEqual(savedNote);
    expect((await call(ctx, 'GET', noteList, { as })).json()).toEqual({
      items: [savedNote],
      nextCursor: null,
    });
    expect(
      (
        await call(ctx, 'GET', notesPath + '?comparisonKey=' + fresh.json().comparisonKey, { as })
      ).json(),
    ).toEqual({ items: [], nextCursor: null });
    await ctx.owner.client`
      update enterprise_suite.documents set sha256_hex = ${'0'.repeat(64)}
      where org_id = ${company.orgId} and id = ${updated.id}
    `;
    const invalidFile = await post(renderPath, {
      ...renderInput,
      comparisonKey: fresh.json().comparisonKey,
    });
    expect(invalidFile.statusCode, invalidFile.body).toBe(409);
    expect(invalidFile.json().detail).toContain('checksum');
    const historyAfter = await call(ctx, 'GET', reviews, { as });
    const scaleAfter = await call(ctx, 'GET', earlier.sheet + '/calibration', { as });
    expect(historyAfter.statusCode, historyAfter.body).toBe(200);
    expect(scaleAfter.statusCode, scaleAfter.body).toBe(200);
    expect(historyAfter.json()).toEqual(historyBefore.json());
    expect(scaleAfter.json()).toEqual(scaleBefore.json());
  });
});

describe('Enterprise takeoff markup', () => {
  it('exports the exact approved layer totals as a private immutable markup PDF', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsider = await createCompany(ctx);
    await project(outsider, 'Outside markup project');
    const projectId = await project(company, 'Canopy markup project');
    const otherProject = await project(company, 'Other markup project');
    const as = company.as('estimator');
    const reviewer = company.as('reviewer');
    const root = projectRoute + '/' + projectId;
    const post = (path: string, body: object, revision?: number, actor = as) =>
      call(ctx, 'POST', path, {
        as: actor,
        body,
        headers: revision === undefined ? {} : { 'if-match': '"' + revision + '"' },
      });
    const get = (path: string, actor = as) => call(ctx, 'GET', path, { as: actor });
    async function create(path: string, body: object, revision?: number) {
      const response = await post(path, { ...body, clientRequestId: randomUUID() }, revision);
      expect(response.statusCode, response.body).toBe(201);
      return response.json();
    }
    const original = await create(root + '/documents', {
      title: 'Canopy markup drawing',
      filename: 'markup-a.pdf',
      category: 'plans',
      contentBase64: Buffer.from(pdfFromContent('130 100 50 50 re S')).toString('base64'),
    });
    const plan = await create(root + '/takeoff/plan-sets', {
      title: 'Canopy scope',
      revisionLabel: 'Issued for markup',
      versionIds: [original.id],
    });
    const planPath = root + '/takeoff/plan-sets/' + plan.id;
    const planDetail = await get(planPath);
    expect(planDetail.statusCode, planDetail.body).toBe(200);
    const sheetId = planDetail.json().sheets[0].id;
    const sheet = planPath + '/sheets/' + sheetId;
    const calibration = {
      unit: 'ft',
      knownLength: 10,
      pointA: { x: 10, y: 10 },
      pointB: { x: 110, y: 10 },
      verification: null,
    };
    const scale = await create(sheet + '/calibration', calibration, 0);
    const areaInput = {
      calibrationId: scale.id,
      exterior: [
        { x: 10, y: 20 },
        { x: 110, y: 20 },
        { x: 110, y: 140 },
        { x: 10, y: 140 },
      ],
      holes: [
        [
          { x: 30, y: 40 },
          { x: 50, y: 40 },
          { x: 50, y: 60 },
          { x: 30, y: 60 },
        ],
      ],
    };
    const area = await create(sheet + '/areas', areaInput);
    await create(sheet + '/areas', { ...areaInput, holes: [] });
    const areaReviews = sheet + '/measurements/area/' + area.id + '/reviews';
    const areaReview = await create(areaReviews, { note: 'Check the deducted opening.' }, 1);
    const areaApproval = await post(
      areaReviews + '/' + areaReview.id + '/decide',
      {
        decision: 'approved',
        note: 'Checked the 116 net square feet.',
      },
      1,
      reviewer,
    );
    expect(areaApproval.statusCode, areaApproval.body).toBe(200);
    const category = await post(root + '/takeoff/categories', { name: 'Support brackets' });
    expect(category.statusCode, category.body).toBe(201);
    const count = await create(sheet + '/counts', {
      categoryId: category.json().id,
      symbol: 'triangle',
      points: [
        { x: 75, y: 75 },
        { x: 85, y: 95 },
      ],
    });
    const countReviews = sheet + '/measurements/count/' + count.id + '/reviews';
    const countReview = await create(countReviews, { note: 'Check the two support brackets.' }, 1);
    const countApproval = await post(
      countReviews + '/' + countReview.id + '/decide',
      {
        decision: 'approved',
        note: 'Two brackets confirmed.',
      },
      1,
      reviewer,
    );
    expect(countApproval.statusCode, countApproval.body).toBe(200);

    const markup = sheet + '/markup-exports';
    const onlyArea = { visibleLayers: ['area'] };
    const preview = await post(markup + '/preview', onlyArea);
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json()).toMatchObject({
      sheetId,
      revisionId: plan.id,
      revisionLabel: 'Issued for markup',
      scaleLabel: '0.1 ft per drawing point · Calibration 1',
      approvedCount: 1,
      totals: [{ layer: 'area', quantity: '116', unit: 'ft²' }],
    });
    const all = await post(markup + '/preview', { visibleLayers: ['count', 'area', 'length'] });
    expect(all.statusCode, all.body).toBe(200);
    expect(all.json().totals).toEqual([
      { layer: 'area', quantity: '116', unit: 'ft²' },
      { layer: 'count', quantity: '2', unit: 'each' },
    ]);
    expect((await post(markup + '/preview', { visibleLayers: ['internal_cost'] })).statusCode).toBe(
      400,
    );
    expect((await post(markup + '/preview', onlyArea, undefined, reviewer)).statusCode).toBe(403);
    expect((await post(markup + '/preview', onlyArea, undefined, outsider.owner)).statusCode).toBe(
      404,
    );

    const command = {
      ...onlyArea,
      sheetId,
      revisionId: plan.id,
      format: 'pdf',
      selectionDigest: preview.json().selectionDigest,
      clientRequestId: randomUUID(),
    };
    expect((await post(markup, { ...command, revisionId: randomUUID() })).statusCode).toBe(404);
    expect((await post(markup, { ...command, selectionDigest: '0'.repeat(64) })).statusCode).toBe(
      409,
    );
    const attempts = await Promise.all([post(markup, command), post(markup, command)]);
    expect(
      attempts.map((reply) => reply.statusCode).sort(),
      attempts.map((reply) => reply.body).join('\n'),
    ).toEqual([200, 201]);
    const exported = attempts[0]!.json();
    expect(attempts[1]!.json()).toEqual(exported);
    expect((await get(markup)).json()).toEqual({ items: [exported], nextCursor: null });

    const download = markup + '/' + exported.id + '/download';
    expect((await get(download, outsider.owner)).statusCode).toBe(404);
    expect((await get(download.replace(projectId, otherProject))).statusCode).toBe(404);
    expect((await get(download, reviewer)).statusCode).toBe(403);
    const pdf = await get(download);
    expect(pdf.statusCode, pdf.body.slice(0, 200)).toBe(200);
    expect(pdf.headers['content-type']).toMatch(/^application\/pdf/);
    expect(pdf.headers['cache-control']).toBe('private, no-store');
    expect(pdf.headers['content-disposition']).toContain(exported.filename);
    expect(sha256Hex(pdf.rawPayload)).toBe(exported.sha256);
    await withPlanDocument(new Uint8Array(pdf.rawPayload), 10_000, true, async (document) => {
      expect(document.numPages).toBe(2);
      const { OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const drawing = await document.getPage(1);
      const operators = await drawing.getOperatorList();
      expect(operators.fnArray).toContain(OPS.paintImageXObject);
      const paintedAreas = operators.fnArray.filter(
        (op, index) =>
          op === OPS.constructPath && operators.argsArray[index]?.[0] === OPS.eoFillStroke,
      );
      expect(paintedAreas).toHaveLength(1);
      const text: string[] = [];
      for (const number of [1, 2]) {
        const page = await document.getPage(number);
        const items = (await page.getTextContent()).items;
        text.push(items.flatMap((item) => ('str' in item ? [item.str] : [])).join(' '));
      }
      expect(text[0]).toContain('Revision Issued for markup');
      expect(text[0]).toContain('0.1 ft per drawing point');
      expect(text[1]).toContain('Takeoff markup legend');
      expect(text[1]).toContain('116 ft²');
      expect(text[1]).toContain('Shaded area, with clear deductions');
      expect(text[1]).not.toMatch(/\b120\b|2 each|Support brackets|Internal cost/i);
    });

    const audit = await ctx.owner.client`
      select actor_user_id, after_state from enterprise_suite.audit_events
      where org_id = ${company.orgId} and object_id = ${exported.id} and action = 'takeoff.markup_exported'
    `;
    expect(audit).toEqual([
      {
        actor_user_id: as.userId,
        after_state: {
          ...exported,
          planId: plan.id,
          sourceVersionId: original.id,
          calibrationId: scale.id,
          selectedReviewIds: [areaReview.id],
        },
      },
    ]);

    await approveScaleChange(
      sheet + '/calibration',
      { ...calibration, knownLength: 20 },
      1,
      as,
      company.owner,
    );
    expect((await post(markup, { ...command, clientRequestId: randomUUID() })).statusCode).toBe(
      409,
    );
    expect((await post(markup, command)).json()).toEqual(exported);
    expect((await get(download)).rawPayload).toEqual(pdf.rawPayload);
    expect((await get(areaReviews)).json().reviews[0]).toMatchObject({
      id: areaReview.id,
      status: 'approved',
      quantity: 116,
      calibrationId: scale.id,
    });
  });
});

describe('Enterprise Takeoff calibration lock', () => {
  it('requires estimator lead approval for a locked scale and keeps earlier approved quantities', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outside = await createCompany(ctx);
    const projectId = await project(company, 'Calibration lock fixture');
    await project(outside, 'Outside calibration lock fixture');
    const root = projectRoute + '/' + projectId;
    const estimator = company.as('estimator');
    const reviewer = company.as('reviewer');
    const member = company.owner;
    async function create(path: string, body: object, revision?: number) {
      const result = await call(ctx, 'POST', path, {
        as: estimator,
        body: { ...body, clientRequestId: randomUUID() },
        headers: revision === undefined ? {} : { 'if-match': '"' + revision + '"' },
      });
      expect(result.statusCode, result.body).toBe(201);
      return result.json();
    }
    const document = await create(root + '/documents', {
      title: 'Locked dimension drawing',
      filename: 'locked-scale.pdf',
      category: 'plans',
      contentBase64: Buffer.from(pdfFromPages([{ width: 600, height: 600 }])).toString('base64'),
    });
    const plan = await create(root + '/takeoff/plan-sets', {
      title: 'Locked scale plan',
      revisionLabel: 'For approval',
      versionIds: [document.id],
    });
    const planPath = root + '/takeoff/plan-sets/' + plan.id;
    const detail = await call(ctx, 'GET', planPath, { as: estimator });
    expect(detail.statusCode, detail.body).toBe(200);
    const sheetId = detail.json().sheets[0].id;
    const sheet = planPath + '/sheets/' + sheetId;
    const scale = sheet + '/calibration';
    const lock = scale + '/lock';
    const changes = scale + '/change-requests';
    const body = {
      pointA: { x: 0, y: 30 },
      pointB: { x: 100, y: 30 },
      knownLength: 10,
      unit: 'ft',
      verification: null,
    };
    const original = await create(scale, body, 0);
    const initial = await call(ctx, 'GET', lock, { as: estimator });
    expect(initial.statusCode, initial.body).toBe(200);
    expect(initial.json()).toMatchObject({
      mode: 'after_review',
      effective: false,
      revision: 0,
      dependentApprovals: 0,
    });
    const area = await create(sheet + '/areas', {
      calibrationId: original.id,
      exterior: [
        { x: 10, y: 20 },
        { x: 110, y: 20 },
        { x: 110, y: 140 },
        { x: 10, y: 140 },
      ],
      holes: [],
    });
    const reviews = sheet + '/measurements/area/' + area.id + '/reviews';
    const entry = await create(reviews, { note: 'Review the canopy measurement.' }, 1);
    const approved = await call(ctx, 'POST', reviews + '/' + entry.id + '/decide', {
      as: reviewer,
      headers: { 'if-match': '"1"' },
      body: { decision: 'approved', note: 'Checked the canopy dimensions.' },
    });
    expect(approved.statusCode, approved.body).toBe(200);
    const active = await call(ctx, 'GET', lock, { as: estimator });
    expect(active.json()).toMatchObject({
      mode: 'after_review',
      effective: true,
      revision: 0,
      dependentApprovals: 1,
    });
    expect((await call(ctx, 'GET', lock, { as: outside.owner })).statusCode).toBe(404);

    const next = { ...body, knownLength: 20 };
    const raw = { ...next, clientRequestId: randomUUID() };
    for (const as of [estimator, member]) {
      const direct = await call(ctx, 'POST', scale, {
        as,
        body: raw,
        headers: { 'if-match': '"1"' },
      });
      expect(direct.statusCode, direct.body).toBe(409);
      expect(direct.json().detail).toContain('locked');
    }

    const request = {
      input: next,
      reason: 'The supplier clarified the reference dimension.',
      clientRequestId: randomUUID(),
    };
    const submit = (data: object, as = estimator, target = changes) =>
      call(ctx, 'POST', target, { as, body: data, headers: { 'if-match': '"1"' } });
    expect((await submit(request, reviewer)).statusCode).toBe(403);
    expect((await submit(request, outside.owner)).statusCode).toBe(404);
    const [first, replay] = await Promise.all([submit(request), submit(request)]);
    expect([first.statusCode, replay.statusCode].sort(), first.body + replay.body).toEqual([
      200, 201,
    ]);
    const saved = first.json();
    expect(replay.json()).toEqual(saved);
    expect(saved).toMatchObject({
      baseCalibrationId: original.id,
      baseCalibrationRevision: 1,
      status: 'pending',
      proposed: { scale: 0.2, knownLength: 20 },
    });
    const staleRequest = await create(
      changes,
      { input: { ...body, knownLength: 30 }, reason: 'Alternate reference option.' },
      1,
    );
    const wrongRequest = await create(
      changes,
      {
        input: {
          ...next,
          verification: {
            pointA: { x: 0, y: 50 },
            pointB: { x: 250, y: 50 },
            knownLength: 25,
          },
        },
        reason: 'The secondary reference also requires review.',
      },
      1,
    );
    const decide = (id: string, as = member, decision = 'approved', revision = 1) =>
      call(ctx, 'POST', changes + '/' + id + '/decide', {
        as,
        headers: { 'if-match': '"' + revision + '"' },
        body: { decision, reason: 'Reviewed the reference on the issued drawings.' },
      });
    expect((await decide(saved.id, estimator)).statusCode).toBe(403);
    expect((await decide(saved.id, reviewer)).statusCode).toBe(403);
    expect((await decide(saved.id, outside.owner)).statusCode).toBe(404);
    expect((await decide(saved.id, member, 'approved', 4)).statusCode).toBe(412);
    expect((await decide(wrongRequest.id)).statusCode).toBe(400);
    const declined = await decide(wrongRequest.id, member, 'declined');
    expect(declined.statusCode, declined.body).toBe(200);
    expect(declined.json()).toMatchObject({ status: 'declined', appliedCalibrationId: null });
    const unchanged = await call(ctx, 'GET', scale, { as: estimator });
    expect(unchanged.json().calibration.id).toBe(original.id);

    const [decision, repeat] = await Promise.all([decide(saved.id), decide(saved.id)]);
    expect(decision.statusCode, decision.body).toBe(200);
    expect(repeat.statusCode, repeat.body).toBe(200);
    expect(repeat.json()).toEqual(decision.json());
    const applied = decision.json().appliedCalibrationId;
    expect(decision.json()).toMatchObject({
      status: 'approved',
      revision: 2,
      appliedCalibrationId: expect.any(String),
      decidedByUserId: member.userId,
    });
    expect((await decide(staleRequest.id)).statusCode).toBe(409);
    const current = await call(ctx, 'GET', scale, { as: estimator });
    expect(current.json()).toMatchObject({
      revision: 2,
      calibration: { id: applied, scale: 0.2 },
    });
    const history = await call(ctx, 'GET', reviews, { as: estimator });
    expect(history.json()).toMatchObject({
      approvalBlock: 'stale_calibration',
      reviews: [{ id: entry.id, status: 'approved', quantity: 120, calibrationId: original.id }],
    });

    const configure = (mode: string, as = member, revision = 0, clientRequestId = randomUUID()) =>
      call(ctx, 'PUT', lock, {
        as,
        headers: { 'if-match': '"' + revision + '"' },
        body: {
          mode,
          reason: 'Recording the sheet policy for the next planning round.',
          clientRequestId,
        },
      });
    expect((await configure('locked', reviewer)).statusCode).toBe(403);
    const configurationId = randomUUID();
    const locked = await configure('locked', member, 0, configurationId);
    expect(locked.statusCode, locked.body).toBe(200);
    expect((await configure('locked', member, 0, configurationId)).json()).toEqual(locked.json());
    expect((await configure('unlocked', member, 0)).statusCode).toBe(412);
    const unlocked = await configure('unlocked', member, 1);
    expect(unlocked.statusCode, unlocked.body).toBe(200);
    const settings = await call(ctx, 'GET', lock, { as: estimator });
    expect(settings.json()).toMatchObject({
      mode: 'unlocked',
      effective: false,
      revision: 2,
      history: [
        { mode: 'unlocked', revision: 2 },
        { mode: 'locked', revision: 1 },
      ],
    });
    expect((await create(scale, { ...body, knownLength: 25 }, 2)).revision).toBe(3);

    const decisions = await ctx.owner.client`
      select actor_user_id, after_state from enterprise_suite.audit_events
      where org_id = ${company.orgId} and object_id = ${saved.id} and action = 'takeoff_sheet.calibration_change_approved'
    `;
    expect(decisions).toEqual([{ actor_user_id: member.userId, after_state: decision.json() }]);
  });
});

describe('Enterprise Takeoff symbol detection setting', () => {
  it('defaults off and records one scoped beta change for an authorized company owner', async () => {
    const company = await createCompany(ctx, { roles: ['estimator'] });
    const outside = await createCompany(ctx);
    await project(company, 'Symbol beta setting');
    await project(outside, 'Outside symbol beta setting');
    const estimator = company.as('estimator');
    const path = '/v1/enterprise/takeoff/symbol-detection';
    const get = (as = company.owner) => call(ctx, 'GET', path, { as });
    const defaultSetting = { enabled: false, revision: 0, recentChanges: [] };
    const initial = await get(estimator);
    expect(initial.statusCode, initial.body).toBe(200);
    expect(initial.json()).toEqual(defaultSetting);
    expect(initial.headers.etag).toBe('"0"');
    expect((await call(ctx, 'GET', path)).statusCode).toBe(401);

    const input = {
      enabled: true,
      reason: 'Evaluate square marker proposals in the estimating team.',
      clientRequestId: randomUUID(),
    };
    const save = (data: object, as = company.owner, revision = 0) =>
      call(ctx, 'PUT', path, {
        as,
        headers: { 'if-match': '"' + revision + '"' },
        body: data,
      });
    expect((await save(input, estimator)).statusCode).toBe(403);
    expect((await save({ ...input, reason: '' })).statusCode).toBe(400);
    const [first, repeat] = await Promise.all([save(input), save(input)]);
    expect(first.statusCode, first.body).toBe(200);
    expect(repeat.json()).toEqual(first.json());
    expect(first.json()).toMatchObject({
      enabled: true,
      revision: 1,
      createdByUserId: company.owner.userId,
    });
    expect((await get(estimator)).json()).toEqual({
      enabled: true,
      revision: 1,
      recentChanges: [],
    });
    expect((await get(outside.owner)).json()).toEqual(defaultSetting);
    expect((await save({ ...input, enabled: false })).statusCode).toBe(409);
    const disable = {
      enabled: false,
      reason: 'Finish the opt-in trial.',
      clientRequestId: randomUUID(),
    };
    expect((await save(disable)).statusCode).toBe(412);
    const disabled = await save(disable, company.owner, 1);
    expect(disabled.statusCode, disabled.body).toBe(200);
    expect((await get()).json()).toEqual({
      enabled: false,
      revision: 2,
      recentChanges: [disabled.json(), first.json()],
    });
    const events = await ctx.owner.client`
      select actor_user_id, before_state, after_state from enterprise_suite.audit_events
      where org_id = ${company.orgId} and action = 'takeoff.symbol_detection_setting_changed'
      order by created_at asc
    `;
    expect(events).toEqual([
      {
        actor_user_id: company.owner.userId,
        before_state: { enabled: false, revision: 0 },
        after_state: first.json(),
      },
      {
        actor_user_id: company.owner.userId,
        before_state: first.json(),
        after_state: disabled.json(),
      },
    ]);
  });
});
