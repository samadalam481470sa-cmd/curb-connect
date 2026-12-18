// `assistant` module: Ask Field Pro. POST /assistant/ask answers questions through the always-on
// home AI server, with the open model as backup. GET /assistant/status reports which is reachable.
// GET /assistant/help searches the built-in help topics, which work with no AI connected
// (Phase F item 28: the assistant is embedded inside tools and falls back to help, never to a
// made-up answer).
import {
  AiSearchRequestSchema,
  AiSearchResponseSchema,
  AssistantAskRequestSchema,
  AssistantAskResponseSchema,
  AssistantHelpResponseSchema,
  AssistantStatusResponseSchema,
  HouseModelChatRequestSchema,
  HouseModelChatResponseSchema,
} from '@fieldline/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertCan, requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { chatOpenModel } from '../../services/open-model';
import { answerQuestion, AssistantUnavailable, DISCLAIMER, probeModelServer } from './assistant';
import { answerHouseModelQuestion } from './houseModel';
import {
  answerBusinessSearch,
  BusinessSearchRequestSchema,
  BusinessSearchResponseSchema,
  monthRange,
  pickBusinessTools,
  runBusinessTools,
} from './businessTools';
import { runAiSearch } from './aiSearch';
import { searchHelp } from './help';

const assistantModule: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/assistant/ai-search',
    {
      bodyLimit: 768 * 1024,
      config: { permission: 'search:read', rateLimit: { max: 12, timeWindow: '1 minute' } },
      schema: {
        tags: ['assistant'],
        summary: 'Ask an open model questions and calculate from pasted data',
        body: AiSearchRequestSchema,
        response: { 200: AiSearchResponseSchema },
      },
    },
    async (request) => {
      requireOrg(request);
      const { homeAi, openModel } = request.server.config;
      try {
        return await runAiSearch([homeAi, openModel], request.body);
      } catch (error) {
        if (error instanceof AssistantUnavailable) {
          throw problem('dependency_unavailable', 'AI Search is unavailable. Try again when the model is online.', { retryable: true });
        }
        throw error;
      }
    },
  );

  app.post(
    '/assistant/ask',
    {
      config: { permission: 'search:read', rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['assistant'],
        summary: 'Ask Field Pro: general questions, home-build help and search help',
        body: AssistantAskRequestSchema,
        response: { 200: AssistantAskResponseSchema },
      },
    },
    async (request) => {
      assertCan(request, 'search:read');
      const { homeAi, openModel, qwenChat } = request.server.config;
      const { question, mode, history, context, engine } = request.body;
      const qwen = engine === 'qwen';
      if (qwen && !qwenChat) {
        throw problem('dependency_unavailable', 'Qwen chat is not connected on this server. App controls still work.');
      }
      try {
        const result = await answerQuestion(
          qwen ? { home: qwenChat, backup: null } : { home: homeAi, backup: openModel },
          { question, mode, history, ...(!qwen && context !== undefined && { context }) },
          (settings, messages) => chatOpenModel(settings, { messages, ...(qwen && { maxTokens: 700, timeoutMs: 45_000 }) }),
          (error) => {
            if (qwen) request.log.warn('Qwen model did not answer');
            else request.log.warn({ err: error }, 'assistant model failed, trying the next one');
          },
        );
        return { ...result, source: qwen ? ('qwen' as const) : result.source, mode, disclaimer: DISCLAIMER };
      } catch (error) {
        if (error instanceof AssistantUnavailable) {
          throw problem(
            'dependency_unavailable',
            qwen ? 'Qwen did not answer. Try again when the model is online.' :
              'The AI is not reachable right now. If the home server is off, start it and try again.',
            { retryable: true },
          );
        }
        throw error;
      }
    },
  );

  app.post(
    '/assistant/house-model',
    {
      config: { permission: 'search:read', rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['assistant'],
        summary:
          'Ask questions about the house model on screen (rooms, areas, schedule) in plain language; read-only, answers from the client-computed summary only',
        body: HouseModelChatRequestSchema,
        response: { 200: HouseModelChatResponseSchema },
      },
    },
    async (request) => {
      requireOrg(request);
      const { homeAi, openModel } = request.server.config;
      const { question, history, model } = request.body;
      try {
        const result = await answerHouseModelQuestion(
          { home: homeAi, backup: openModel },
          { question, history, model },
          (settings, messages) => chatOpenModel(settings, { messages }),
          (error) =>
            request.log.warn({ err: error }, 'house-model chat model failed, trying the next one'),
        );
        return { ...result, disclaimer: DISCLAIMER };
      } catch (error) {
        if (error instanceof AssistantUnavailable) {
          throw problem(
            'dependency_unavailable',
            'House-model chat needs an AI model, and none is reachable right now. The room schedule and concept check on this page still work without AI.',
            { retryable: true },
          );
        }
        throw error;
      }
    },
  );

  app.post(
    '/assistant/business-search',
    {
      config: { permission: 'search:read', rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['assistant'],
        summary:
          'AI Search over the company’s own business data: signed contracts, open roof quotes, funnel pipeline, jobs by status, outstanding invoices (read-only)',
        body: BusinessSearchRequestSchema,
        response: { 200: BusinessSearchResponseSchema },
      },
    },
    async (request) => {
      const org = requireOrg(request);
      const { question, month } = request.body;
      const range = monthRange(month);
      const tools = pickBusinessTools(question);
      // Read-only: each tool runs one scoped SELECT inside this tenant transaction.
      const results = await tenantTx(request, (tx) => runBusinessTools(tx, org.orgId, tools, range));
      const { homeAi, openModel } = request.server.config;
      const outcome = await answerBusinessSearch({
        question,
        results,
        range,
        models: { home: homeAi, backup: openModel },
        chat: (settings, messages) => chatOpenModel(settings, { messages }),
        onFallback: (error) =>
          request.log.warn({ err: error }, 'business-search model failed, trying the next one'),
      });
      return { ...outcome, disclaimer: DISCLAIMER };
    },
  );

  app.get(
    '/assistant/status',
    {
      config: { permission: 'search:read', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['assistant'],
        summary: 'Which AI servers are reachable for Ask Field Pro',
        response: { 200: AssistantStatusResponseSchema },
      },
    },
    async (request) => {
      requireOrg(request);
      const { homeAi, openModel } = request.server.config;
      const homeServer = homeAi
        ? (await probeModelServer(homeAi))
          ? ('online' as const)
          : ('offline' as const)
        : ('not_configured' as const);
      return {
        homeServer,
        backupModel: openModel ? ('configured' as const) : ('not_configured' as const),
        available: homeServer === 'online' || openModel !== null,
        qwenConfigured: request.server.config.qwenChat != null,
      };
    },
  );

  app.get(
    '/assistant/help',
    {
      config: { permission: 'search:read', rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['assistant'],
        summary: 'Built-in help topics (work with no AI connected)',
        querystring: z.object({
          q: z.string().trim().max(200).default(''),
          tool: z.string().trim().max(64).optional(),
        }),
        response: { 200: AssistantHelpResponseSchema },
      },
    },
    async (request) => {
      requireOrg(request);
      const { homeAi, openModel } = request.server.config;
      return {
        topics: searchHelp(request.query.q, request.query.tool),
        aiAvailable: homeAi !== null || openModel !== null,
      };
    },
  );
};

export default assistantModule;
