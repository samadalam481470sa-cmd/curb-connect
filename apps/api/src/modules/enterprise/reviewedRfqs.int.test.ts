import { randomUUID } from 'node:crypto';
import { Logger, runOnce } from 'graphile-worker';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { pdfFromPages } from '../../../test/fixtures/plan-pdf';
import {
  call,
  createCompany,
  createTestContext,
  platformTestUrl,
  type TestContext,
} from '../../../test/helpers';
import { workerConnectionString } from '../../jobs/install';
import { buildTaskList } from '../../jobs/tasks';
import { createMailerClient } from '../../services/mailer-client';

let context: TestContext;
beforeAll(async () => {
  context = await createTestContext({
    scanner: {
      name: 'scanned plan fixture',
      async scan() {
        return 'clean';
      },
    },
  });
});
afterEach(async () => {
  const ids = [...context.tracked.orgIds];
  await context.owner.client.begin(async (sql) => {
    await sql`set local session_replication_role = replica`;
    for (const table of [
      'bid_reviewed_rfq_issues',
      'bid_reviewed_rfqs',
      'bid_scope_templates',
      'bid_packages',
      'purchase_cost_codes',
      'document_reviews',
      'documents',
      'document_sets',
      'audit_events',
      'projects',
      'settings',
    ])
      await sql`delete from enterprise_suite.${sql(table)} where org_id = any(${ids}::uuid[])`;
  });
  await context.cleanup();
});
afterAll(async () => {
  await context.close();
});

