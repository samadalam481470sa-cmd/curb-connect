import { randomUUID } from 'node:crypto';
import { Logger, runOnce } from 'graphile-worker';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import {
  call,
  createCompany,
  createTestContext,
  createUser,
  signIn,
  platformTestUrl,
  type TestContext,
} from '../../../test/helpers';
import { workerConnectionString } from '../../jobs/install';
import { buildTaskList } from '../../jobs/tasks';
import { createMailerClient } from '../../services/mailer-client';
import { onboardingToken } from './vendorOnboardingData';

const endpoint = '/v1/enterprise/vendors/onboarding/invitations';
const event = 'vendor.onboarding_invitation_queued';
let context: TestContext;
beforeAll(async () => {
  context = await createTestContext({
    env: { SMTP_URL: 'smtp://127.0.0.1:2598', MAIL_FROM: 'onboarding-fixture@example.test' },
  });
});
afterEach(async () => {
  const ids = [...context.tracked.orgIds];
  await context.owner.client.begin(async (sql) => {
    await sql`set local session_replication_role = replica`;
    for (const table of [
      'vendor_onboarding_profile_revisions',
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

it('replays one scoped onboarding invitation and delivers one expiring token without project access', async () => {
  const company = await createCompany(context, { roles: ['reviewer'] });
  const outsider = await createCompany(context);
  for (const as of [company.owner, outsider.owner]) {
    const enabled = await call(context, 'PUT', '/v1/enterprise/status', {
      as,
      body: { enabled: true },
    });
    expect(enabled.statusCode, enabled.body).toBe(200);
  }
  const template = await call(context, 'POST', '/v1/enterprise/bidding/scope-templates', {
    as: company.owner,
    headers: { 'if-match': '"0"' },
    body: {
      tradeId: null,
      trade: 'Site utilities',
      name: 'Reviewed utilities',
      scope: 'Install the approved utilities.',
      reason: 'Reviewed the approved trade.',
      clientRequestId: randomUUID(),
    },
  });
  expect(template.statusCode, template.body).toBe(201);
  const trade = template.json();
  const input = {
    legalName: 'Field Utilities, Inc.',
    contactEmail: 'Contact@field-utilities.example.test',
    verificationReference: 'Verification call TR-012',
    tradeIds: [trade.tradeId],
    clientRequestId: randomUUID(),
  };
  const send = (body: object, as = company.owner) => call(context, 'POST', endpoint, { as, body });
  expect((await send(input, company.as('reviewer'))).statusCode).toBe(403);
  expect((await send(input, outsider.owner)).statusCode).toBe(400);
  const pair = await Promise.all([send(input), send(input)]);
  expect(
    pair.map(({ statusCode }) => statusCode).sort(),
    pair.map(({ body }) => body).join('\n'),
  ).toEqual([200, 201]);
  const invitation = pair[0]!.json();
  expect(pair[1]!.json()).toEqual(invitation);
  expect(invitation).toMatchObject({
    legalName: input.legalName,
    contactEmail: input.contactEmail.toLowerCase(),
    trades: [{ id: trade.tradeId, name: 'Site utilities' }],
    status: 'invited',
    delivery: 'queued',
  });
  expect(invitation).not.toHaveProperty('token');
  expect(Date.parse(invitation.expiresAt) - Date.parse(invitation.invitedAt)).toBe(604_800_000);
  expect((await send({ ...input, tradeIds: [randomUUID()] })).statusCode).toBe(409);
  expect(
    (
      await send({
        ...input,
        legalName: ' field   utilities, inc. ',
        contactEmail: 'second@example.test',
        clientRequestId: randomUUID(),
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await send({
        ...input,
        legalName: 'Another apparent company',
        clientRequestId: randomUUID(),
      })
    ).statusCode,
  ).toBe(409);
  const outsiders = await call(context, 'GET', endpoint, { as: outsider.owner });
  expect(outsiders.json()).toEqual({ items: [] });
  const audits = await context.owner.client`
    select action from enterprise_suite.audit_events where org_id = ${company.orgId} and object_id = ${invitation.id}
  `;
  expect(audits).toEqual([{ action: 'vendor.onboarding_invited' }]);
  const events = await context.owner.client`
    select payload from public.domain_events where org_id = ${company.orgId} and event_type = ${event}
  `;
  expect(events).toHaveLength(1);
  expect(JSON.stringify(events)).not.toMatch(/@|verification|token/i);

  const tasks = buildTaskList({
    platformDb: context.platformDb.db,
    mail: context.mail,
    mailer: createMailerClient(null),
    config: context.config,
  });
  const deliver = () =>
    runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      taskList: { [event]: tasks[event]! },
      noHandleSignals: true,
      logger: new Logger(() => () => {}),
      concurrency: 1,
    });
  const before = context.mail.sent.length;
  await deliver();
  await deliver();
  const sent = context.mail.sent.slice(before);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    to: input.contactEmail.toLowerCase(),
    subject: 'Vendor onboarding invitation',
  });
  expect(sent[0]?.text).not.toContain(input.verificationReference);
  const match = sent[0]?.text?.match(
    /\/portal\/vendor\/onboarding\/([^#]+)#invite=([A-Za-z0-9_-]{43})/,
  );
  expect(match?.[1]).toBe(invitation.id);
  const token = match![2]!;
  const guest = (id: string, credential: string) =>
    call(context, 'POST', '/v1/portal/vendor/onboarding/' + id, {
      body: { token: credential },
    });
  expect((await guest(randomUUID(), token)).statusCode).toBe(404);
  expect((await guest(invitation.id, 'x'.repeat(43))).statusCode).toBe(404);
  const packet = await guest(invitation.id, token);
  expect(packet.statusCode, packet.body).toBe(200);
  expect(packet.headers['cache-control']).toBe('private, no-store');
  expect(packet.json()).toEqual({
    legalName: input.legalName,
    invitedBy: expect.any(String),
    expiresAt: invitation.expiresAt,
    trades: [{ id: trade.tradeId, name: 'Site utilities' }],
  });
  const stored = await context.owner.client`
    select token_hash, delivery from enterprise_suite.vendor_onboarding_invites where id = ${invitation.id}
  `;
  expect(stored).toEqual([
    { token_hash: expect.stringMatching(/^[a-f0-9]{64}$/), delivery: 'confirmed' },
  ]);
  expect(JSON.stringify(stored)).not.toContain(token);
  const members = await context.owner.client`
    select user_id from public.memberships where org_id = ${company.orgId}
  `;
  expect(members).toHaveLength(2);
  expect((await call(context, 'GET', '/v1/enterprise/projects')).statusCode).toBe(401);
  await context.owner.client`
    update enterprise_suite.vendor_onboarding_invites
    set invited_at = now() - interval '8 days', expires_at = now() - interval '1 day'
    where id = ${invitation.id}
  `;
  expect((await guest(invitation.id, token)).statusCode).toBe(404);
  expect((await send({ ...input, clientRequestId: randomUUID() })).statusCode).toBe(201);
  const history = await call(context, 'GET', endpoint, { as: company.owner });
  expect(
    history
      .json()
      .items.map(({ status, delivery }: { status: string; delivery: string }) => [
        status,
        delivery,
      ]),
  ).toEqual([
    ['invited', 'queued'],
    ['expired', 'confirmed'],
  ]);
}, 90_000);

it('saves a verified owner profile revision and refuses another vendor ID or account', async () => {
  const buyer = await createCompany(context);
  const otherBuyer = await createCompany(context);
  const enable = await call(context, 'PUT', '/v1/enterprise/status', {
    as: buyer.owner,
    body: { enabled: true },
  });
  expect(enable.statusCode).toBe(200);
  const template = await call(context, 'POST', '/v1/enterprise/bidding/scope-templates', {
    as: buyer.owner,
    headers: { 'if-match': '"0"' },
    body: {
      tradeId: null,
      trade: 'Site survey',
      name: 'Approved survey scope',
      scope: 'Survey the current job site.',
      reason: 'Strengthened the buyer trade requirements.',
      clientRequestId: randomUUID(),
    },
  });
  expect(template.statusCode, template.body).toBe(201);
  const tradeId = template.json().tradeId;
  const address = 'field-profile@example.test';
  const newInvite = (legalName: string, contactEmail: string) =>
    call(context, 'POST', endpoint, {
      as: buyer.owner,
      body: {
        legalName,
        contactEmail,
        verificationReference: 'Buyer contact verification TR-34',
        tradeIds: [tradeId],
        clientRequestId: randomUUID(),
      },
    });
  const invite = await newInvite('Field Survey LLC', address);
  const alternate = await newInvite('Other Survey LLC', 'other-profile@example.test');
  expect(invite.statusCode, invite.body).toBe(201);
  expect(alternate.statusCode, alternate.body).toBe(201);
  const vendorId = invite.json().id;
  const alternateId = alternate.json().id;
  const token = onboardingToken(context.config.session.secret, {
    id: vendorId,
    orgId: buyer.orgId,
  });
  const url = '/v1/portal/vendor/onboarding/' + vendorId + '/profile';

  const supplier = await createUser(context, { email: address });
  const spoof = await createUser(context, { email: address });
  const unverified = await createUser(context, { email: address, emailVerified: false });
  const actor = await signIn(context, supplier.userId, null);
  const otherSameAddress = await signIn(context, spoof.userId, null);
  const unverifiedActor = await signIn(context, unverified.userId, null);
  const open = (as?: { cookie: string }, credentials = token, route = url) =>
    call(context, 'POST', route + '/open', { as, body: { token: credentials } });
  expect((await open()).statusCode).toBe(401);
  expect((await open(otherBuyer.owner)).statusCode).toBe(404);
  expect((await open(unverifiedActor)).statusCode).toBe(404);
  expect((await open(actor, 'a'.repeat(43))).statusCode).toBe(404);
  const choices = await open(actor);
  expect(choices.statusCode, choices.body).toBe(200);
  expect(choices.headers.etag).toBe('"0"');
  const texas = choices.json().regions.find(({ code }: { code: string }) => code === 'US-TX');
  const input = {
    vendorId,
    token,
    legalName: 'Field Survey LLC',
    dba: 'Survey Company',
    contacts: [
      { name: 'Verified Contact', email: address, phone: '+1 555 010 0101', primary: true },
      { name: 'Service Desk', email: 'desk@example.test', primary: false },
    ],
    tradeIds: [tradeId],
    regionIds: [texas.id],
    clientRequestId: randomUUID(),
  };
  const save = (body: object, revision: number, as = actor, route = url) =>
    call(context, 'POST', route, { as, body, headers: { 'if-match': String(revision) } });
  expect((await save({ ...input, vendorId: alternateId }, 0)).statusCode).toBe(404);
  expect(
    (await save({ ...input, vendorId: alternateId }, 0, actor, url.replace(vendorId, alternateId)))
      .statusCode,
  ).toBe(404);
  expect((await save({ ...input, routingNumber: '000000000' }, 0)).statusCode).toBe(400);
  expect((await save({ ...input, regionIds: [randomUUID()] }, 0)).statusCode).toBe(400);
  expect((await save({ ...input, tradeIds: [randomUUID()] }, 0)).statusCode).toBe(400);
  const [first, replay] = await Promise.all([save(input, 0), save(input, 0)]);
  expect([first.statusCode, replay.statusCode].sort(), first.body + '\n' + replay.body).toEqual([
    200, 201,
  ]);
  expect(first.json()).toEqual(replay.json());
  expect(first.json()).toMatchObject({
    vendorId,
    revision: 1,
    status: 'submitted',
    regions: [texas],
    dba: 'Survey Company',
  });
  expect((await open(otherSameAddress)).statusCode).toBe(404);
  expect(
    (await save({ ...input, clientRequestId: randomUUID() }, 1, otherSameAddress)).statusCode,
  ).toBe(404);
  const next = { ...input, legalName: 'Field Survey Partners LLC', clientRequestId: randomUUID() };
  expect((await save(next, 0)).statusCode).toBe(412);
  const amended = await save(next, 1);
  expect(amended.statusCode, amended.body).toBe(201);
  expect(amended.json()).toMatchObject({ revision: 2, legalName: next.legalName });
  const profileRecords = await context.owner.client`
    select revision, legal_name from enterprise_suite.vendor_onboarding_profile_revisions
    where org_id = ${buyer.orgId} and vendor_id = ${vendorId} order by revision
  `;
  expect(profileRecords).toEqual([
    { revision: 1, legal_name: input.legalName },
    { revision: 2, legal_name: next.legalName },
  ]);
  const buyerResult = await call(context, 'GET', endpoint, { as: buyer.owner });
  expect(buyerResult.json().items).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: vendorId, profileRevision: 2 })]),
  );
  expect((await call(context, 'GET', '/v1/enterprise/projects', { as: actor })).statusCode).toBe(
    403,
  );
  const profileEvents = await context.owner.client`
    select payload from public.domain_events
    where org_id = ${buyer.orgId} and event_type = 'vendor.onboarding_profile_submitted'
  `;
  expect(profileEvents).toHaveLength(2);
  expect(JSON.stringify(profileEvents)).not.toMatch(/@|Survey|token/i);
  const tasks = buildTaskList({
    platformDb: context.platformDb.db,
    mail: context.mail,
    mailer: createMailerClient(null),
    config: context.config,
  });
  await runOnce({
    connectionString: workerConnectionString(platformTestUrl()),
    taskList: {
      'vendor.onboarding_profile_submitted': tasks['vendor.onboarding_profile_submitted']!,
    },
    noHandleSignals: true,
    logger: new Logger(() => () => {}),
    concurrency: 1,
  });
  const notifications = await context.owner.client`
    select title from public.notifications
    where org_id = ${buyer.orgId} and dedupe_key like 'vendor.onboarding_profile_submitted:%'
  `;
  expect(notifications).toEqual([
    { title: 'Vendor profile submitted for review' },
    { title: 'Vendor profile submitted for review' },
  ]);
  const deleted = await call(context, 'POST', '/v1/auth/account/delete', {
    as: actor,
    body: { confirm: 'DELETE' },
  });
  expect(deleted.statusCode, deleted.body).toBe(200);
  expect((await open(actor)).statusCode).toBe(401);
  const immutable = await context.owner.client`
    select revision from enterprise_suite.vendor_onboarding_profile_revisions
    where org_id = ${buyer.orgId} and vendor_id = ${vendorId} order by revision
  `;
  expect(immutable).toEqual([{ revision: 1 }, { revision: 2 }]);
}, 90_000);

it('filters and paginates tenant vendor records without projecting verified contacts or evidence', async () => {
  const company = await createCompany(context, { roles: ['read_only'] });
  const outsider = await createCompany(context);
  for (const as of [company.owner, outsider.owner]) {
    const enabled = await call(context, 'PUT', '/v1/enterprise/status', {
      as,
      body: { enabled: true },
    });
    expect(enabled.statusCode, enabled.body).toBe(200);
  }
  const template = await call(context, 'POST', '/v1/enterprise/bidding/scope-templates', {
    as: company.owner,
    headers: { 'if-match': '"0"' },
    body: {
      tradeId: null,
      trade: 'Directory fixtures',
      name: 'Verified directory scope',
      scope: 'Inspect the approved utility trench.',
      reason: 'Reviewed the directory trade.',
      clientRequestId: randomUUID(),
    },
  });
  expect(template.statusCode, template.body).toBe(201);
  async function add(legalName: string, email: string) {
    const entry = await call(context, 'POST', endpoint, {
      as: company.owner,
      body: {
        legalName,
        contactEmail: email,
        verificationReference: 'Private enrollment verification',
        tradeIds: [template.json().tradeId],
        clientRequestId: randomUUID(),
      },
    });
    expect(entry.statusCode, entry.body).toBe(201);
    return entry.json().id;
  }
  const alpha = await add('Alpha Utility Services', 'alpha-fixture@example.test');
  const beta = await add('Beta Roofing Supply', 'beta-fixture@example.test');
  const gamma = await add('Gamma Utility Fixtures', 'gamma-fixture@example.test');
  const path = '/v1/enterprise/vendors/directory';
  const first = await call(context, 'GET', path + '?limit=1', { as: company.owner });
  expect(first.statusCode, first.body).toBe(200);
  expect(first.headers['cache-control']).toBe('private, no-store');
  expect(first.json()).toEqual({
    items: [
      {
        id: alpha,
        legalName: 'Alpha Utility Services',
        status: 'pending',
        profileRevision: null,
        tradeNames: [],
        regionCodes: [],
        nextReviewOn: null,
      },
    ],
    nextCursor: alpha,
  });
  const next = await call(context, 'GET', path + '?limit=1&cursor=' + alpha, { as: company.owner });
  expect(next.json()).toMatchObject({ items: [{ id: beta }], nextCursor: beta });
  const filtered = await call(context, 'GET', path + '?search=utility&status=pending', {
    as: company.owner,
  });
  expect(filtered.json().items.map(({ id }: { id: string }) => id)).toEqual([alpha, gamma]);
  expect(filtered.body).not.toMatch(/@|verification|token/i);
  const empty = await call(context, 'GET', path + '?status=approved', { as: company.owner });
  expect(empty.json()).toEqual({ items: [], nextCursor: null });
  expect((await call(context, 'GET', path, { as: company.as('read_only') })).statusCode).toBe(403);
  expect(
    (await call(context, 'GET', path + '?cursor=' + alpha, { as: outsider.owner })).statusCode,
  ).toBe(404);
  expect((await call(context, 'GET', path, { as: outsider.owner })).json()).toEqual({
    items: [],
    nextCursor: null,
  });
}, 90_000);
