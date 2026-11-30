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
  AdsAdAccountsResponseSchema,
  AdsConnectorStatusSchema,
  AdsCreateAccountRequestSchema,
  AdsCreateAccountResultSchema,
  AdsExplainRequestSchema,
  AdsExplainResponseSchema,
  AdsLeadsSummarySchema,
  AdsOAuthStartResponseSchema,
  AdsPerformanceSchema,
  AdsRecordStepRequestSchema,
  AdsSelectAccountRequestSchema,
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
import { sealPortalSecret, unsealPortalSecret, vaultKeyFromConfig } from '../portalCapture/vault';
import {
  buildAuthorizeUrl,
  connectorStatus,
  META_CREATE_ACCOUNT_URL,
  metaAppConfig,
  metaPaymentMethodUrl,
  newOAuthState,
  oauthStateValid,
} from './connector';
import {
  createAdAccount as metaCreateAdAccount,
  debugToken,
  exchangeCodeForToken,
  exchangeForLongLivedToken,
  listAdAccounts,
  listCampaignPerformance,
  MetaApiError,
} from './metaClient';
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

type ConnectionRow = NonNullable<Awaited<ReturnType<typeof loadConnection>>>;

/**
 * Unseal the company's Meta token for a server-side Meta call. Returns null
 * when there is no usable token (not connected, vault unconfigured, or the
 * sealed value cannot be opened) — callers answer with the honest
 * not-connected state instead of guessing.
 */
function companyToken(encryptionKey: string | undefined, row: ConnectionRow | null): string | null {
  if (!row?.sealedAccessToken) return null;
  const key = vaultKeyFromConfig(encryptionKey);
  if (!key) return null;
  try {
    return unsealPortalSecret(key, row.sealedAccessToken);
  } catch {
    return null;
  }
}

const CallbackQuerySchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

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

  // ---------------------------------------------------------- connector
  // Per-company Meta connection: OAuth start/callback, encrypted token
  // storage, ad-account picker and guided creation. Env-gated on the Meta
  // app (META_APP_ID / META_APP_SECRET / META_OAUTH_REDIRECT_URI) and the
  // storage encryption key; every unconfigured surface says so plainly.

  app.get(
    '/ads/connector/status',
    {
      config: { permission: READ, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Per-company Meta connector state (and exactly what is missing)',
        response: { 200: AdsConnectorStatusSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const row = await tenantTx(request, (tx) => loadConnection(tx, orgId));
      return connectorStatus(row, process.env);
    },
  );

  app.post(
    '/ads/connector/start',
    {
      config: { permission: MANAGE, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Start Facebook sign-in for this company (returns the Meta authorize URL)',
        response: { 200: AdsOAuthStartResponseSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const config = metaAppConfig(process.env);
      if (!config) {
        return {
          state: 'not_configured' as const,
          authorizeUrl: null,
          message:
            'The Meta app is not configured yet on this deployment. The owner setup steps are on the connector status card. Nothing was started.',
        };
      }
      if (!vaultKeyFromConfig(app.config.storage.encryptionKey)) {
        throw problem(
          'dependency_unavailable',
          'Token storage is not configured (STORAGE_ENCRYPTION_KEY), so Field Pro will not start a connection it cannot store safely.',
          { retryable: false },
        );
      }
      const { state, stateHash, expiresAt } = newOAuthState();
      // The org id rides in the state so the session-less callback can find
      // the right company row; the stored hash is what actually validates.
      const presentedState = `${orgId}.${state}`;
      await tenantTx(request, async (tx) => {
        const existing = await loadConnection(tx, orgId);
        const values = { oauthStateHash: stateHash, oauthStateExpiresAt: expiresAt, lastError: null };
        if (existing) {
          await tx.update(adConnections).set(values).where(eq(adConnections.id, existing.id));
        } else {
          await tx.insert(adConnections).values({ orgId, ...values });
        }
        await auditRequest(request, tx, {
          orgId,
          action: 'ads.connector_start',
          resourceType: 'ad_connection',
          resourceId: existing?.id ?? orgId,
          after: { started: true },
        });
      });
      return {
        state: 'ok' as const,
        authorizeUrl: buildAuthorizeUrl(config, presentedState),
        message: 'Sign in with Facebook and approve Ads access. You will come back here when Meta is done.',
      };
    },
  );

  app.get(
    '/ads/connector/callback',
    {
      config: { auth: 'none', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Meta OAuth callback (state-validated; stores the sealed token)',
        querystring: CallbackQuerySchema,
      },
    },
    async (request, reply) => {
      const webOrigin = process.env.WEB_APP_ORIGIN?.trim();
      const done = (result: string) =>
        webOrigin
          ? reply.redirect(`${webOrigin}/ads?meta=${result}`, 302)
          : reply.send({ state: result });
      const config = metaAppConfig(process.env);
      if (!config) return done('not_configured');
      const { code, state: presented, error } = request.query;
      if (error || !code || !presented) return done('denied');
      const dot = presented.indexOf('.');
      const orgId = dot > 0 ? presented.slice(0, dot) : '';
      const stateValue = dot > 0 ? presented.slice(dot + 1) : '';
      if (!UuidSchema.safeParse(orgId).success) return done('invalid_state');
      const row = await platformTx(request, 'ads.oauth_callback', (tx) => loadConnection(tx, orgId), {
        orgId,
        userId: null,
      });
      if (!oauthStateValid(stateValue, row?.oauthStateHash ?? null, row?.oauthStateExpiresAt ?? null)) {
        return done('invalid_state');
      }
      const key = vaultKeyFromConfig(app.config.storage.encryptionKey);
      if (!key) return done('not_configured');
      try {
        const short = await exchangeCodeForToken(fetch, config, code);
        const long = await exchangeForLongLivedToken(fetch, config, short.accessToken).catch(() => short);
        const info = await debugToken(fetch, config, long.accessToken).catch(() => null);
        const expiresAt = info?.expiresAt ?? long.expiresAt;
        const now = new Date();
        await platformTx(
          request,
          'ads.oauth_callback',
          async (tx) => {
            await tx
              .update(adConnections)
              .set({
                sealedAccessToken: sealPortalSecret(key, long.accessToken),
                tokenExpiresAt: expiresAt,
                tokenScopes: info?.scopes ?? [],
                metaUserId: info?.userId ?? null,
                status: row?.adAccountId ? 'connected' : 'no_ad_account',
                facebookLinkedAt: row?.facebookLinkedAt ?? now,
                consentApprovedAt: row?.consentApprovedAt ?? now,
                connectedAt: row?.connectedAt ?? now,
                oauthStateHash: null,
                oauthStateExpiresAt: null,
                lastCheckedAt: now,
                lastError: null,
              })
              .where(eq(adConnections.orgId, orgId));
          },
          { orgId, userId: null },
        );
        return done('connected');
      } catch (cause) {
        const message = cause instanceof MetaApiError ? cause.message : 'Meta sign-in could not be completed.';
        await platformTx(
          request,
          'ads.oauth_callback',
          async (tx) => {
            await tx
              .update(adConnections)
              .set({ oauthStateHash: null, oauthStateExpiresAt: null, lastError: message, lastCheckedAt: new Date() })
              .where(eq(adConnections.orgId, orgId));
          },
          { orgId, userId: null },
        ).catch(() => undefined);
        return done('error');
      }
    },
  );

  app.post(
    '/ads/connector/disconnect',
    {
      config: { permission: MANAGE, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Disconnect this company from Meta (token destroyed)',
        response: { 200: AdsConnectorStatusSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const row = await tenantTx(request, async (tx) => {
        const existing = await loadConnection(tx, orgId);
        if (!existing) return null;
        const [saved] = await tx
          .update(adConnections)
          .set({
            sealedAccessToken: null,
            tokenExpiresAt: null,
            tokenScopes: [],
            metaUserId: null,
            status: 'revoked',
            oauthStateHash: null,
            oauthStateExpiresAt: null,
            lastCheckedAt: new Date(),
            lastError: null,
          })
          .where(eq(adConnections.id, existing.id))
          .returning();
        if (!saved) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'ads.connector_disconnected',
          resourceType: 'ad_connection',
          resourceId: saved.id,
          after: { status: saved.status },
        });
        return saved;
      });
      return connectorStatus(row, process.env);
    },
  );

  app.get(
    '/ads/connector/accounts',
    {
      config: { permission: READ, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Ad accounts this company can reach in Meta',
        response: { 200: AdsAdAccountsResponseSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const row = await tenantTx(request, (tx) => loadConnection(tx, orgId));
      const status = connectorStatus(row, process.env);
      if (status.state === 'not_configured') {
        return { state: 'not_configured' as const, message: status.message, accounts: [], selectedAccountId: null };
      }
      const token = companyToken(app.config.storage.encryptionKey, row);
      if (!token) {
        return {
          state: 'not_connected' as const,
          message: 'Connect your Facebook account first — ad accounts are read from Meta with your own access.',
          accounts: [],
          selectedAccountId: row?.adAccountId ?? null,
        };
      }
      try {
        const accounts = await listAdAccounts(fetch, token);
        return {
          state: 'ok' as const,
          message:
            accounts.length > 0
              ? 'Pick the ad account this company advertises from.'
              : 'Meta returned no ad accounts for this sign-in. Create one below, or check that the right Facebook account signed in.',
          accounts: accounts.map(({ businessId: _businessId, ...a }) => a),
          selectedAccountId: row?.adAccountId ?? null,
        };
      } catch (cause) {
        if (cause instanceof MetaApiError && cause.tokenDead) {
          await tenantTx(request, async (tx) => {
            await tx
              .update(adConnections)
              .set({ status: 'token_expired', lastError: cause.message, lastCheckedAt: new Date() })
              .where(eq(adConnections.orgId, orgId));
          });
          return {
            state: 'not_connected' as const,
            message: 'Your Facebook access expired. Sign in again to reconnect.',
            accounts: [],
            selectedAccountId: row?.adAccountId ?? null,
          };
        }
        throw problem('dependency_unavailable', cause instanceof MetaApiError ? cause.message : 'Meta could not be read.', {
          retryable: true,
        });
      }
    },
  );

  app.post(
    '/ads/connector/accounts/select',
    {
      config: { permission: MANAGE, rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Choose the active ad account for this company',
        body: AdsSelectAccountRequestSchema,
        response: { 200: AdsConnectorStatusSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const adAccountId = request.body.adAccountId.replace(/^act_/, '');
      const row = await tenantTx(request, async (tx) => {
        const existing = await loadConnection(tx, orgId);
        const token = companyToken(app.config.storage.encryptionKey, existing);
        if (!token) {
          throw problem('conflict', 'Connect your Facebook account first, then pick an ad account.');
        }
        const accounts = await listAdAccounts(fetch, token).catch((cause: unknown) => {
          throw problem(
            'dependency_unavailable',
            cause instanceof MetaApiError ? cause.message : 'Meta could not be read.',
            { retryable: true },
          );
        });
        const picked = accounts.find((a) => a.id === adAccountId);
        if (!picked) {
          throw problem('not_found', 'That ad account is not reachable with this Facebook sign-in.');
        }
        const now = new Date();
        const [saved] = await tx
          .update(adConnections)
          .set({
            adAccountId: picked.id,
            adAccountName: picked.name,
            adAccountCurrency: picked.currency,
            adAccountTimezone: picked.timezone,
            adAccountStatus: picked.status,
            metaBusinessId: picked.businessId,
            status: 'connected',
            connectedAt: existing?.connectedAt ?? now,
            lastCheckedAt: now,
            lastError: null,
          })
          .where(eq(adConnections.orgId, orgId))
          .returning();
        if (!saved) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'ads.connector_account_selected',
          resourceType: 'ad_connection',
          resourceId: saved.id,
          after: { adAccountId: saved.adAccountId },
        });
        return saved;
      });
      return connectorStatus(row, process.env);
    },
  );

  app.post(
    '/ads/connector/accounts/create',
    {
      config: { permission: MANAGE, rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['ads'],
        summary: 'Create an ad account for this company (payment method stays on Meta screens)',
        body: AdsCreateAccountRequestSchema,
        response: { 200: AdsCreateAccountResultSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const config = metaAppConfig(process.env);
      if (!config) {
        return {
          state: 'not_configured' as const,
          message: 'The Meta app is not configured yet on this deployment, so ad accounts cannot be created here.',
          account: null,
          metaUrl: null,
        };
      }
      const row = await tenantTx(request, (tx) => loadConnection(tx, orgId));
      const token = companyToken(app.config.storage.encryptionKey, row);
      if (!token) {
        return {
          state: 'not_connected' as const,
          message: 'Connect your Facebook account first — the new ad account is created under your own Meta business.',
          account: null,
          metaUrl: null,
        };
      }
      try {
        const accounts = await listAdAccounts(fetch, token);
        const businessId = row?.metaBusinessId ?? accounts.find((a) => a.businessId)?.businessId ?? null;
        if (!businessId) {
          return {
            state: 'manual_required' as const,
            message:
              'Meta did not report a business this sign-in can create accounts under. Create the ad account on Meta\'s own screens, then come back and pick it here.',
            account: null,
            metaUrl: META_CREATE_ACCOUNT_URL,
          };
        }
        const created = await metaCreateAdAccount(fetch, token, {
          businessId,
          name: request.body.businessName,
          currency: request.body.currency,
          timezone: request.body.timezone,
        });
        const now = new Date();
        await tenantTx(request, async (tx) => {
          await tx
            .update(adConnections)
            .set({
              adAccountId: created.id,
              adAccountName: request.body.businessName,
              adAccountCurrency: request.body.currency,
              adAccountTimezone: request.body.timezone,
              adAccountStatus: null,
              metaBusinessId: businessId,
              status: 'connected',
              connectedAt: row?.connectedAt ?? now,
              lastCheckedAt: now,
              lastError: null,
            })
            .where(eq(adConnections.orgId, orgId));
          await auditRequest(request, tx, {
            orgId,
            action: 'ads.connector_account_created',
            resourceType: 'ad_connection',
            resourceId: row?.id ?? orgId,
            after: { adAccountId: created.id },
          });
        });
        return {
          state: 'created' as const,
          message:
            'Ad account created and selected. Add a payment method on Meta\'s own screens before anything can run — Field Pro never sees card data.',
          account: {
            id: created.id,
            name: request.body.businessName,
            currency: request.body.currency,
            timezone: request.body.timezone,
            status: null,
          },
          metaUrl: metaPaymentMethodUrl(created.id),
        };
      } catch (cause) {
        if (cause instanceof MetaApiError && cause.permissionDenied) {
          return {
            state: 'manual_required' as const,
            message: `${cause.message} Create the ad account on Meta's own screens, then come back and pick it here.`,
            account: null,
            metaUrl: META_CREATE_ACCOUNT_URL,
          };
        }
        return {
          state: 'error' as const,
          message: cause instanceof MetaApiError ? cause.message : 'The ad account could not be created.',
          account: null,
          metaUrl: null,
        };
      }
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
      const connector = connectorStatus(row, process.env);
      const token = companyToken(app.config.storage.encryptionKey, row);
      if (connector.state === 'connected' && token && row?.adAccountId) {
        try {
          const read = await listCampaignPerformance(fetch, token, row.adAccountId);
          const until = new Date();
          const since = new Date(until.getTime() - 30 * 24 * 60 * 60 * 1000);
          return {
            state: 'ok' as const,
            message: 'Campaign figures read from your ad account exactly as Meta returned them. Nothing is estimated.',
            period: {
              label: 'Last 30 days',
              since: since.toISOString().slice(0, 10),
              until: until.toISOString().slice(0, 10),
            },
            campaigns: read.campaigns,
            deliveryErrors: [],
          };
        } catch (cause) {
          if (cause instanceof MetaApiError && cause.tokenDead) {
            await tenantTx(request, async (tx) => {
              await tx
                .update(adConnections)
                .set({ status: 'token_expired', lastError: cause.message, lastCheckedAt: new Date() })
                .where(eq(adConnections.orgId, orgId));
            });
            return {
              state: 'not_connected' as const,
              message: 'Your Facebook access expired. Sign in again in the Connection card to reconnect. Nothing is estimated.',
              period: null,
              campaigns: [],
              deliveryErrors: [],
            };
          }
          return {
            state: 'not_connected' as const,
            message: cause instanceof MetaApiError ? cause.message : 'Meta could not be read. Nothing is estimated.',
            period: null,
            campaigns: [],
            deliveryErrors: [],
          };
        }
      }
      const status = adsStatus(row, process.env);
      if (status.state !== 'connected') {
        return {
          state: 'not_connected' as const,
          message: `No campaign figures are read yet. Still needed: ${connector.missing.join('; ') || status.missing.join('; ') || 'finish the connection steps'}. Nothing is estimated.`,
          period: null,
          campaigns: [],
          deliveryErrors: [],
        };
      }
      if (!metaAdsLiveConfigured(process.env)) {
        return {
          state: 'not_connected' as const,
          message:
            'Your Meta connection steps are recorded, but no per-company Facebook sign-in is stored yet, so live campaign figures cannot be read. Connect in the Connection card above. Nothing is estimated.',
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