describe('Reviewed Enterprise RFQ packages', () => {
  it('freezes approved project plans, specifications, cost codes and trade scope into one reviewed issue', async () => {
    const company = await createCompany(context, { roles: ['reviewer'] });
    const outsider = await createCompany(context);
    const owner = company.owner;
    const reviewer = company.as('reviewer');
    for (const actor of [owner, outsider.owner]) {
      const enabled = await call(context, 'PUT', '/v1/enterprise/status', {
        as: actor,
        body: { enabled: true },
      });
      expect(enabled.statusCode, enabled.body).toBe(200);
    }
    const post = (path: string, body: object, as = owner, expected?: number) =>
      call(context, 'POST', path, {
        as,
        body,
        ...(expected === undefined ? {} : { headers: { 'if-match': '"' + expected + '"' } }),
      });
    const root = '/v1/enterprise/projects';
    const project = await post(root, { name: 'Scoped RFQ project fixture' });
    expect(project.statusCode, project.body).toBe(201);
    const projectId = project.json().id;
    const target = root + '/' + projectId;
    const templatePath = '/v1/enterprise/bidding/scope-templates';
    const templateInput = {
      tradeId: null,
      trade: 'Finish flooring',
      name: 'Floor scope',
      scope: 'Furnish labor to install the approved flooring.',
      reason: 'Reviewed the approved installation trade.',
      clientRequestId: randomUUID(),
    };
    expect((await post(templatePath, templateInput, reviewer, 0)).statusCode).toBe(403);
    const template = await post(templatePath, templateInput, owner, 0);
    expect(template.statusCode, template.body).toBe(201);
    const old = template.json();
    const next = await post(
      templatePath,
      {
        ...templateInput,
        tradeId: old.tradeId,
        scope: 'Furnish labor and subfloor preparation.',
        clientRequestId: randomUUID(),
      },
      owner,
      1,
    );
    expect(next.statusCode, next.body).toBe(201);
    const approvedTemplate = next.json();
    expect(approvedTemplate).toMatchObject({
      tradeId: old.tradeId,
      trade: 'Finish flooring',
      revision: 2,
    });
    const upload = (title: string, category: 'plans' | 'specifications', width: number) =>
      post(target + '/documents', {
        title,
        category,
        filename: title + '.pdf',
        contentBase64: Buffer.from(pdfFromPages([{ width, height: 240 }])).toString('base64'),
        clientRequestId: randomUUID(),
      });
    const plan = await upload('Site flooring drawing', 'plans', 240);
    const specification = await upload('Flooring specification', 'specifications', 260);
    const unapproved = await upload('Unapproved design', 'plans', 280);
    for (const doc of [plan, specification, unapproved]) expect(doc.statusCode, doc.body).toBe(201);
    const approve = (versionId: string) =>
      post(
        target + '/document-versions/' + versionId + '/review',
        {
          decision: 'approved',
          note: 'Reviewed for this bidding scope.',
        },
        reviewer,
      );
    for (const doc of [plan, specification]) {
      const result = await approve(doc.json().id);
      expect(result.statusCode, result.body).toBe(200);
    }
    const code = await post(target + '/purchase-cost-codes', { code: '09', label: 'Floor finish' });
    expect(code.statusCode, code.body).toBe(201);
    const path = target + '/reviewed-rfqs';
    const options = await call(context, 'GET', path + '/options', { as: owner });
    expect(options.statusCode, options.body).toBe(200);
    expect(options.json().templates).toEqual([approvedTemplate]);
    expect(options.json().documents.map((item: { versionId: string }) => item.versionId)).toEqual(
      expect.arrayContaining([plan.json().id, specification.json().id]),
    );
    expect(options.json().documents).toHaveLength(2);
    const costCode = options.json().costCodes[0];
    expect(costCode).toMatchObject({ code: '09', label: 'Floor finish' });
    const creation = {
      tradeId: old.tradeId,
      templateRevisionId: approvedTemplate.id,
      title: 'Floor finish request',
      scope: 'Install the approved floor materials and prepare the subfloor.',
      dueAt: '2099-05-01T15:35:00-05:00',
      planRevisionIds: [plan.json().id, specification.json().id],
      costCodeIds: [costCode.id],
      clientRequestId: randomUUID(),
    };
    expect((await post(path, creation, outsider.owner)).statusCode).toBe(404);
    expect((await post(path, { ...creation, templateRevisionId: old.id })).statusCode).toBe(412);
    expect(
      (await post(path, { ...creation, planRevisionIds: [unapproved.json().id] })).statusCode,
    ).toBe(400);
    expect((await post(path, { ...creation, costCodeIds: [randomUUID()] })).statusCode).toBe(400);
    const saved = await Promise.all([post(path, creation), post(path, creation)]);
    expect(
      saved.map(({ statusCode }) => statusCode).sort(),
      saved.map(({ body }) => body).join('\n'),
    ).toEqual([200, 201]);
    const draft = saved[0]!.json();
    expect(saved[1]!.json()).toEqual(draft);
    expect(draft).toMatchObject({
      packageRevision: 1,
      issue: null,
      dueAt: '2099-05-01T20:35:00.000Z',
      templateRevisionId: approvedTemplate.id,
      templateScope: approvedTemplate.scope,
      costCodes: [costCode],
    });
    const updated = await post(
      target + '/documents/' + plan.json().documentSetId + '/versions',
      {
        filename: 'Newer flooring drawing.pdf',
        revisionNote: 'Updated sheet after RFQ draft.',
        contentBase64: Buffer.from(pdfFromPages([{ width: 310, height: 240 }])).toString('base64'),
        clientRequestId: randomUUID(),
      },
      owner,
      1,
    );
    expect(updated.statusCode, updated.body).toBe(201);
    expect((await approve(updated.json().id)).statusCode).toBe(200);
    const issuePath = path + '/' + draft.packageId + '/issue';
    const command = {
      reason: 'Review complete for the listed document revisions.',
      clientRequestId: randomUUID(),
    };
    expect((await post(issuePath, command, owner, 2)).statusCode).toBe(412);
    const results = await Promise.all([
      post(issuePath, command, owner, 1),
      post(issuePath, command, owner, 1),
    ]);
    expect(
      results.map(({ statusCode }) => statusCode).sort(),
      results.map(({ body }) => body).join('\n'),
    ).toEqual([200, 201]);
    const issue = results[0]!.json();
    expect(results[1]!.json()).toEqual(issue);
    expect(issue).toMatchObject({
      packageRevision: 2,
      issue: { reason: command.reason },
      documents: draft.documents,
    });
    const ids = issue.documents.map(({ versionId }: { versionId: string }) => versionId);
    expect(ids).toContain(plan.json().id);
    expect(ids).not.toContain(updated.json().id);
    expect(
      issue.documents.find(({ versionId }: { versionId: string }) => versionId === plan.json().id)
        .sha256,
    ).toBe(plan.json().sha256Hex);
    const native = await call(context, 'GET', target + '/bid-packages/' + draft.packageId, {
      as: owner,
    });
    expect(native.statusCode, native.body).toBe(200);
    expect(native.json().package).toMatchObject({
      id: draft.packageId,
      status: 'collecting',
      dueOn: '2099-05-01',
      revision: 2,
    });
    const tasks = buildTaskList({
      platformDb: context.platformDb.db,
      mail: context.mail,
      mailer: createMailerClient(null),
      config: context.config,
    });
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      taskList: {
        'bid.rfq_prepared': tasks['bid.rfq_prepared']!,
        'bid.rfq_issue_frozen': tasks['bid.rfq_issue_frozen']!,
      },
      noHandleSignals: true,
      logger: new Logger(() => () => {}),
    });
    expect(
      await context.owner.client`
      select event_type, status from public.domain_events where org_id = ${company.orgId} and aggregate_id = ${draft.packageId} order by event_type
    `,
    ).toEqual([
      { event_type: 'bid.rfq_issue_frozen', status: 'dispatched' },
      { event_type: 'bid.rfq_prepared', status: 'dispatched' },
    ]);
    expect(
      await context.owner.client`
      select channel, title from public.notifications where org_id = ${company.orgId} and dedupe_key like 'bid.rfq_%' order by title
    `,
    ).toEqual([
      { channel: 'in_app', title: 'Reviewed RFQ draft saved' },
      { channel: 'in_app', title: 'Reviewed RFQ issue saved' },
    ]);
  });
});
