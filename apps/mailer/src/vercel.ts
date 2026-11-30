// Vercel entry point (api/index.mjs re-exports the bundle). Builds the same mail server as
// main.ts once per function instance and hands every request to it instead of listening on a port.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { buildMailer } from './app';
import { loadConfig } from './config';
import { createProviders } from './providers';
import { openStore } from './store';

// Vercel's Neon integration names the direct connection DATABASE_URL_UNPOOLED.
process.env.MAILER_DATABASE_URL ??= process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;

let appPromise: Promise<FastifyInstance> | undefined;

function getApp(): Promise<FastifyInstance> {
  appPromise ??= (async () => {
    const config = loadConfig();
    const store = await openStore(config);
    const app = await buildMailer({
      config,
      store,
      providers: createProviders(config),
      logger: { level: config.logLevel },
    });
    await app.ready();
    return app;
  })().catch((error: unknown) => {
    appPromise = undefined;
    throw error;
  });
  return appPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const app = await getApp();
  app.server.emit('request', req, res);
}
