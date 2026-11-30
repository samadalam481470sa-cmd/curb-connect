// Per-company Facebook Ads connector: pure derivation + OAuth helpers.
// Each company signs in with Facebook (Facebook Login for Business) inside
// the Ads section; the resulting token is sealed server-side (vault pattern)
// and never reaches the client. The deployment needs a Meta app
// (META_APP_ID / META_APP_SECRET / META_OAUTH_REDIRECT_URI in env); when
// unset every surface reports not_configured with the owner setup steps —
// never a fake connection. Nothing here spends money: reads first, drafts
// stay paused, activation stays a separate owner-approved step.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AdsConnectorStatus } from '@fieldline/contracts';

export const META_APP_ENV_VARS = ['META_APP_ID', 'META_APP_SECRET', 'META_OAUTH_REDIRECT_URI'] as const;

/** Scopes requested for per-company Ads access. */
export const META_OAUTH_SCOPES = ['ads_read', 'ads_management', 'business_management'] as const;

export const META_GRAPH_BASE = 'https://graph.facebook.com/v21.0';
export const META_OAUTH_DIALOG = 'https://www.facebook.com/v21.0/dialog/oauth';

/** How long a pending OAuth state stays valid. */
export const OAUTH_STATE_TTL_MS = 15 * 60 * 1000;

export const OWNER_SETUP_STEPS = [
  'Register a Meta developer app at developers.facebook.com (type: Business) and add the Facebook Login for Business product.',
  'Add the redirect URI shown in the connector docs to the app\'s valid OAuth redirect URIs.',
  'Request the ads_read, ads_management and business_management permissions (Meta app review may apply).',
  'Put META_APP_ID, META_APP_SECRET and META_OAUTH_REDIRECT_URI into the API service environment (Render) and restart the API.',
] as const;

export interface MetaAppConfig {
  appId: string;
  appSecret: string;
  redirectUri: string;
}

/** The deployment's Meta app config, or null when not configured. */
export function metaAppConfig(env: NodeJS.ProcessEnv): MetaAppConfig | null {
  const appId = env.META_APP_ID?.trim();
  const appSecret = env.META_APP_SECRET?.trim();
  const redirectUri = env.META_OAUTH_REDIRECT_URI?.trim();
  if (!appId || !appSecret || !redirectUri) return null;
  return { appId, appSecret, redirectUri };
}

export function metaAppConfigured(env: NodeJS.ProcessEnv): boolean {
  return metaAppConfig(env) !== null;
}

/** A fresh OAuth state value (sent to Meta) and its stored hash. */
export function newOAuthState(): { state: string; stateHash: string; expiresAt: Date } {
  const state = randomBytes(24).toString('base64url');
  return { state, stateHash: hashOAuthState(state), expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS) };
}

export function hashOAuthState(state: string): string {
  return createHash('sha256').update(state).digest('hex');
}

/**
 * Constant-time check of a callback state against the stored hash.
 * Expired or missing stored state never validates.
 */
export function oauthStateValid(
  presented: string | undefined,
  storedHash: string | null,
  storedExpiresAt: Date | null,
  now: Date = new Date(),
): boolean {
  if (!presented || !storedHash || !storedExpiresAt) return false;
  if (storedExpiresAt.getTime() <= now.getTime()) return false;
  const presentedHash = Buffer.from(hashOAuthState(presented), 'utf8');
  const stored = Buffer.from(storedHash, 'utf8');
  return presentedHash.length === stored.length && timingSafeEqual(presentedHash, stored);
}

/** Facebook Login for Business authorize URL for this deployment. */
export function buildAuthorizeUrl(config: MetaAppConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: config.appId,
    redirect_uri: config.redirectUri,
    state,
    scope: META_OAUTH_SCOPES.join(','),
    response_type: 'code',
  });
  return `${META_OAUTH_DIALOG}?${params.toString()}`;
}

