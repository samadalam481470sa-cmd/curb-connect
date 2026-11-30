// Meta Marketing API client for the per-company Ads connector. All calls
// use the company's own sealed access token (unsealed server-side at call
// time); the token is never logged and never returned. The fetch function
// is injectable so tests run against mocked Meta responses — no live Meta
// calls in tests. Errors from Meta are mapped to plain messages; raw Meta
// payloads and tokens never leak into errors or logs.
import { z } from 'zod';
import type { AdsAdAccount, AdsPerformanceCampaign } from '@fieldline/contracts';
import { META_GRAPH_BASE, type MetaAppConfig } from './connector';

export type MetaFetch = (url: string, init?: RequestInit) => Promise<Response>;

export class MetaApiError extends Error {
  constructor(
    message: string,
    readonly metaCode: number | null = null,
    readonly metaSubcode: number | null = null,
  ) {
    super(message);
    this.name = 'MetaApiError';
  }

  /** True when Meta says the token itself is dead (expired or revoked). */
  get tokenDead(): boolean {
    return this.metaCode === 190 || this.metaCode === 102;
  }

  /** True when Meta refuses the write for permission reasons. */
  get permissionDenied(): boolean {
    return this.metaCode === 200 || this.metaCode === 10 || this.metaCode === 294;
  }
}

const MetaErrorBodySchema = z.object({
  error: z
    .object({
      message: z.string().optional(),
      code: z.number().optional(),
      error_subcode: z.number().optional(),
    })
    .optional(),
});

