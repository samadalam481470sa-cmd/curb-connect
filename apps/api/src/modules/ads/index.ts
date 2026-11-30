// `ads` module: the Facebook Ads section (Meta Business Manager). The Meta
// connector is NOT connected today — access needs the owner's linked
// Facebook account (Meta Accounts Center), the Meta Business Manager
// professional consent, and an ad account with a payment method. Following
// the gated-integration pattern (QuickBooks, payments rail): the status
// endpoint names exactly what is missing, performance reads answer with the
// honest not-connected state, and nothing invents ad figures. Ad spend is
// real money: reads first, campaign drafts are local records created PAUSED
// by design, and activation is a separate owner-approved step that states
// the daily budget — never automatic, never a recurring change. What works
// today without Meta: grounded suggestions from stored Field Pro data,
// local paused drafts, and lead intake into sales leads under a per-org
// "Facebook Ads" source (the sales.lead_created outbox task picks them up
// for follow-ups exactly like manually entered leads).
import { createHash, randomUUID } from 'node:crypto';
import {
  ActivateAdCampaignDraftSchema,
  AdCampaignDraftListSchema,
  AdCampaignDraftResultSchema,
  AdCampaignDraftSchema,
  AdLeadIntakeResultSchema,
  AdLeadIntakeSchema,
  AdsExplainRequestSchema,
  AdsExplainResponseSchema,
  AdsLeadsSummarySchema,
  AdsPerformanceSchema,
  AdsRecordStepRequestSchema,
  AdsSetAccountRequestSchema,
  AdsStatusSchema,
  AdsSuggestionsResponseSchema,
  CreateAdCampaignDraftSchema,
  UuidSchema,
} from '@fieldline/contracts';
import { and, count, desc, eq, gte, or } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adCampaignDrafts, adConnections, permitFunnelStages, roofSwaths } from '../../db/schema';
import {
  enterpriseSalesLeadActivities as leadActivities,
  enterpriseSalesLeadSources as leadSources,
  enterpriseSalesLeads as salesLeads,
} from '../../db/schema/enterpriseSalesLeads';
import type { Tx } from '../../db/runtime';
import { platformTx, requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { enqueue } from '../../jobs/outbox';
import { auditRequest } from '../../services/audit';
import { askOpenModelWithFallback } from '../../services/open-model';
import { adsStatus, deriveConnectionState, metaAdsLiveConfigured } from './status';
import { buildSuggestions, type SwathFact } from './suggestions';

const READ = 'ads:read';
const WRITE = 'ads:write';
const MANAGE = 'ads:manage';

export const FACEBOOK_ADS_SOURCE_NAME = 'Facebook Ads';

type DraftRow = typeof adCampaignDrafts.$inferSelect;

function draftDto(row: DraftRow) {
  return {
    id: row.id,
    name: row.name,
    objective: row.objective,
    dailyBudgetMinor: row.dailyBudgetMinor,
    targetZips: row.targetZips,
    suggestionKind: (row.suggestionKind as
      | 'storm_response'
      | 'lead_source_mix'
      | 'permit_pipeline'
      | 'meta_opportunity_score'
      | null) ?? null,
    status: row.status,
    metaCampaignId: row.metaCampaignId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function digest(data: unknown) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

const BLANK_CONSENT = {
  inquiry: { email: 'not_recorded', phone: 'not_recorded' },
  marketing: { email: 'not_recorded', phone: 'not_recorded' },
} as const;

/** Extract the first balanced JSON object from a model reply, or null. */
function extractJsonObject(reply: string): unknown {
  const start = reply.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < reply.length; i++) {
    const ch = reply[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(reply.slice(start, i + 1)) as unknown;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

async function loadConnection(tx: Tx, orgId: string) {
  const [row] = await tx
    .select()
    .from(adConnections)
    .where(eq(adConnections.orgId, orgId))
    .limit(1);
  return row ?? null;
}

const adsModule: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/ads/status',
    {
      config: { permission: READ, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Facebook Ads connection state (and exactly what is missing)',
        response: { 200: AdsStatusSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const row = await tenantTx(request, (tx) => loadConnection(tx, orgId));
      return adsStatus(row, process.env);
    },
  );

  app.post(
    '/ads/connection/step',
    {
      config: { permission: MANAGE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Record an owner-completed Meta connection step',
        body: AdsRecordStepRequestSchema,
        response: { 200: AdsStatusSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const now = new Date();
      const row = await tenantTx(request, async (tx) => {
        const existing = await loadConnection(tx, orgId);
        const patch =
          request.body.step === 'facebook_linked'
            ? { facebookLinkedAt: existing?.facebookLinkedAt ?? now }
            : { consentApprovedAt: existing?.consentApprovedAt ?? now };
        const merged = {
          facebookLinkedAt: existing?.facebookLinkedAt ?? null,
          consentApprovedAt: existing?.consentApprovedAt ?? null,
          adAccountId: existing?.adAccountId ?? null,
          ...patch,
        };
        const state = deriveConnectionState(merged);
        const values = {
          ...patch,
          status: state,
          connectedAt: state === 'connected' ? (existing?.connectedAt ?? now) : (existing?.connectedAt ?? null),
          lastCheckedAt: now,
          lastError: null,
        };
        const [saved] = existing
          ? await tx
              .update(adConnections)
              .set(values)
              .where(eq(adConnections.id, existing.id))
              .returning()
          : await tx.insert(adConnections).values({ orgId, ...values }).returning();
        if (!saved) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'ads.connection_step_recorded',
          resourceType: 'ad_connection',
          resourceId: saved.id,
          after: { step: request.body.step, status: saved.status },
        });
        return saved;
      });
      return adsStatus(row, process.env);
    },
  );

  app.post(
    '/ads/connection/account',
    {
      config: { permission: MANAGE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Name the Meta ad account this company advertises from',
        body: AdsSetAccountRequestSchema,
        response: { 200: AdsStatusSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const now = new Date();
      const adAccountId = request.body.adAccountId.replace(/^act_/, '');
      const row = await tenantTx(request, async (tx) => {
        const existing = await loadConnection(tx, orgId);
        const merged = {
          facebookLinkedAt: existing?.facebookLinkedAt ?? null,
          consentApprovedAt: existing?.consentApprovedAt ?? null,
          adAccountId,
        };
        const state = deriveConnectionState(merged);
        const values = {
          adAccountId,
          adAccountName: request.body.adAccountName ?? existing?.adAccountName ?? null,
          status: state,
          connectedAt: state === 'connected' ? (existing?.connectedAt ?? now) : (existing?.connectedAt ?? null),
          lastCheckedAt: now,
          lastError: null,
        };
        const [saved] = existing
          ? await tx
              .update(adConnections)
              .set(values)
              .where(eq(adConnections.id, existing.id))
              .returning()
          : await tx.insert(adConnections).values({ orgId, ...values }).returning();
        if (!saved) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'ads.ad_account_set',
          resourceType: 'ad_connection',
          resourceId: saved.id,
          after: { adAccountId: saved.adAccountId, status: saved.status },
        });
        return saved;
      });
      return adsStatus(row, process.env);
    },
  );

  app.get(
    '/ads/performance',
    {
      config: { permission: READ, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Campaign performance as returned by Meta (honest empty state until connected)',
        response: { 200: AdsPerformanceSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const row = await tenantTx(request, (tx) => loadConnection(tx, orgId));
      const status = adsStatus(row, process.env);
      if (status.state !== 'connected') {
        return {
          state: 'not_connected' as const,
          message: `No campaign figures are read yet. Still needed: ${status.missing.join('; ') || 'finish the connection steps'}. Nothing is estimated.`,
          period: null,
          campaigns: [],
          deliveryErrors: [],
        };
      }
      if (!metaAdsLiveConfigured(process.env)) {
        return {
          state: 'not_connected' as const,
          message:
            'Your Meta connection steps are recorded, but the API service has no Meta access token configured (META_ADS_ACCESS_TOKEN), so live campaign figures cannot be read yet. Nothing is estimated.',
          period: null,
          campaigns: [],
          deliveryErrors: [],
        };
      }
      return {
        state: 'not_connected' as const,
        message:
          'A Meta access token is configured, but the live campaign read is not finished in this build — figures will appear here once it is verified against your connected account. Nothing is estimated.',
        period: null,
        campaigns: [],
        deliveryErrors: [],
      };
    },
  );

  /** Gather the stored facts the suggestion builders ground on. */
  async function gatherSuggestions(request: Parameters<typeof tenantTx>[0]) {
    const { orgId } = requireOrg(request);
    const since90 = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const since30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const [swathRows, leadRows, funnelRows, draftRows, connection] = await Promise.all([
      platformTx(request, 'ads.storm_signal', (tx) =>
        tx
          .select({
            swathDate: roofSwaths.swathDate,
            featureCount: roofSwaths.featureCount,
            features: roofSwaths.features,
          })
          .from(roofSwaths)
          .where(gte(roofSwaths.swathDate, since30.toISOString().slice(0, 10)))
          .orderBy(desc(roofSwaths.swathDate))
          .limit(31),
      ).catch(() => []),
      tenantTx(request, (tx) =>
        tx
          .select({ sourceName: leadSources.name, leadCount: count() })
          .from(salesLeads)
          .innerJoin(
            leadSources,
            and(eq(leadSources.orgId, salesLeads.orgId), eq(leadSources.id, salesLeads.sourceId)),
          )
          .where(and(eq(salesLeads.orgId, orgId), gte(salesLeads.createdAt, since90)))
          .groupBy(leadSources.name)
          .orderBy(desc(count())),
      ),
      tenantTx(request, (tx) =>
        tx
          .select({ stage: permitFunnelStages.stage, count: count() })
          .from(permitFunnelStages)
          .where(eq(permitFunnelStages.orgId, orgId))
          .groupBy(permitFunnelStages.stage),
      ),
      tenantTx(request, (tx) =>
        tx
          .select({ suggestionKind: adCampaignDrafts.suggestionKind, status: adCampaignDrafts.status })
          .from(adCampaignDrafts)
          .where(eq(adCampaignDrafts.orgId, orgId)),
      ),
      tenantTx(request, (tx) => loadConnection(tx, orgId)),
    ]);
    const swaths: SwathFact[] = swathRows.map((r) => ({
      swathDate: String(r.swathDate),
      featureCount: r.featureCount,
      maxHailIn:
        r.features.length > 0
          ? Math.max(...r.features.map((f) => f.properties.maxHailIn))
          : null,
    }));
    return buildSuggestions({
      swaths,
      leadSources: leadRows.map((r) => ({ sourceName: r.sourceName, leadCount: Number(r.leadCount) })),
      funnel: funnelRows.map((r) => ({ stage: r.stage, count: Number(r.count) })),
      drafts: draftRows,
      connected: deriveConnectionState(connection) === 'connected',
    });
  }

  app.get(
    '/ads/suggestions',
    {
      config: { permission: READ, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Ad suggestions grounded in stored Field Pro data (or honest insufficient data)',
        response: { 200: AdsSuggestionsResponseSchema },
      },
    },
    async (request) => ({ suggestions: await gatherSuggestions(request) }),
  );

  app.post(
    '/ads/suggestions/explain',
    {
      config: { permission: READ, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Phrase one grounded suggestion in plain words with the connected AI model',
        body: AdsExplainRequestSchema,
        response: { 200: AdsExplainResponseSchema },
      },
    },
    async (request) => {
      requireOrg(request);
      const { homeAi, openModel } = request.server.config;
      const settings = homeAi ?? openModel;
      if (!settings) {
        throw problem(
          'dependency_unavailable',
          'AI explanations are not connected. The suggestion and its evidence stand on their own; connect the home AI server to get a plain-words version.',
          { retryable: false },
        );
      }
      const suggestions = await gatherSuggestions(request);
      const suggestion = suggestions.find((s) => s.id === request.body.suggestionId);
      if (!suggestion) throw problem('not_found', 'That suggestion is not in the current list.');
      const facts = [
        `Suggestion: ${suggestion.title}`,
        `Detail: ${suggestion.detail}`,
        `Data status: ${suggestion.dataStatus}`,
        ...suggestion.evidence.map((e) => `Evidence — ${e.label}: ${e.value}`),
      ].join('\n');
      const system = [
        'You explain one advertising suggestion for a construction company owner in plain words.',
        'Use ONLY the facts given. Never invent numbers, prices, audiences, or results. If the data status is insufficient_data, say plainly what is missing.',
        'Reply with ONLY a JSON object {"explanation": "..."}, at most 120 words.',
      ].join('\n');
      let answer: { reply: string; model: string };
      try {
        answer = await askOpenModelWithFallback(settings, {
          text: `${system}\n\n${facts}`,
          image: null,
          maxTokens: 600,
          timeoutMs: 60_000,
        });
      } catch {
        throw problem('dependency_unavailable', 'The AI server did not answer. The suggestion and its evidence stand on their own.', {
          retryable: true,
        });
      }
      const parsed = z
        .object({ explanation: z.string().min(10).max(2000) })
        .safeParse(extractJsonObject(answer.reply));
      if (!parsed.success) {
        throw problem('dependency_unavailable', 'The AI server did not return a usable explanation.', {
          retryable: true,
        });
      }
      return {
        explanation: parsed.data.explanation,
        model: answer.model,
        source: homeAi ? ('home' as const) : ('open' as const),
      };
    },
  );

  app.get(
    '/ads/drafts',
    {
      config: { permission: READ, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Local campaign drafts (paused by design; nothing spends)',
        response: { 200: AdCampaignDraftListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const rows = await tenantTx(request, (tx) =>
        tx
          .select()
          .from(adCampaignDrafts)
          .where(eq(adCampaignDrafts.orgId, orgId))
          .orderBy(desc(adCampaignDrafts.createdAt))
          .limit(100),
      );
      return { items: rows.map(draftDto) };
    },
  );

  app.post(
    '/ads/drafts',
    {
      config: { permission: WRITE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Save a local campaign draft (paused; spends nothing)',
        body: CreateAdCampaignDraftSchema,
        response: { 201: AdCampaignDraftSchema },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const row = await tenantTx(request, async (tx) => {
        const [saved] = await tx
          .insert(adCampaignDrafts)
          .values({
            orgId,
            name: request.body.name,
            objective: request.body.objective,
            dailyBudgetMinor: request.body.dailyBudgetMinor,
            targetZips: request.body.targetZips,
            suggestionKind: request.body.suggestionKind,
            status: 'draft',
            createdByUserId: userId,
          })
          .returning();
        if (!saved) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'ads.draft_created',
          resourceType: 'ad_campaign_draft',
          resourceId: saved.id,
          after: { name: saved.name, status: saved.status },
        });
        return saved;
      });
      return reply.code(201).send(draftDto(row));
    },
  );

  app.post(
    '/ads/drafts/:id/create-in-meta',
    {
      config: { permission: MANAGE, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Create this draft in Meta as a PAUSED campaign (honest gated state until connected)',
        params: z.object({ id: UuidSchema }),
        response: { 200: AdCampaignDraftResultSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const [draft, connection] = await tenantTx(request, async (tx) => {
        const [d] = await tx
          .select()
          .from(adCampaignDrafts)
          .where(and(eq(adCampaignDrafts.orgId, orgId), eq(adCampaignDrafts.id, request.params.id)))
          .limit(1);
        return [d ?? null, await loadConnection(tx, orgId)] as const;
      });
      if (!draft) throw problem('not_found', 'That draft does not exist.');
      const status = adsStatus(connection, process.env);
      if (status.state !== 'connected' || !status.liveReadsConfigured) {
        return {
          state: 'not_connected' as const,
          message:
            status.state !== 'connected'
              ? `This draft stays local and paused. Still needed: ${status.missing.join('; ')}. Nothing was created in Meta and nothing spends.`
              : 'This draft stays local and paused. The API service has no Meta access token configured (META_ADS_ACCESS_TOKEN), so nothing was created in Meta and nothing spends.',
          draft: draftDto(draft),
        };
      }
      return {
        state: 'blocked' as const,
        message:
          'A Meta access token is configured, but creating campaigns in Meta is not finished in this build — it will be verified against your connected account before any write runs. The draft stays local and paused; nothing spends.',
        draft: draftDto(draft),
      };
    },
  );

  app.post(
    '/ads/drafts/:id/activate',
    {
      config: { permission: MANAGE, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Approve activation at a stated daily budget (separate explicit step; never automatic)',
        params: z.object({ id: UuidSchema }),
        body: ActivateAdCampaignDraftSchema,
        response: { 200: AdCampaignDraftResultSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const dollars = (request.body.dailyBudgetMinor / 100).toFixed(2);
      const result = await tenantTx(request, async (tx) => {
        const [draft] = await tx
          .select()
          .from(adCampaignDrafts)
          .where(and(eq(adCampaignDrafts.orgId, orgId), eq(adCampaignDrafts.id, request.params.id)))
          .limit(1);
        if (!draft) throw problem('not_found', 'That draft does not exist.');
        const connection = await loadConnection(tx, orgId);
        const status = adsStatus(connection, process.env);
        if (status.state !== 'connected') {
          return {
            state: 'not_connected' as const,
            message: `Activation was not recorded. Still needed: ${status.missing.join('; ')}. The draft stays paused and nothing spends.`,
            draft: draftDto(draft),
          };
        }
        const [saved] = await tx
          .update(adCampaignDrafts)
          .set({ status: 'activation_requested', dailyBudgetMinor: request.body.dailyBudgetMinor })
          .where(eq(adCampaignDrafts.id, draft.id))
          .returning();
        if (!saved) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'ads.activation_approved',
          resourceType: 'ad_campaign_draft',
          resourceId: saved.id,
          after: { dailyBudgetMinor: saved.dailyBudgetMinor, status: saved.status },
        });
        return {
          state: 'ok' as const,
          message: `Activation approved and recorded at $${dollars} per day. The campaign stays paused in Meta until the live Meta write is verified against your account — nothing is spending yet.`,
          draft: draftDto(saved),
        };
      });
      return result;
    },
  );

  app.post(
    '/ads/leads/intake',
    {
      config: { permission: WRITE, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Record a Facebook Ads lead into sales leads (idempotent on the Meta lead id)',
        body: AdLeadIntakeSchema,
        response: { 200: AdLeadIntakeResultSchema, 201: AdLeadIntakeResultSchema },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const input = request.body;
      const requestHash = digest({ input, inboundEventId: input.inboundEventId ?? null });
      const result = await tenantTx(request, async (tx) => {
        let [source] = await tx
          .select()
          .from(leadSources)
          .where(and(eq(leadSources.orgId, orgId), eq(leadSources.name, FACEBOOK_ADS_SOURCE_NAME)))
          .limit(1);
        if (!source) {
          [source] = await tx
            .insert(leadSources)
            .values({ orgId, name: FACEBOOK_ADS_SOURCE_NAME, createdByUserId: userId })
            .returning();
          if (!source) throw problem('internal');
        }
        if (input.inboundEventId) {
          const [existing] = await tx
            .select({ id: salesLeads.id })
            .from(salesLeads)
            .where(
              and(
                eq(salesLeads.orgId, orgId),
                eq(salesLeads.sourceId, source.id),
                eq(salesLeads.inboundEventId, input.inboundEventId),
              ),
            )
            .limit(1);
          if (existing) {
            return {
              created: false,
              data: {
                state: 'duplicate' as const,
                message: 'This ad lead was already recorded — no duplicate created.',
                leadId: existing.id,
                sourceName: FACEBOOK_ADS_SOURCE_NAME,
              },
            };
          }
        }
        const identity = or(
          input.email ? eq(salesLeads.email, input.email) : undefined,
          input.phone ? eq(salesLeads.phone, input.phone) : undefined,
        );
        const matches = identity
          ? await tx
              .select({ id: salesLeads.id })
              .from(salesLeads)
              .where(and(eq(salesLeads.orgId, orgId), identity))
              .limit(1)
          : [];
        const [saved] = await tx
          .insert(salesLeads)
          .values({
            orgId,
            sourceId: source.id,
            name: input.name,
            email: input.email ?? null,
            phone: input.phone ?? null,
            contactMethod: input.contactMethod,
            consent: BLANK_CONSENT,
            possibleDuplicate: matches.length > 0,
            createdByUserId: userId,
            clientRequestId: randomUUID(),
            inboundEventId: input.inboundEventId ?? null,
            requestHash,
          })
          .returning();
        if (!saved) throw problem('internal');
        await tx
          .insert(leadActivities)
          .values({ orgId, leadId: saved.id, kind: 'created', actorUserId: userId });
        await enqueue(tx, {
          orgId,
          task: 'sales.lead_created',
          aggregateType: 'enterprise_sales_lead',
          aggregateId: saved.id,
          payload: { leadId: saved.id },
          correlationId: request.id,
          jobKey: 'sales.lead_created:' + saved.id,
        });
        await auditRequest(request, tx, {
          orgId,
          action: 'sales.lead_created',
          resourceType: 'enterprise_sales_lead',
          resourceId: saved.id,
          after: { sourceId: saved.sourceId, via: 'facebook_ads', possibleDuplicate: saved.possibleDuplicate },
        });
        return {
          created: true,
          data: {
            state: 'created' as const,
            message: 'Ad lead recorded in sales leads under the Facebook Ads source.',
            leadId: saved.id,
            sourceName: FACEBOOK_ADS_SOURCE_NAME,
          },
        };
      });
      return reply.code(result.created ? 201 : 200).send(result.data);
    },
  );

  app.get(
    '/ads/leads',
    {
      config: { permission: READ, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Facebook Ads leads recorded in sales leads (count and most recent)',
        response: { 200: AdsLeadsSummarySchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      return tenantTx(request, async (tx) => {
        const [source] = await tx
          .select({ id: leadSources.id })
          .from(leadSources)
          .where(and(eq(leadSources.orgId, orgId), eq(leadSources.name, FACEBOOK_ADS_SOURCE_NAME)))
          .limit(1);
        if (!source) return { sourceName: FACEBOOK_ADS_SOURCE_NAME, totalAdLeads: 0, recent: [] };
        const [total] = await tx
          .select({ n: count() })
          .from(salesLeads)
          .where(and(eq(salesLeads.orgId, orgId), eq(salesLeads.sourceId, source.id)));
        const recent = await tx
          .select({ id: salesLeads.id, name: salesLeads.name, createdAt: salesLeads.createdAt })
          .from(salesLeads)
          .where(and(eq(salesLeads.orgId, orgId), eq(salesLeads.sourceId, source.id)))
          .orderBy(desc(salesLeads.createdAt))
          .limit(10);
        return {
          sourceName: FACEBOOK_ADS_SOURCE_NAME,
          totalAdLeads: Number(total?.n ?? 0),
          recent: recent.map((r) => ({ id: r.id, name: r.name, createdAt: r.createdAt.toISOString() })),
        };
      });
    },
  );
};

export default adsModule;
