// Vercel build command for the API (vercel.json). Runs from apps/api.
//
// 1. Bundles the API (tsup), the same bundle Render runs.
// 2. Production only: applies migrations with the owner connection and gives the restricted
//    fieldline_app role its login password (APP_DB_PASSWORD), as scripts/render-start.mjs does at
//    start-up on Render. Preview builds never touch the production database.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import postgres from 'postgres';

const run = (cmd, args) => {
  const result = spawnSync(cmd, args, { stdio: 'inherit', env: process.env });
  if (result.status !== 0) process.exit(result.status ?? 1);
};

// Vercel's Neon integration: the direct connection is DATABASE_URL_UNPOOLED.
if (process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;

run('npm', ['run', 'build']);
// Vercel wants an output directory even when everything is a function.
mkdirSync('public', { recursive: true });
writeFileSync('public/.keep', '');

if (process.env.VERCEL_ENV !== 'production') {
  console.info('[vercel-build] not production: skipping migrations.');
  process.exit(0);
}
const ownerUrl = process.env.DATABASE_URL;
const appPassword = process.env.APP_DB_PASSWORD;
if (!ownerUrl || !appPassword) {
  console.error('[vercel-build] DATABASE_URL and APP_DB_PASSWORD must be set.');
  process.exit(1);
}

run('node', ['dist/migrate.js']);

const admin = postgres(ownerUrl, { max: 1, onnotice: () => {} });
try {
  const literal = `'${appPassword.replace(/'/g, "''")}'`;
  await admin.unsafe(`ALTER ROLE fieldline_app LOGIN PASSWORD ${literal}`);
  console.info('[vercel-build] fieldline_app login enabled');
} finally {
  await admin.end();
}

// One-time data move from Render (scripts/copy-from-render.mjs). Set RENDER_DATABASE_URL to the
// old database's External Database URL; remove it once the copy is done.
if (process.env.RENDER_DATABASE_URL) {
  const { copyFromRender } = await import('./copy-from-render.mjs');
  await copyFromRender({
    sourceUrl: process.env.RENDER_DATABASE_URL,
    targetUrl: ownerUrl,
    force: process.env.RENDER_COPY_FORCE === '1',
  });
}
