import { randomBytes, randomUUID } from 'node:crypto';
import { JOBSITE_PHOTO_CHUNK_BYTES } from '@fieldline/contracts';
import { Logger, runOnce } from 'graphile-worker';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { pdfFromPages } from '../../../test/fixtures/plan-pdf';
import {
  addMember,
  call,
  createCompany,
  createOrg,
  createTestContext,
  createUser,
  platformTestUrl,
  signIn,
  type TestContext,
} from '../../../test/helpers';
import { workerConnectionString } from '../../jobs/install';
import { buildTaskList } from '../../jobs/tasks';
import { reconcileVendorExpiryWarnings } from './vendorExpiryWarningWorker';
import { createMailerClient } from '../../services/mailer-client';
import { vendorCredentialKey } from './vendorCredentialData';
import { onboardingToken } from './vendorOnboardingData';
import { rfqAccessToken } from './rfqDeliveryData';
import { sha256Hex } from '../media/processing';

const event = 'vendor.credential_submitted';
let context: TestContext;
let scan: 'clean' | 'infected' | 'failed' = 'clean';
beforeAll(async () => {
  context = await createTestContext({
    scanner: {
      name: 'synthetic compliance scanner fixture',
      async scan() {
        return scan;
      },
    },
  });
});
afterEach(async () => {
  const ids = [...context.tracked.orgIds];
  await context.owner.client.begin(async (sql) => {
    await sql`set local session_replication_role = replica`;
    for (const table of [
      'bid_rfq_reminders',
      'dispatch_accepted_quantities',
      'dispatch_completion_corrections',
      'dispatch_completion_reviews',
      'dispatch_completion_submissions',
      'media_assets',
      'media_upload_parts',
      'media_upload_sessions',
      'dispatch_field_events',
      'dispatch_crew_reservations',
      'dispatch_offer_responses',
      'dispatch_offer_deliveries',
      'dispatch_offer_grants',
      'dispatch_offer_batches',
      'dispatch_approval_decisions',
      'dispatch_approval_requests',
      'dispatch_approval_policies',
      'dispatch_draft_revisions',
      'purchase_commitment_decisions',
      'purchase_commitment_allocations',
      'purchase_commitment_revisions',
      'finance_budget_approvals',
      'finance_budget_lines',
      'finance_budget_baselines',
      'purchase_orders',
      'bid_rfq_review_sources',
      'bid_quotes',
      'bid_rfq_responses',
      'bid_rfq_delivery_requests',
      'bid_rfq_deliveries',
      'bid_rfq_invitation_requests',
      'bid_rfq_invitations',
      'bid_rfq_markets',
      'bid_reviewed_rfq_issues',
      'bid_reviewed_rfqs',
      'bid_vendor_profiles',
      'bid_packages',
      'purchase_cost_codes',
      'document_reviews',
      'documents',
      'document_sets',
      'vendor_credential_expiry_warnings',
      'vendor_expiry_warning_policies',
      'vendor_profile_sharing_revisions',
      'vendor_invoice_references',
      'vendor_archives',
      'vendor_suspensions',
      'vendor_project_assignments',
      'vendor_project_assignment_policies',
      'vendor_qualification_decisions',
      'vendor_onboarding_profile_revisions',
      'vendor_compliance_review_tasks',
      'vendor_compliance_credentials',
      'vendor_compliance_uploads',
      'vendor_onboarding_invites',
      'bid_scope_templates',
      'projects',
      'audit_events',
      'settings',
    ])
      await sql`delete from enterprise_suite.${sql(table)} where org_id = any(${ids}::uuid[])`;
  });
  await context.cleanup();
});
afterAll(async () => {
  await context.close();
});

it('scans and versions the private vendor credential while withholding W-9 documents from field roles', async () => {
  const buyer = await createCompany(context, { roles: ['crew_manager'] });
  const outsider = await createCompany(context);
  for (const as of [buyer.owner, outsider.owner]) {
    const enabled = await call(context, 'PUT', '/v1/enterprise/status', {
      as,
      body: { enabled: true },
    });
    expect(enabled.statusCode, enabled.body).toBe(200);
  }
  const template = await call(context, 'POST', '/v1/enterprise/bidding/scope-templates', {
    as: buyer.owner,
    headers: { 'if-match': '"0"' },
    body: {
      tradeId: null,
      trade: 'Masonry',
      name: 'Masonry fixture',
      scope: 'Complete masonry on the approved scope.',
      reason: 'Reviewed the trade scope.',
      clientRequestId: randomUUID(),
    },
  });
  expect(template.statusCode, template.body).toBe(201);
  const created = await call(context, 'POST', '/v1/enterprise/vendors/onboarding/invitations', {
    as: buyer.owner,
    body: {
      legalName: 'Synthetic Compliance LLC',
      contactEmail: 'credential-vendor@example.test',
      verificationReference: 'Verified company register RC-1',
      tradeIds: [template.json().tradeId],
      clientRequestId: randomUUID(),
    },
  });
  expect(created.statusCode, created.body).toBe(201);
  const vendorId = created.json().id;
  const token = onboardingToken(context.config.session.secret, {
    id: vendorId,
    orgId: buyer.orgId,
  });
  const verified = await createUser(context, { email: 'credential-vendor@example.test' });
  const competing = await createUser(context, { email: 'credential-vendor@example.test' });
  const vendor = await signIn(context, verified.userId, null);
  const otherActor = await signIn(context, competing.userId, null);
  const portal = '/v1/portal/vendor/onboarding/' + vendorId + '/credentials';
  const directory = '/v1/enterprise/vendors/onboarding/' + vendorId + '/credentials';
  const pdf = Buffer.from(pdfFromPages([{ width: 96, height: 144 }]));
  const input = {
    token,
    filename: 'Private W-9.pdf',
    contentBase64: pdf.toString('base64'),
    clientRequestId: randomUUID(),
  };
  const stage = (body: object, as = vendor) =>
    call(context, 'POST', portal + '/uploads', { as, body });
  expect(
    (await stage({ ...input, contentBase64: Buffer.from('Not a document').toString('base64') }))
      .statusCode,
  ).toBe(415);
  scan = 'infected';
  expect((await stage(input)).statusCode).toBe(422);
  scan = 'failed';
  expect((await stage(input)).statusCode).toBe(503);
  const rejectedRows = await context.owner.client`
    select id from enterprise_suite.vendor_compliance_uploads where vendor_id = ${vendorId}
  `;
  expect(rejectedRows).toEqual([]);
  scan = 'clean';
  const uploads = await Promise.all([stage(input), stage(input)]);
  expect(
    uploads.map(({ statusCode }) => statusCode).sort(),
    uploads.map(({ body }) => body).join('\n'),
  ).toEqual([200, 201]);
  const upload = uploads[0]!.json();
  expect(uploads[1]!.json()).toEqual(upload);
  expect(upload).toMatchObject({
    filename: 'Private_W-9.pdf',
    contentType: 'application/pdf',
    bytes: pdf.length,
  });
  expect((await stage(input, otherActor)).statusCode).toBe(404);
  expect((await stage({ ...input, filename: 'different.pdf' })).statusCode).toBe(409);
  const command = {
    token,
    vendorId,
    uploadId: upload.id,
    documentType: 'w9',
    expiresOn: null,
    clientRequestId: randomUUID(),
  };
  const submit = (body: object, revision = 0, as = vendor) =>
    call(context, 'POST', portal, {
      as,
      body,
      headers: { 'if-match': String(revision) },
    });
  expect((await submit({ ...command, documentType: 'insurance' })).statusCode).toBe(400);
  expect(
    (await submit({ ...command, documentType: 'insurance', expiresOn: '2000-01-01' })).statusCode,
  ).toBe(400);
  expect((await submit({ ...command, vendorId: randomUUID() })).statusCode).toBe(404);
  const pair = await Promise.all([submit(command), submit(command)]);
  expect(
    pair.map(({ statusCode }) => statusCode).sort(),
    pair.map(({ body }) => body).join('\n'),
  ).toEqual([200, 201]);
  const credential = pair[0]!.json();
  expect(pair[1]!.json()).toEqual(credential);
  expect(credential).toMatchObject({
    vendorId,
    revision: 1,
    documentType: 'w9',
    status: 'awaiting_review',
  });
  expect((await submit({ ...command, clientRequestId: randomUUID() }, 1)).statusCode).toBe(409);
  const list = await call(context, 'GET', directory, { as: buyer.owner });
  expect(list.json().items).toEqual([credential]);
  const buyerDownload = directory + '/' + credential.id + '/download';
  const download = await call(context, 'GET', buyerDownload, { as: buyer.owner });
  expect(download.statusCode, download.body).toBe(200);
  expect(download.headers['cache-control']).toBe('private, no-store');
  expect(download.rawPayload.equals(pdf)).toBe(true);
  expect((await call(context, 'GET', directory, { as: buyer.as('crew_manager') })).statusCode).toBe(
    403,
  );
  expect(
    (await call(context, 'GET', buyerDownload, { as: buyer.as('crew_manager') })).statusCode,
  ).toBe(403);
  expect((await call(context, 'GET', buyerDownload, { as: outsider.owner })).statusCode).toBe(404);
  const vendorDownload = await call(context, 'POST', portal + '/' + credential.id + '/download', {
    as: vendor,
    body: { token },
  });
  expect(vendorDownload.rawPayload.equals(pdf)).toBe(true);
  const tasks = await context.owner.client`
    select credential_id, assigned_to_user_id from enterprise_suite.vendor_compliance_review_tasks where vendor_id = ${vendorId}
  `;
  expect(tasks).toEqual([
    { credential_id: credential.id, assigned_to_user_id: buyer.owner.userId },
  ]);
  const events = await context.owner.client`
    select payload from public.domain_events where org_id = ${buyer.orgId} and event_type = ${event}
  `;
  expect(events).toHaveLength(1);
  expect(JSON.stringify(events)).not.toMatch(/base64|W-9|sha256|token|@/i);
  const workers = buildTaskList({
    platformDb: context.platformDb.db,
    mail: context.mail,
    mailer: createMailerClient(null),
    config: context.config,
  });
  await runOnce({
    connectionString: workerConnectionString(platformTestUrl()),
    taskList: { [event]: workers[event]! },
    noHandleSignals: true,
    logger: new Logger(() => () => {}),
    concurrency: 1,
  });
  const notified = await context.owner.client`
    select title from public.notifications where org_id = ${buyer.orgId} and dedupe_key like 'vendor.credential_submitted:%'
  `;
  expect(notified).toEqual([{ title: 'Vendor credential ready for review' }]);

  const key = vendorCredentialKey({ orgId: buyer.orgId, vendorId, id: upload.id });
  await context.storage.put(key, Buffer.from('Synthetic changed object'));
  expect((await call(context, 'GET', buyerDownload, { as: buyer.owner })).statusCode).toBe(503);
}, 180_000);

