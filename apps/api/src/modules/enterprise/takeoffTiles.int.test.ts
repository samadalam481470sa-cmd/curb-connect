import { randomUUID } from 'node:crypto';
import { Logger, runOnce } from 'graphile-worker';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { pdfFromPages } from '../../../test/fixtures/plan-pdf';
import {
  call,
  createCompany,
  createTestContext,
  platformTestUrl,
  sha256Hex,
  type TestContext,
} from '../../../test/helpers';
import { workerConnectionString } from '../../jobs/install';
import { buildTaskList } from '../../jobs/tasks';
import { createMailerClient } from '../../services/mailer-client';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext({
    scanner: {
      name: 'isolated drawing scanner',
      async scan() {
        return 'clean';
      },
    },
  });
});
afterEach(async () => {
  const ids = [...ctx.tracked.orgIds];
  await ctx.owner.client.begin(async (sql) => {
    await sql`set local session_replication_role = replica`;
    for (const table of [
      'takeoff_tile_preparations',
      'takeoff_plan_sheets',
      'takeoff_plan_sets',
      'documents',
      'document_sets',
      'projects',
      'settings',
      'audit_events',
    ])
      await sql`delete from enterprise_suite.${sql(table)} where org_id = any(${ids}::uuid[])`;
  });
  await ctx.cleanup();
});
afterAll(async () => {
  await ctx.close();
});

