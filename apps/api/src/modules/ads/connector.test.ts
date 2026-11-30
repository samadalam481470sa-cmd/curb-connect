// Per-company Ads connector tests: env gating must report not_configured
// with owner steps (never a fake connection), OAuth state must validate
// only the exact single-use value before expiry, the state machine must
// name token_expired / revoked / no_ad_account honestly, and sealed tokens
// must round-trip through the vault without ever appearing in status DTOs.
import { describe, expect, it } from 'vitest';
import { sealPortalSecret, unsealPortalSecret, vaultKeyFromConfig } from '../portalCapture/vault';
import {
  buildAuthorizeUrl,
  connectorStatus,
  deriveConnectorState,
  hashOAuthState,
  metaAppConfig,
  newOAuthState,
  oauthStateValid,
  type ConnectorRow,
} from './connector';

const NOW = new Date('2026-11-30T12:00:00.000Z');
const CONFIGURED = {
  META_APP_ID: '1234567890',
  META_APP_SECRET: 'test-secret',
  META_OAUTH_REDIRECT_URI: 'https://api.example.com/v1/ads/connector/callback',
};

function row(over: Partial<ConnectorRow> = {}): ConnectorRow {
  return {
    status: 'not_connected',
    adAccountId: null,
    adAccountName: null,
    adAccountCurrency: null,
    adAccountTimezone: null,
    adAccountStatus: null,
    sealedAccessToken: null,
    tokenExpiresAt: null,
    connectedAt: null,
    lastCheckedAt: null,
    lastError: null,
    ...over,
  };
}

describe('metaAppConfig', () => {
  it('is null until all three env vars are set', () => {
    expect(metaAppConfig({})).toBeNull();
    expect(metaAppConfig({ META_APP_ID: 'x' })).toBeNull();
    expect(metaAppConfig(CONFIGURED)).toEqual({
      appId: '1234567890',
      appSecret: 'test-secret',
      redirectUri: 'https://api.example.com/v1/ads/connector/callback',
    });
  });
});

describe('connectorStatus gating', () => {
  it('reports not_configured with owner steps when the Meta app is unset', () => {
    const status = connectorStatus(row({ sealedAccessToken: 'sealed' }), {}, NOW);
    expect(status.state).toBe('not_configured');
    expect(status.configured).toBe(false);
    expect(status.ownerSetupSteps.length).toBeGreaterThan(0);
    expect(status.message).toContain('not configured');
  });

  it('reports not_connected when configured but no token is stored', () => {
    const status = connectorStatus(null, CONFIGURED, NOW);
    expect(status.state).toBe('not_connected');
    expect(status.missing).toEqual([expect.stringContaining('Sign in with Facebook')]);
  });

  it('reports no_ad_account when a token exists but no account is selected', () => {
    const status = connectorStatus(row({ sealedAccessToken: 'sealed', status: 'no_ad_account' }), CONFIGURED, NOW);
    expect(status.state).toBe('no_ad_account');
    expect(status.adAccount).toBeNull();
  });

  it('reports token_expired once the stored expiry passes', () => {
    const status = connectorStatus(
      row({
        sealedAccessToken: 'sealed',
        adAccountId: '123456789',
        tokenExpiresAt: new Date(NOW.getTime() - 1000),
      }),
      CONFIGURED,
      NOW,
    );
    expect(status.state).toBe('token_expired');
  });

  it('reports revoked after disconnect even without a token', () => {
    expect(deriveConnectorState(row({ status: 'revoked' }), CONFIGURED, NOW)).toBe('revoked');
  });

  it('reports connected with the selected account facts', () => {
    const status = connectorStatus(
      row({
        sealedAccessToken: 'sealed',
        adAccountId: '123456789',
        adAccountName: 'Sam and Tim Ads',
        adAccountCurrency: 'USD',
        adAccountTimezone: 'America/Chicago',
        adAccountStatus: 'ACTIVE',
        tokenExpiresAt: new Date(NOW.getTime() + 86_400_000),
        connectedAt: NOW,
      }),
      CONFIGURED,
      NOW,
    );
    expect(status.state).toBe('connected');
    expect(status.adAccount).toEqual({
      id: '123456789',
      name: 'Sam and Tim Ads',
      currency: 'USD',
      timezone: 'America/Chicago',
      status: 'ACTIVE',
    });
  });

  it('never includes the sealed token in the status DTO', () => {
    const status = connectorStatus(row({ sealedAccessToken: 'sealed-value' }), CONFIGURED, NOW);
    expect(JSON.stringify(status)).not.toContain('sealed-value');
  });
});

describe('OAuth state', () => {
  it('validates only the exact presented state before expiry', () => {
    const { state, stateHash, expiresAt } = newOAuthState();
    expect(oauthStateValid(state, stateHash, expiresAt, NOW)).toBe(true);
    expect(oauthStateValid('wrong-state', stateHash, expiresAt, NOW)).toBe(false);
    expect(oauthStateValid(undefined, stateHash, expiresAt, NOW)).toBe(false);
    expect(oauthStateValid(state, null, expiresAt, NOW)).toBe(false);
  });

  it('rejects an expired state', () => {
    const { state, stateHash } = newOAuthState();
    const past = new Date(NOW.getTime() - 1000);
    expect(oauthStateValid(state, stateHash, past, NOW)).toBe(false);
  });

  it('hashes deterministically without storing the raw state', () => {
    expect(hashOAuthState('abc')).toBe(hashOAuthState('abc'));
    expect(hashOAuthState('abc')).not.toContain('abc');
  });
});

describe('buildAuthorizeUrl', () => {
  it('targets Facebook Login for Business with the ads scopes and state', () => {
    const url = new URL(buildAuthorizeUrl(metaAppConfig(CONFIGURED)!, 'org.state-value'));
    expect(url.origin).toBe('https://www.facebook.com');
    expect(url.searchParams.get('client_id')).toBe('1234567890');
    expect(url.searchParams.get('redirect_uri')).toBe(CONFIGURED.META_OAUTH_REDIRECT_URI);
    expect(url.searchParams.get('state')).toBe('org.state-value');
    expect(url.searchParams.get('scope')).toContain('ads_read');
    expect(url.searchParams.get('scope')).toContain('ads_management');
    expect(url.searchParams.get('scope')).toContain('business_management');
  });
});

describe('token vault reuse', () => {
  it('seals and unseals a token, and refuses without a 32-byte key', () => {
    const keyB64 = Buffer.alloc(32, 7).toString('base64');
    const key = vaultKeyFromConfig(keyB64);
    expect(key).not.toBeNull();
    const sealed = sealPortalSecret(key!, 'EAAB-test-token');
    expect(sealed).not.toContain('EAAB-test-token');
    expect(unsealPortalSecret(key!, sealed)).toBe('EAAB-test-token');
    expect(vaultKeyFromConfig(undefined)).toBeNull();
    expect(vaultKeyFromConfig('short')).toBeNull();
  });
});
