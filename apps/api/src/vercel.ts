// Vercel entry point (apps/api/api/index.mjs re-exports this). Vercel runs the API as a function
// instead of a long-running server, so this file does what main.ts and worker.ts do on Render:
//
// 1. Builds the same Fastify app once per function instance and hands every request to it.
// 2. Runs queued jobs (invitations, notifications, outreach sends) right after any request that
//    may have queued one, so they go out as quickly as they did with the inline worker.
// 3. Serves POST /internal/jobs/tick, called every few minutes by the GitHub Actions timer
//    (.github/workflows/vercel-jobs.yml). It runs the scheduled jobs (morning permit search,
//    outreach, permit-source refresh...) with the same crontab as worker.ts. Each crontab line
//    gets a `fill` window, so a run that falls between two ticks still happens on the next tick.
//    The caller must present a GitHub Actions OIDC token for this repository.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { waitUntil } from '@vercel/functions';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import postgres from 'postgres';
import { buildApp } from './app';
import { loadConfig } from './config';
import { createDatabase } from './db/client';
import { assertRestrictedRuntimeRole } from './db/runtime';
import { workerConnectionString } from './jobs/install';
import { OUTREACH_CRONTAB } from './jobs/outreach';
import { PERMIT_SOURCES_CRONTAB } from './jobs/permitSources';
import { PORTAL_CAPTURE_CRONTAB } from './jobs/portalCapture';
import { VENDOR_EXPIRY_CRONTAB } from './modules/enterprise/vendorExpiryWarningData';
import { GOV_OPPORTUNITIES_CRONTAB } from './jobs/govOpportunities';
import { FUNNEL_CRONTAB } from './modules/permitLeads/funnel/jobs';
import { PERMIT_WATCH_CRONTAB } from './jobs/permitWatch';
import { buildTaskList } from './jobs/tasks';
import { createMailAdapter } from './services/mail';
import { createMailerClient } from './services/mailer-client';

// Vercel's Neon integration names the direct (unpooled) connection DATABASE_URL_UNPOOLED. The API
// needs a direct connection: the worker role is chosen with a startup option the pooler drops.
if (process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;
// The restricted fieldline_app login, derived the same way scripts/render-start.mjs does it.
if (!process.env.APP_DATABASE_URL && process.env.DATABASE_URL && process.env.APP_DB_PASSWORD) {
  const appUrl = new URL(process.env.DATABASE_URL);
  appUrl.username = 'fieldline_app';
  appUrl.password = process.env.APP_DB_PASSWORD;
  process.env.APP_DATABASE_URL = appUrl.toString();
}

const config = loadConfig();

// Keeps the DWG converter and its WebAssembly in the function bundle: dist/dwg-worker.js loads
// them from a worker thread, which the bundle tracer cannot follow on its own.
export async function keepInBundle() {
  await import('@mlightcad/libredwg-web');
}

type App = Awaited<ReturnType<typeof buildApp>>;
let appPromise: Promise<App> | undefined;

function getApp(): Promise<App> {
  appPromise ??= (async () => {
    const appUrl = config.database.appUrl;
    if (!appUrl) throw new Error('APP_DATABASE_URL (or APP_DB_PASSWORD) is not set.');
    const database = createDatabase(appUrl, { max: Math.min(config.database.poolMax, 5) });
    // BINDING DB ROLE RULE: refuse to serve requests on a role that bypasses RLS.
    await assertRestrictedRuntimeRole(database);
    const platformDatabase = createDatabase(config.database.url, {
      max: 2,
      applicationName: 'api-platform',
    });
    const app = await buildApp({ config, database, platformDatabase });
    await app.ready();
    return app;
  })().catch((error: unknown) => {
    appPromise = undefined;
    throw error;
  });
  return appPromise;
}

type TaskList = ReturnType<typeof buildTaskList>;
let taskListCache: TaskList | undefined;

function taskList(): TaskList {
  if (!taskListCache) {
    const platform = createDatabase(config.database.url, { max: 4, applicationName: 'worker' });
    taskListCache = buildTaskList({
      platformDb: platform.db,
      mail: createMailAdapter(config),
      mailer: createMailerClient(config.mailer),
      config,
    });
  }
  return taskListCache;
}

const FILL: Record<string, string> = { outreach_tick: '15m', permit_watch_all_day: '2h' };

/** worker.ts's crontab, with a backfill window on every line (see the header comment). */
export function vercelCrontab(): string {
  return [
    OUTREACH_CRONTAB,
    PERMIT_WATCH_CRONTAB,
    PERMIT_SOURCES_CRONTAB,
    GOV_OPPORTUNITIES_CRONTAB,
    FUNNEL_CRONTAB,
    PORTAL_CAPTURE_CRONTAB,
    VENDOR_EXPIRY_CRONTAB,
  ]
    .join('\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      if (line.includes('fill=')) return line;
      const task = line.split(/\s+/)[5] ?? '';
      const fill = `fill=${FILL[task] ?? '1d'}`;
      return line.includes('?') ? `${line}&${fill}` : `${line} ?${fill}`;
    })
    .join('\n');
}

