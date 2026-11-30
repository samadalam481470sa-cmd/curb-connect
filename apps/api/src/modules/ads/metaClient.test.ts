// Meta client tests against mocked Graph responses — no live Meta calls.
// Covers token exchange, ad-account listing/mapping, campaign performance
// mapping (money parsed, never invented), and error mapping (dead token,
// permission denied) without leaking tokens into errors.
import { describe, expect, it } from 'vitest';
import {
  exchangeCodeForToken,
  listAdAccounts,
  listCampaignPerformance,
  MetaApiError,
  metaMoneyToMinor,
  type MetaFetch,
} from './metaClient';

const CONFIG = {
  appId: '1234567890',
  appSecret: 'test-secret',
  redirectUri: 'https://api.example.com/v1/ads/connector/callback',
};

function mockFetch(status: number, body: unknown, seen?: string[]): MetaFetch {
  return async (url) => {
    seen?.push(url);
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  };
}

describe('exchangeCodeForToken', () => {
  it('exchanges the code and computes expiry', async () => {
    const seen: string[] = [];
    const result = await exchangeCodeForToken(
      mockFetch(200, { access_token: 'tok-123', token_type: 'bearer', expires_in: 3600 }, seen),
      CONFIG,
      'code-abc',
    );
    expect(result.accessToken).toBe('tok-123');
    expect(result.expiresAt).not.toBeNull();
    expect(seen[0]).toContain('/oauth/access_token');
    expect(seen[0]).toContain('code=code-abc');
  });

  it('maps a Meta error without leaking the secret', async () => {
    const failing = mockFetch(400, { error: { message: 'Invalid verification code', code: 100 } });
    await expect(exchangeCodeForToken(failing, CONFIG, 'bad')).rejects.toThrow('Invalid verification code');
    await expect(exchangeCodeForToken(failing, CONFIG, 'bad')).rejects.not.toThrow('test-secret');
  });
});

describe('listAdAccounts', () => {
  it('maps accounts with currency, timezone, status and business id', async () => {
    const accounts = await listAdAccounts(
      mockFetch(200, {
        data: [
          {
            id: 'act_123456789',
            name: 'Sam and Tim Ads',
            currency: 'USD',
            timezone_name: 'America/Chicago',
            account_status: 1,
            business: { id: '987654321' },
          },
        ],
      }),
      'tok',
    );
    expect(accounts).toEqual([
      {
        id: '123456789',
        name: 'Sam and Tim Ads',
        currency: 'USD',
        timezone: 'America/Chicago',
        status: 'ACTIVE',
        businessId: '987654321',
      },
    ]);
  });

  it('flags a dead token (code 190) as tokenDead', async () => {
    const failing = mockFetch(401, { error: { message: 'Session expired', code: 190 } });
    const err = await listAdAccounts(failing, 'tok').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MetaApiError);
    expect((err as MetaApiError).tokenDead).toBe(true);
  });
});

describe('listCampaignPerformance', () => {
  it('maps spend and results exactly as returned, cost per result derived only from returned figures', async () => {
    const read = await listCampaignPerformance(
      mockFetch(200, {
        data: [
          {
            id: '111',
            name: 'Roofing leads',
            status: 'PAUSED',
            insights: {
              data: [
                {
                  spend: '125.50',
                  actions: [{ action_type: 'lead', value: '5' }],
                  account_currency: 'USD',
                },
              ],
            },
          },
          { id: '222', name: 'No insights yet', status: 'ACTIVE' },
        ],
      }),
      'tok',
      '123456789',
    );
    expect(read.campaigns[0]).toEqual({
      id: '111',
      name: 'Roofing leads',
      status: 'PAUSED',
      spendMinor: 12550,
      results: 5,
      costPerResultMinor: 2510,
      currency: 'USD',
    });
    expect(read.campaigns[1]?.spendMinor).toBeNull();
    expect(read.campaigns[1]?.results).toBeNull();
    expect(read.campaigns[1]?.costPerResultMinor).toBeNull();
  });
});

describe('metaMoneyToMinor', () => {
  it('parses decimal strings and rejects junk', () => {
    expect(metaMoneyToMinor('0')).toBe(0);
    expect(metaMoneyToMinor('10.999')).toBe(1100);
    expect(metaMoneyToMinor(undefined)).toBeNull();
    expect(metaMoneyToMinor('abc')).toBeNull();
    expect(metaMoneyToMinor('-5')).toBeNull();
  });
});
