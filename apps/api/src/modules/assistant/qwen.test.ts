import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unitTestConfig } from '../../../test/support/config';
import { registerProblemHandlers } from '../../http/problem';
import assistantModule from './index';

async function fixture(configured: boolean, permission: 'allowed' | 'denied' | 'signed-out') {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerProblemHandlers(app);
  app.decorate('config', unitTestConfig({
    HOME_AI_BASE_URL: 'https://other.invalid/v1',
    ...(configured && { QWEN_CHAT_BASE_URL: 'https://qwen.invalid/v1', QWEN_CHAT_API_KEY: 'fixture-only' }),
  }));
  if (permission !== 'signed-out') app.addHook('onRequest', async (request) => {
    request.auth = {
      sessionId: 'session', userId: 'user',
      user: { id: 'user', displayName: 'Fixture', email: null, locale: 'en' },
      session: { idleExpiresAt: new Date(), absoluteExpiresAt: new Date(), activeOrgId: 'org' },
      org: { orgId: 'org', orgDisplayName: 'Fixture', membershipId: 'member', role: 'owner',
        permissions: new Set(permission === 'allowed' ? ['search:read'] : []),
        access: 'trial', trialDaysLeft: 7 },
      orgUnavailableReason: null,
    };
  });
  await app.register(assistantModule, { prefix: '/v1' });
  return app;
}

function ask(app: Awaited<ReturnType<typeof fixture>>) {
  return app.inject({ method: 'POST', url: '/v1/assistant/ask', payload: {
    engine: 'qwen', question: 'What is a curb?', context: 'private-project-context',
    history: [{ role: 'user', content: 'What does a sidewalk do?' }],
  } });
}

describe('Qwen chat HTTP contract', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses only the configured Qwen endpoint and sends no tool or project context', async () => {
    const upstream = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ choices: [{ message: { content: 'A raised edge.' } }] }));
    vi.stubGlobal('fetch', upstream);
    const app = await fixture(true, 'allowed');
    try {
      const result = await ask(app);
      expect(result.statusCode).toBe(200);
      expect(result.json()).toMatchObject({ source: 'qwen', model: 'qwen2.5:7b-instruct', answer: 'A raised edge.' });
      expect(upstream).toHaveBeenCalledExactlyOnceWith('https://qwen.invalid/v1/chat/completions', expect.objectContaining({
        method: 'POST', headers: expect.objectContaining({ authorization: 'Bearer fixture-only' }),
      }));
      const body = JSON.parse(String(upstream.mock.calls[0]?.[1]?.body));
      expect(body.tools).toBeUndefined();
      expect(body.messages).toContainEqual({ role: 'user', content: 'What does a sidewalk do?' });
      expect(JSON.stringify(body)).not.toContain('private-project-context');
    } finally { await app.close(); }
  });

  it.each([
    [false, 'allowed', 503, 0],
    [true, 'allowed', 503, 1],
    [true, 'denied', 403, 0],
    [true, 'signed-out', 401, 0],
  ] as const)('fails closed without fallback (configured=%s, session=%s)', async (configured, permission, status, count) => {
    const upstream = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', upstream);
    const app = await fixture(configured, permission);
    try {
      expect((await ask(app)).statusCode).toBe(status);
      expect(upstream).toHaveBeenCalledTimes(count);
    } finally { await app.close(); }
  });
});