describe('Scoped high-resolution Takeoff tiles', () => {
  it('queues each scanned sheet during import and deduplicates concurrent plan requests', async () => {
    const company = await createCompany(ctx, { roles: ['estimator'] });
    const estimator = company.as('estimator');
    const api = (method: 'GET' | 'POST' | 'PUT', url: string, body?: object, as = estimator) =>
      call(ctx, method, url, { as, body });
    expect(
      (await api('PUT', '/v1/enterprise/status', { enabled: true }, company.owner)).statusCode,
    ).toBe(200);
    const project = await api(
      'POST',
      '/v1/enterprise/projects',
      { name: 'Scanned site plans' },
      company.owner,
    );
    expect(project.statusCode, project.body).toBe(201);
    const root = '/v1/enterprise/projects/' + project.json().id;
    const pdf = Buffer.from(
      pdfFromPages([
        { width: 240, height: 180, content: '0 0 0 rg 15 15 120 90 re f' },
        { width: 360, height: 250, content: '0 0 0 rg 15 15 200 120 re f' },
      ]),
    );
    const source = await api(
      'POST',
      root + '/documents',
      {
        title: 'Scanned site drawings',
        category: 'plans',
        filename: 'scanned-site.pdf',
        contentBase64: pdf.toString('base64'),
        clientRequestId: randomUUID(),
      },
      company.owner,
    );
    expect(source.statusCode, source.body).toBe(201);
    const version = source.json();
    expect(version.scanStatus).toBe('clean');
    const imports = root + '/takeoff/plan-sets';
    const request = {
      title: 'Imported scanned site',
      revisionLabel: 'A',
      versionIds: [version.id],
      clientRequestId: randomUUID(),
    };
    const imported = await Promise.all([
      api('POST', imports, request),
      api('POST', imports, request),
    ]);
    expect(
      imported.map(({ statusCode }) => statusCode).sort(),
      imported.map(({ body }) => body).join('\n'),
    ).toEqual([200, 201]);
    const saved = imported[0]!.json();
    expect(imported[1]!.json()).toEqual(saved);
    expect(saved.sheetCount).toBe(2);
    expect((await api('POST', imports, { ...request, prepareTiles: false })).statusCode).toBe(409);
    const set = imports + '/' + saved.id;
    const detail = await api('GET', set);
    expect(detail.statusCode, detail.body).toBe(200);
    const tilePaths = (detail.json() as { sheets: { id: string }[] }).sheets.map(
      ({ id }: { id: string }) => set + '/sheets/' + id + '/tiles?sourceVersionId=' + version.id,
    );
    const initial = await Promise.all(tilePaths.map((path: string) => api('GET', path)));
    expect(initial.map((rsp) => rsp.json().state)).toEqual(['queued', 'queued']);
    const worker = buildTaskList({
      platformDb: ctx.platformDb.db,
      mail: ctx.mail,
      mailer: createMailerClient(null),
      config: ctx.config,
      jobsiteMedia: { storage: ctx.storage, scanner: null },
    });
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      noHandleSignals: true,
      concurrency: 1,
      taskList: { 'takeoff.tiles_prepare': worker['takeoff.tiles_prepare']! },
      logger: new Logger(() => () => {}),
    });
    const ready = await Promise.all(tilePaths.map((path: string) => api('GET', path)));
    expect(ready.map((rsp) => rsp.json().state)).toEqual(['ready', 'ready']);
    expect(ready.map((rsp) => rsp.json().manifest.sourceSha256)).toEqual([
      sha256Hex(pdf),
      sha256Hex(pdf),
    ]);
    const events = await ctx.owner
      .client`select status from public.domain_events where org_id = ${company.orgId} and event_type = 'takeoff.tiles_prepare'`;
    expect(events).toEqual([{ status: 'dispatched' }, { status: 'dispatched' }]);
  });

  it('prepares exact checked tiles for an earlier sheet and denies foreign access', async () => {
    const company = await createCompany(ctx, { roles: ['estimator', 'reviewer'] });
    const outsiders = await createCompany(ctx);
    const owner = company.owner;
    const estimator = company.as('estimator');
    const reviewer = company.as('reviewer');
    const api = (
      method: 'GET' | 'POST' | 'PUT',
      url: string,
      body?: object,
      as = owner,
      revision?: number,
    ) =>
      call(ctx, method, url, {
        as,
        body,
        ...(revision === undefined ? {} : { headers: { 'if-match': '"' + revision + '"' } }),
      });
    for (const as of [owner, outsiders.owner]) {
      expect((await api('PUT', '/v1/enterprise/status', { enabled: true }, as)).statusCode).toBe(
        200,
      );
    }
    const project = await api('POST', '/v1/enterprise/projects', { name: 'Vector plan tiles' });
    expect(project.statusCode, project.body).toBe(201);
    const root = '/v1/enterprise/projects/' + project.json().id;
    const planPdf = Buffer.from(
      pdfFromPages([{ width: 1200, height: 600, content: '0 0 0 rg 0 300 1200 100 re f' }]),
    );
    const created = await api('POST', root + '/documents', {
      title: 'Original drawing',
      category: 'plans',
      filename: 'signed-plan.pdf',
      contentBase64: planPdf.toString('base64'),
      clientRequestId: randomUUID(),
    });
    expect(created.statusCode, created.body).toBe(201);
    const initial = created.json();
    const imported = await api(
      'POST',
      root + '/takeoff/plan-sets',
      {
        title: 'Approved takeoff drawing',
        revisionLabel: 'Original A',
        prepareTiles: false,
        versionIds: [initial.id],
        clientRequestId: randomUUID(),
      },
      estimator,
    );
    expect(imported.statusCode, imported.body).toBe(201);
    const planId = imported.json().id;
    const details = await api('GET', root + '/takeoff/plan-sets/' + planId);
    const sheetId = details.json().sheets[0].id;
    const path = root + '/takeoff/plan-sets/' + planId + '/sheets/' + sheetId + '/tiles';
    const newer = await api(
      'POST',
      root + '/documents/' + initial.documentSetId + '/versions',
      {
        filename: 'new-drawing.pdf',
        revisionNote: 'Fixture plan changed.',
        contentBase64: Buffer.from(pdfFromPages([{ width: 720, height: 600 }])).toString('base64'),
        clientRequestId: randomUUID(),
      },
      owner,
      1,
    );
    expect(newer.statusCode, newer.body).toBe(201);
    const query = '?sourceVersionId=' + initial.id;
    expect((await api('GET', path + query, undefined, outsiders.owner)).statusCode).toBe(404);
    expect((await api('GET', path + '?sourceVersionId=' + newer.json().id)).statusCode).toBe(404);
    const unprepared = await api('GET', path + query, undefined, reviewer);
    expect(unprepared.statusCode, unprepared.body).toBe(200);
    expect(unprepared.json()).toMatchObject({
      sheetId,
      sourceVersionId: initial.id,
      state: 'unprepared',
      revision: 0,
      manifest: null,
    });
    const input = {
      sourceVersionId: initial.id,
      expectedRevision: 0,
      clientRequestId: randomUUID(),
    };
    expect((await api('POST', path, input, reviewer)).statusCode).toBe(403);
    const queued = await Promise.all([
      api('POST', path, input, estimator),
      api('POST', path, input, estimator),
    ]);
    expect(
      queued.map(({ statusCode }) => statusCode).sort(),
      queued.map(({ body }) => body).join('\n'),
    ).toEqual([200, 202]);
    expect(queued[0]!.json()).toEqual(queued[1]!.json());
    expect(queued[0]!.json()).toMatchObject({ state: 'queued', revision: 1, manifest: null });
    expect((await api('GET', path + '/0/0/0' + query)).statusCode).toBe(404);
    const workers = buildTaskList({
      platformDb: ctx.platformDb.db,
      mail: ctx.mail,
      mailer: createMailerClient(null),
      config: ctx.config,
      jobsiteMedia: { storage: ctx.storage, scanner: null },
    });
    await runOnce({
      connectionString: workerConnectionString(platformTestUrl()),
      noHandleSignals: true,
      concurrency: 1,
      taskList: { 'takeoff.tiles_prepare': workers['takeoff.tiles_prepare']! },
      logger: new Logger(() => () => {}),
    });
    const ready = await api('GET', path + query, undefined, reviewer);
    expect(ready.statusCode, ready.body).toBe(200);
    const receipt = ready.json();
    expect(receipt).toMatchObject({
      state: 'ready',
      revision: 3,
      sourceVersionId: initial.id,
      manifest: { sourceSha256: sha256Hex(planPdf), edge: 512 },
    });
    const levels = receipt.manifest.levels;
    expect(
      levels.map((entry: { width: number; height: number }) => [entry.width, entry.height]),
    ).toEqual([
      [900, 450],
      [1800, 900],
      [3600, 1800],
    ]);
    const tile = await api('GET', path + '/2/1/0' + query, undefined, estimator);
    expect(tile.statusCode).toBe(200);
    expect(tile.headers['content-type']).toBe('image/png');
    expect(tile.headers['cache-control']).toBe('private, no-store');
    const info = await sharp(tile.rawPayload).metadata();
    expect(info).toMatchObject({ width: 512, height: 512 });
    const metadata = levels[2].tiles.find(
      (entry: { row: number; column: number }) => entry.row === 1 && entry.column === 0,
    );
    expect(sha256Hex(tile.rawPayload)).toBe(metadata.sha256);
    expect((await sharp(tile.rawPayload).stats()).channels[0]?.min).toBe(0);
    expect((await api('GET', path + '/2/1/0' + query, undefined, outsiders.owner)).statusCode).toBe(
      404,
    );
    expect((await api('GET', path + '/2/7/7' + query)).statusCode).toBe(404);
    expect((await api('POST', path, input, estimator)).json()).toEqual(receipt);
    expect(
      await ctx.owner
        .client`select status from public.domain_events where org_id = ${company.orgId} and event_type = 'takeoff.tiles_prepare'`,
    ).toEqual([{ status: 'dispatched' }]);
  });
});