let draining: Promise<void> | undefined;

/** Runs every job that is due now, then returns (graphile-worker runOnce). */
function drainJobs(): Promise<void> {
  draining ??= (async () => {
    const { runOnce } = await import('graphile-worker');
    await runOnce({
      connectionString: workerConnectionString(config.database.url),
      concurrency: config.worker.concurrency,
      noHandleSignals: true,
      taskList: taskList(),
    });
  })()
    .catch((error: unknown) => console.error('[jobs] run failed', error))
    .finally(() => {
      draining = undefined;
    });
  return draining;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Scheduled tick: starts the full runner (crontab included) and stops it when the queue is idle. */
async function tick(budgetMs: number): Promise<{ ranForMs: number }> {
  const started = Date.now();
  const { run } = await import('graphile-worker');
  const connectionString = workerConnectionString(config.database.url);
  const runner = await run({
    connectionString,
    concurrency: config.worker.concurrency,
    noHandleSignals: true,
    pollInterval: 1000,
    crontab: vercelCrontab(),
    taskList: taskList(),
  });
  const sql = postgres(connectionString, { max: 1, onnotice: () => {} });
  try {
    await sleep(5000); // lets the crontab backfill queue its jobs
    while (Date.now() - started < budgetMs) {
      const [row] = await sql<{ pending: number }[]>`
        select count(*)::int as pending from graphile_worker.jobs
        where (locked_at is null and run_at <= now() and attempts < max_attempts)
           or locked_at > now() - interval '10 minutes'`;
      if (!row || row.pending === 0) break;
      await sleep(2000);
    }
  } finally {
    await sql.end({ timeout: 5 }).catch(() => undefined);
    await runner.stop();
  }
  return { ranForMs: Date.now() - started };
}

const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com';
const githubKeys = createRemoteJWKSet(new URL(`${GITHUB_ISSUER}/.well-known/jwks`));

async function isTrustedTimer(req: IncomingMessage): Promise<boolean> {
  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Bearer ')) return false;
  const repository = process.env.JOBS_GITHUB_REPOSITORY ?? 'samadalam481470sa-cmd/curb-connect';
  try {
    const { payload } = await jwtVerify(header.slice(7), githubKeys, {
      issuer: GITHUB_ISSUER,
      audience: 'curb-connect-jobs',
    });
    return payload.repository === repository && payload.ref === 'refs/heads/main';
  } catch {
    return false;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const path = (req.url ?? '/').split('?')[0];
  if (path === '/internal/jobs/tick') {
    if (req.method !== 'POST' || !(await isTrustedTimer(req))) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    try {
      sendJson(res, 200, await tick(240_000));
    } catch (error) {
      console.error('[jobs] tick failed', error);
      sendJson(res, 500, { error: 'tick failed' });
    }
    return;
  }

  const app = await getApp();
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    waitUntil(new Promise((resolve) => res.once('finish', resolve)).then(drainJobs));
  }
  app.server.emit('request', req, res);
}
