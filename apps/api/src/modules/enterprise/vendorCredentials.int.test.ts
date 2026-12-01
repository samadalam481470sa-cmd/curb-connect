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
  await context.storage.put(key, Buffer.from('Synthetic changed object'), 'application/pdf');
  expect((await call(context, 'GET', buyerDownload, { as: buyer.owner })).statusCode).toBe(503);
}, 90_000);