async function verifyDispatchLifecycle(scenario: 'passed' | 'failed' | 'partial') {
  const inspectionOutcome = scenario === 'failed' ? 'failed' : 'passed';
  const buyer = await createCompany(context, { roles: ['reviewer', 'crew_manager', 'admin'] });
  const foreign = await createCompany(context);
  for (const as of [buyer.owner, foreign.owner]) {
    const body = { enabled: true };
    expect((await call(context, 'PUT', '/v1/enterprise/status', { as, body })).statusCode).toBe(
      200,
    );
  }
  const template = await call(context, 'POST', '/v1/enterprise/bidding/scope-templates', {
    as: buyer.owner,
    headers: { 'if-match': '"0"' },
    body: {
      tradeId: null,
      trade: 'Utility design',
      name: 'Utility fixture',
      scope: 'Complete utility design scope.',
      reason: 'Approved the documented trade scope.',
      clientRequestId: randomUUID(),
    },
  });
  expect(template.statusCode, template.body).toBe(201);
  const secondTrade = await call(context, 'POST', '/v1/enterprise/bidding/scope-templates', {
    as: buyer.owner,
    headers: { 'if-match': '"0"' },
    body: {
      tradeId: null,
      trade: 'Utility review',
      name: 'Second utility fixture',
      scope: 'Verify the utility design deliverables.',
      reason: 'Approved the additional quality scope.',
      clientRequestId: randomUUID(),
    },
  });
  expect(secondTrade.statusCode, secondTrade.body).toBe(201);
  const approvedTrades = [template.json().tradeId, secondTrade.json().tradeId];
  const email = 'qualified-vendor@example.test';
  const invited = await call(context, 'POST', '/v1/enterprise/vendors/onboarding/invitations', {
    as: buyer.owner,
    body: {
      legalName: 'Utility Design Fixture',
      contactEmail: email,
      verificationReference: 'Verified company technical register',
      tradeIds: approvedTrades,
      clientRequestId: randomUUID(),
    },
  });
  expect(invited.statusCode, invited.body).toBe(201);
  const vendorId = invited.json().id;
  const token = onboardingToken(context.config.session.secret, {
    id: vendorId,
    orgId: buyer.orgId,
  });
  const applicant = await createUser(context, { email });
  const as = await signIn(context, applicant.userId, null);
  const portal = '/v1/portal/vendor/onboarding/' + vendorId;
  const open = await call(context, 'POST', portal + '/profile/open', { as, body: { token } });
  expect(open.statusCode, open.body).toBe(200);
  const region = open.json().regions.find((value: { code: string }) => value.code === 'US-TX');
  const profile = await call(context, 'POST', portal + '/profile', {
    as,
    headers: { 'if-match': '"0"' },
    body: {
      vendorId,
      token,
      legalName: 'Utility Design Fixture',
      contacts: [{ name: 'Test applicant', email, primary: true }],
      tradeIds: approvedTrades,
      regionIds: [region.id],
      clientRequestId: randomUUID(),
    },
  });
  expect(profile.statusCode, profile.body).toBe(201);
  const qualificationRevisionId = profile.json().id;
  const qualified = '/v1/enterprise/vendors/onboarding/' + vendorId + '/qualification';
  const command = {
    vendorId,
    qualificationRevisionId,
    decision: 'approved',
    note: 'Verified the exact current credential copies and approved trade scope.',
    riskDisposition: 'acceptable',
    riskReviewReference: 'Compliance desk reference QUAL-212',
    credentialIds: [] as string[],
    clientRequestId: randomUUID(),
  };
  const review = buyer.as('reviewer');
  const decide = (body: object, expected: number, actor = buyer.owner) =>
    call(context, 'POST', qualified, {
      as: actor,
      headers: { 'if-match': String(expected) },
      body,
    });
  expect((await decide(command, 0, review)).statusCode).toBe(403);
  expect((await decide(command, 0, buyer.as('crew_manager'))).statusCode).toBe(403);
  expect((await decide(command, 0, foreign.owner)).statusCode).toBe(404);
  expect((await decide(command, 0)).statusCode).toBe(400);
  const document = Buffer.from(pdfFromPages([{ width: 160, height: 210 }]));
  async function credential(
    documentType: 'insurance' | 'license',
    revision: number,
    expiresOn: string,
  ) {
    const data = await call(context, 'POST', portal + '/credentials/uploads', {
      as,
      body: {
        token,
        filename: documentType + '.pdf',
        contentBase64: document.toString('base64'),
        clientRequestId: randomUUID(),
      },
    });
    expect(data.statusCode, data.body).toBe(201);
    const sent = await call(context, 'POST', portal + '/credentials', {
      as,
      headers: { 'if-match': String(revision) },
      body: {
        token,
        vendorId,
        uploadId: data.json().id,
        documentType,
        expiresOn,
        clientRequestId: randomUUID(),
      },
    });
    expect(sent.statusCode, sent.body).toBe(201);
    return sent.json();
  }
  const oldInsurance = await credential('insurance', 0, '2099-12-01');
  expect((await decide({ ...command, credentialIds: [oldInsurance.id] }, 0)).statusCode).toBe(400);
  const license = await credential('license', 0, '2099-03-15');
  // Simulate the earlier insurance reaching expiry without changing the application's clock.
  await context.owner.client`
    update enterprise_suite.vendor_compliance_credentials set expires_on = '2000-01-01'
    where id = ${oldInsurance.id}
  `;
  expect(
    (await decide({ ...command, credentialIds: [oldInsurance.id, license.id] }, 0)).statusCode,
  ).toBe(400);
  const insurance = await credential('insurance', 1, '2099-12-03');
  expect(
    (await decide({ ...command, credentialIds: [oldInsurance.id, license.id] }, 0)).statusCode,
  ).toBe(412);
  expect(
    (
      await decide(
        { ...command, credentialIds: [insurance.id, license.id], riskDisposition: 'unacceptable' },
        0,
      )
    ).statusCode,
  ).toBe(400);
  await context.owner.client`
    insert into public.permission_overrides(org_id, membership_id, action, effect, granted_by_user_id)
    values (${buyer.orgId}, ${review.membershipId}, 'vendor_compliance:review', 'grant', ${buyer.owner.userId})
  `;
  const workspace = await call(context, 'GET', qualified, { as: review });
  expect(workspace.statusCode, workspace.body).toBe(200);
  expect(workspace.json()).toMatchObject({
    status: 'pending',
    revision: 0,
    profile: { id: qualificationRevisionId, revision: 1 },
    requiredCredentials: ['insurance', 'license'],
  });
  const approval = { ...command, credentialIds: [insurance.id, license.id] };
  const pair = await Promise.all([decide(approval, 0, review), decide(approval, 0, review)]);
  expect(
    pair.map(({ statusCode }) => statusCode).sort(),
    pair.map(({ body }) => body).join('\n'),
  ).toEqual([200, 201]);
  const receipt = pair[0]!.json();
  expect(pair[1]!.json()).toEqual(receipt);
  expect(receipt).toMatchObject({
    decision: 'approved',
    revision: 1,
    qualificationRevisionId,
    decidedByUserId: review.userId,
    reviewedCredentials: [
      {
        credentialId: insurance.id,
        uploadId: insurance.file.id,
        revision: 2,
        expiresOn: insurance.expiresOn,
        sha256: insurance.file.sha256,
      },
      {
        credentialId: license.id,
        uploadId: license.file.id,
        revision: 1,
        expiresOn: license.expiresOn,
        sha256: license.file.sha256,
      },
    ],
  });
  expect(receipt.nextReviewOn > workspace.json().effectiveOn).toBe(true);
  const expiryPolicy = '/v1/enterprise/vendors/expiry-warning-policy';
  const initialWarnings = await call(context, 'GET', expiryPolicy, { as: buyer.owner });
  expect(initialWarnings.statusCode, initialWarnings.body).toBe(200);
  expect(initialWarnings.json()).toMatchObject({
    inherited: true,
    enabled: true,
    revision: 0,
    scheduledCount: 8,
  });
  const alerts = initialWarnings.json().warnings;
  expect(
    alerts
      .filter((item: { credentialId: string }) => item.credentialId === license.id)
      .map(({ leadDays }: { leadDays: number }) => leadDays)
      .sort((a: number, b: number) => a - b),
  ).toEqual([7, 14, 30, 60]);
  const liveAlert = alerts.find(
    (item: { credentialId: string; leadDays: number }) =>
      item.credentialId === license.id && item.leadDays === 7,
  );
  const skippedAlert = alerts.find(
    (item: { credentialId: string; leadDays: number }) =>
      item.credentialId === license.id && item.leadDays === 14,
  );
  expect(liveAlert.scheduledAt).toBe('2099-03-08T14:00:00.000Z');
  const changePolicy = (body: object, revision: number, actor = buyer.owner) =>
    call(context, 'PUT', expiryPolicy, {
      as: actor,
      body,
      headers: { 'if-match': String(revision) },
    });
  const pause = {
    enabled: false,
    reason: 'Pause alert delivery during a controlled review.',
    clientRequestId: randomUUID(),
  };
  expect((await changePolicy(pause, 0, review)).statusCode).toBe(403);
  async function markDueAndProcess(id: string) {
    await context.owner.client`
      update enterprise_suite.vendor_credential_expiry_warnings
      set scheduled_at = now() - interval '1 minute' where id = ${id}
    `;
    await context.owner.client`
      select graphile_worker.add_job(
        'vendor.expiry_warning_due',
        json_build_object('eventId', id, 'orgId', org_id, 'warningId', aggregate_id),
        run_at := now() - interval '1 minute', job_key := 'vendor.expiry_warning_due:' || aggregate_id::text
      ) from public.domain_events
      where org_id = ${buyer.orgId} and event_type = 'vendor.expiry_warning_due' and aggregate_id = ${id}
    `;
    const worker = buildTaskList({
      platformDb: context.platformDb.db,
      mail: context.mail,
      mailer: createMailerClient(null),
      config: context.config,
    });
    const process = () =>
      runOnce({
        connectionString: workerConnectionString(platformTestUrl()),
        taskList: { 'vendor.expiry_warning_due': worker['vendor.expiry_warning_due']! },
        noHandleSignals: true,
        logger: new Logger(() => () => {}),
        concurrency: 1,
      });
    await process();
    await process();
  }
  await markDueAndProcess(liveAlert.id);
  const paused = await Promise.all([changePolicy(pause, 0), changePolicy(pause, 0)]);
  expect(
    paused.map(({ statusCode }) => statusCode).sort(),
    paused.map(({ body }) => body).join('\n'),
  ).toEqual([200, 201]);
  await markDueAndProcess(skippedAlert.id);
  const status = await call(context, 'GET', expiryPolicy, { as: buyer.owner });
  expect(status.json()).toMatchObject({
    enabled: false,
    revision: 1,
    scheduledCount: 6,
    warnings: expect.arrayContaining([
      expect.objectContaining({ id: liveAlert.id, status: 'delivered' }),
      expect.objectContaining({ id: skippedAlert.id, status: 'skipped' }),
    ]),
  });
  const warningNotices = await context.owner.client`
    select recipient_membership_id from public.notifications
    where org_id = ${buyer.orgId} and dedupe_key like 'vendor.expiry_warning_due:%'
  `;
  expect(warningNotices).toEqual([{ recipient_membership_id: review.membershipId }]);
  const resume = {
    enabled: true,
    reason: 'Resume the company expiry warning schedule.',
    clientRequestId: randomUUID(),
  };
  expect((await changePolicy(resume, 0)).statusCode).toBe(412);
  expect((await changePolicy(resume, 1)).statusCode).toBe(201);
  await reconcileVendorExpiryWarnings({
    platformDb: context.platformDb.db,
    mail: context.mail,
    mailer: createMailerClient(null),
    config: context.config,
  });
  const effectivePolicy = await call(context, 'GET', expiryPolicy, { as: buyer.owner });
  expect(effectivePolicy.json()).toMatchObject({ enabled: true, revision: 2, scheduledCount: 6 });

  expect(receipt.nextReviewOn < insurance.expiresOn).toBe(true);
  expect((await decide({ ...approval, clientRequestId: randomUUID() }, 0, review)).statusCode).toBe(
    412,
  );

  // Qualification approval makes the vendor invitable to reviewed RFQs under
  // the same vendorId, filled from the validated profile and credentials.
  const rfqVendors = await call(context, 'GET', '/v1/enterprise/bidding/vendors', {
    as: buyer.owner,
  });
  expect(rfqVendors.statusCode, rfqVendors.body).toBe(200);
  expect(rfqVendors.json().items).toEqual([
    expect.objectContaining({
      vendorId,
      revision: 1,
      name: 'Utility Design Fixture',
      recipientEmail: email,
      tradeIds: approvedTrades.toSorted(),
      regions: ['US-TX'],
      insuranceValidThrough: insurance.expiresOn,
      insuranceReviewReference: 'Reviewed insurance credential ' + insurance.id,
      invitationConsent: true,
      consentReference: 'Vendor onboarding invitation ' + vendorId,
    }),
  ]);

  const latestInsurance = await credential('insurance', 2, '2099-12-04');
  const latest = await call(context, 'GET', qualified, { as: review });
  expect(latest.json()).toMatchObject({ status: 'approved', history: [receipt] });
  expect(latest.json().credentials[0]).toMatchObject({ type: 'insurance', revision: 3 });
  const eventType = 'vendor.qualification_decided';
  const tasks = buildTaskList({
    platformDb: context.platformDb.db,
    mail: context.mail,
    mailer: createMailerClient(null),
    config: context.config,
  });
  await runOnce({
    connectionString: workerConnectionString(platformTestUrl()),
    taskList: { [eventType]: tasks[eventType]! },
    noHandleSignals: true,
    logger: new Logger(() => () => {}),
    concurrency: 1,
  });
  const events = await context.owner.client`
    select payload, status from public.domain_events where org_id = ${buyer.orgId} and event_type = ${eventType}
  `;
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ status: 'dispatched' });
  expect(JSON.stringify(events)).not.toMatch(/QUAL-212|sha256|token|@/i);

  const createProject = (name: string) =>
    call(context, 'POST', '/v1/enterprise/projects', {
      as: buyer.owner,
      body: { name, originalContractMinor: 125_000 },
    });
  const [project, hidden, summary] = await Promise.all([
    createProject('Approved vendor project'),
    createProject('Unassigned private project'),
    createProject('Summary only vendor project'),
  ]);
  for (const added of [project, hidden, summary]) expect(added.statusCode, added.body).toBe(201);
  const projectId = project.json().id;
  const hiddenId = hidden.json().id;
  const summaryId = summary.json().id;
  const assignments = (id: string) => '/v1/enterprise/projects/' + id + '/vendor-assignments';
  const ownerPolicy = {
    marketRegion: 'US-TX',
    acceptingAssignments: true,
    capacity: 1,
    managerMembershipId: review.membershipId,
    reason: 'Approved the service region and project vendor capacity.',
    clientRequestId: randomUUID(),
  };
  const policy = (id: string, body: object, revision: number) =>
    call(context, 'PUT', assignments(id) + '/policy', {
      as: buyer.owner,
      body,
      headers: { 'if-match': String(revision) },
    });
  const market = await policy(projectId, { ...ownerPolicy, marketRegion: 'US-WA' }, 0);
  expect(market.statusCode, market.body).toBe(201);
  expect(
    (
      await policy(
        hiddenId,
        { ...ownerPolicy, managerMembershipId: null, acceptingAssignments: false },
        0,
      )
    ).statusCode,
  ).toBe(201);
  expect((await policy(summaryId, ownerPolicy, 0)).statusCode).toBe(201);
  await context.owner.client`
    insert into public.permission_overrides(org_id, membership_id, action, effect, granted_by_user_id)
    values (${buyer.orgId}, ${review.membershipId}, 'vendor_assignment:manage', 'grant', ${buyer.owner.userId})
  `;
  const commandAssignment = {
    vendorId,
    projectId,
    tradeId: template.json().tradeId,
    scopeGrant: 'trade_scope',
    policyRevision: 1,
    qualificationDecisionId: receipt.id,
    assignmentReason: 'Vendor assigned to the approved utility design scope.',
    clientRequestId: randomUUID(),
  };
  const assign = (id: string, body: object, as = review) =>
    call(context, 'POST', assignments(id), { as, body });
  expect((await assign(projectId, commandAssignment, buyer.as('crew_manager'))).statusCode).toBe(
    403,
  );
  expect((await assign(hiddenId, { ...commandAssignment, projectId: hiddenId })).statusCode).toBe(
    404,
  );
  expect(
    (await assign(hiddenId, { ...commandAssignment, projectId: hiddenId }, buyer.owner)).statusCode,
  ).toBe(409);
  expect((await assign(projectId, commandAssignment)).statusCode).toBe(400);
  expect(
    (await policy(projectId, { ...ownerPolicy, clientRequestId: randomUUID() }, 1)).statusCode,
  ).toBe(201);
  expect((await assign(projectId, commandAssignment)).statusCode).toBe(412);
  const currentAssignment = {
    ...commandAssignment,
    policyRevision: 2,
    clientRequestId: randomUUID(),
  };
  const parallel = await Promise.all([
    assign(projectId, currentAssignment),
    assign(projectId, currentAssignment),
  ]);
  expect(
    parallel.map(({ statusCode }) => statusCode).sort(),
    parallel.map(({ body }) => body).join('\n'),
  ).toEqual([200, 201]);
  const assigned = parallel[0]!.json();
  expect(parallel[1]!.json()).toEqual(assigned);
  expect(assigned).toMatchObject({
    vendorId,
    projectId,
    qualificationDecisionId: receipt.id,
    scopeGrant: 'trade_scope',
    approvedTradeScope: 'Complete utility design scope.',
    vendorLegalName: 'Utility Design Fixture',
  });
  expect(
    (await assign(projectId, { ...currentAssignment, clientRequestId: randomUUID() })).statusCode,
  ).toBe(409);
  const atCapacity = await assign(projectId, {
    ...currentAssignment,
    tradeId: secondTrade.json().tradeId,
    clientRequestId: randomUUID(),
  });
  expect(atCapacity.statusCode).toBe(409);
  expect(atCapacity.body).toContain('capacity');
  const summaryGrant = await assign(summaryId, {
    ...commandAssignment,
    projectId: summaryId,
    scopeGrant: 'project_summary',
    clientRequestId: randomUUID(),
  });
  expect(summaryGrant.statusCode, summaryGrant.body).toBe(201);
  const portalProjectPath = '/v1/portal/vendor/profiles/' + vendorId + '/projects';
  const granted = await call(context, 'GET', portalProjectPath, { as });
  expect(granted.statusCode, granted.body).toBe(200);
  expect(granted.json().items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        projectId,
        scopeGrant: 'trade_scope',
        approvedTradeScope: 'Complete utility design scope.',
      }),
      expect.objectContaining({
        projectId: summaryId,
        scopeGrant: 'project_summary',
        approvedTradeScope: null,
      }),
    ]),
  );
  expect(granted.json().items).toHaveLength(2);
  expect(JSON.stringify(granted.json())).not.toMatch(
    /Unassigned private project|125000|private project|assignmentReason|qualificationDecisionId/,
  );
  expect((await call(context, 'GET', portalProjectPath, { as: foreign.owner })).statusCode).toBe(
    404,
  );
  const internalRecords = '/v1/enterprise/projects/' + projectId + '/records';
  expect((await call(context, 'GET', internalRecords, { as: buyer.owner })).statusCode).toBe(200);
  expect((await call(context, 'GET', internalRecords, { as })).statusCode).toBe(403);
  const assignmentsEvent = 'vendor.project_assigned';
  await runOnce({
    connectionString: workerConnectionString(platformTestUrl()),
    taskList: { [assignmentsEvent]: tasks[assignmentsEvent]! },
    noHandleSignals: true,
    logger: new Logger(() => () => {}),
    concurrency: 1,
  });
  const assignedEvents = await context.owner.client`
    select status, payload from public.domain_events where org_id = ${buyer.orgId} and event_type = ${assignmentsEvent}
  `;
  expect(assignedEvents).toHaveLength(2);
  expect(assignedEvents.every(({ status }) => status === 'dispatched')).toBe(true);
  expect(JSON.stringify(assignedEvents)).not.toMatch(
    /Utility Design Fixture|private project|125000/,
  );

  // Advance the isolated fixture past the original invite and review date.
  await context.owner.client`
    update enterprise_suite.vendor_onboarding_invites
    set invited_at = now() - interval '8 days', expires_at = now() - interval '1 day'
    where id = ${vendorId}
  `;
  await context.owner.client`
    update enterprise_suite.vendor_qualification_decisions set next_review_on = '2000-01-01'
    where id = ${receipt.id}
  `;
  const directory = await call(context, 'GET', '/v1/portal/vendor/profiles', { as });
  expect(directory.statusCode, directory.body).toBe(200);
  expect(directory.json()).toEqual({
    items: [{ id: vendorId, legalName: 'Utility Design Fixture', company: buyer.displayName }],
  });
  const ownProfilePath = '/v1/portal/vendor/profiles/' + vendorId;
  const ownProfile = await call(context, 'GET', ownProfilePath, { as });
  expect(ownProfile.statusCode, ownProfile.body).toBe(200);
  expect(ownProfile.json()).toMatchObject({
    vendorId,
    legalName: 'Utility Design Fixture',
    company: buyer.displayName,
    status: 'review_due',
    nextReviewOn: '2000-01-01',
    trades: approvedTrades.toSorted().map((id) => expect.objectContaining({ id })),
    regions: [expect.objectContaining({ code: 'US-TX' })],
  });
  expect(ownProfile.body).not.toMatch(
    /contactEmail|insuranceReviewReference|verificationReference|risk|contacts|requestHash|remediation/i,
  );
  expect((await call(context, 'GET', ownProfilePath, { as: foreign.owner })).statusCode).toBe(404);
  expect((await call(context, 'GET', ownProfilePath)).statusCode).toBe(401);
  const strangers = await call(context, 'GET', '/v1/portal/vendor/profiles', { as: foreign.owner });
  expect(strangers.json()).toEqual({ items: [] });
  expect(
    (await call(context, 'POST', portal + '/credentials/history', { as, body: { token } }))
      .statusCode,
  ).toBe(404);
  expect(
    (await call(context, 'POST', portal + '/credentials/history', { as: foreign.owner, body: {} }))
      .statusCode,
  ).toBe(404);
  const renewedFile = await call(context, 'POST', portal + '/credentials/uploads', {
    as,
    body: {
      filename: 'renewed-insurance.pdf',
      contentBase64: document.toString('base64'),
      clientRequestId: randomUUID(),
    },
  });
  expect(renewedFile.statusCode, renewedFile.body).toBe(201);
  const renewal = {
    vendorId,
    credentialId: latestInsurance.id,
    uploadId: renewedFile.json().id,
    documentType: 'insurance',
    expiresOn: '2099-12-12',
    clientRequestId: randomUUID(),
  };
  const renew = (body: object, actor = as) =>
    call(context, 'POST', portal + '/credentials/renewals', {
      as: actor,
      body,
      headers: { 'if-match': '"3"' },
    });
  expect((await renew(renewal, foreign.owner)).statusCode).toBe(404);
  expect((await renew({ ...renewal, credentialId: insurance.id })).statusCode).toBe(412);
  expect((await renew({ ...renewal, expiresOn: undefined })).statusCode).toBe(400);
  const replayed = await Promise.all([renew(renewal), renew(renewal)]);
  expect(
    replayed.map(({ statusCode }) => statusCode).sort(),
    replayed.map(({ body }) => body).join('\n'),
  ).toEqual([200, 201]);
  const replacement = replayed[0]!.json();
  expect(replayed[1]!.json()).toEqual(replacement);
  expect(replacement).toMatchObject({
    renewal: true,
    renewalOfId: latestInsurance.id,
    revision: 4,
    status: 'awaiting_review',
  });
  const history = await call(context, 'POST', portal + '/credentials/history', { as, body: {} });
  expect(history.json().items).toEqual(expect.arrayContaining([latestInsurance, replacement]));
  const stillDue = await call(context, 'GET', qualified, { as: review });
  expect(stillDue.json()).toMatchObject({
    status: 'review_due',
    history: [{ id: receipt.id, reviewedCredentials: receipt.reviewedCredentials }],
  });

  const requalified = await decide(
    {
      ...approval,
      credentialIds: [replacement.id, license.id],
      clientRequestId: randomUUID(),
    },
    1,
    review,
  );
  expect(requalified.statusCode, requalified.body).toBe(201);
  const newestDecision = requalified.json();

  const buyerRun = async (
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    expected: number,
    body?: object,
    revision?: number,
    actor = buyer.owner,
  ) => {
    const result = await call(context, method, path, {
      as: actor,
      body,
      headers: revision === undefined ? {} : { 'if-match': String(revision) },
    });
    expect(result.statusCode, result.body).toBe(expected);
    return result.json();
  };
  const enterpriseProject = '/v1/enterprise/projects/' + projectId;
  await buyerRun('POST', enterpriseProject + '/purchase-cost-codes', 201, {
    code: '27',
    label: 'Utilities',
  });
  const plan = await buyerRun('POST', enterpriseProject + '/documents', 201, {
    title: 'Suspension evidence project plans',
    category: 'plans',
    filename: 'verified-plan.pdf',
    contentBase64: document.toString('base64'),
    clientRequestId: randomUUID(),
  });
  await buyerRun(
    'POST',
    enterpriseProject + '/document-versions/' + plan.id + '/review',
    200,
    {
      decision: 'approved',
      note: 'Reviewed plan before issuing the RFQ.',
    },
    undefined,
    review,
  );
  const rfqOptions = await buyerRun('GET', enterpriseProject + '/reviewed-rfqs/options', 200);
  const rfq = await buyerRun('POST', enterpriseProject + '/reviewed-rfqs', 201, {
    title: 'Utilities RFQ before suspension',
    tradeId: template.json().tradeId,
    templateRevisionId: template.json().id,
    scope: 'Complete the approved utility work.',
    dueAt: '2099-01-01T18:00:00.000Z',
    autoRemind: false,
    planRevisionIds: [plan.id],
    costCodeIds: [rfqOptions.costCodes[0].id],
    clientRequestId: randomUUID(),
  });
  const rfqVendorsAfterApproval = await buyerRun('GET', '/v1/enterprise/bidding/vendors', 200);
  expect(rfqVendorsAfterApproval.items).toContainEqual(
    expect.objectContaining({ vendorId, recipientEmail: email, invitationConsent: true }),
  );
  const rfqPath = enterpriseProject + '/reviewed-rfqs/' + rfq.packageId;
  const candidates = {
    region: 'US-TX',
    vendorIds: [vendorId],
    clientRequestId: randomUUID(),
  };
  const invitedRfq = await buyerRun('POST', rfqPath + '/invitations', 201, candidates);
  const issued = await buyerRun(
    'POST',
    rfqPath + '/issue',
    201,
    {
      reason: 'Reviewed the frozen utility scope.',
      clientRequestId: randomUUID(),
    },
    rfq.packageRevision,
  );
  const delivery = await buyerRun(
    'POST',
    rfqPath + '/deliveries',
    201,
    {
      invitationIds: [invitedRfq.items[0].id],
      clientRequestId: randomUUID(),
    },
    issued.packageRevision,
  );
  const deliveryId = delivery.items[0].id;
  const privateToken = rfqAccessToken(context.config.session.secret, {
    orgId: buyer.orgId,
    projectId,
    packageId: rfq.packageId,
    issueId: issued.issue.id,
    invitationId: invitedRfq.items[0].id,
    id: deliveryId,
  });
  const quotePath = '/v1/portal/vendor/rfqs/' + deliveryId + '/responses';
  const quoteInput = {
    token: privateToken,
    expectedRevision: 0,
    currency: 'USD',
    lines: [
      {
        scopeCode: 'U1',
        label: 'Reviewed utility design',
        quantity: '2',
        unit: 'sq_ft',
        unitPriceMinor: 1000,
      },
    ],
    taxMinor: 0,
    leadTimeDays: 2,
    validUntil: '2099-02-01',
    inclusions: [],
    exclusions: [],
    attachments: [],
    clientRequestId: randomUUID(),
  };
  const postedQuote = await call(context, 'POST', quotePath, { body: quoteInput });
  expect(postedQuote.statusCode, postedQuote.body).toBe(201);
  const reviewSource = await buyerRun(
    'POST',
    rfqPath + '/responses/' + postedQuote.json().id + '/prepare-review',
    201,
    {
      expectedPackageRevision: issued.packageRevision,
      clientRequestId: randomUUID(),
    },
  );
  const historicalOrderId = randomUUID();
  const awardSource =
    scenario === 'partial'
      ? {
          awardId: randomUUID(),
          quoteRevisionId: reviewSource.quoteId,
          approvalId: randomUUID(),
          currency: 'USD',
          lines: [
            {
              scopeCode: 'UTIL',
              label: 'Marked conduit',
              unit: 'ft',
              quantity: '8',
              unitPriceMinor: '250',
              extendedMinor: '2000',
              costCode: '27',
            },
          ],
          baseMinor: '2000',
          taxMinor: '0',
          totalMinor: '2000',
        }
      : null;
  await context.owner.client`
    insert into enterprise_suite.purchase_orders
      (id, org_id, project_id, bid_package_id, quote_id, award_revision, title, scope, vendor_name,
       amount_minor, quote_valid_through, cost_code, delivery_address, status, issued_by_user_id,
       issued_at, created_by_user_id, award_source_snapshot)
    values (${historicalOrderId}, ${buyer.orgId}, ${projectId}, ${rfq.packageId}, ${reviewSource.quoteId},
       ${reviewSource.packageRevision}, 'Historical utility purchase', 'Install approved utilities',
       'Utility Design Fixture', 2000, '2099-02-01', '27', 'Isolated synthetic delivery site',
       'issued', ${buyer.owner.userId}, now(), ${buyer.owner.userId}, ${awardSource ? JSON.stringify(awardSource) : null}::text::jsonb)
  `;

  const communityId = randomUUID();
  const lotId = randomUUID();
  await context.owner
    .client`insert into public.land_communities (org_id, id, name) values (${buyer.orgId}, ${communityId}, 'Synthetic dispatch community')`;
  await context.owner
    .client`insert into public.land_lots (org_id, id, community_id, lot_number, status)
    values (${buyer.orgId}, ${lotId}, ${communityId}, '77', 'released')`;
  await context.owner.client`insert into public.land_houses (org_id, lot_id, address_line)
    values (${buyer.orgId}, ${lotId}, 'Isolated synthetic delivery site')`;
  const budgetPath = enterpriseProject + '/budget';
  const budget = await buyerRun(
    'POST',
    budgetPath,
    201,
    {
      currency: 'USD',
      effectiveOn: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
      clientRequestId: randomUUID(),
    },
    0,
  );
  const budgetRevision = await buyerRun(
    'POST',
    budgetPath + '/' + budget.id + '/lines',
    201,
    {
      costCodeId: rfqOptions.costCodes[0].id,
      description: 'Approved dispatch allowance',
      amountMinor: 500_000,
      currency: 'USD',
      unit: 'lump_sum',
      phase: 'Utilities',
      fundingSource: 'Synthetic base contract',
      clientRequestId: randomUUID(),
    },
    budget.revision,
  );
  const approvedBudget = await buyerRun(
    'POST',
    budgetPath + '/' + budget.id + '/approval',
    201,
    {
      reason: 'Approved the verified utility allowance for this project.',
      clientRequestId: randomUUID(),
    },
    budgetRevision.revision,
  );
  const dispatchPath = enterpriseProject + '/dispatch-drafts';
  const unrelatedContractor = await createUser(context, {
    email: 'unrelated-dispatch-contractor@example.test',
  });
  const unrelatedContractorSession = await signIn(context, unrelatedContractor.userId, null);
  for (const contractor of [as, unrelatedContractorSession]) {
    expect((await call(context, 'GET', dispatchPath, { as: contractor })).statusCode).toBe(403);
  }
  const dispatchSourceOptions = await call(context, 'GET', dispatchPath + '/options', {
    as: review,
  });
  expect(dispatchSourceOptions.statusCode, dispatchSourceOptions.body).toBe(200);
  expect(dispatchSourceOptions.json()).toMatchObject({
    assignments: [expect.objectContaining({ id: assigned.id, vendorId })],
    purchaseOrders: [expect.objectContaining({ id: historicalOrderId, vendorId })],
    lots: [expect.objectContaining({ id: lotId, lotNumber: '77' })],
    budget: {
      version: approvedBudget.revision,
      allocationMinor: '500000',
      committedMinor: '0',
      remainingMinor: '500000',
    },
    plans: [expect.objectContaining({ id: plan.id })],
  });
  const dispatchInput = {
    assignmentId: assigned.id,
    purchaseOrderId: historicalOrderId,
    purchaseOrderRevision: 1,
    lotId,
    requestedStartAt: new Date(Date.now() + 86_400_000).toISOString(),
    requestedEndAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
    planRevisionIds: [plan.id],
    siteContact: { name: 'Synthetic site superintendent', phone: '555-0101' },
    safetyInstructions: 'Check in with the site superintendent before unloading.',
    clientRequestId: randomUUID(),
  };
  expect(
    (
      await call(context, 'POST', dispatchPath, {
        as: buyer.as('crew_manager'),
        body: dispatchInput,
      })
    ).statusCode,
  ).toBe(403);
  expect((await call(context, 'GET', dispatchPath, { as: foreign.owner })).statusCode).toBe(404);
  expect(
    (
      await call(context, 'POST', dispatchPath, {
        as: review,
        body: { ...dispatchInput, purchaseOrderRevision: 2 },
      })
    ).statusCode,
  ).toBe(412);
  expect(
    (
      await call(context, 'POST', dispatchPath, {
        as: review,
        body: { ...dispatchInput, requestedEndAt: '2100-01-01T15:00:00Z' },
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await call(context, 'POST', dispatchPath, {
        as: review,
        body: { ...dispatchInput, planRevisionIds: [randomUUID()] },
      })
    ).statusCode,
  ).toBe(400);
  const startDraft = () => call(context, 'POST', dispatchPath, { as: review, body: dispatchInput });
  const drafted = await Promise.all([startDraft(), startDraft()]);
  expect(
    drafted.map(({ statusCode }) => statusCode).sort(),
    drafted.map(({ body }) => body).join(' '),
  ).toEqual([200, 201]);
  const savedDraft = drafted[0]!.json();
  expect(savedDraft).toEqual(drafted[1]!.json());
  expect(savedDraft).toMatchObject({
    status: 'draft',
    revision: 1,
    snapshot: {
      recipientEmail: email,
      purchaseOrder: expect.objectContaining({ id: historicalOrderId, revision: 1 }),
      lot: { id: lotId, lotNumber: '77', address: 'Isolated synthetic delivery site' },
      plans: [expect.objectContaining({ id: plan.id, revision: 1 })],
    },
  });
  const draftRevision = {
    ...dispatchInput,
    safetyInstructions: 'Use the designated utility access gate.',
    clientRequestId: randomUUID(),
  };
  const editDraft = (version: number, body = draftRevision) =>
    call(context, 'POST', dispatchPath + '/' + savedDraft.draftId, {
      as: review,
      body,
      headers: { 'if-match': String(version) },
    });
  expect((await editDraft(0)).statusCode).toBe(412);
  const revisedDraft = await editDraft(1);
  expect(revisedDraft.statusCode, revisedDraft.body).toBe(201);
  expect(revisedDraft.json()).toMatchObject({
    draftId: savedDraft.draftId,
    revision: 2,
    snapshot: { safetyInstructions: draftRevision.safetyInstructions },
  });
  expect((await call(context, 'GET', dispatchPath, { as: review })).json()).toEqual({
    items: [revisedDraft.json()],
  });
  expect(
    await context.owner
      .client`select 1 from public.domain_events where org_id = ${buyer.orgId} and aggregate_id = ${savedDraft.draftId}`,
  ).toEqual([]);
  const previewPath = `${dispatchPath}/${savedDraft.draftId}/revisions/1/preview`;
  const emailPreview = await call(context, 'GET', previewPath, { as: review });
  expect(emailPreview.statusCode, emailPreview.body).toBe(200);
  expect(emailPreview.json()).toMatchObject({
    recipientEmail: email,
    revision: 1,
    compensation: { amountMinor: 2000, currency: 'USD' },
    attachments: [expect.objectContaining({ id: plan.id, revision: 1 })],
  });
  expect(emailPreview.json().body).toContain(dispatchInput.safetyInstructions);
  expect(emailPreview.body).not.toContain(draftRevision.safetyInstructions);
  expect(emailPreview.body).not.toMatch(/budget|committedMinor|margin|500000/);
  const noPrice = await call(context, 'GET', previewPath + '?includeCompensation=false', {
    as: review,
  });
  expect(noPrice.json().compensation).toBeNull();
  expect(noPrice.json().body).not.toContain('Contractor compensation');
  const [workOrderPdf, workOrderPdfReplay] = await Promise.all([
    call(context, 'GET', previewPath + '.pdf', { as: review }),
    call(context, 'GET', previewPath + '.pdf', { as: review }),
  ]);
  expect(workOrderPdf.statusCode).toBe(200);
  expect(workOrderPdf.headers['content-type']).toContain('application/pdf');
  expect(workOrderPdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  expect(workOrderPdf.headers['x-content-sha256']).toMatch(/^[a-f0-9]{64}$/);
  expect(workOrderPdfReplay.headers['x-content-sha256']).toBe(
    workOrderPdf.headers['x-content-sha256'],
  );
  expect((await call(context, 'GET', previewPath, { as: foreign.owner })).statusCode).toBe(404);
  expect(
    await context.owner
      .client`select 1 from public.domain_events where org_id = ${buyer.orgId} and aggregate_id = ${savedDraft.draftId}`,
  ).toEqual([]);

  const policyPath = '/v1/enterprise/dispatch-approval-policy';
  const policyChange = {
    separateSpendAboveMinor: 1000,
    reason: 'A separate owner must confirm commitments over the fixture threshold.',
  };
  await buyerRun('PUT', policyPath, 403, policyChange, 0, review);
  await buyerRun('PUT', policyPath, 201, policyChange, 0);
  await buyerRun('PUT', policyPath, 200, policyChange, 0);
  const policyHistory = await buyerRun('GET', policyPath, 200);
  expect(policyHistory.revisions).toMatchObject([{ ...policyChange, revision: 1 }]);
  expect(
    (await buyerRun('GET', policyPath, 200, undefined, undefined, foreign.owner)).revisions,
  ).toEqual([]);

  const approvalPath = (revision: number) =>
    dispatchPath + '/' + savedDraft.draftId + '/revisions/' + revision + '/approval';
  const siteChecklist = await buyerRun('POST', '/v1/pm/checklist-templates', 201, {
    name: 'Fixture work-order checklist',
    kind: 'quality',
    items: [{ label: 'Check marked utility area', required: true }],
  });
  const approvalInput = {
    clientRequestId: randomUUID(),
    includeCompensation: false,
    completionChecklist: { templateId: siteChecklist.id, revision: siteChecklist.revision },
  };
  const requester = (revision: number) =>
    call(context, 'POST', approvalPath(revision), {
      as: review,
      body: approvalInput,
    });
  expect((await requester(1)).statusCode).toBe(409);
  expect((await requester(2)).statusCode).toBe(409);

  // The historical purchase fixture was inserted as already issued. Restore its matching
  // opening commitment without editing the immutable order.
  const commitmentId = randomUUID();
  await context.owner.client.begin(async (tx) => {
    await tx`insert into enterprise_suite.purchase_commitment_revisions
      (id, org_id, project_id, order_id, kind, base_version, total_minor, reason, requested_by_user_id)
      values (${commitmentId}, ${buyer.orgId}, ${projectId}, ${historicalOrderId},
        'issuance', 0, 2000, 'Fixture opening commitment', ${buyer.owner.userId})`;
    await tx`insert into enterprise_suite.purchase_commitment_allocations
      (org_id, project_id, order_id, revision_id, cost_code_id, prior_minor, revised_minor)
      select org_id, project_id, ${historicalOrderId}, ${commitmentId}, id, 0, 2000
      from enterprise_suite.purchase_cost_codes
      where org_id = ${buyer.orgId} and project_id = ${projectId} and code = '27'`;
    await tx`insert into enterprise_suite.purchase_commitment_decisions
      (org_id, project_id, order_id, revision_id, outcome, activated_version, reason, decided_by_user_id)
      values (${buyer.orgId}, ${projectId}, ${historicalOrderId}, ${commitmentId},
       'approved', 1, 'Fixture opening commitment', ${buyer.owner.userId})`;
  });
  const staleChecklist = await call(context, 'POST', approvalPath(2), {
    as: review,
    body: {
      ...approvalInput,
      completionChecklist: {
        ...approvalInput.completionChecklist,
        revision: siteChecklist.revision + 1,
      },
    },
  });
  expect(staleChecklist.statusCode).toBe(412);
  const requested = await Promise.all([requester(2), requester(2)]);
  expect(
    requested.map(({ statusCode }) => statusCode).sort(),
    requested.map(({ body }) => body).join(' '),
  ).toEqual([200, 201]);
  const requestReceipt = requested[0]!.json();
  expect(requestReceipt).toEqual(requested[1]!.json());
  expect(requestReceipt).toMatchObject({
    draftRevision: 2,
    requiresSpendApproval: true,
    completionChecklist: {
      templateId: siteChecklist.id,
      items: [{ itemNumber: 1, label: 'Check marked utility area', required: true }],
    },
    status: 'pending_work_order',
    includeCompensation: false,
    amountMinor: 2000,
    currency: 'USD',
    budget: { version: approvedBudget.revision, committedMinor: '2000', remainingMinor: '498000' },
    canDecide: false,
  });
  const decisionPath = approvalPath(2) + '/decisions';
  const firstDecision = {
    step: 'work_order',
    outcome: 'approved',
    reason: 'Confirmed the exact utility scope, dollar amount and dates.',
    clientRequestId: randomUUID(),
  };
  await buyerRun('POST', decisionPath, 403, firstDecision, undefined, review);
  expect(
    (await buyerRun('POST', decisionPath, 201, firstDecision, undefined, buyer.as('admin'))).status,
  ).toBe('pending_spend');
  expect(
    (await buyerRun('POST', decisionPath, 200, firstDecision, undefined, buyer.as('admin'))).status,
  ).toBe('pending_spend');
  const spend = { ...firstDecision, step: 'spend', clientRequestId: randomUUID() };
  await buyerRun('POST', decisionPath, 403, spend, undefined, buyer.as('admin'));
  expect((await buyerRun('POST', decisionPath, 201, spend)).status).toBe('approved');
  await buyerRun('GET', approvalPath(2), 404, undefined, undefined, foreign.owner);
  await buyerRun(
    'GET',
    approvalPath(2) + '/artifact.pdf',
    404,
    undefined,
    undefined,
    foreign.owner,
  );
  for (const contractor of [as, unrelatedContractorSession]) {
    expect((await call(context, 'GET', approvalPath(2), { as: contractor })).statusCode).toBe(403);
    expect(
      (await call(context, 'GET', approvalPath(2) + '/artifact.pdf', { as: contractor }))
        .statusCode,
    ).toBe(403);
  }
  const artifact = await call(context, 'GET', approvalPath(2) + '/artifact.pdf', { as: review });
  expect(artifact.statusCode).toBe(200);
  expect(artifact.headers['x-content-sha256']).toBe(requestReceipt.pdfSha256);
  expect(artifact.rawPayload.subarray(0, 4).toString()).toBe('%PDF');

  const issuePath = approvalPath(2).replace(/\/approval$/, '/issue');
  expect((await call(context, 'GET', issuePath, { as: foreign.owner })).statusCode).toBe(404);
  const emptySend = await buyerRun('GET', issuePath, 200);
  expect(emptySend).toMatchObject({ draftRevision: 2, recipients: [], receipt: null });
  const dispatchCompany = await createOrg(context, {
    ownerUserId: applicant.userId,
    displayName: 'Contractor dispatch fixture',
  });
  const dispatchRecipient = await signIn(context, applicant.userId, dispatchCompany.orgId);
  const projectConnection = randomUUID();
  const mirrorConnection = randomUUID();
  const deliveryPair = randomUUID();
  await context.owner.client`
    insert into public.company_connections
      (id, org_id, partner_org_id, pair_key, partner_display_name, partner_slug, direction, status, scopes)
    values
      (${projectConnection}, ${buyer.orgId}, ${dispatchCompany.orgId}, ${deliveryPair}, ${dispatchCompany.displayName},
        ${'test-' + dispatchCompany.orgId}, 'outgoing', 'active', '{projects}'),
      (${mirrorConnection}, ${dispatchCompany.orgId}, ${buyer.orgId}, ${deliveryPair}, ${buyer.displayName},
        ${'test-' + buyer.orgId}, 'incoming', 'active', '{projects}')
  `;
  const sendPreview = await buyerRun('GET', issuePath, 200);
  expect(sendPreview).toMatchObject({
    purchaseOrderId: historicalOrderId,
    address: 'Isolated synthetic delivery site',
    files: ['verified-plan.pdf · Revision 1'],
    recipients: [{ connectionId: projectConnection, maskedEmail: 'q•••@example.test' }],
  });
  expect(JSON.stringify(sendPreview)).not.toContain(email);
  const sendBody = {
    connectionId: projectConnection,
    templateRevision: sendPreview.templateRevision,
  };
  const idempotencyKey = randomUUID();
  const sendJob = (key: string, body = sendBody) =>
    call(context, 'POST', issuePath, {
      as: review,
      body,
      headers: { 'idempotency-key': key },
    });
  expect(
    (await sendJob(randomUUID(), { ...sendBody, connectionId: randomUUID() })).statusCode,
  ).toBe(409);
  const issuedDispatch = await Promise.all([sendJob(idempotencyKey), sendJob(idempotencyKey)]);
  expect(
    issuedDispatch.map(({ statusCode }) => statusCode).sort(),
    issuedDispatch.map(({ body }) => body).join(' '),
  ).toEqual([200, 201]);
  const issuedItem = issuedDispatch[0]!.json();
  expect(issuedItem).toEqual(issuedDispatch[1]!.json());
  expect(issuedItem).toMatchObject({
    draftRevision: 2,
    delivery: 'queued',
    purchaseOrderId: historicalOrderId,
    attempt: 1,
  });
  expect((await sendJob(randomUUID())).statusCode).toBe(409);
  expect((await sendJob(idempotencyKey, { ...sendBody, templateRevision: 2 })).statusCode).toBe(
    409,
  );
  const [offer] = await context.owner.client`
    select id from enterprise_suite.dispatch_offer_grants where org_id = ${buyer.orgId}
      and project_id = ${projectId} and batch_id = ${issuedItem.batchId}
  `;
  const inboxPath = '/v1/portal/vendor/dispatch';
  const inboxBefore = await call(context, 'GET', inboxPath, { as: dispatchRecipient });
  expect(inboxBefore.statusCode, inboxBefore.body).toBe(200);
  expect(inboxBefore.json().items).toMatchObject([
    {
      offerId: offer!.id,
      draftId: savedDraft.draftId,
      revision: 2,
      status: 'awaiting_response',
      builderName: buyer.displayName,
    },
  ]);
  expect(inboxBefore.body).not.toMatch(/example.test|Isolated synthetic delivery site/);
  expect(
    (await buyerRun('GET', inboxPath, 200, undefined, undefined, foreign.owner)).items,
  ).toEqual([]);
  expect(
    (await call(context, 'GET', inboxPath, { as: unrelatedContractorSession })).statusCode,
  ).toBe(403);
  const dispatchPortal = '/v1/portal/vendor/dispatch/' + offer!.id;
  const openedOffer = await call(context, 'GET', dispatchPortal, { as: dispatchRecipient });
  expect(openedOffer.statusCode, openedOffer.body).toBe(200);
  expect(openedOffer.json()).toMatchObject({
    draftId: savedDraft.draftId,
    revision: 2,
    compensation: null,
  });
  expect(openedOffer.body).not.toContain(email);
  expect((await call(context, 'GET', dispatchPortal, { as: foreign.owner })).statusCode).toBe(404);
  expect(
    (await call(context, 'GET', dispatchPortal, { as: unrelatedContractorSession })).statusCode,
  ).toBe(403);
  expect((await call(context, 'GET', dispatchPortal)).statusCode).toBe(401);
  const respondToOffer = (body: object, actor = dispatchRecipient) =>
    call(context, 'POST', dispatchPortal + '/response', { as: actor, body });
  const acceptOffer = {
    decision: 'accepted',
    acknowledgedScope: true,
    acknowledgedSchedule: true,
    acknowledgedCompensation: true,
    clientRequestId: randomUUID(),
  };
  expect((await respondToOffer({ ...acceptOffer, acknowledgedSchedule: false })).statusCode).toBe(
    400,
  );
  expect((await respondToOffer(acceptOffer, unrelatedContractorSession)).statusCode).toBe(403);
  const responses = await Promise.all([respondToOffer(acceptOffer), respondToOffer(acceptOffer)]);
  expect(
    responses.map(({ statusCode }) => statusCode).sort(),
    responses.map(({ body }) => body).join(' '),
  ).toEqual([200, 201]);
  expect(responses[0]!.json()).toEqual(responses[1]!.json());
  expect(responses[0]!.json()).toMatchObject({
    offerId: offer!.id,
    draftRevision: 2,
    decision: 'accepted',
    reason: null,
  });
  expect(
    (
      await respondToOffer({
        decision: 'declined',
        reason: 'Dates are unavailable.',
        clientRequestId: randomUUID(),
      })
    ).statusCode,
  ).toBe(409);
  expect((await buyerRun('GET', issuePath, 200)).receipt.contractorResponse).toEqual(
    responses[0]!.json(),
  );
  const inboxAfter = await call(context, 'GET', inboxPath, { as: dispatchRecipient });
  expect(inboxAfter.json().items).toMatchObject([{ offerId: offer!.id, status: 'accepted' }]);
  const crewPath = dispatchPortal + '/crew-schedule';
  const openCrewId = randomUUID();
  const bookedCrewId = randomUUID();
  const wrongCrewId = randomUUID();
  const existingJobId = randomUUID();
  await context.owner.client.begin(async (tx) => {
    await tx`
      insert into public.crews (id, org_id, name, trade) values
        (${openCrewId}, ${dispatchCompany.orgId}, 'Available fixture crew', 'general'),
        (${bookedCrewId}, ${dispatchCompany.orgId}, 'Booked fixture crew', 'general'),
        (${wrongCrewId}, ${foreign.orgId}, 'Unrelated company crew', 'general')
    `;
    await tx`
      insert into public.crew_members (org_id, crew_id, membership_id, display_name)
      values (${dispatchCompany.orgId}, ${openCrewId}, ${dispatchCompany.ownerMembershipId}, 'Crew member fixture')
    `;

    await tx`
      insert into public.jobs (id, org_id, number, title, product_line, stage_key)
      values (${existingJobId}, ${dispatchCompany.orgId}, 'fixture-schedule', 'Private Contractor Booking', 'roof', 'new')
    `;
    await tx`
      insert into public.schedules (org_id, job_id, crew_id, status, starts_at, ends_at)
      values (${dispatchCompany.orgId}, ${existingJobId}, ${bookedCrewId}, 'confirmed',
        ${dispatchInput.requestedStartAt}, ${dispatchInput.requestedEndAt})
    `;
  });
  const crewSchedule = await call(context, 'GET', crewPath, { as: dispatchRecipient });
  expect(crewSchedule.statusCode, crewSchedule.body).toBe(200);
  expect(crewSchedule.json()).toMatchObject({
    reservation: null,
    crews: [
      { id: openCrewId, conflicts: [] },
      {
        id: bookedCrewId,
        conflicts: [
          {
            startsAt: dispatchInput.requestedStartAt,
            endsAt: dispatchInput.requestedEndAt,
          },
        ],
      },
    ],
  });
  expect(crewSchedule.body).not.toMatch(/Private Contractor Booking|Unrelated company crew/);
  const dispatcher = await createUser(context, { email: 'dispatch-crew-manager@example.test' });
  await addMember(context, {
    orgId: dispatchCompany.orgId,
    userId: dispatcher.userId,
    role: 'crew_manager',
  });
  const dispatcherSession = await signIn(context, dispatcher.userId, dispatchCompany.orgId);
  expect((await call(context, 'GET', dispatchPortal, { as: dispatcherSession })).statusCode).toBe(
    404,
  );
  expect((await call(context, 'GET', crewPath, { as: dispatcherSession })).statusCode).toBe(200);
  const confirmCrew = (crewId: string, clientRequestId = randomUUID()) =>
    call(context, 'POST', crewPath, {
      as: dispatcherSession,
      body: { crewId, notes: null, clientRequestId },
    });
  const crewConflict = await confirmCrew(bookedCrewId);
  expect(crewConflict.statusCode).toBe(409);
  expect(crewConflict.body).toContain(dispatchInput.requestedStartAt);
  expect(crewConflict.body).not.toContain('Private Contractor Booking');
  expect((await confirmCrew(wrongCrewId)).statusCode).toBe(404);
  const crewRequestId = randomUUID();
  const confirmedCrew = await Promise.all([
    confirmCrew(openCrewId, crewRequestId),
    confirmCrew(openCrewId, crewRequestId),
  ]);
  expect(
    confirmedCrew.map(({ statusCode }) => statusCode).sort(),
    confirmedCrew.map(({ body }) => body).join(' '),
  ).toEqual([200, 201]);
  expect(confirmedCrew[0]!.json()).toEqual(confirmedCrew[1]!.json());
  expect(confirmedCrew[0]!.json()).toMatchObject({
    crewId: openCrewId,
    scheduleRevision: 1,
    startsAt: dispatchInput.requestedStartAt,
    endsAt: dispatchInput.requestedEndAt,
  });
  expect((await call(context, 'GET', crewPath, { as: foreign.owner })).statusCode).toBe(404);
  expect((await buyerRun('GET', issuePath, 200)).receipt.contractorSchedule).toEqual({
    crewName: 'Available fixture crew',
    startsAt: dispatchInput.requestedStartAt,
    endsAt: dispatchInput.requestedEndAt,
  });

  const builderSchedulePath = enterpriseProject + '/dispatch-schedule';
  expect((await buyerRun('GET', builderSchedulePath, 200)).items).toEqual([
    {
      reservationId: confirmedCrew[0]!.json().id,
      draftId: savedDraft.draftId,
      draftRevision: 2,
      scheduleRevision: 1,
      crewName: 'Available fixture crew',
      startsAt: dispatchInput.requestedStartAt,
      endsAt: dispatchInput.requestedEndAt,
    },
  ]);
  expect((await call(context, 'GET', builderSchedulePath, { as: foreign.owner })).statusCode).toBe(
    404,
  );
  const workTodayPath =
    '/v1/portal/vendor/dispatch-field/today?date=' + dispatchInput.requestedStartAt.slice(0, 10);
  const workToday = await call(context, 'GET', workTodayPath, { as: dispatchRecipient });
  expect(workToday.statusCode, workToday.body).toBe(200);
  expect(workToday.json().items).toMatchObject([
    {
      reservationId: confirmedCrew[0]!.json().id,
      crewName: 'Available fixture crew',
      builderName: buyer.displayName,
      draftRevision: 2,
      address: 'Isolated synthetic delivery site',
    },
  ]);
  expect(workToday.body).not.toMatch(/compensation|recipientEmail|budget|approval/i);
  expect(
    (await call(context, 'GET', workTodayPath, { as: dispatcherSession })).json().items,
  ).toEqual([]);
  expect(
    (await buyerRun('GET', workTodayPath, 200, undefined, undefined, foreign.owner)).items,
  ).toEqual([]);
  const taskPath = '/v1/portal/vendor/dispatch-field/' + confirmedCrew[0]!.json().id + '/actions';
  expect((await call(context, 'GET', taskPath, { as: dispatcherSession })).statusCode).toBe(404);
  expect((await call(context, 'GET', taskPath, { as: dispatchRecipient })).json()).toEqual({
    revision: 0,
    status: 'not_started',
    items: [],
  });
  const fieldUpdate = (body: object, revision: number) =>
    call(context, 'POST', taskPath, {
      as: dispatchRecipient,
      body,
      headers: { 'if-match': String(revision) },
    });
  const fieldMeta = {
    actorUserId: applicant.userId,
    contractorOrgId: dispatchCompany.orgId,
    deviceRecordedAt: '2025-01-01T09:30:00.000Z',
  };
  const noteUpdate = {
    ...fieldMeta,
    action: 'add_note',
    note: 'Verified the marked work area.',
    clientRequestId: randomUUID(),
  };
  expect((await fieldUpdate(noteUpdate, 0)).statusCode).toBe(409);
  const startWork = { ...fieldMeta, action: 'start', clientRequestId: randomUUID() };
  expect((await fieldUpdate({ ...startWork, actorUserId: dispatcher.userId }, 0)).statusCode).toBe(
    403,
  );
  const startResults = await Promise.all([fieldUpdate(startWork, 0), fieldUpdate(startWork, 0)]);
  expect(
    startResults.map(({ statusCode }) => statusCode).sort(),
    startResults.map(({ body }) => body).join(' '),
  ).toEqual([200, 201]);
  expect(startResults[0]!.json()).toEqual(startResults[1]!.json());
  expect(startResults[0]!.json()).toMatchObject({
    revision: 1,
    status: 'in_progress',
    deviceRecordedAt: fieldMeta.deviceRecordedAt,
  });
  expect(startResults[0]!.json().recordedAt).not.toBe(fieldMeta.deviceRecordedAt);
  expect((await fieldUpdate(noteUpdate, 0)).statusCode).toBe(412);
  expect((await fieldUpdate(noteUpdate, 1)).statusCode).toBe(201);
  const completionPath = taskPath.replace(/\/actions$/, '/completion');
  const photoIds: string[] = [];
  let uploadedPhoto: Record<string, unknown> | null = null;
  if (scenario === 'passed') {
    for (const actor of [buyer.owner, foreign.owner]) {
      await buyerRun(
        'PUT',
        '/v1/flags/enterprise.jobsite_media',
        200,
        { enabled: true, rolloutNote: 'Enable the private dispatch upload fixture.' },
        undefined,
        actor,
      );
    }
    const uploadPath = taskPath.replace(/\/actions$/, '/media/upload-sessions');
    const raw = randomBytes(640 * 640 * 3);
    const photo = await sharp(raw, { raw: { width: 640, height: 640, channels: 3 } })
      .png()
      .toBuffer();
    const manifest = {
      localCaptureId: randomUUID(),
      filename: 'dispatch-evidence.png',
      mimeType: 'image/png',
      byteSize: photo.length,
      sha256: sha256Hex(photo),
      capturedAt: '2025-01-01T09:35:00.000Z',
    };
    const startPhoto = (revision: number, actor = dispatchRecipient) =>
      call(context, 'POST', uploadPath, {
        as: actor,
        body: manifest,
        headers: { 'if-match': String(revision) },
      });
    expect((await startPhoto(2, dispatcherSession)).statusCode).toBe(404);
    expect((await startPhoto(1)).statusCode).toBe(412);
    const started = await startPhoto(2);
    expect(started.statusCode, started.body).toBe(201);
    expect(started.json()).toMatchObject({ receivedParts: [], totalParts: 2 });
    const sessionPath = uploadPath + '/' + started.json().id;
    const putPhotoPart = (index: number, revision: number) => {
      const bytes = photo.subarray(
        index * JOBSITE_PHOTO_CHUNK_BYTES,
        (index + 1) * JOBSITE_PHOTO_CHUNK_BYTES,
      );
      return call(context, 'PUT', sessionPath + '/parts/' + index, {
        as: dispatchRecipient,
        body: { sha256: sha256Hex(bytes), contentBase64: bytes.toString('base64') },
        headers: { 'if-match': String(revision) },
      });
    };
    const first = await putPhotoPart(0, 1);
    expect(first.statusCode, first.body).toBe(200);
    expect((await startPhoto(2)).json()).toMatchObject({ receivedParts: [0], revision: 2 });
    expect((await putPhotoPart(0, 1)).json()).toEqual(first.json());
    expect((await putPhotoPart(1, 1)).statusCode).toBe(412);
    expect((await putPhotoPart(1, 2)).statusCode).toBe(200);
    const finalize = { clientRequestId: randomUUID() };
    const finishPhoto = () =>
      call(context, 'POST', sessionPath + '/finalize', {
        as: dispatchRecipient,
        body: finalize,
        headers: { 'if-match': '3' },
      });
    const finished = await finishPhoto();
    expect(finished.statusCode, finished.body).toBe(201);
    expect(finished.json()).toMatchObject({
      id: started.json().id,
      projectId,
      sha256: manifest.sha256,
      capturedAt: manifest.capturedAt,
      scanState: 'pending',
    });
    expect((await finishPhoto()).json()).toEqual(finished.json());
    expect((await call(context, 'GET', sessionPath, { as: foreign.owner })).statusCode).toBe(404);
    const photoId = started.json().id;
    const pendingEvidence = await call(context, 'POST', completionPath, {
      as: dispatchRecipient,
      body: {
        ...fieldMeta,
        clientRequestId: randomUUID(),
        summary: 'Attempt to attach a photo before its scan.',
        answers: [{ itemNumber: 1, done: true }],
        photoIds: [photoId],
      },
      headers: { 'if-match': '2' },
    });
    expect(pendingEvidence.statusCode, pendingEvidence.body).toBe(400);
    const scanTask = 'enterprise_media.scan';
    const mediaTasks = buildTaskList({
      platformDb: context.platformDb.db,
      mail: context.mail,
      mailer: createMailerClient(null),
      config: context.config,
      jobsiteMedia: {
        storage: context.app.storage,
        scanner: {
          name: 'synthetic dispatch photo scanner',
          async scan() {
            return 'clean';
          },
        },
      },
    });
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      taskList: { [scanTask]: mediaTasks[scanTask]! },
      noHandleSignals: true,
      logger: new Logger(() => () => {}),
      concurrency: 1,
    });
    const available = await call(context, 'GET', completionPath, { as: dispatchRecipient });
    expect(available.json().availablePhotos).toMatchObject([
      {
        id: photoId,
        filename: manifest.filename,
        sha256: manifest.sha256,
        captureFieldRevision: 2,
        capturedAt: manifest.capturedAt,
      },
    ]);
    const originalPath = enterpriseProject + '/media/' + photoId + '/original';
    const original = await call(context, 'GET', originalPath, { as: buyer.owner });
    expect(original.statusCode, original.body).toBe(200);
    expect(original.rawPayload).toEqual(photo);
    expect((await call(context, 'GET', originalPath, { as: foreign.owner })).statusCode).toBe(404);
    photoIds.push(photoId);
    uploadedPhoto = available.json().availablePhotos[0];
  }
  const submissionInput = {
    ...fieldMeta,
    clientRequestId: randomUUID(),
    summary: 'Fixture work completed in the marked utility area.',
    photoIds,
    answers: [{ itemNumber: 1, done: true }],
  };
  const submitCompletion = (body: object, revision: number, actor = dispatchRecipient) =>
    call(context, 'POST', completionPath, {
      as: actor,
      body,
      headers: { 'if-match': String(revision) },
    });
  expect((await submitCompletion({ ...submissionInput, answers: [] }, 2)).statusCode).toBe(400);
  expect((await submitCompletion(submissionInput, 1)).statusCode).toBe(412);
  expect((await submitCompletion(submissionInput, 2, dispatcherSession)).statusCode).toBe(403);
  const completionResults = await Promise.all([
    submitCompletion(submissionInput, 2),
    submitCompletion(submissionInput, 2),
  ]);
  expect(
    completionResults.map(({ statusCode }) => statusCode).sort(),
    completionResults.map(({ body }) => body).join(' '),
  ).toEqual([200, 201]);
  expect(completionResults[0]!.json()).toEqual(completionResults[1]!.json());
  expect(completionResults[0]!.json()).toMatchObject({
    revision: 1,
    fieldRevision: 2,
    summary: submissionInput.summary,
    photos: uploadedPhoto ? [uploadedPhoto] : [],
    answers: [{ itemNumber: 1, label: 'Check marked utility area', required: true, done: true }],
  });
  const completionWorkspace = await call(context, 'GET', completionPath, { as: dispatchRecipient });
  expect(completionWorkspace.json()).toMatchObject({
    canSubmit: false,
    submission: completionResults[0]!.json(),
  });
  const queuePath = enterpriseProject + '/dispatch-completions';
  const submission = completionResults[0]!.json();
  const reviewPath = queuePath + '/' + submission.id + '/reviews';
  const builderDecision = {
    step: 'decision',
    outcome: 'accepted',
    findings: null,
    clientRequestId: randomUUID(),
  };
  const reviewQueue = await buyerRun('GET', queuePath, 200);
  expect(reviewQueue.items).toMatchObject([{ submission, status: 'submitted', correction: null }]);
  await buyerRun('GET', queuePath, 404, undefined, undefined, foreign.owner);
  await buyerRun('POST', reviewPath, 409, builderDecision);
  await buyerRun('POST', reviewPath, 403, builderDecision, undefined, review);
  const inspection = {
    step: 'inspection',
    outcome: inspectionOutcome,
    findings:
      inspectionOutcome === 'failed' ? 'Remove the obstruction from the access gate.' : null,
    clientRequestId: randomUUID(),
  };
  await buyerRun('POST', reviewPath, 400, { ...inspection, outcome: 'failed', findings: null });
  const firstInspection = await buyerRun('POST', reviewPath, 201, inspection);
  const replayedInspection = await buyerRun('POST', reviewPath, 200, inspection);
  expect(firstInspection).toEqual(replayedInspection);
  expect(firstInspection).toMatchObject({ status: 'inspection_' + inspectionOutcome, submission });
  const blockInput = {
    ...fieldMeta,
    action: 'block',
    note: 'The assigned access gate is locked.',
    clientRequestId: randomUUID(),
  };
  if (scenario === 'partial') {
    expect(firstInspection.quantityLines).toEqual([
      {
        scopeCode: 'UTIL',
        label: 'Marked conduit',
        unit: 'ft',
        quantity: '8',
        remainingQuantity: '8',
      },
    ]);
    const partialDecision = {
      ...builderDecision,
      outcome: 'partially_accepted',
      findings: 'Return to install the remaining conduit.',
      quantities: [{ scopeCode: 'UTIL', quantity: '3.125' }],
    };
    for (const invalid of [
      { scopeCode: 'OTHER', quantity: '1' },
      { scopeCode: 'UTIL', quantity: '0' },
      { scopeCode: 'UTIL', quantity: '8' },
      { scopeCode: 'UTIL', quantity: '8.000001' },
    ]) {
      await buyerRun('POST', reviewPath, 400, { ...partialDecision, quantities: [invalid] });
    }
    const accepted = await buyerRun('POST', reviewPath, 201, partialDecision);
    expect(accepted).toMatchObject({
      status: 'partially_accepted',
      correction: { findings: partialDecision.findings },
      quantityLines: [{ scopeCode: 'UTIL', remainingQuantity: '4.875' }],
      acceptedQuantities: [{ scopeCode: 'UTIL', quantity: '3.125000' }],
    });
    expect(await buyerRun('POST', reviewPath, 200, partialDecision)).toEqual(accepted);
    await buyerRun('POST', reviewPath, 409, {
      ...partialDecision,
      quantities: [{ scopeCode: 'UTIL', quantity: '3.126' }],
    });
    expect(
      (await call(context, 'GET', completionPath, { as: dispatchRecipient })).json(),
    ).toMatchObject({ reviewStatus: 'partially_accepted' });
    await buyerRun('POST', reviewPath, 201, {
      step: 'reopen',
      outcome: 'reopened',
      findings: 'Finish the remaining conduit.',
      clientRequestId: randomUUID(),
    });
    expect(
      (
        await fieldUpdate(
          {
            ...noteUpdate,
            note: 'Installed the remaining 4.875 feet.',
            clientRequestId: randomUUID(),
          },
          2,
        )
      ).statusCode,
    ).toBe(201);
    const resubmitted = await submitCompletion(
      { ...submissionInput, clientRequestId: randomUUID() },
      3,
    );
    expect(resubmitted.statusCode, resubmitted.body).toBe(201);
    const remainderReview = queuePath + '/' + resubmitted.json().id + '/reviews';
    await buyerRun('POST', remainderReview, 201, { ...inspection, clientRequestId: randomUUID() });
    const full = await buyerRun('POST', remainderReview, 201, {
      ...builderDecision,
      clientRequestId: randomUUID(),
    });
    expect(full).toMatchObject({
      status: 'accepted',
      quantityLines: [{ scopeCode: 'UTIL', remainingQuantity: '0' }],
      acceptedQuantities: [{ scopeCode: 'UTIL', quantity: '4.875000' }],
    });
    const measured = await context.owner.client`
      select sum(quantity)::text as quantity, count(*)::int as rows
      from enterprise_suite.dispatch_accepted_quantities
      where org_id = ${buyer.orgId} and project_id = ${projectId} and purchase_order_id = ${historicalOrderId}
    `;
    expect(measured).toEqual([{ quantity: '8.000000', rows: 2 }]);
  } else if (inspectionOutcome === 'passed') {
    const accepted = await buyerRun('POST', reviewPath, 201, builderDecision);
    expect(accepted).toMatchObject({ status: 'accepted', correction: null, canReview: false });
    expect(await buyerRun('POST', reviewPath, 200, builderDecision)).toEqual(accepted);
    expect(
      (await call(context, 'GET', completionPath, { as: dispatchRecipient })).json(),
    ).toMatchObject({ reviewStatus: 'accepted', submission });
    expect((await fieldUpdate(blockInput, 2)).statusCode).toBe(409);
    expect((await call(context, 'GET', taskPath, { as: dispatchRecipient })).json()).toMatchObject({
      revision: 2,
      items: [
        { revision: 2, action: 'add_note' },
        { revision: 1, action: 'start' },
      ],
    });
  } else {
    expect(firstInspection.correction).toMatchObject({ findings: inspection.findings });
    await buyerRun('POST', reviewPath, 409, builderDecision);
    const returned = await buyerRun('POST', reviewPath, 201, {
      ...builderDecision,
      outcome: 'correction_requested',
      findings: 'Return the work order to the crew.',
    });
    expect(returned).toMatchObject({
      status: 'correction_requested',
      correction: firstInspection.correction,
    });
    expect(
      (await call(context, 'GET', completionPath, { as: dispatchRecipient })).json(),
    ).toMatchObject({ reviewStatus: 'correction_requested', submission });
    const blockedWork = await fieldUpdate(blockInput, 2);
    expect(blockedWork.statusCode, blockedWork.body).toBe(201);
    const task = await call(context, 'GET', taskPath, { as: dispatchRecipient });
    expect(task.json()).toMatchObject({
      revision: 3,
      status: 'blocked',
      items: [
        { revision: 3, action: 'block', status: 'blocked' },
        { revision: 2, action: 'add_note', note: noteUpdate.note },
        { revision: 1, action: 'start' },
      ],
    });
    const reopen = {
      step: 'reopen',
      outcome: 'reopened',
      findings: 'Clear the access gate and send updated completion evidence.',
      clientRequestId: randomUUID(),
    };
    await buyerRun('POST', reviewPath, 403, reopen, undefined, review);
    const reopened = await buyerRun('POST', reviewPath, 201, reopen);
    expect(reopened).toMatchObject({
      status: 'reopened',
      canInspect: false,
      canReview: false,
      canReopen: false,
      correction: firstInspection.correction,
    });
    expect(await buyerRun('POST', reviewPath, 200, reopen)).toEqual(reopened);
    await buyerRun('POST', reviewPath, 409, { ...reopen, clientRequestId: randomUUID() });
    const revisionInput = {
      ...submissionInput,
      clientRequestId: randomUUID(),
      summary: 'The access gate was cleared and the assigned work was rechecked.',
    };
    expect((await submitCompletion(revisionInput, 3)).statusCode).toBe(409);
    const resolutionInput = {
      ...fieldMeta,
      action: 'resolve_blocker',
      note: 'Cleared the gate obstruction and tested the access.',
      clientRequestId: randomUUID(),
    };
    expect((await fieldUpdate(resolutionInput, 2)).statusCode).toBe(412);
    const resolved = await fieldUpdate(resolutionInput, 3);
    expect(resolved.statusCode, resolved.body).toBe(201);
    expect(resolved.json()).toMatchObject({ revision: 4, status: 'in_progress' });
    expect((await fieldUpdate(resolutionInput, 3)).json()).toEqual(resolved.json());
    expect(
      (await fieldUpdate({ ...resolutionInput, clientRequestId: randomUUID() }, 4)).statusCode,
    ).toBe(409);
    const ready = await call(context, 'GET', completionPath, { as: dispatchRecipient });
    expect(ready.json()).toMatchObject({
      canSubmit: true,
      reviewStatus: 'reopened',
      correctionFindings: reopen.findings,
      submission,
    });
    const revisionResults = await Promise.all([
      submitCompletion(revisionInput, 4),
      submitCompletion(revisionInput, 4),
    ]);
    expect(revisionResults.map(({ statusCode }) => statusCode).sort()).toEqual([200, 201]);
    const revised = revisionResults[0]!.json();
    expect(revised).toMatchObject({
      revision: 2,
      fieldRevision: 4,
      summary: revisionInput.summary,
    });
    expect(revisionResults[1]!.json()).toEqual(revised);
    expect((await submitCompletion(submissionInput, 2)).json()).toEqual(submission);
    const revisionQueue = await buyerRun('GET', queuePath, 200);
    expect(revisionQueue.items).toMatchObject([
      { status: 'submitted', submission: revised },
      { status: 'reopened', submission, correction: firstInspection.correction },
    ]);
  }
  const crewTask = 'dispatch.crew_confirmed';
  await runOnce({
    connectionString: workerConnectionString(platformTestUrl()),
    taskList: { [crewTask]: tasks[crewTask]! },
    noHandleSignals: true,
    logger: new Logger(() => () => {}),
    concurrency: 1,
  });
  const crewNotices = await context.owner.client`
    select recipient_membership_id, body from public.notifications
    where org_id = ${dispatchCompany.orgId} and title = 'Your crew has a confirmed work order'
  `;
  expect(crewNotices).toHaveLength(1);
  expect(crewNotices[0]).toMatchObject({
    recipient_membership_id: dispatchCompany.ownerMembershipId,
    body: expect.stringContaining(dispatchInput.requestedStartAt),
  });
  expect(crewNotices[0]!.body).not.toMatch(/USD|2000|Private Contractor Booking/);
  const currentOfferPdf = await call(context, 'GET', dispatchPortal + '/work-order.pdf', {
    as: dispatchRecipient,
  });
  expect(currentOfferPdf.statusCode).toBe(200);
  expect(currentOfferPdf.rawPayload).toEqual(artifact.rawPayload);
  const issueEvents = await context.owner.client`
    select event_type, payload from public.domain_events where org_id = ${buyer.orgId}
      and aggregate_id = ${issuedItem.batchId}
  `;
  expect(issueEvents).toHaveLength(1);
  expect(issueEvents[0]!.event_type).toBe('dispatch.offer_queued');
  expect(JSON.stringify(issueEvents)).not.toMatch(/example.test|Isolated synthetic delivery site/);
  const dispatchWorker = buildTaskList({
    platformDb: context.platformDb.db,
    mail: context.mail,
    mailer: createMailerClient(null),
    config: {
      ...context.config,
      mailer: null,
      mail: {
        ...context.config.mail,
        smtpUrl: 'smtp://invalid.example.test:2525',
        from: 'dispatch@example.test',
      },
    },
  });
  const deliveryTask = 'dispatch.offer_queued';
  const processDispatch = () =>
    runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      taskList: { [deliveryTask]: dispatchWorker[deliveryTask]! },
      noHandleSignals: true,
      logger: new Logger(() => () => {}),
      concurrency: 1,
    });
  await processDispatch();
  await processDispatch();
  const delivered = await buyerRun('GET', issuePath, 200);
  expect(delivered.receipt).toMatchObject({ delivery: 'confirmed', attempt: 1 });
  const messages = () =>
    context.mail.sent.filter(
      ({ subject, text }) =>
        subject.startsWith('Work order ') && text.includes(dispatchPortal.replace('/v1', '')),
    );
  expect(messages()).toHaveLength(1);
  expect(messages()[0]).toMatchObject({
    to: email,
    text: expect.stringContaining(dispatchPortal.replace('/v1', '')),
  });
  expect(messages()[0]!.text).not.toContain('Isolated synthetic delivery site');
  const resendKey = randomUUID();
  const resendDispatch = () =>
    call(context, 'POST', issuePath + '/delivery-attempts', {
      as: review,
      body: { reason: 'The verified contractor requested another delivery.' },
      headers: { 'idempotency-key': resendKey },
    });
  const resent = await Promise.all([resendDispatch(), resendDispatch()]);
  expect(
    resent.map(({ statusCode }) => statusCode).sort(),
    resent.map(({ body }) => body).join(' '),
  ).toEqual([200, 201]);
  expect(resent[0]!.json()).toMatchObject({
    batchId: issuedItem.batchId,
    purchaseOrderId: historicalOrderId,
    attempt: 2,
  });
  await processDispatch();
  expect(messages()).toHaveLength(2);
  expect(messages()[0]!.idempotencyKey).not.toBe(messages()[1]!.idempotencyKey);
  const deliveryRows = await context.owner.client`
    select attempt from enterprise_suite.dispatch_offer_deliveries
    where org_id = ${buyer.orgId} and project_id = ${projectId} and grant_id = ${offer!.id}
    order by attempt
  `;
  expect(deliveryRows).toEqual([{ attempt: 1 }, { attempt: 2 }]);

  const offerOutcomePath = dispatchPortal + '/outcome';
  expect((await call(context, 'GET', offerOutcomePath, { as: dispatchRecipient })).statusCode).toBe(
    404,
  );
  await context.owner.client`
    update enterprise_suite.dispatch_offer_batches
    set issued_at = now() - interval '2 days', expires_at = now() - interval '1 day'
    where org_id = ${buyer.orgId} and project_id = ${projectId} and id = ${issuedItem.batchId}
  `;
  expect((await call(context, 'GET', dispatchPortal, { as: dispatchRecipient })).statusCode).toBe(
    404,
  );
  expect(
    (await call(context, 'GET', dispatchPortal + '/work-order.pdf', { as: dispatchRecipient }))
      .statusCode,
  ).toBe(404);
  const expiredOffer = await call(context, 'GET', offerOutcomePath, { as: dispatchRecipient });
  expect(expiredOffer.statusCode, expiredOffer.body).toBe(200);
  expect(expiredOffer.json()).toEqual({ status: 'expired', contact: dispatchInput.siteContact });
  expect((await call(context, 'GET', offerOutcomePath, { as: foreign.owner })).statusCode).toBe(
    404,
  );
  await context.owner.client`
    update public.company_connections set status = 'revoked'
    where id = ${mirrorConnection} and org_id = ${dispatchCompany.orgId}
  `;
  expect((await call(context, 'GET', dispatchPortal, { as: dispatchRecipient })).statusCode).toBe(
    404,
  );
  expect((await respondToOffer(acceptOffer)).statusCode).toBe(404);
  expect((await call(context, 'GET', offerOutcomePath, { as: dispatchRecipient })).statusCode).toBe(
    404,
  );
  expect((await call(context, 'GET', inboxPath, { as: dispatchRecipient })).json().items).toEqual(
    [],
  );
  expect((await fieldUpdate(startWork, 0)).statusCode).toBe(404);
  expect(
    (await call(context, 'GET', workTodayPath, { as: dispatchRecipient })).json().items,
  ).toEqual([]);
  const nextDraft = await editDraft(2, { ...draftRevision, clientRequestId: randomUUID() });
  expect(nextDraft.statusCode, nextDraft.body).toBe(201);
  expect((await requester(3)).statusCode).toBe(409);
  const nextReview = await buyerRun(
    'POST',
    approvalPath(3),
    201,
    {
      includeCompensation: true,
      clientRequestId: randomUUID(),
    },
    undefined,
    review,
  );
  expect(nextReview.status).toBe('pending_work_order');
  await buyerRun('PUT', policyPath, 201, { ...policyChange, separateSpendAboveMinor: 3000 }, 1);
  const nextDecision = { ...firstDecision, clientRequestId: randomUUID() };
  await buyerRun('POST', approvalPath(3) + '/decisions', 409, nextDecision);
  expect(
    (
      await buyerRun('POST', approvalPath(3) + '/decisions', 201, {
        ...nextDecision,
        outcome: 'returned',
        reason: 'Recheck the changed spend policy.',
      })
    ).status,
  ).toBe('returned');
  const priorArtifact = await call(context, 'GET', approvalPath(2) + '/artifact.pdf', {
    as: review,
  });
  expect(priorArtifact.rawPayload).toEqual(artifact.rawPayload);
  expect(
    await context.owner.client`
    select 1 from public.domain_events where org_id = ${buyer.orgId} and aggregate_id = ${savedDraft.draftId}
  `,
  ).toEqual([]);

  const invoicesPath = '/v1/job-cost/ap-invoices';
  const capturedInvoice = await call(context, 'POST', invoicesPath, {
    as: buyer.owner,
    body: {
      vendorName: 'Utility Design Fixture',
      invoiceNumber: 'UTILITY-HISTORY-1',
      amountMinor: 125_000,
      source: 'manual',
    },
  });
  expect(capturedInvoice.statusCode, capturedInvoice.body).toBe(201);
  const approvedInvoice = await call(
    context,
    'POST',
    invoicesPath + '/' + capturedInvoice.json().id + '/decide',
    { as: buyer.owner, body: { decision: 'approve' } },
  );
  expect(approvedInvoice.statusCode, approvedInvoice.body).toBe(200);
  const financialHistoryPath = '/v1/enterprise/vendors/' + vendorId + '/financial-history';
  const invoiceReference = {
    invoiceId: approvedInvoice.json().id,
    reason: 'Matched the approved accounts-payable invoice to the verified vendor.',
    clientRequestId: randomUUID(),
  };
  const linkInvoice = (body: object, version: number, as = buyer.owner) =>
    call(context, 'POST', financialHistoryPath + '/invoices', {
      as,
      body,
      headers: { 'if-match': String(version) },
    });
  expect(
    (await linkInvoice(invoiceReference, approvedInvoice.json().revision, review)).statusCode,
  ).toBe(403);
  expect((await linkInvoice(invoiceReference, 0)).statusCode).toBe(412);
  const invoiceLinks = await Promise.all([
    linkInvoice(invoiceReference, approvedInvoice.json().revision),
    linkInvoice(invoiceReference, approvedInvoice.json().revision),
  ]);
  expect(
    invoiceLinks.map(({ statusCode }) => statusCode).sort(),
    invoiceLinks.map(({ body }) => body).join(' '),
  ).toEqual([200, 201]);
  expect(invoiceLinks[0]!.json()).toEqual(invoiceLinks[1]!.json());

  const suspensionPath = '/v1/enterprise/vendors/onboarding/' + vendorId + '/suspensions';
  const suspensionInput = {
    vendorId,
    reasonCode: 'safety',
    note: 'Documented a failed safety inspection.',
    remediationPlan: 'Provide revised inspection evidence before new work.',
    reviewAt: '2099-01-01T00:00:00.000Z',
    clientRequestId: randomUUID(),
  };
  const suspend = (actor = review, version = 2, body = suspensionInput) =>
    call(context, 'POST', suspensionPath, {
      as: actor,
      headers: { 'if-match': String(version) },
      body,
    });
  expect((await suspend(buyer.as('crew_manager'))).statusCode).toBe(403);
  expect((await suspend(foreign.owner)).statusCode).toBe(404);
  expect((await suspend(review, 1)).statusCode).toBe(412);
  const pairSuspend = await Promise.all([suspend(), suspend()]);
  expect(
    pairSuspend.map(({ statusCode }) => statusCode).sort(),
    pairSuspend.map(({ body }) => body).join('\n'),
  ).toEqual([200, 201]);
  const suspended = pairSuspend[0]!.json();
  expect(pairSuspend[1]!.json()).toEqual(suspended);
  expect(suspended).toMatchObject({
    reviewAt: suspensionInput.reviewAt,
    qualificationDecisionId: newestDecision.id,
  });
  const suspendedDirectory = await call(
    context,
    'GET',
    '/v1/enterprise/vendors/directory?status=suspended',
    { as: review },
  );
  expect(suspendedDirectory.statusCode, suspendedDirectory.body).toBe(200);
  expect(suspendedDirectory.json().items).toEqual([
    expect.objectContaining({
      id: vendorId,
      status: 'suspended',
      legalName: 'Utility Design Fixture',
    }),
  ]);
  const expirationPath = '/v1/enterprise/compliance/expirations';
  const expirations = await call(context, 'GET', expirationPath + '?range=all', { as: review });
  expect(expirations.statusCode, expirations.body).toBe(200);
  expect(expirations.json().items).toEqual([
    {
      vendorId,
      legalName: 'Utility Design Fixture',
      credentialId: license.id,
      documentType: 'license',
      revision: license.revision,
      expiresOn: license.expiresOn,
      submittedAt: license.createdAt,
      suspended: true,
    },
    {
      vendorId,
      legalName: 'Utility Design Fixture',
      credentialId: replacement.id,
      documentType: 'insurance',
      revision: replacement.revision,
      expiresOn: replacement.expiresOn,
      submittedAt: replacement.createdAt,
      suspended: true,
    },
  ]);
  expect(
    (await call(context, 'GET', expirationPath + '?range=30', { as: review })).json().items,
  ).toEqual([]);
  expect(
    (await call(context, 'GET', expirationPath + '?range=expired', { as: review })).json().items,
  ).toEqual([]);
  expect(
    (await call(context, 'GET', expirationPath + '?range=all', { as: foreign.owner })).json().items,
  ).toEqual([]);
  expect(
    (await call(context, 'GET', expirationPath, { as: buyer.as('crew_manager') })).statusCode,
  ).toBe(403);
  const licenseCursor = encodeURIComponent(license.expiresOn + '.' + license.id);
  const remainingExpirations = await call(
    context,
    'GET',
    expirationPath + '?range=all&cursor=' + licenseCursor,
    { as: review },
  );
  expect(remainingExpirations.statusCode, remainingExpirations.body).toBe(200);
  expect(remainingExpirations.json().items).toEqual([expirations.json().items[1]]);
  const suspendedProfile = await call(context, 'GET', ownProfilePath, { as });
  expect(suspendedProfile.statusCode, suspendedProfile.body).toBe(200);
  expect(suspendedProfile.json()).toMatchObject({ vendorId, status: 'suspended' });
  expect(suspendedProfile.body).not.toContain(suspensionInput.note);
  const suspensionState = await call(context, 'GET', qualified, { as: review });
  expect(suspensionState.json()).toMatchObject({
    status: 'suspended',
    suspension: suspended,
    history: [newestDecision, expect.any(Object)],
  });
  expect((await call(context, 'GET', portalProjectPath, { as })).json()).toEqual(granted.json());
  expect(
    (await policy(hiddenId, { ...ownerPolicy, clientRequestId: randomUUID() }, 1)).statusCode,
  ).toBe(201);
  const unavailable = await assign(hiddenId, {
    ...currentAssignment,
    projectId: hiddenId,
    qualificationDecisionId: newestDecision.id,
    clientRequestId: randomUUID(),
  });
  expect(unavailable.statusCode, unavailable.body).toBe(400);
  const invitations = await buyerRun('GET', rfqPath + '/invitations', 200);
  expect(
    invitations.candidates.find(
      (candidate: { vendorId: string }) => candidate.vendorId === vendorId,
    ).eligibilityReasons,
  ).toEqual(['vendor_suspended']);
  const refused = await buyerRun('POST', rfqPath + '/invitations', 400, {
    ...candidates,
    clientRequestId: randomUUID(),
  });
  expect(refused.errors.some(({ code }: { code: string }) => code === 'vendor_suspended')).toBe(
    true,
  );
  const invoiceHistory = await call(context, 'GET', invoicesPath + '?status=approved', {
    as: buyer.owner,
  });
  expect(invoiceHistory.statusCode, invoiceHistory.body).toBe(200);
  expect(invoiceHistory.json().items).toContainEqual(approvedInvoice.json());
  const linkedInvoiceHistory = await call(context, 'GET', financialHistoryPath, {
    as: buyer.owner,
  });
  expect(linkedInvoiceHistory.statusCode, linkedInvoiceHistory.body).toBe(200);
  expect(linkedInvoiceHistory.json().purchaseOrders).toEqual([
    {
      id: historicalOrderId,
      projectId,
      title: 'Historical utility purchase',
      status: 'issued',
      revision: 1,
    },
  ]);
  expect(linkedInvoiceHistory.json().invoices).toEqual([
    {
      ...invoiceLinks[0]!.json(),
      invoiceNumber: 'UTILITY-HISTORY-1',
      status: 'approved',
    },
  ]);
  expect((await call(context, 'GET', financialHistoryPath, { as: foreign.owner })).statusCode).toBe(
    404,
  );

  const otherCompanyInvoices = await call(context, 'GET', invoicesPath, { as: foreign.owner });
  expect(otherCompanyInvoices.statusCode, otherCompanyInvoices.body).toBe(200);
  expect(otherCompanyInvoices.json().items).not.toContainEqual(approvedInvoice.json());
  const quoteHistory = await call(context, 'POST', quotePath + '/history', {
    body: { token: privateToken },
  });
  expect(quoteHistory.statusCode, quoteHistory.body).toBe(200);
  expect(quoteHistory.json().items).toEqual([postedQuote.json()]);
  const revisedQuote = await call(context, 'POST', quotePath, {
    body: { ...quoteInput, expectedRevision: 1, clientRequestId: randomUUID() },
  });
  expect(revisedQuote.statusCode, revisedQuote.body).toBe(409);
  const performanceDates = new URLSearchParams({
    start: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
    end: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
  });
  const performancePath = `/v1/enterprise/vendors/${vendorId}/performance?${performanceDates}`;
  const notFinal = await call(context, 'GET', performancePath, { as: buyer.owner });
  expect(notFinal.statusCode, notFinal.body).toBe(200);
  expect(notFinal.json().response).toEqual({
    invited: 0,
    responded: 0,
    responseRate: null,
    meanResponseMinutes: null,
    facts: [],
  });
  const sentAt = new Date(Date.parse(postedQuote.json().receivedAt) - 45 * 60_000).toISOString();
  // Set the delivery and close dates in the isolated synthetic snapshot.
  await context.owner.client`
    update enterprise_suite.bid_rfq_deliveries set delivery = 'confirmed', updated_at = ${sentAt}
    where org_id = ${buyer.orgId} and id = ${deliveryId}
  `;
  await context.owner.client`
    update enterprise_suite.bid_packages set status = 'closed'
    where org_id = ${buyer.orgId} and id = ${rfq.packageId}
  `;
  expect((await call(context, 'GET', performancePath, { as: review })).statusCode).toBe(403);
  await context.owner.client`
    insert into public.permission_overrides(org_id, membership_id, action, effect, granted_by_user_id)
    values (${buyer.orgId}, ${review.membershipId}, 'vendor_performance:read', 'grant', ${buyer.owner.userId})
  `;
  const report = await call(context, 'GET', performancePath, { as: review });
  expect(report.statusCode, report.body).toBe(200);
  expect(report.json().response).toMatchObject({
    invited: 1,
    responded: 1,
    responseRate: 100,
    meanResponseMinutes: 45,
    facts: [
      {
        deliveryId,
        projectId,
        packageId: rfq.packageId,
        responseId: postedQuote.json().id,
        sentAt,
      },
    ],
  });
  expect(report.body).not.toMatch(/subtotalMinor|recipientEmail|unitPriceMinor/);
  const ungranted = await createProject('Unassigned purchasing record');
  expect(
    (
      await call(context, 'GET', performancePath + '&projectIds=' + ungranted.json().id, {
        as: review,
      })
    ).statusCode,
  ).toBe(404);
  expect((await call(context, 'GET', performancePath, { as: foreign.owner })).statusCode).toBe(404);
  const vendorCompany = await createOrg(context, {
    ownerUserId: applicant.userId,
    displayName: 'Vendor sharing company fixture',
  });
  const pairKey = randomUUID();
  const connectionId = randomUUID();
  await context.owner.client`
    insert into public.company_connections
      (id, org_id, partner_org_id, pair_key, partner_display_name, partner_slug, direction, status, scopes)
    values
      (${connectionId}, ${vendorCompany.orgId}, ${foreign.orgId}, ${pairKey}, ${foreign.displayName},
       ${'test-' + foreign.orgId}, 'outgoing', 'active', '{directory}'),
      (${randomUUID()}, ${foreign.orgId}, ${vendorCompany.orgId}, ${pairKey}, ${vendorCompany.displayName},
       ${'test-' + vendorCompany.orgId}, 'incoming', 'active', '{directory}')
  `;
  const sharePath = `/v1/portal/vendor/profiles/${vendorId}/sharing`;
  const receivingPath = '/v1/enterprise/vendors/partner-profiles';
  const defaultSharing = await call(context, 'GET', sharePath, { as });
  expect(defaultSharing.statusCode, defaultSharing.body).toBe(200);
  expect(defaultSharing.json().items).toEqual([
    expect.objectContaining({
      connectionId,
      effectiveFields: [],
      receipt: null,
    }),
  ]);
  expect((await call(context, 'GET', receivingPath, { as: foreign.owner })).json()).toEqual({
    items: [],
  });
  expect((await call(context, 'GET', sharePath, { as: buyer.owner })).statusCode).toBe(404);
  const share = (body: object, version: number, actor = as) =>
    call(context, 'PUT', sharePath + '/' + connectionId, {
      as: actor,
      body,
      headers: { 'if-match': String(version) },
    });
  const shareTrades = {
    fields: ['trades'],
    reason: 'Share these trades for a connected builder review.',
    clientRequestId: randomUUID(),
  };
  expect((await share(shareTrades, 0, foreign.owner)).statusCode).toBe(404);
  expect((await share({ ...shareTrades, fields: ['contacts'] }, 0)).statusCode).toBe(400);
  const consent = await Promise.all([share(shareTrades, 0), share(shareTrades, 0)]);
  expect(
    consent.map(({ statusCode }) => statusCode).sort(),
    consent.map(({ body }) => body).join(' '),
  ).toEqual([200, 201]);
  expect(consent[0]!.json()).toEqual(consent[1]!.json());
  const shared = await call(context, 'GET', receivingPath, { as: foreign.owner });
  expect(shared.statusCode, shared.body).toBe(200);
  expect(shared.json().items).toEqual([
    {
      id: consent[0]!.json().id,
      sharedAt: consent[0]!.json().recordedAt,
      trades: expect.arrayContaining(['Utility design', 'Utility review']),
    },
  ]);
  expect((await call(context, 'GET', receivingPath, { as: buyer.owner })).json()).toEqual({
    items: [],
  });
  const revoke = {
    fields: [],
    reason: 'Stop sharing vendor profile information.',
    clientRequestId: randomUUID(),
  };
  expect((await share(revoke, 0)).statusCode).toBe(412);
  expect((await share(revoke, 1)).statusCode).toBe(201);
  const sharingHistory = await call(context, 'GET', sharePath, { as });
  expect(sharingHistory.statusCode, sharingHistory.body).toBe(200);
  expect(sharingHistory.json().items[0]).toMatchObject({
    effectiveFields: [],
    history: [
      { revision: 2, fields: [] },
      { revision: 1, fields: ['trades'] },
    ],
  });
  expect(
    (await call(context, 'GET', receivingPath, { as: buyer.as('crew_manager') })).statusCode,
  ).toBe(403);
  expect((await call(context, 'GET', receivingPath, { as: foreign.owner })).json()).toEqual({
    items: [],
  });
  expect((await share({ ...shareTrades, clientRequestId: randomUUID() }, 2)).statusCode).toBe(201);
  await context.owner.client`
    update public.company_connections set status = 'revoked', revision = revision + 1
    where pair_key = ${pairKey} and org_id in (${vendorCompany.orgId}, ${foreign.orgId})
  `;
  expect((await call(context, 'GET', receivingPath, { as: foreign.owner })).json()).toEqual({
    items: [],
  });
  expect((await share({ ...revoke, clientRequestId: randomUUID() }, 3)).statusCode).toBe(201);
  const suspensionTask = 'vendor.suspended';
  await runOnce({
    connectionString: workerConnectionString(platformTestUrl()),
    taskList: { [suspensionTask]: tasks[suspensionTask]! },
    noHandleSignals: true,
    logger: new Logger(() => () => {}),
    concurrency: 1,
  });
  const managerAlerts = await context.owner.client`
    select title from public.notifications where org_id = ${buyer.orgId} and dedupe_key like 'vendor.suspended:%'
  `;
  expect(managerAlerts).toEqual([
    { title: 'A vendor on your project was suspended' },
    { title: 'A vendor on your project was suspended' },
  ]);

  // Leave this synthetic RFQ collecting to isolate archive from normal closed-packet access.
  await context.owner.client`
    update enterprise_suite.bid_packages set status = 'collecting'
    where org_id = ${buyer.orgId} and id = ${rfq.packageId}
  `;
  const archivePath = '/v1/enterprise/vendors/' + vendorId + '/archive';
  const archivePreview = await call(context, 'GET', archivePath, { as: buyer.owner });
  expect(archivePreview.statusCode, archivePreview.body).toBe(200);
  const archiveContext = archivePreview.json();
  expect(archiveContext.reviewRecords).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'assignment' }),
      expect.objectContaining({
        kind: 'ap_invoice',
        id: approvedInvoice.json().id,
        state: 'approved',
      }),
      expect.objectContaining({ kind: 'purchase_order', id: historicalOrderId, state: 'issued' }),
    ]),
  );
  const requestArchive = (body: object, actor = buyer.owner) =>
    call(context, 'POST', archivePath, { as: actor, body });
  const archiveInput = {
    vendorId,
    reviewKey: archiveContext.reviewKey,
    reviewedOpenWork: true,
    reason: 'The open utility purchase and invoice obligations have been reviewed.',
    clientRequestId: randomUUID(),
  };
  expect((await requestArchive(archiveInput, review)).statusCode).toBe(403);
  expect((await requestArchive({ ...archiveInput, reviewedOpenWork: false })).statusCode).toBe(400);
  expect((await requestArchive({ ...archiveInput, reviewKey: '0'.repeat(64) })).statusCode).toBe(
    412,
  );
  const archives = await Promise.all([requestArchive(archiveInput), requestArchive(archiveInput)]);
  expect(
    archives.map(({ statusCode }) => statusCode).sort(),
    archives.map(({ body }) => body).join(' '),
  ).toEqual([200, 201]);
  expect(archives[0]!.json()).toEqual(archives[1]!.json());
  expect(archives[0]!.json().reviewedRecords).toEqual(archiveContext.reviewRecords);
  expect((await call(context, 'GET', ownProfilePath, { as })).json()).toMatchObject({
    vendorId,
    status: 'archived',
  });
  expect((await call(context, 'GET', portalProjectPath, { as })).json()).toEqual(granted.json());
  expect((await call(context, 'GET', financialHistoryPath, { as: buyer.owner })).json()).toEqual(
    linkedInvoiceHistory.json(),
  );
  const archivedDirectory = await call(
    context,
    'GET',
    '/v1/enterprise/vendors/directory?status=archived',
    { as: review },
  );
  expect(archivedDirectory.statusCode, archivedDirectory.body).toBe(200);
  expect(archivedDirectory.json().items).toEqual([
    expect.objectContaining({ id: vendorId, status: 'archived' }),
  ]);
  expect((await renew({ ...renewal, clientRequestId: randomUUID() })).statusCode).toBe(403);
  expect(
    (
      await assign(hiddenId, {
        ...currentAssignment,
        projectId: hiddenId,
        qualificationDecisionId: newestDecision.id,
        clientRequestId: randomUUID(),
      })
    ).statusCode,
  ).toBe(400);
  const archivedQuote = await call(context, 'POST', quotePath + '/history', {
    body: { token: privateToken },
  });
  expect(archivedQuote.statusCode, archivedQuote.body).toBe(200);
  expect(archivedQuote.json().items).toEqual([postedQuote.json()]);
  const archivedCandidates = await buyerRun('GET', rfqPath + '/invitations', 200);
  expect(
    archivedCandidates.candidates.find(
      (candidate: { vendorId: string }) => candidate.vendorId === vendorId,
    ).eligibilityReasons,
  ).toContain('vendor_archived');
}

it.each(['passed', 'failed', 'partial'] as const)(
  'freezes current qualification evidence and retains it when an expired credential is renewed (%s inspection)',
  verifyDispatchLifecycle,
  180_000,
);