export interface ConnectorRow {
  status: string;
  adAccountId: string | null;
  adAccountName: string | null;
  adAccountCurrency: string | null;
  adAccountTimezone: string | null;
  adAccountStatus: string | null;
  sealedAccessToken: string | null;
  tokenExpiresAt: Date | null;
  connectedAt: Date | null;
  lastCheckedAt: Date | null;
  lastError: string | null;
}

/** The connector state for one company, derived from env + stored row. */
export function deriveConnectorState(
  row: ConnectorRow | null,
  env: NodeJS.ProcessEnv,
  now: Date = new Date(),
): AdsConnectorStatus['state'] {
  if (!metaAppConfigured(env)) return 'not_configured';
  if (!row?.sealedAccessToken) {
    return row?.status === 'revoked' ? 'revoked' : 'not_connected';
  }
  if (row.status === 'revoked') return 'revoked';
  if (row.tokenExpiresAt && row.tokenExpiresAt.getTime() <= now.getTime()) return 'token_expired';
  if (!row.adAccountId) return 'no_ad_account';
  return 'connected';
}

export function connectorStatus(
  row: ConnectorRow | null,
  env: NodeJS.ProcessEnv,
  now: Date = new Date(),
): AdsConnectorStatus {
  const configured = metaAppConfigured(env);
  const state = deriveConnectorState(row, env, now);
  const missing: string[] = [];
  let message: string;
  if (state === 'not_configured') {
    message =
      'The Meta app is not configured yet on this deployment, so companies cannot connect Facebook Ads. The owner setup steps are below. Nothing is read and nothing spends.';
    missing.push('Meta app registration and API environment (owner step)');
  } else if (state === 'not_connected') {
    message =
      'Connect your Facebook account to read your campaign performance here and create paused drafts in your ad account. Nothing spends without your explicit approval.';
    missing.push('Sign in with Facebook and approve Ads access');
  } else if (state === 'revoked') {
    message =
      'Access was disconnected. Sign in with Facebook again to reconnect your ad account. Nothing is read and nothing spends while disconnected.';
    missing.push('Sign in with Facebook and approve Ads access');
  } else if (state === 'token_expired') {
    message =
      'Your Facebook access expired. Sign in again to reconnect — your selected ad account is kept. Nothing is read and nothing spends until you reconnect.';
    missing.push('Sign in with Facebook again (access expired)');
  } else if (state === 'no_ad_account') {
    message =
      'Facebook is connected. Pick the ad account this company advertises from, or create one — Meta still needs a payment method on its own screens before anything can run.';
    missing.push('Pick or create an ad account');
  } else {
    message =
      'Connected. Campaign figures below are read from your ad account exactly as Meta returns them. Drafts stay paused; activation needs your explicit approval with the daily budget stated.';
  }
  return {
    configured,
    state,
    message,
    missing,
    ownerSetupSteps: configured ? [] : [...OWNER_SETUP_STEPS],
    adAccount: row?.adAccountId
      ? {
          id: row.adAccountId,
          name: row.adAccountName ?? 'Unnamed ad account',
          currency: row.adAccountCurrency,
          timezone: row.adAccountTimezone,
          status: row.adAccountStatus,
        }
      : null,
    connectedAt: row?.connectedAt?.toISOString() ?? null,
    tokenExpiresAt: row?.tokenExpiresAt?.toISOString() ?? null,
    lastCheckedAt: row?.lastCheckedAt?.toISOString() ?? null,
    lastError: row?.lastError ?? null,
  };
}

/** Meta's own screen for adding a payment method to an ad account. */
export function metaPaymentMethodUrl(adAccountId: string): string {
  return `https://business.facebook.com/billing_hub/payment_methods?asset_id=${encodeURIComponent(adAccountId)}`;
}

/** Meta's own screen for creating an ad account manually. */
export const META_CREATE_ACCOUNT_URL = 'https://business.facebook.com/settings/ad-accounts';
