import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { enterpriseBidReviewCriteria } from '@fieldline/contracts';
import { Logger, runOnce } from 'graphile-worker';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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
    env: { SMTP_URL: 'smtp://127.0.0.1:2598', MAIL_FROM: 'fixture-rfq@example.test' },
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
      'bid_rfq_deadline_extensions',
      'bid_rfq_outcomes',
      'bid_rfq_site_visit_waivers',
      'bid_rfq_reminders',
      'bid_rfq_reminder_policies',
      'bid_rfq_review_sources',
      'bid_fx_rates',
      'bid_rfq_clarification_replies',
      'bid_rfq_clarifications',
      'bid_rfq_response_attachments',
      'bid_rfq_responses',
      'bid_rfq_delivery_requests',
      'bid_rfq_deliveries',
      'bid_rfq_invitation_requests',
      'bid_rfq_invitations',
      'bid_rfq_markets',
      'bid_vendor_profiles',
      'vendor_bidding_invitation_policies',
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
    expect((await post(path, { ...creation, allowAlternates: false })).json()).toEqual(draft);
    expect((await post(path, { ...creation, allowAlternates: true })).statusCode).toBe(409);

    expect(draft).toMatchObject({
      packageRevision: 1,
      issue: null,
      dueAt: '2099-05-01T20:35:00.000Z',
      allowAlternates: false,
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

describe('Qualified Enterprise RFQ invitations', () => {
  it('rejects unqualified vendors and records one scoped invitation for duplicate selections', async () => {
    const company = await createCompany(context, { roles: ['reviewer'] });
    const outside = await createCompany(context);
    const owner = company.owner;
    const reviewer = company.as('reviewer');
    const callAs = (
      method: 'GET' | 'POST' | 'PUT',
      path: string,
      as = owner,
      body?: object,
      version?: number,
    ) =>
      call(context, method, path, {
        as,
        body,
        ...(version === undefined ? {} : { headers: { 'if-match': '"' + version + '"' } }),
      });
    async function ok(
      method: 'GET' | 'POST' | 'PUT',
      path: string,
      code: number,
      body?: object,
      version?: number,
      as = owner,
    ) {
      const response = await callAs(method, path, as, body, version);
      expect(response.statusCode, response.body).toBe(code);
      return response.json();
    }
    for (const actor of [owner, outside.owner]) {
      await ok('PUT', '/v1/enterprise/status', 200, { enabled: true }, undefined, actor);
    }
    const project = await ok('POST', '/v1/enterprise/projects', 201, { name: 'RFQ invitations' });
    const root = '/v1/enterprise/projects/' + project.id;
    const template = (trade: string, as = owner) =>
      ok(
        'POST',
        '/v1/enterprise/bidding/scope-templates',
        201,
        {
          tradeId: null,
          trade,
          name: trade + ' scope',
          scope: 'Supply all agreed trade materials.',
          reason: 'Verified project scope.',
          clientRequestId: randomUUID(),
        },
        0,
        as,
      );
    const finish = await template('Finish flooring');
    const roofing = await template('Roof installation');
    const otherTrade = await template('Unrelated flooring trade', outside.owner);
    const plan = await ok('POST', root + '/documents', 201, {
      title: 'Invitations plan',
      category: 'plans',
      filename: 'plan.pdf',
      contentBase64: Buffer.from(pdfFromPages([{ width: 310, height: 240 }])).toString('base64'),
      clientRequestId: randomUUID(),
    });
    await ok(
      'POST',
      root + '/document-versions/' + plan.id + '/review',
      200,
      { decision: 'approved', note: 'Approved for bid.' },
      undefined,
      reviewer,
    );
    await ok('POST', root + '/purchase-cost-codes', 201, { code: '09', label: 'Finish work' });
    const path = root + '/reviewed-rfqs';
    const choices = await ok('GET', path + '/options', 200);
    const draft = await ok('POST', path, 201, {
      title: 'Finish flooring RFQ',
      tradeId: finish.tradeId,
      templateRevisionId: finish.id,
      scope: finish.scope,
      dueAt: '2099-05-01T20:35:00.000Z',
      planRevisionIds: [plan.id],
      costCodeIds: [choices.costCodes[0].id],
      clientRequestId: randomUUID(),
    });
    const vendorPath = '/v1/enterprise/bidding/vendors';
    const qualification = {
      vendorId: null,
      name: 'Qualified flooring',
      recipientEmail: 'floor-signed@example.test',
      tradeIds: [finish.tradeId],
      regions: ['US-TX'],
      insuranceValidThrough: '2099-05-01',
      insuranceReviewReference: 'Fictional reviewed COI 4',
      invitationConsent: true,
      consentReference: 'Fictional consent 10',
      approvalReason: 'Checked trade qualification.',
    };
    const eligible = await ok(
      'POST',
      vendorPath,
      201,
      { ...qualification, clientRequestId: randomUUID() },
      0,
    );
    const blocked = await ok(
      'POST',
      vendorPath,
      201,
      {
        ...qualification,
        name: 'Unqualified roofing',
        recipientEmail: 'roof@example.test',
        tradeIds: [roofing.tradeId],
        regions: ['US-NY'],
        insuranceValidThrough: '2099-04-30',
        invitationConsent: false,
        consentReference: '',
        clientRequestId: randomUUID(),
      },
      0,
    );
    const other = await ok(
      'POST',
      vendorPath,
      201,
      {
        ...qualification,
        name: 'Different tenant',
        recipientEmail: 'tenant@example.test',
        tradeIds: [otherTrade.tradeId],
        clientRequestId: randomUUID(),
      },
      0,
      outside.owner,
    );
    expect((await callAs('GET', vendorPath, reviewer)).statusCode).toBe(403);
    const route = path + '/' + draft.packageId + '/invitations';
    const region = 'US-TX';
    const list = await ok('GET', route + '?region=' + region, 200);
    expect(list.candidates).toEqual([
      expect.objectContaining({
        vendorId: eligible.vendorId,
        eligibilityReasons: [],
        invitationId: null,
      }),
      expect.objectContaining({
        vendorId: blocked.vendorId,
        eligibilityReasons: [
          'trade_mismatch',
          'region_mismatch',
          'insurance_expires_before_due',
          'consent_missing',
        ],
        invitationId: null,
      }),
    ]);
    const command = {
      region,
      vendorIds: [eligible.vendorId, eligible.vendorId],
      clientRequestId: randomUUID(),
    };
    const companyPolicy = '/v1/enterprise/vendors/bidding-invitation-policy';
    expect(await ok('GET', companyPolicy, 200)).toEqual({
      enabled: true,
      inherited: true,
      revision: 0,
      queuedInvitations: 0,
      processingInvitations: 0,
      revisions: [],
    });
    const pauseInvites = {
      enabled: false,
      reason: 'Pause new invitations during the company purchasing review.',
      clientRequestId: randomUUID(),
    };
    expect((await callAs('PUT', companyPolicy, reviewer, pauseInvites, 0)).statusCode).toBe(403);
    const changes = await Promise.all([
      callAs('PUT', companyPolicy, owner, pauseInvites, 0),
      callAs('PUT', companyPolicy, owner, pauseInvites, 0),
    ]);
    expect(changes.map(({ statusCode }) => statusCode).sort()).toEqual([200, 201]);
    expect(changes[0]!.json()).toEqual(changes[1]!.json());
    expect(await ok('GET', companyPolicy, 200)).toMatchObject({
      enabled: false,
      inherited: false,
      revision: 1,
      revisions: [changes[0]!.json()],
    });
    expect(await ok('GET', companyPolicy, 200, undefined, undefined, outside.owner)).toMatchObject({
      enabled: true,
      inherited: true,
    });
    const pausedList = await ok('GET', route + '?region=' + region, 200);
    expect(pausedList.candidates[0].eligibilityReasons).toEqual(['invitations_disabled']);
    const pausedInvite = await callAs('POST', route, owner, command);
    expect(pausedInvite.statusCode, pausedInvite.body).toBe(400);
    expect(pausedInvite.json().errors[0].code).toBe('invitations_disabled');
    expect((await ok('GET', route + '?region=' + region, 200)).invitations).toEqual([]);
    const resumeInvites = {
      enabled: true,
      reason: 'Resume qualified vendor invitations after review.',
      clientRequestId: randomUUID(),
    };
    expect((await callAs('PUT', companyPolicy, owner, resumeInvites, 0)).statusCode).toBe(412);
    await ok('PUT', companyPolicy, 201, resumeInvites, 1);
    expect((await callAs('POST', route, outside.owner, command)).statusCode).toBe(404);
    expect((await callAs('POST', route, reviewer, command)).statusCode).toBe(403);
    const rejected = await callAs('POST', route, owner, {
      ...command,
      vendorIds: [eligible.vendorId, blocked.vendorId, other.vendorId],
    });
    expect(rejected.statusCode, rejected.body).toBe(400);
    expect(rejected.json().errors.map((error: { code: string }) => error.code)).toEqual(
      expect.arrayContaining([
        'trade_mismatch',
        'region_mismatch',
        'insurance_expires_before_due',
        'consent_missing',
        'vendor_unavailable',
      ]),
    );
    expect(rejected.body).not.toContain(other.recipientEmail);
    expect((await ok('GET', route, 200)).region).toBeNull();
    const attempts = await Promise.all([
      callAs('POST', route, owner, command),
      callAs('POST', route, owner, command),
    ]);
    expect(
      attempts.map(({ statusCode }) => statusCode).sort(),
      attempts.map(({ body }) => body).join('\n'),
    ).toEqual([200, 201]);
    const saved = attempts[0]!.json();
    expect(attempts[1]!.json()).toEqual(saved);
    expect(saved.items).toEqual([
      expect.objectContaining({
        vendorId: eligible.vendorId,
        profileRevision: 1,
        region,
        recipientEmail: qualification.recipientEmail,
      }),
    ]);
    expect(await ok('POST', route, 200, { ...command, clientRequestId: randomUUID() })).toEqual(
      saved,
    );
    expect((await callAs('POST', route, owner, { ...command, region: 'US-NY' })).statusCode).toBe(
      409,
    );
    const reloaded = await ok('GET', route, 200);
    expect(reloaded.region).toBe(region);
    expect(reloaded.invitations).toEqual(saved.items);

    const revised = await ok(
      'POST',
      vendorPath,
      201,
      {
        ...qualification,
        vendorId: eligible.vendorId,
        invitationConsent: false,
        consentReference: '',
        approvalReason: 'Recorded withdrawal of recipient consent.',
        clientRequestId: randomUUID(),
      },
      1,
    );
    expect(revised.revision).toBe(2);
    const current = await ok('GET', route, 200);
    expect(current.candidates[0]).toMatchObject({
      vendorId: eligible.vendorId,
      eligibilityReasons: ['consent_missing'],
    });
    expect(current.invitations).toEqual(saved.items);
    const workers = buildTaskList({
      platformDb: context.platformDb.db,
      mail: context.mail,
      mailer: createMailerClient(null),
      config: context.config,
    });
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      taskList: { 'bid.vendor_invitations_prepared': workers['bid.vendor_invitations_prepared']! },
      noHandleSignals: true,
      logger: new Logger(() => () => {}),
      concurrency: 1,
    });
    const notices = await context.owner.client`
      select title from public.notifications where org_id = ${company.orgId} and dedupe_key like 'bid.vendor_invitations_prepared:%'
    `;
    expect(notices).toEqual([{ title: 'Qualified RFQ invitations prepared' }]);
    const sent = await context.owner.client`
      select payload from public.domain_events where org_id = ${company.orgId} and event_type = 'bid.vendor_invitations_prepared' and status = 'dispatched'
    `;
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent)).not.toContain(qualification.recipientEmail);
  });
});

