import { randomUUID } from 'node:crypto';
import { Logger, runOnce } from 'graphile-worker';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { pdfFromPages } from '../../../test/fixtures/plan-pdf';
import {
  call,
  createCompany,
  createTestContext,
  createUser,
  platformTestUrl,
  signIn,
  type TestContext,
} from '../../../test/helpers';
import { workerConnectionString } from '../../jobs/install';
import { buildTaskList } from '../../jobs/tasks';
import { createMailerClient } from '../../services/mailer-client';
import { vendorCredentialKey } from './vendorCredentialData';
import { onboardingToken } from './vendorOnboardingData';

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
      'vendor_qualification_decisions',
      'vendor_onboarding_profile_revisions',
      'vendor_compliance_review_tasks',
      'vendor_compliance_credentials',
      'vendor_compliance_uploads',
      'vendor_onboarding_invites',
      'bid_scope_templates',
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
}, 90_000);

it('freezes current qualification evidence and retains it when an expired credential is renewed', async () => {
  const buyer = await createCompany(context, { roles: ['reviewer', 'crew_manager'] });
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
  const email = 'qualified-vendor@example.test';
  const invited = await call(context, 'POST', '/v1/enterprise/vendors/onboarding/invitations', {
    as: buyer.owner,
    body: {
      legalName: 'Utility Design Fixture',
      contactEmail: email,
      verificationReference: 'Verified company technical register',
      tradeIds: [template.json().tradeId],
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
      tradeIds: [template.json().tradeId],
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
  const license = await credential('license', 0, '2099-12-02');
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
      tradeIds: [template.json().tradeId],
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
}, 90_000);