async function metaRequest<T>(
  fetchFn: MetaFetch,
  path: string,
  schema: z.ZodType<T>,
  init: { method?: string; token?: string; body?: URLSearchParams } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  let response: Response;
  try {
    response = await fetchFn(`${META_GRAPH_BASE}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body?.toString(),
    });
  } catch {
    throw new MetaApiError('Meta could not be reached. Nothing was read or changed.');
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = MetaErrorBodySchema.safeParse(payload);
    const err = parsed.success ? parsed.data.error : undefined;
    throw new MetaApiError(
      err?.message ? `Meta said: ${err.message}` : `Meta returned HTTP ${response.status}.`,
      err?.code ?? null,
      err?.error_subcode ?? null,
    );
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new MetaApiError('Meta returned a response Field Pro could not read. Nothing was changed.');
  }
  return parsed.data;
}

const TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().optional(),
});

export interface ExchangedToken {
  accessToken: string;
  expiresAt: Date | null;
}

/** Exchange an OAuth code for a (short-lived) user access token. */
export async function exchangeCodeForToken(
  fetchFn: MetaFetch,
  config: MetaAppConfig,
  code: string,
): Promise<ExchangedToken> {
  const params = new URLSearchParams({
    client_id: config.appId,
    client_secret: config.appSecret,
    redirect_uri: config.redirectUri,
    code,
  });
  const data = await metaRequest(fetchFn, `/oauth/access_token?${params.toString()}`, TokenResponseSchema);
  return {
    accessToken: data.access_token,
    expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : null,
  };
}

/** Exchange a short-lived token for a long-lived one (~60 days). */
export async function exchangeForLongLivedToken(
  fetchFn: MetaFetch,
  config: MetaAppConfig,
  shortLivedToken: string,
): Promise<ExchangedToken> {
  const params = new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: config.appId,
    client_secret: config.appSecret,
    fb_exchange_token: shortLivedToken,
  });
  const data = await metaRequest(fetchFn, `/oauth/access_token?${params.toString()}`, TokenResponseSchema);
  return {
    accessToken: data.access_token,
    expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : null,
  };
}

const DebugTokenSchema = z.object({
  data: z.object({
    is_valid: z.boolean(),
    expires_at: z.number().optional(),
    scopes: z.array(z.string()).optional(),
    user_id: z.string().optional(),
  }),
});

export interface TokenInfo {
  valid: boolean;
  expiresAt: Date | null;
  scopes: string[];
  userId: string | null;
}

/** Inspect a token (validity, expiry, scopes, owner) without exposing it. */
export async function debugToken(
  fetchFn: MetaFetch,
  config: MetaAppConfig,
  token: string,
): Promise<TokenInfo> {
  const params = new URLSearchParams({
    input_token: token,
    access_token: `${config.appId}|${config.appSecret}`,
  });
  const data = await metaRequest(fetchFn, `/debug_token?${params.toString()}`, DebugTokenSchema);
  return {
    valid: data.data.is_valid,
    expiresAt: data.data.expires_at ? new Date(data.data.expires_at * 1000) : null,
    scopes: data.data.scopes ?? [],
    userId: data.data.user_id ?? null,
  };
}

const AdAccountsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      name: z.string().optional(),
      currency: z.string().optional(),
      timezone_name: z.string().optional(),
      account_status: z.number().optional(),
      business: z.object({ id: z.string().optional() }).optional(),
    }),
  ),
});

const ACCOUNT_STATUS_LABELS: Record<number, string> = {
  1: 'ACTIVE',
  2: 'DISABLED',
  3: 'UNSETTLED',
  7: 'PENDING_RISK_REVIEW',
  8: 'PENDING_SETTLEMENT',
  9: 'IN_GRACE_PERIOD',
  100: 'PENDING_CLOSURE',
  101: 'CLOSED',
  201: 'ANY_ACTIVE',
  202: 'ANY_CLOSED',
};

export interface ListedAdAccount extends AdsAdAccount {
  businessId: string | null;
}

/** The ad accounts this company's token can reach. */
export async function listAdAccounts(fetchFn: MetaFetch, token: string): Promise<ListedAdAccount[]> {
  const params = new URLSearchParams({
    fields: 'id,name,currency,timezone_name,account_status,business{id}',
    limit: '100',
  });
  const data = await metaRequest(fetchFn, `/me/adaccounts?${params.toString()}`, AdAccountsSchema, { token });
  return data.data.map((a) => ({
    id: a.id.replace(/^act_/, ''),
    name: a.name ?? 'Unnamed ad account',
    currency: a.currency ?? null,
    timezone: a.timezone_name ?? null,
    status: a.account_status !== undefined ? (ACCOUNT_STATUS_LABELS[a.account_status] ?? String(a.account_status)) : null,
    businessId: a.business?.id ?? null,
  }));
}

const CreateAccountSchema = z.object({ id: z.string() });

/**
 * Create an ad account under a Meta business. Meta allows this only for
 * businesses the token manages with the right permissions; a refusal comes
 * back as MetaApiError and the caller falls back to Meta's own screens.
 */
export async function createAdAccount(
  fetchFn: MetaFetch,
  token: string,
  input: { businessId: string; name: string; currency: string; timezone: string },
): Promise<{ id: string }> {
  const body = new URLSearchParams({
    name: input.name,
    currency: input.currency,
    timezone_id: input.timezone,
  });
  const data = await metaRequest(fetchFn, `/${encodeURIComponent(input.businessId)}/adaccount`, CreateAccountSchema, {
    method: 'POST',
    token,
    body,
  });
  return { id: data.id.replace(/^act_/, '') };
}

const CampaignsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      name: z.string().optional(),
      status: z.string().optional(),
      insights: z
        .object({
          data: z
            .array(
              z.object({
                spend: z.string().optional(),
                actions: z
                  .array(z.object({ action_type: z.string(), value: z.string().optional() }))
                  .optional(),
                account_currency: z.string().optional(),
              }),
            )
            .optional(),
        })
        .optional(),
    }),
  ),
});

/** Parse Meta's decimal money string into minor units; null when absent/invalid. */
export function metaMoneyToMinor(value: string | undefined): number | null {
  if (value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

export interface CampaignRead {
  campaigns: AdsPerformanceCampaign[];
  currency: string | null;
}

/** Campaigns with last-30-day insights for one ad account, as Meta returns them. */
export async function listCampaignPerformance(
  fetchFn: MetaFetch,
  token: string,
  adAccountId: string,
): Promise<CampaignRead> {
  const params = new URLSearchParams({
    fields: 'id,name,status,insights.date_preset(last_30d){spend,actions,account_currency}',
    limit: '100',
  });
  const data = await metaRequest(
    fetchFn,
    `/act_${encodeURIComponent(adAccountId)}/campaigns?${params.toString()}`,
    CampaignsSchema,
    { token },
  );
  let currency: string | null = null;
  const campaigns = data.data.map((c) => {
    const insight = c.insights?.data?.[0];
    const spendMinor = metaMoneyToMinor(insight?.spend);
    const resultAction = insight?.actions?.find((a) => a.action_type === 'lead') ?? insight?.actions?.[0];
    const results = resultAction?.value !== undefined ? Number(resultAction.value) : null;
    if (insight?.account_currency) currency = insight.account_currency;
    return {
      id: c.id,
      name: c.name ?? 'Unnamed campaign',
      status: c.status ?? 'UNKNOWN',
      spendMinor,
      results: results !== null && Number.isFinite(results) ? Math.round(results) : null,
      costPerResultMinor:
        spendMinor !== null && results !== null && results > 0 ? Math.round(spendMinor / results) : null,
      currency: insight?.account_currency ?? 'USD',
    } satisfies AdsPerformanceCampaign;
  });
  return { campaigns, currency };
}