describe('Vendor-specific Enterprise RFQ delivery', () => {
  it('schedules zoned RFQ reminders and delivers one message to a qualified outstanding invitee', async () => {
    const company = await createCompany(context, { roles: ['reviewer'] });
    await context.owner.client`
      update public.organizations set timezone = 'America/Chicago' where id = ${company.orgId}
    `;
    const outsider = await createCompany(context);
    const owner = company.owner;
    const reviewer = company.as('reviewer');
    const api = (
      method: 'GET' | 'POST' | 'PUT',
      url: string,
      body?: object,
      revision?: number,
      actor = owner,
    ) =>
      call(context, method, url, {
        as: actor,
        body,
        ...(revision === undefined ? {} : { headers: { 'if-match': '"' + revision + '"' } }),
      });
    async function ok(
      method: 'GET' | 'POST' | 'PUT',
      url: string,
      code: number,
      body?: object,
      revision?: number,
      actor = owner,
    ) {
      const response = await api(method, url, body, revision, actor);
      expect(response.statusCode, response.body).toBe(code);
      return response.json();
    }
    for (const actor of [owner, outsider.owner])
      await ok('PUT', '/v1/enterprise/status', 200, { enabled: true }, undefined, actor);
    const project = await ok('POST', '/v1/enterprise/projects', 201, {
      name: 'Scoped vendor delivery fixture',
    });
    const root = '/v1/enterprise/projects/' + project.id;
    const template = await ok(
      'POST',
      '/v1/enterprise/bidding/scope-templates',
      201,
      {
        tradeId: null,
        trade: 'Finish concrete',
        name: 'Approved slab scope',
        scope: 'Finish the approved concrete slab.',
        reason: 'The project scope was reviewed.',
        clientRequestId: randomUUID(),
      },
      0,
    );
    const planBytes = Buffer.from(pdfFromPages([{ width: 278, height: 216 }]));
    const plan = await ok('POST', root + '/documents', 201, {
      title: 'Slab drawing',
      category: 'plans',
      filename: 'slab-approved.pdf',
      contentBase64: planBytes.toString('base64'),
      clientRequestId: randomUUID(),
    });
    await ok(
      'POST',
      root + '/document-versions/' + plan.id + '/review',
      200,
      { decision: 'approved', note: 'Approved for the reviewed bid package.' },
      undefined,
      reviewer,
    );
    const extra = await ok('POST', root + '/documents', 201, {
      title: 'Internal notes',
      category: 'plans',
      filename: 'internal-notes.pdf',
      contentBase64: Buffer.from(pdfFromPages([{ width: 217, height: 216 }])).toString('base64'),
      clientRequestId: randomUUID(),
    });
    await ok('POST', root + '/purchase-cost-codes', 201, {
      code: '03',
      label: 'Internal commitment allowance',
    });
    const path = root + '/reviewed-rfqs';
    const choices = await ok('GET', path + '/options', 200);
    const draft = await ok('POST', path, 201, {
      title: 'Vendor slab request',
      allowAlternates: true,
      siteVisitRequired: true,
      tradeId: template.tradeId,
      templateRevisionId: template.id,
      scope: template.scope,
      dueAt: '2099-08-01T15:00:00.000Z',
      planRevisionIds: [plan.id],
      costCodeIds: [choices.costCodes[0].id],
      clientRequestId: randomUUID(),
    });
    const target = path + '/' + draft.packageId;
    const profile = {
      vendorId: null,
      tradeIds: [template.tradeId],
      regions: ['US-TX'],
      insuranceValidThrough: '2099-08-01',
      insuranceReviewReference: 'POL-100',
      invitationConsent: true,
      consentReference: 'CONS-100',
      approvalReason: 'Reviewed qualification.',
    };
    const vendorPath = '/v1/enterprise/bidding/vendors';
    const recipientA = 'concrete-a@example.test';
    const recipientB = 'concrete-b@example.test';
    const vendors = await Promise.all(
      [recipientA, recipientB].map((recipientEmail, index) =>
        ok(
          'POST',
          vendorPath,
          201,
          {
            ...profile,
            name: 'Private vendor ' + index,
            recipientEmail,
            clientRequestId: randomUUID(),
          },
          0,
        ),
      ),
    );
    const invitationList = await ok('POST', target + '/invitations', 201, {
      region: 'US-TX',
      vendorIds: vendors.map(({ vendorId }) => vendorId),
      clientRequestId: randomUUID(),
    });
    const recipient = new Map<string, string>(
      invitationList.items.map((row: { id: string; recipientEmail: string }) => [
        row.id,
        row.recipientEmail,
      ]),
    );
    const command = { invitationIds: [...recipient.keys()], clientRequestId: randomUUID() };
    expect(
      (await api('POST', target + '/deliveries', command, draft.packageRevision)).statusCode,
    ).toBe(409);
    const frozen = await ok(
      'POST',
      target + '/issue',
      201,
      {
        reason: 'Completed the work scope review.',
        clientRequestId: randomUUID(),
      },
      draft.packageRevision,
    );
    expect(
      (await api('POST', target + '/deliveries', command, draft.packageRevision)).statusCode,
    ).toBe(412);
    expect(
      (await api('POST', target + '/deliveries', command, frozen.packageRevision, reviewer))
        .statusCode,
    ).toBe(403);
    expect(
      (await api('POST', target + '/deliveries', command, frozen.packageRevision, outsider.owner))
        .statusCode,
    ).toBe(404);
    const sends = await Promise.all([
      api('POST', target + '/deliveries', command, frozen.packageRevision),
      api(
        'POST',
        target + '/deliveries',
        { ...command, invitationIds: [...command.invitationIds, command.invitationIds[0]] },
        frozen.packageRevision,
      ),
    ]);
    expect(
      sends.map(({ statusCode }) => statusCode).sort(),
      sends.map(({ body }) => body).join('\n'),
    ).toEqual([200, 201]);
    const queued = sends[0]!.json();
    expect(sends[1]!.json()).toEqual(queued);
    expect(queued.items).toHaveLength(2);
    expect(
      queued.items.every(
        (row: { delivery: string; issueId: string }) =>
          row.delivery === 'queued' && row.issueId === frozen.issue.id,
      ),
    ).toBe(true);
    expect(JSON.stringify(queued)).not.toContain(recipientA);
    const reminderPath = target + '/reminders';
    expect(frozen.autoRemind).toBe(true);
    expect((await api('GET', reminderPath, undefined, undefined, reviewer)).statusCode).toBe(403);
    expect((await api('GET', reminderPath, undefined, undefined, outsider.owner)).statusCode).toBe(404);
    const planned = (await ok('GET', reminderPath, 200)).items;
    expect(planned).toHaveLength(2);
    for (const record of planned) {
      expect(record).toMatchObject({
        status: 'queued', timezone: 'America/Chicago',
        dueAt: draft.dueAt, scheduledAt: '2099-07-31T15:00:00.000Z',
      });
    }

    const tasks = buildTaskList({
      platformDb: context.platformDb.db,
      mail: context.mail,
      mailer: createMailerClient(null),
      config: context.config,
    });
    const runWorker = () =>
      runOnce({
        connectionString: workerConnectionString(platformTestUrl()),
        noHandleSignals: true,
        concurrency: 1,
        taskList: { 'bid.rfq_delivery_queued': tasks['bid.rfq_delivery_queued']! },
        logger: new Logger(() => () => {}),
      });
    const policyPath = target + '/reminder-policy';
    expect(await ok('GET', policyPath, 200)).toEqual({
      enabled: true, revision: 0, collecting: true, history: [],
    });
    const disabledPolicy = {
      enabled: false, expectedRevision: 0, reason: 'Pause deadline reminders during procurement review.',
      clientRequestId: randomUUID(),
    };
    expect((await api('PUT', policyPath, disabledPolicy, undefined, reviewer)).statusCode).toBe(403);
    expect((await api('PUT', policyPath, disabledPolicy, undefined, outsider.owner)).statusCode).toBe(404);
    const changes = await Promise.all([
      api('PUT', policyPath, disabledPolicy), api('PUT', policyPath, disabledPolicy),
    ]);
    expect(changes.map(({ statusCode }) => statusCode).sort(), changes.map(({ body }) => body).join('\n'))
      .toEqual([200, 201]);
    expect(changes[0]!.json()).toEqual(changes[1]!.json());
    const off = await ok('GET', policyPath, 200);
    expect(off).toMatchObject({ enabled: false, revision: 1, history: [changes[0]!.json()] });
    const restore = {
      ...disabledPolicy, enabled: true, reason: 'Resume scheduled deadline reminders.',
      clientRequestId: randomUUID(),
    };
    expect((await api('PUT', policyPath, restore)).statusCode).toBe(412);
    await ok('PUT', policyPath, 201, { ...restore, expectedRevision: 1 });
    expect((await ok('GET', reminderPath, 200)).items).toEqual(planned);
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      noHandleSignals: true, concurrency: 1,
      taskList: { 'bid.rfq_reminder_policy_changed': tasks['bid.rfq_reminder_policy_changed']! },
      logger: new Logger(() => () => {}),
    });
    expect(await context.owner.client`
      select status from public.domain_events
      where org_id = ${company.orgId} and event_type = 'bid.rfq_reminder_policy_changed'
    `).toEqual([{ status: 'dispatched' }, { status: 'dispatched' }]);

    const before = context.mail.sent.length;
    await runWorker();
    await runWorker();
    const mail = context.mail.sent.slice(before);
    expect(mail).toHaveLength(2);
    const received = await ok('GET', target + '/deliveries', 200);
    const links = received.items.map(
      (row: { invitationId: string; id: string; delivery: string }) => {
        expect(row.delivery).toBe('confirmed');
        const message = mail.find(({ to }) => to === recipient.get(row.invitationId));
        expect(message).toBeDefined();
        expect(message!.text).not.toContain(message!.to === recipientA ? recipientB : recipientA);
        expect(message!.text).not.toContain('Internal commitment allowance');
        const href = message!.text?.match(/https?:\/\/\S+#rfq=[a-zA-Z0-9_-]+/)?.[0];
        expect(href).toBeDefined();
        const link = new URL(href!);
        expect(link.pathname).toBe('/portal/vendor/rfqs/' + row.id);
        expect(message!.text).not.toContain(
          received.items.find((result: { id: string }) => result.id !== row.id).id,
        );
        return {
          path: '/v1' + link.pathname,
          token: new URLSearchParams(link.hash.slice(1)).get('rfq'),
          to: message!.to,
        };
      },
    );
    expect(links[0].token).not.toBe(links[1].token);
    const guest = (path: string, token: string) =>
      call(context, 'POST', path, {
        body: { token },
        headers: { origin: context.config.appOrigin },
      });
    const first = links.find((link: { to: string }) => link.to === recipientA);
    const second = links.find((link: { to: string }) => link.to === recipientB);
    expect((await guest(first.path, second.token)).statusCode).toBe(404);
    expect((await guest(second.path, first.token)).statusCode).toBe(404);
    const preview = await guest(first.path, first.token);
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json()).toMatchObject({
      allowAlternates: true,
      title: draft.title,
      scope: draft.scope,
      documents: [{ versionId: plan.id, filename: 'slab-approved.pdf' }],
    });
    expect(preview.body).not.toMatch(
      /costCode|allowance|internal-notes|example.test|Private vendor/i,
    );
    const pdf = await guest(first.path + '/documents/' + plan.id, first.token);
    expect(pdf.statusCode, pdf.body).toBe(200);
    expect(pdf.rawPayload).toEqual(planBytes);
    expect((await guest(first.path + '/documents/' + extra.id, first.token)).statusCode).toBe(404);
    const quotePath = first.path + '/responses';
    const quote = {
      token: first.token,
      expectedRevision: 0,
      currency: 'USD',
      siteVisitAttended: true,
      lines: [
        {
          scopeCode: 'SLAB',
          label: 'Slab finish',
          quantity: '1.25',
          unit: 'sq_ft',
          unitPriceMinor: 12501,
        },
      ],
      taxMinor: 1250,
      leadTimeDays: 9,
      validUntil: '2099-08-01',
      inclusions: ['Finish approved slab.'],
      exclusions: ['No forming.'],
      attachments: [
        { filename: 'Quote evidence.pdf', contentBase64: planBytes.toString('base64') },
      ],
      clientRequestId: randomUUID(),
    };
    const guestQuote = (url: string, body: object) =>
      call(context, 'POST', url, {
        body,
        headers: { origin: context.config.appOrigin },
      });
    expect((await guestQuote(quotePath, { ...quote, token: second.token })).statusCode).toBe(404);
    const missingAttendance = await guestQuote(quotePath, { ...quote, siteVisitAttended: false });
    expect(missingAttendance.statusCode, missingAttendance.body).toBe(409);
    expect(missingAttendance.json().detail).toMatch(/required site visit/);

    expect(
      (
        await guestQuote(quotePath, {
          ...quote,
          attachments: [
            {
              filename: 'Not actually PDF.pdf',
              contentBase64: Buffer.from('Plain text payload').toString('base64'),
            },
          ],
        })
      ).statusCode,
    ).toBe(415);
    const responses = await Promise.all([
      guestQuote(quotePath, quote),
      guestQuote(quotePath, quote),
    ]);
    expect(
      responses.map(({ statusCode }) => statusCode).sort(),
      responses.map(({ body }) => body).join('\n'),
    ).toEqual([200, 201]);
    const original = responses[0]!.json();
    expect(original.siteVisitConfirmation).toBe('attended');
    expect(responses[1]!.json()).toEqual(original);
    expect(original).toMatchObject({
      revision: 1,
      subtotalMinor: 15626,
      taxMinor: 1250,
      totalMinor: 16876,
      lines: quote.lines,
      attachments: [{ filename: 'Quote_evidence.pdf', bytes: planBytes.length }],
    });
    expect(original.receivedAt).toBeTruthy();
    expect((await guestQuote(quotePath, { ...quote, leadTimeDays: 10 })).statusCode).toBe(409);
    expect(
      (await guestQuote(quotePath, { ...quote, clientRequestId: randomUUID() })).statusCode,
    ).toBe(412);
    expect((await guestQuote(quotePath, { ...quote, alternates: [] })).json()).toEqual(original);
    expect(original.alternates).toEqual([]);
    const alternateEntries = [
      { scopeCode: 'STAGING', label: 'Reuse staging panels', amountMinor: -3500, leadDays: 2, inclusion: 'included' },
      { scopeCode: 'OPTIONAL', label: 'Optional site cover', amountMinor: null, leadDays: null, inclusion: 'excluded' },
    ];
    const missingAlternate = { code: 'alternate_price_missing', scopeCode: 'OPTIONAL' };
    const edited = await guestQuote(quotePath, {
      ...quote,
      expectedRevision: 1,
      clientRequestId: randomUUID(),
      lines: [{ ...quote.lines[0], quantity: '2' }],
      alternates: alternateEntries,
      leadTimeDays: 10,
      taxMinor: 1000,
      attachments: [],
    });
    expect(edited.statusCode, edited.body).toBe(201);
    const revision = edited.json();
    expect(revision).toMatchObject({
      revision: 2,
      totalMinor: 26002,
      attachments: [],
      alternates: alternateEntries,
    });
    expect(revision.id).not.toBe(original.id);
    expect(new Date(revision.receivedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(original.receivedAt).getTime(),
    );
    expect((await guest(quotePath + '/history', first.token)).json().items).toEqual([
      revision,
      original,
    ]);
    expect((await guest(second.path + '/responses/history', second.token)).json().items).toEqual(
      [],
    );
    const staff = await ok('GET', target + '/responses', 200);
    expect(staff.items).toEqual([
      expect.objectContaining({ ...revision, vendorName: 'Private vendor 0' }),
      expect.objectContaining({ ...original, vendorName: 'Private vendor 0' }),
    ]);
    expect(
      (await api('GET', target + '/responses', undefined, undefined, outsider.owner)).statusCode,
    ).toBe(404);
    const attachmentId = original.attachments[0].id;
    const uploadedPdf = await guest(quotePath + '/attachments/' + attachmentId, first.token);
    expect(uploadedPdf.statusCode, uploadedPdf.body).toBe(200);
    expect(uploadedPdf.rawPayload).toEqual(planBytes);
    expect(
      (await guest(second.path + '/responses/attachments/' + attachmentId, second.token))
        .statusCode,
    ).toBe(404);
    const staffPdf = await api('GET', target + '/responses/attachments/' + attachmentId);
    expect(staffPdf.statusCode, staffPdf.body).toBe(200);
    expect(staffPdf.rawPayload).toEqual(planBytes);
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      noHandleSignals: true,
      concurrency: 1,
      taskList: { 'bid.vendor_response_received': tasks['bid.vendor_response_received']! },
      logger: new Logger(() => () => {}),
    });
    const quoteEvents = await context.owner.client`
      select payload from public.domain_events where org_id = ${company.orgId}
        and event_type = 'bid.vendor_response_received' and status = 'dispatched'
    `;
    expect(quoteEvents).toHaveLength(2);
    expect(JSON.stringify(quoteEvents)).not.toMatch(
      /Slab finish|12501|example.test|Quote evidence/,
    );
    const notices = await context.owner.client`
      select title from public.notifications where org_id = ${company.orgId} and dedupe_key like 'bid.vendor_response_received:%'
    `;
    expect(notices).toEqual([
      { title: 'Vendor RFQ response received' },
      { title: 'Vendor RFQ response received' },
    ]);

    const clarifications = target + '/clarifications';
    const firstInvitation = invitationList.items.find(
      (item: { recipientEmail: string }) => item.recipientEmail === recipientA,
    );
    const secondInvitation = invitationList.items.find(
      (item: { recipientEmail: string }) => item.recipientEmail === recipientB,
    );
    const privateInput = {
      visibility: 'private',
      invitationId: firstInvitation.id,
      responseId: original.id,
      question: 'Can the crew enter from the north access gate?',
      clientRequestId: randomUUID(),
    };
    expect(
      (await api('POST', clarifications, { ...privateInput, invitationId: secondInvitation.id }))
        .statusCode,
    ).toBe(404);
    expect((await api('POST', clarifications, privateInput, undefined, reviewer)).statusCode).toBe(
      403,
    );
    expect(
      (await api('POST', clarifications, privateInput, undefined, outsider.owner)).statusCode,
    ).toBe(404);
    const question = await ok('POST', clarifications, 201, privateInput);
    expect(await ok('POST', clarifications, 200, privateInput)).toEqual(question);
    const publicInput = {
      visibility: 'all',
      question: 'Allow for unloading at the marked staging area.',
      reviewReason: 'Reviewed the publication for named vendors and prices.',
      confirmedVendorNeutral: true,
      clientRequestId: randomUUID(),
    };
    expect(
      (
        await api('POST', clarifications, {
          ...publicInput,
          question: 'Private vendor 0 submitted $125.01.',
        })
      ).statusCode,
    ).toBe(400);
    const shared = await ok('POST', clarifications, 201, publicInput);
    const firstThreads = await guest(first.path + '/clarifications', first.token);
    expect(firstThreads.statusCode, firstThreads.body).toBe(200);
    expect(firstThreads.json().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: question.id,
          question: privateInput.question,
          visibility: 'private',
        }),
        expect.objectContaining({
          id: shared.id,
          question: publicInput.question,
          visibility: 'all',
        }),
      ]),
    );
    expect(firstThreads.body).not.toMatch(
      /responseId|invitationId|Private vendor|reviewReason|example.test|12501/,
    );
    const secondThreads = await guest(second.path + '/clarifications', second.token);
    expect(secondThreads.statusCode, secondThreads.body).toBe(200);
    expect(secondThreads.json().items).toEqual([
      expect.objectContaining({ id: shared.id, question: publicInput.question }),
    ]);
    expect(secondThreads.body).not.toContain(privateInput.question);
    const replyRoute = '/clarifications/' + question.id + '/replies';
    const vendorReply = {
      token: first.token,
      message: 'Our supervisor will confirm the marked gate.',
      expectedRevision: 1,
      clientRequestId: randomUUID(),
    };
    expect(
      (await guestQuote(second.path + replyRoute, { ...vendorReply, token: second.token }))
        .statusCode,
    ).toBe(404);
    expect(
      (await guestQuote(first.path + '/clarifications/' + shared.id + '/replies', vendorReply))
        .statusCode,
    ).toBe(404);
    const submittedReplies = await Promise.all([
      guestQuote(first.path + replyRoute, vendorReply),
      guestQuote(first.path + replyRoute, vendorReply),
    ]);
    expect(
      submittedReplies.map(({ statusCode }) => statusCode).sort(),
      submittedReplies.map(({ body }) => body).join('\n'),
    ).toEqual([200, 201]);
    expect(submittedReplies[0]!.json()).toEqual(submittedReplies[1]!.json());
    expect(submittedReplies[0]!.json()).toMatchObject({
      revision: 2,
      replies: [{ revision: 2, author: 'vendor', message: vendorReply.message }],
    });
    const buyerAnswer = {
      message: 'The north gate is confirmed for the crew.',
      expectedRevision: 2,
      clientRequestId: randomUUID(),
    };
    expect(
      (await api('POST', target + replyRoute, { ...buyerAnswer, expectedRevision: 1 })).statusCode,
    ).toBe(412);
    expect(await ok('POST', target + replyRoute, 201, buyerAnswer)).toMatchObject({
      revision: 3,
      replies: [
        { revision: 2, author: 'vendor', message: vendorReply.message },
        { revision: 3, author: 'buyer', message: buyerAnswer.message },
      ],
    });
    const buyerThreads = await ok('GET', clarifications, 200);
    expect(
      buyerThreads.items.find((item: { id: string }) => item.id === question.id),
    ).toMatchObject({
      revision: 3,
      responseId: original.id,
      vendorName: 'Private vendor 0',
    });
    expect((await guest(second.path + '/clarifications', second.token)).json().items).toHaveLength(
      1,
    );
    const vendorQuestion = {
      token: first.token,
      question: 'Will the buyer provide a staging diagram at the site?',
      responseId: revision.id,
      clientRequestId: randomUUID(),
    };
    const questions = first.path + '/clarifications/questions';
    expect(
      (await guestQuote(questions, { ...vendorQuestion, token: second.token })).statusCode,
    ).toBe(404);
    expect(
      (
        await guestQuote(second.path + '/clarifications/questions', {
          ...vendorQuestion,
          token: second.token,
        })
      ).statusCode,
    ).toBe(404);
    const asks = await Promise.all([
      guestQuote(questions, vendorQuestion),
      guestQuote(questions, vendorQuestion),
    ]);
    expect(
      asks.map(({ statusCode }) => statusCode).sort(),
      asks.map(({ body }) => body).join('\n'),
    ).toEqual([200, 201]);
    const asked = asks[0]!.json();
    expect(asks[1]!.json()).toEqual(asked);
    expect(asked).toMatchObject({
      question: vendorQuestion.question,
      askedBy: 'vendor',
      visibility: 'private',
      revision: 1,
    });
    expect(
      (await guestQuote(questions, { ...vendorQuestion, question: 'A changed replay question.' }))
        .statusCode,
    ).toBe(409);
    const askingVendor = await guest(first.path + '/clarifications', first.token);
    expect(askingVendor.json().items).toContainEqual(asked);
    expect((await guest(second.path + '/clarifications', second.token)).body).not.toContain(
      vendorQuestion.question,
    );
    const internal = await ok('GET', clarifications, 200);
    expect(internal.items).toContainEqual(
      expect.objectContaining({
        id: asked.id,
        responseId: revision.id,
        askedBy: 'vendor',
        vendorName: 'Private vendor 0',
      }),
    );
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      noHandleSignals: true,
      concurrency: 1,
      taskList: { 'bid.rfq_clarification_changed': tasks['bid.rfq_clarification_changed']! },
      logger: new Logger(() => () => {}),
    });
    const clarificationEvents = await context.owner.client`
      select payload from public.domain_events where org_id = ${company.orgId}
        and event_type = 'bid.rfq_clarification_changed' and status = 'dispatched'
    `;
    expect(clarificationEvents).toHaveLength(5);
    expect(JSON.stringify(clarificationEvents)).not.toContain(vendorQuestion.question);
    const questionNotice = await context.owner.client`
      select title from public.notifications where org_id = ${company.orgId}
        and dedupe_key = ${'bid.rfq_clarification_changed:' + asked.id + ':1:in_app'}
    `;
    expect(questionNotice).toEqual([{ title: 'Vendor requested RFQ clarification' }]);
    expect(JSON.stringify(clarificationEvents)).not.toMatch(
      /gate|marked|token|example.test|Private vendor/i,
    );
    const waiverRoute = target + '/site-visit-waivers';
    const waiver = {
      invitationId: secondInvitation.id,
      packageRevision: frozen.packageRevision,
      reason: 'Verified equivalent access with the superintendent.',
      clientRequestId: randomUUID(),
    };
    const competitorPath = second.path + '/responses';
    const unconfirmed = { ...quote, token: second.token, siteVisitAttended: false, clientRequestId: randomUUID() };
    expect((await guestQuote(competitorPath, unconfirmed)).statusCode).toBe(409);
    expect((await api('POST', waiverRoute, waiver, undefined, reviewer)).statusCode).toBe(403);
    expect((await api('POST', waiverRoute, waiver, undefined, outsider.owner)).statusCode).toBe(404);
    expect((await api('POST', waiverRoute, { ...waiver, packageRevision: 1 })).statusCode).toBe(412);
    expect((await api('POST', waiverRoute, { ...waiver, invitationId: randomUUID() })).statusCode).toBe(404);
    const approving = await Promise.all([api('POST', waiverRoute, waiver), api('POST', waiverRoute, waiver)]);
    expect(approving.map(({ statusCode }) => statusCode).sort(), approving.map(({ body }) => body).join('\n'))
      .toEqual([200, 201]);
    expect(approving[0]!.json()).toEqual(approving[1]!.json());
    expect((await ok('GET', waiverRoute, 200)).items).toEqual([approving[0]!.json()]);
    const allowed = await guest(second.path, second.token);
    expect(allowed.statusCode, allowed.body).toBe(200);
    expect(allowed.json()).toMatchObject({ siteVisitRequired: true, siteVisitWaived: true });
    expect(allowed.body).not.toContain(waiver.reason);
    expect((await guest(first.path, first.token)).json().siteVisitWaived).toBe(false);
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      noHandleSignals: true,
      concurrency: 1,
      taskList: { 'bid.rfq_site_visit_waived': tasks['bid.rfq_site_visit_waived']! },
      logger: new Logger(() => () => {}),
    });
    const waiverEvents = await context.owner.client`
      select status, payload from public.domain_events
      where org_id = ${company.orgId} and event_type = 'bid.rfq_site_visit_waived'
    `;
    expect(waiverEvents).toHaveLength(1);
    expect(waiverEvents[0]?.status).toBe('dispatched');
    expect(JSON.stringify(waiverEvents)).not.toContain(waiver.reason);
    const competitor = await guestQuote(second.path + '/responses', {
      ...quote,
      token: second.token,
      siteVisitAttended: false,
      clientRequestId: randomUUID(),
      lines: [{ ...quote.lines[0], quantity: '288', unit: 'sq_in', unitPriceMinor: 100 }],
      taxMinor: 0,
      leadTimeDays: 12,
      inclusions: ['Includes standard site protection.'],
      exclusions: ['Exclude north walkway.'],
      attachments: [],
    });
    expect(competitor.statusCode, competitor.body).toBe(201);
    const competitorQuote = competitor.json();
    expect(competitorQuote.siteVisitConfirmation).toBe('waived');
    const comparisons = target + '/responses/compare';
    const comparison = {
      bidPackageId: draft.packageId,
      responseRevisionIds: [revision.id, competitorQuote.id],
      normalizeCurrency: 'USD',
    };
    expect((await api('POST', comparisons, comparison, undefined, reviewer)).statusCode).toBe(403);
    expect((await api('POST', comparisons, comparison, undefined, outsider.owner)).statusCode).toBe(
      404,
    );
    expect(
      (await api('POST', comparisons, { ...comparison, responseRevisionIds: [randomUUID()] }))
        .statusCode,
    ).toBe(404);
    expect(
      (await api('POST', comparisons, { ...comparison, bidPackageId: randomUUID() })).statusCode,
    ).toBe(404);
    const beforeComparison = await ok('GET', target + '/responses', 200);
    const sideBySide = await api('POST', comparisons, comparison);
    expect(sideBySide.statusCode, sideBySide.body).toBe(200);
    expect(sideBySide.headers['cache-control']).toBe('private, no-store');
    expect(sideBySide.json()).toMatchObject({
      bidPackageId: draft.packageId,
      packageRevision: frozen.packageRevision,
      scope: draft.scope,
      responses: [
        {
          responseRevisionId: revision.id,
          comparableBaseMinor: 25002,
          taxMinor: 1000,
          quoteTotalWithTaxMinor: 26002,
          alternates: alternateEntries,
          risks: [missingAlternate],
          lines: [{ normalizedQuantity: '2', normalizedUnit: 'sq_ft' }],
        },
        {
          responseRevisionId: competitorQuote.id,
          comparableBaseMinor: 28800,
          taxMinor: 0,
          leadDays: 12,
          exclusions: ['Exclude north walkway.'],
          risks: [],
          lines: [{ normalizedQuantity: '2', normalizedUnit: 'sq_ft' }],
        },
      ],
    });
    const changedScope = await ok('POST', comparisons, 200, {
      ...comparison,
      responseRevisionIds: [original.id, competitorQuote.id],
    });
    expect(changedScope.responses[0]).toMatchObject({
      comparableBaseMinor: null,
      risks: [{ code: 'quantity_differs', scopeCode: 'SLAB' }],
    });
    const noRate = await ok('POST', comparisons, 200, { ...comparison, normalizeCurrency: 'EUR' });
    expect(noRate.responses[0]).toMatchObject({
      sourceAmountMinor: 25002,
      comparableBaseMinor: null,
      risks: [{ code: 'currency_unavailable' }, missingAlternate],
    });
    const ratePath = '/v1/enterprise/bidding/exchange-rates';
    const rateInput = {
      sourceCurrency: 'USD',
      targetCurrency: 'JPY',
      effectiveOn: '2020-01-01',
      rate: '150',
      sourceReference: 'Approved finance reference FX-70',
      approvalReason: 'Reviewed historical pricing basis.',
      expectedRevision: 0,
      clientRequestId: randomUUID(),
    };
    const preRate = await ok('POST', comparisons, 200, { ...comparison, normalizeCurrency: 'JPY' });
    expect(preRate.responses[0]).toMatchObject({
      comparableBaseMinor: null,
      risks: [{ code: 'currency_unavailable' }, missingAlternate],
    });
    expect((await api('POST', ratePath, rateInput, undefined, reviewer)).statusCode).toBe(403);
    expect((await api('POST', ratePath, { ...rateInput, targetCurrency: 'USD' })).statusCode).toBe(
      400,
    );
    const published = await Promise.all([
      api('POST', ratePath, rateInput),
      api('POST', ratePath, rateInput),
    ]);
    expect(
      published.map(({ statusCode }) => statusCode).sort(),
      published.map(({ body }) => body).join('\n'),
    ).toEqual([200, 201]);
    expect(published[0]!.json()).toEqual(published[1]!.json());
    expect(
      (await api('POST', ratePath, { ...rateInput, clientRequestId: randomUUID() })).statusCode,
    ).toBe(412);
    const updatedRate = await ok('POST', ratePath, 201, {
      ...rateInput,
      rate: '152.5',
      sourceReference: 'Approved finance reference FX-71',
      expectedRevision: 1,
      clientRequestId: randomUUID(),
    });
    await ok('POST', ratePath, 201, {
      ...rateInput,
      effectiveOn: '2099-01-01',
      rate: '990',
      clientRequestId: randomUUID(),
    });
    expect(await ok('GET', ratePath, 200, undefined, undefined, outsider.owner)).toEqual({
      items: [],
    });
    const history = await ok(
      'GET',
      ratePath + '?sourceCurrency=USD&targetCurrency=JPY&effectiveOn=2020-01-01',
      200,
    );
    expect(history.items.map(({ revision }: { revision: number }) => revision)).toEqual([2, 1]);
    const normalized = await ok('POST', comparisons, 200, {
      ...comparison,
      normalizeCurrency: 'JPY',
    });
    expect(normalized.responses).toMatchObject([
      {
        sourceCurrency: 'USD',
        sourceAmountMinor: 25002,
        comparableBaseMinor: 38128,
        taxMinor: 1000,
        quoteTotalWithTaxMinor: 39653,
        conversion: { id: updatedRate.id, rate: '152.5', revision: 2, effectiveOn: '2020-01-01' },
        risks: [missingAlternate],
      },
      {
        sourceAmountMinor: 28800,
        comparableBaseMinor: 43920,
        quoteTotalWithTaxMinor: 43920,
        risks: [],
      },
    ]);
    expect(JSON.stringify(normalized)).not.toContain(updatedRate.approvalReason);
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      noHandleSignals: true,
      concurrency: 1,
      taskList: { 'bid.fx_rate_recorded': tasks['bid.fx_rate_recorded']! },
      logger: new Logger(() => () => {}),
    });
    const rateEvents = await context.owner.client`
      select payload from public.domain_events where org_id = ${company.orgId}
        and event_type = 'bid.fx_rate_recorded' and status = 'dispatched'
    `;
    expect(rateEvents).toHaveLength(3);
    expect(JSON.stringify(rateEvents)).not.toMatch(/152.5|FX-71/);
    expect(await ok('GET', target + '/responses', 200)).toEqual(beforeComparison);
    expect((await guest(first.path + '/responses/history', first.token)).json().items).toEqual([
      revision,
      original,
    ]);

    const deadlines = target + '/deadline';
    const initialDeadline = await ok('GET', deadlines, 200);
    expect(initialDeadline).toEqual({
      originalDueAt: draft.dueAt,
      dueAt: draft.dueAt,
      revision: 0,
      collecting: true,
      extensions: [],
    });
    const lateQuote = {
      ...quote,
      expectedRevision: 2,
      attachments: [],
      clientRequestId: randomUUID(),
    };
    vi.setSystemTime(new Date('2099-08-01T15:05:00.000Z'));
    try {
      const expired = await guest(first.path, first.token);
      expect(expired.statusCode, expired.body).toBe(200);
      expect(expired.json()).toMatchObject({ dueAt: draft.dueAt, respondingOpen: false });
      const late = await guestQuote(quotePath, { ...lateQuote, alternates: alternateEntries });
      expect(late.statusCode, late.body).toBe(409);
      expect(late.json().detail).toMatch(/record an extension/);
      expect((await guestQuote(quotePath, quote)).json()).toEqual(original);
      expect((await guest(quotePath + '/history', first.token)).json().items).toEqual([
        revision,
        original,
      ]);
      expect(
        (await guest(quotePath + '/attachments/' + attachmentId, first.token)).rawPayload,
      ).toEqual(planBytes);
      expect((await guest(first.path + '/documents/' + plan.id, first.token)).statusCode).toBe(404);
    } finally {
      vi.useRealTimers();
    }
    const extensionInput = {
      dueAt: '2099-08-01T16:30:00.000Z',
      reason: 'Buyer approved extra time for the complete submission.',
      expectedRevision: 0,
      clientRequestId: randomUUID(),
    };
    expect((await api('POST', deadlines, extensionInput, undefined, reviewer)).statusCode).toBe(
      403,
    );
    expect(
      (await api('POST', deadlines, extensionInput, undefined, outsider.owner)).statusCode,
    ).toBe(404);
    expect(
      (await api('POST', deadlines, { ...extensionInput, dueAt: draft.dueAt })).statusCode,
    ).toBe(400);
    const extending = await Promise.all([
      api('POST', deadlines, extensionInput),
      api('POST', deadlines, extensionInput),
    ]);
    expect(
      extending.map(({ statusCode }) => statusCode).sort(),
      extending.map(({ body }) => body).join('\n'),
    ).toEqual([200, 201]);
    const extension = extending[0]!.json();
    expect(extending[1]!.json()).toEqual(extension);
    const rescheduled = (await ok('GET', reminderPath, 200)).items;
    expect(rescheduled).toHaveLength(4);
    expect(rescheduled.filter((entry: { dueAt: string }) => entry.dueAt === extension.dueAt))
      .toHaveLength(2);

    expect(extension).toMatchObject({
      previousDueAt: draft.dueAt,
      dueAt: extensionInput.dueAt,
      revision: 1,
      reason: extensionInput.reason,
    });
    expect(
      (await api('POST', deadlines, { ...extensionInput, clientRequestId: randomUUID() }))
        .statusCode,
    ).toBe(412);
    expect(await ok('GET', deadlines, 200)).toEqual({
      ...initialDeadline,
      dueAt: extension.dueAt,
      revision: 1,
      extensions: [extension],
    });
    vi.setSystemTime(new Date('2099-08-01T15:05:00.000Z'));
    try {
      const reopened = await guest(first.path, first.token);
      expect(reopened.statusCode, reopened.body).toBe(200);
      expect(reopened.json()).toMatchObject({ dueAt: extension.dueAt, respondingOpen: true });
      expect(reopened.body).not.toContain(extension.reason);
      const accepted = await guestQuote(quotePath, { ...lateQuote, alternates: alternateEntries });
      expect(accepted.statusCode, accepted.body).toBe(201);
      const history = await guest(quotePath + '/history', first.token);
      expect(history.json().items).toEqual([
        expect.objectContaining({ revision: 3 }),
        revision,
        original,
      ]);
    } finally {
      vi.useRealTimers();
    }
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      noHandleSignals: true,
      concurrency: 1,
      taskList: { 'bid.rfq_deadline_extended': tasks['bid.rfq_deadline_extended']! },
      logger: new Logger(() => () => {}),
    });
    const deadlineEvents = await context.owner.client`
      select payload from public.domain_events where org_id = ${company.orgId}
        and event_type = 'bid.rfq_deadline_extended' and status = 'dispatched'
    `;
    expect(deadlineEvents).toHaveLength(1);
    expect(JSON.stringify(deadlineEvents)).not.toContain(extension.reason);
    expect((await ok('GET', path, 200)).items[0]).toMatchObject({
      dueAt: draft.dueAt,
      issue: frozen.issue,
    });

    const nativePath = root + '/bid-packages/' + draft.packageId;
    const receipts = await ok('GET', target + '/responses', 200);
    const currentVendorQuote = receipts.items.find(
      (item: { invitationId: string; revision: number }) =>
        item.invitationId === firstInvitation.id && item.revision === 3,
    );
    const prepareInput = {
      expectedPackageRevision: frozen.packageRevision,
      clientRequestId: randomUUID(),
    };
    const prepareRoute = (id: string) => target + '/responses/' + id + '/prepare-review';
    expect((await api('POST', prepareRoute(revision.id), prepareInput)).statusCode).toBe(412);
    expect(
      (await api('POST', prepareRoute(currentVendorQuote.id), prepareInput, undefined, reviewer))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await api(
          'POST',
          prepareRoute(currentVendorQuote.id),
          prepareInput,
          undefined,
          outsider.owner,
        )
      ).statusCode,
    ).toBe(404);
    const preparing = await Promise.all([
      api('POST', prepareRoute(currentVendorQuote.id), prepareInput),
      api('POST', prepareRoute(currentVendorQuote.id), prepareInput),
    ]);
    expect(
      preparing.map(({ statusCode }) => statusCode).sort(),
      preparing.map(({ body }) => body).join('\n'),
    ).toEqual([200, 201]);
    const native = preparing[0]!.json();
    expect(preparing[1]!.json()).toEqual(native);
    expect(native).toMatchObject({
      responseId: currentVendorQuote.id,
      packageRevision: frozen.packageRevision + 1,
    });
    const nativePackage = await ok('GET', nativePath, 200);
    expect(nativePackage.package).toMatchObject({ status: 'collecting', awardedQuoteId: null });
    expect(nativePackage.quotes).toEqual([
      expect.objectContaining({
        id: native.quoteId,
        vendorName: 'Private vendor 0',
        amountMinor: currentVendorQuote.totalMinor,
        createdAt: currentVendorQuote.receivedAt,
        requiresAwardApproval: true,
      }),
    ]);
    expect((await ok('GET', target + '/responses', 200)).items).toContainEqual(
      expect.objectContaining({
        id: currentVendorQuote.id,
        preparedQuoteId: native.quoteId,
        receivedAt: currentVendorQuote.receivedAt,
        totalMinor: currentVendorQuote.totalMinor,
      }),
    );
    const nativeComparison = await ok('POST', nativePath + '/compare', 200, {
      bidPackageId: draft.packageId,
      responseRevisionIds: [native.quoteId],
      normalizeCurrency: 'USD',
    });
    expect(nativeComparison.responses).toMatchObject([
      {
        responseRevisionId: native.quoteId,
        sourceAmountMinor: currentVendorQuote.subtotalMinor,
        lines: currentVendorQuote.lines,
        alternates: currentVendorQuote.alternates,
      },
    ]);
    const reviewPath = nativePath + '/quotes/' + native.quoteId + '/reviews';
    const reviewInput = {
      outcome: 'responsive',
      checklist: enterpriseBidReviewCriteria.map((criterion) => ({
        criterion,
        result: 'meets',
        evidence: 'Verified against the current quote terms.',
      })),
      rationale: 'Reviewed the vendor scope and qualifications against the issued packet.',
      exceptionNote: null,
      clientRequestId: randomUUID(),
    };
    const reviewed = await ok('POST', reviewPath, 201, reviewInput, native.packageRevision);
    expect(reviewed).toMatchObject({ quoteId: native.quoteId, outcome: 'responsive' });
    expect((await ok('GET', nativePath, 200)).package.status).toBe('collecting');
    const newerResponse = await guestQuote(quotePath, {
      ...quote,
      expectedRevision: 3,
      clientRequestId: randomUUID(),
      leadTimeDays: 11,
    });
    expect(newerResponse.statusCode, newerResponse.body).toBe(201);
    const staleReview = await api(
      'POST',
      reviewPath,
      { ...reviewInput, clientRequestId: randomUUID() },
      reviewed.packageRevision,
    );
    expect(staleReview.statusCode, staleReview.body).toBe(412);
    expect(staleReview.json().detail).toMatch(/latest vendor response/);
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      noHandleSignals: true,
      concurrency: 1,
      taskList: {
        'bid.vendor_response_review_prepared': tasks['bid.vendor_response_review_prepared']!,
      },
      logger: new Logger(() => () => {}),
    });
    expect(
      await context.owner
        .client`select status from public.domain_events where org_id = ${company.orgId} and event_type = 'bid.vendor_response_review_prepared'`,
    ).toEqual([{ status: 'dispatched' }]);

    const recorded = await context.owner.client`
      select payload from public.domain_events where org_id = ${company.orgId} and event_type = 'bid.rfq_delivery_queued'
    `;
    expect(recorded).toHaveLength(2);
    for (const forbidden of [first.token, second.token, recipientA, recipientB])
      expect(JSON.stringify(recorded)).not.toContain(forbidden);
    expect((await guest(first.path + '/outcome', first.token)).statusCode).toBe(404);
    const budgetPath = root + '/budget';
    const budgetOptions = await ok('GET', budgetPath, 200);
    const budgetDraft = await ok('POST', budgetPath, 201, {
      currency: 'USD', effectiveOn: budgetOptions.asOf, clientRequestId: randomUUID(),
    }, 0);
    const budget = budgetPath + '/' + budgetDraft.id;
    const costCodeId = choices.costCodes[0].id;
    await ok('POST', budget + '/lines', 201, {
      currency: 'USD', costCodeId, amountMinor: 250_000, description: 'Foundation allowance',
      unit: 'lump_sum', phase: 'Foundation', fundingSource: 'Project cost plan', clientRequestId: randomUUID(),
    }, 1);
    await ok('POST', budget + '/approval', 201, {
      reason: 'Reviewed the foundation budget allocation.', clientRequestId: randomUUID(),
    }, 2);
    const firstCurrent = await ok('POST', prepareRoute(newerResponse.json().id), 201, {
      expectedPackageRevision: reviewed.packageRevision, clientRequestId: randomUUID(),
    });
    const secondCurrent = await ok('POST', prepareRoute(competitorQuote.id), 201, {
      expectedPackageRevision: firstCurrent.packageRevision, clientRequestId: randomUUID(),
    });
    const reviewCurrent = (quoteId: string, packageRevision: number) => ok(
      'POST', nativePath + '/quotes/' + quoteId + '/reviews', 201,
      { ...reviewInput, clientRequestId: randomUUID() }, packageRevision,
    );
    const firstReview = await reviewCurrent(firstCurrent.quoteId, secondCurrent.packageRevision);
    const secondReview = await reviewCurrent(secondCurrent.quoteId, firstReview.packageRevision);
    const approve = (quoteId: string) => ok('POST', nativePath + '/award-approvals', 201, {
      responseRevisionId: quoteId, costCodeId, reason: 'Qualified within the approved cost code.',
      clientRequestId: randomUUID(),
    }, secondReview.packageRevision);
    const approval1 = await approve(firstCurrent.quoteId);
    const approval2 = await approve(secondCurrent.quoteId);
    const choose = (quoteId: string, approvalId: string) => api('POST', nativePath + '/decision', {
      quoteId, approvalId, note: 'Procurement selected the reviewed offer.',
    }, secondReview.packageRevision);
    const decisions = await Promise.all([
      choose(firstCurrent.quoteId, approval1.id), choose(secondCurrent.quoteId, approval2.id),
    ]);
    expect(decisions.map(({ statusCode }) => statusCode).sort(),
      decisions.map(({ body }) => body).join('\n')).toEqual([200, 412]);
    const winning = decisions.find(({ statusCode }) => statusCode === 200)!.json();
    const firstSelected = winning.awardedQuoteId === firstCurrent.quoteId;
    for (const [party, responseRevision, selected] of [
      [first, 4, firstSelected], [second, 1, !firstSelected],
    ] as const) {
      const outcome = await guest(party.path + '/outcome', party.token);
      expect(outcome.statusCode, outcome.body).toBe(200);
      expect(outcome.headers['cache-control']).toBe('private, no-store');
      expect(outcome.json()).toEqual({
        title: draft.title, outcome: selected ? 'selected' : 'declined',
        responseRevision, awardedAt: winning.award.awardedAt,
      });
    }
    expect((await guest(second.path + '/outcome', first.token)).statusCode).toBe(404);
    expect((await guest(first.path + '/outcome', second.token)).statusCode).toBe(404);

    const noticePayloads = () => context.owner.client`
      select status, payload, last_error from public.domain_events
      where org_id = ${company.orgId} and event_type = 'bid.rfq_outcome_notice'
      order by id
    `;
    const queuedNotices = await noticePayloads();
    expect(queuedNotices).toHaveLength(2);
    expect(queuedNotices.map(({ status }) => status)).toEqual(['pending', 'pending']);
    const awaitingNotice = (await ok('GET', target + '/responses', 200)).items;
    expect(awaitingNotice.filter((item: { awardOutcome?: object }) => item.awardOutcome))
      .toEqual([
        expect.objectContaining({ awardOutcome: expect.objectContaining({ notification: 'queued' }) }),
        expect.objectContaining({ awardOutcome: expect.objectContaining({ notification: 'queued' }) }),
      ]);
    for (const secret of [recipientA, recipientB, first.token, second.token, 'Procurement selected'])
      expect(JSON.stringify(queuedNotices)).not.toContain(secret);
    const beforeNotices = context.mail.sent.length;
    const processNotices = () => runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      noHandleSignals: true,
      concurrency: 1,
      taskList: { 'bid.rfq_outcome_notice': tasks['bid.rfq_outcome_notice']! },
      logger: new Logger(() => () => {}),
    });
    await processNotices();
    await processNotices();
    const delivered = context.mail.sent.slice(beforeNotices);
    expect(delivered.map(({ to }) => to).sort(), JSON.stringify(await noticePayloads())).toEqual([recipientA, recipientB]);
    for (const party of [first, second]) {
      const notice = delivered.find(({ to }) => to === party.to)!;
      expect(notice.subject).toBe('A decision is available for your RFQ response');
      expect(notice.text).toContain(party.path.replace(/^\/v1/, '') + '#rfq=' + party.token);
      expect(notice.text).not.toContain(party === first ? second.token : first.token);
      expect(notice.text).not.toMatch(/selected|declined|Procurement|allowance/);
    }
    expect((await noticePayloads()).every(({ status }) => status === 'dispatched')).toBe(true);
    const buyerHistory = await ok('GET', target + '/responses', 200);
    expect(buyerHistory.items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: newerResponse.json().id,
        awardOutcome: {
          decision: firstSelected ? 'selected' : 'declined',
          notification: 'confirmed',
          updatedAt: expect.any(String),
        },
      }),
      expect.objectContaining({
        id: competitorQuote.id,
        awardOutcome: {
          decision: firstSelected ? 'declined' : 'selected',
          notification: 'confirmed',
          updatedAt: expect.any(String),
        },
      }),
    ]));
    await ok(
      'POST',
      vendorPath,
      201,
      {
        ...profile,
        vendorId: vendors[0].vendorId,
        name: 'Private vendor 0',
        recipientEmail: recipientA,
        invitationConsent: false,
        consentReference: '',
        clientRequestId: randomUUID(),
        approvalReason: 'Consent withdrawn after sending.',
      },
      1,
    );
    expect((await guest(first.path + '/outcome', first.token)).statusCode).toBe(404);
    expect((await guest(second.path + '/outcome', second.token)).statusCode).toBe(200);
    expect(
      (
        await guestQuote(second.path + '/responses', {
          ...quote,
          token: second.token,
          clientRequestId: randomUUID(),
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await ok('GET', target + '/responses', 200)).items
        .filter((item: { invitationId: string }) => item.invitationId === firstInvitation.id)
        .map((item: { revision: number }) => item.revision),
    ).toEqual([4, 3, 2, 1]);

    const restricted = {
      title: 'Base quotes only',
      autoRemind: false,
      tradeId: template.tradeId,
      templateRevisionId: template.id,
      scope: template.scope,
      dueAt: '2099-08-01T15:00:00.000Z',
      planRevisionIds: [plan.id],
      costCodeIds: [choices.costCodes[0].id],
      clientRequestId: randomUUID(),
    };
    expect((await api('POST', path, { ...restricted, allowAlternates: true }, undefined, reviewer))
      .statusCode).toBe(403);
    const baseOnly = await ok('POST', path, 201, restricted);
    expect(baseOnly.allowAlternates).toBe(false);
    expect(baseOnly.siteVisitRequired).toBe(false);
    expect(baseOnly.autoRemind).toBe(false);
    const basePath = path + '/' + baseOnly.packageId;
    const baseInvited = await ok('POST', basePath + '/invitations', 201, {
      region: 'US-TX', vendorIds: [vendors[1].vendorId], clientRequestId: randomUUID(),
    });
    const baseIssued = await ok('POST', basePath + '/issue', 201, {
      reason: 'Approved a scope priced as one base quote.', clientRequestId: randomUUID(),
    }, baseOnly.packageRevision);
    expect(baseIssued.allowAlternates).toBe(false);
    await ok('POST', basePath + '/deliveries', 201, {
      invitationIds: [baseInvited.items[0].id], clientRequestId: randomUUID(),
    }, baseIssued.packageRevision);
    await runWorker();
    const baseMessage = context.mail.sent.at(-1)!;
    expect(baseMessage.to).toBe(recipientB);
    const baseLink = new URL(baseMessage.text!.match(/https?:\/\/\S+#rfq=[a-zA-Z0-9_-]+/)![0]);
    const baseGuest = '/v1' + baseLink.pathname;
    const baseToken = new URLSearchParams(baseLink.hash.slice(1)).get('rfq')!;
    const basePreview = await guest(baseGuest, baseToken);
    expect(basePreview.statusCode, basePreview.body).toBe(200);
    expect(basePreview.json().allowAlternates).toBe(false);
    const baseQuote = { ...quote, token: baseToken, attachments: [], clientRequestId: randomUUID() };
    const blocked = await guestQuote(baseGuest + '/responses', { ...baseQuote, alternates: alternateEntries });
    expect(blocked.statusCode, blocked.body).toBe(409);
    expect(blocked.json().detail).toMatch(/does not allow alternate quotes/);
    expect((await guest(baseGuest + '/responses/history', baseToken)).json().items).toEqual([]);
    expect((await guestQuote(baseGuest + '/responses', baseQuote)).statusCode).toBe(201);
    expect((await ok('GET', basePath + '/reminders', 200)).items).toEqual([]);

    async function openAdditionalRfq(title: string, dueAt: string) {
      const draft = await ok('POST', path, 201, {
        ...restricted, title, dueAt, autoRemind: true, clientRequestId: randomUUID(),
      });
      const next = path + '/' + draft.packageId;
      const invitations = await ok('POST', next + '/invitations', 201, {
        region: 'US-TX', vendorIds: [vendors[1].vendorId], clientRequestId: randomUUID(),
      });
      const issued = await ok('POST', next + '/issue', 201, {
        reason: 'Approved plan and recipient for invitation.', clientRequestId: randomUUID(),
      }, draft.packageRevision);
      await ok('POST', next + '/deliveries', 201, {
        invitationIds: [invitations.items[0].id], clientRequestId: randomUUID(),
      }, issued.packageRevision);
      await runWorker();
      return { path: next, reminders: next + '/reminders', id: draft.packageId, initial: context.mail.sent.at(-1)! };
    }
    const daylight = await openAdditionalRfq('Deadline across daylight saving time', '2099-03-08T15:00:00.000Z');
    expect((await ok('GET', daylight.reminders, 200)).items).toMatchObject([{
      scheduledAt: '2099-03-07T16:00:00.000Z', timezone: 'America/Chicago', status: 'queued',
    }]);

    const due = new Date(Date.now() + 86_400_000 + 18_000).toISOString();
    const live = await openAdditionalRfq('Near-term reminder test', due);
    const paused = await openAdditionalRfq('Queued reminder paused', due);
    await ok('PUT', paused.path + '/reminder-policy', 201, {
      ...disabledPolicy, clientRequestId: randomUUID(),
    });

    const pending = (await ok('GET', live.reminders, 200)).items;
    expect(pending).toMatchObject([{ dueAt: due, timezone: 'America/Chicago', status: 'queued' }]);
    const queuedWork = await context.owner.client`
      select status, payload from public.domain_events
      where org_id = ${company.orgId} and aggregate_id = ${live.id} and event_type = 'bid.rfq_reminder_due'
    `;
    expect(queuedWork).toHaveLength(1);
    expect(JSON.stringify(queuedWork)).not.toContain(recipientB);
    const beforeReminders = context.mail.sent.length;
    await sleep(Math.max(0, new Date(pending[0].scheduledAt).getTime() - Date.now() + 200));
    const processReminder = () => runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      noHandleSignals: true,
      concurrency: 1,
      taskList: { 'bid.rfq_reminder_due': tasks['bid.rfq_reminder_due']! },
      logger: new Logger(() => () => {}),
    });
    await processReminder();
    await processReminder();
    const sent = context.mail.sent.slice(beforeReminders);
    const settled = (await ok('GET', live.reminders, 200)).items;
    const events = await context.owner.client`
      select status, last_error from public.domain_events
      where org_id = ${company.orgId} and aggregate_id = ${live.id} and event_type = 'bid.rfq_reminder_due'
    `;
    expect(sent, JSON.stringify({ settled, events })).toHaveLength(1);

    expect(sent[0]).toMatchObject({ to: recipientB, subject: 'Reminder for your private RFQ' });
    const originalLink = live.initial.text!.match(/https?:\/\/\S+#rfq=[a-zA-Z0-9_-]+/)![0];
    expect(sent[0]?.text).toContain(originalLink);
    expect(settled).toMatchObject([{ status: 'confirmed' }]);
    expect((await ok('GET', paused.reminders, 200)).items).toMatchObject([{ status: 'skipped' }]);

    const queuedDraft = await ok('POST', path, 201, {
      ...restricted,
      title: 'Invitation paused after queueing',
      clientRequestId: randomUUID(),
    });
    const queuedPath = path + '/' + queuedDraft.packageId;
    const queuedInvitation = await ok('POST', queuedPath + '/invitations', 201, {
      region: 'US-TX', vendorIds: [vendors[1].vendorId], clientRequestId: randomUUID(),
    });
    const queuedIssue = await ok('POST', queuedPath + '/issue', 201, {
      reason: 'Approve the packet before the company invitation pause.', clientRequestId: randomUUID(),
    }, queuedDraft.packageRevision);
    const allowedCommand = { invitationIds: [queuedInvitation.items[0].id], clientRequestId: randomUUID() };
    const queuedDelivery = await ok('POST', queuedPath + '/deliveries', 201, allowedCommand, queuedIssue.packageRevision);
    const companyPolicy = '/v1/enterprise/vendors/bidding-invitation-policy';
    expect(await ok('GET', companyPolicy, 200)).toMatchObject({ queuedInvitations: 1, processingInvitations: 0 });
    await ok('PUT', companyPolicy, 201, {
      enabled: false, reason: 'Hold unsent invitations while purchasing reviews vendor eligibility.',
      clientRequestId: randomUUID(),
    }, 0);
    expect((await api('POST', queuedPath + '/deliveries', {
      ...allowedCommand, clientRequestId: randomUUID(),
    }, queuedIssue.packageRevision)).statusCode).toBe(409);
    const beforeCompanyPause = context.mail.sent.length;
    await runWorker();
    expect(context.mail.sent).toHaveLength(beforeCompanyPause);
    expect((await ok('GET', queuedPath + '/deliveries', 200)).items).toMatchObject([
      { id: queuedDelivery.items[0].id, delivery: 'failed' },
    ]);
    expect((await guest(baseGuest + '/responses/history', baseToken)).json().items).toHaveLength(1);


  });
});
