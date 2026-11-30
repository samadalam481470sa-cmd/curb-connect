// Facebook Ads section tests: the connection status must report honest
// not-connected states naming what is missing (never a fake connection),
// suggestions must cite stored figures or say insufficient data, and drafts
// stay paused by design. The Meta connector is not connected today.
import { describe, expect, it } from 'vitest';
import { adsStatus, deriveConnectionState, metaAdsLiveConfigured } from './status';
import {
  buildSuggestions,
  leadSourceMixSuggestion,
  metaOpportunityScoreSuggestion,
  permitPipelineSuggestion,
  stormResponseSuggestion,
} from './suggestions';

const NOW = new Date('2026-11-30T12:00:00.000Z');

function row(over: Partial<Parameters<typeof adsStatus>[0]> = {}) {
  return {
    status: 'not_connected',
    adAccountId: null,
    adAccountName: null,
    facebookLinkedAt: null,
    consentApprovedAt: null,
    connectedAt: null,
    lastCheckedAt: null,
    lastError: null,
    ...over,
  } as NonNullable<Parameters<typeof adsStatus>[0]>;
}

describe('adsStatus', () => {
  it('is not_connected with both owner steps named when nothing is recorded', () => {
    const status = adsStatus(null, {});
    expect(status.state).toBe('not_connected');
    expect(status.missing).toHaveLength(3);
    expect(status.message).toContain('Meta Accounts Center');
    expect(status.message).toContain('nothing spends');
    expect(status.liveReadsConfigured).toBe(false);
    expect(status.steps.every((s) => !s.done)).toBe(true);
  });

  it('is pending_consent after the Facebook link is recorded', () => {
    const status = adsStatus(row({ facebookLinkedAt: NOW }), {});
    expect(status.state).toBe('pending_consent');
    expect(status.missing).toHaveLength(2);
    expect(status.steps[0]?.done).toBe(true);
  });

  it('stays pending_consent until the ad account is named', () => {
    const status = adsStatus(row({ facebookLinkedAt: NOW, consentApprovedAt: NOW }), {});
    expect(status.state).toBe('pending_consent');
    expect(status.missing).toEqual([expect.stringContaining('ad account')]);
  });

  it('is connected only with all three steps, and still honest about live reads', () => {
    const status = adsStatus(
      row({ facebookLinkedAt: NOW, consentApprovedAt: NOW, adAccountId: '123456789', connectedAt: NOW }),
      {},
    );
    expect(status.state).toBe('connected');
    expect(status.missing).toEqual([]);
    expect(status.liveReadsConfigured).toBe(false);
    expect(status.message).toContain('META_ADS_ACCESS_TOKEN');
    expect(status.message).toContain('nothing is estimated');
  });

  it('reports liveReadsConfigured only when the token env is set (blank counts as missing)', () => {
    expect(metaAdsLiveConfigured({})).toBe(false);
    expect(metaAdsLiveConfigured({ META_ADS_ACCESS_TOKEN: '  ' })).toBe(false);
    expect(metaAdsLiveConfigured({ META_ADS_ACCESS_TOKEN: 'tok' })).toBe(true);
  });

  it('deriveConnectionState matches the step ladder', () => {
    expect(deriveConnectionState(null)).toBe('not_connected');
    expect(deriveConnectionState({ facebookLinkedAt: NOW, consentApprovedAt: null, adAccountId: null })).toBe(
      'pending_consent',
    );
    expect(
      deriveConnectionState({ facebookLinkedAt: NOW, consentApprovedAt: NOW, adAccountId: '1' }),
    ).toBe('connected');
  });
});

describe('stormResponseSuggestion', () => {
  it('is insufficient_data when no swaths are stored', () => {
    const s = stormResponseSuggestion([], []);
    expect(s.dataStatus).toBe('insufficient_data');
    expect(s.evidence).toEqual([]);
    expect(s.detail).toContain('Insufficient data');
  });

  it('grounds on stored swaths and labels hail as a radar estimate', () => {
    const s = stormResponseSuggestion(
      [
        { swathDate: '2026-11-28', featureCount: 4, maxHailIn: 1.75 },
        { swathDate: '2026-11-20', featureCount: 2, maxHailIn: 1.25 },
      ],
      [],
    );
    expect(s.dataStatus).toBe('grounded');
    expect(s.evidence).toContainEqual({ label: 'Most recent hail swath', value: '2026-11-28' });
    expect(s.evidence.some((e) => e.value === '1.75 in')).toBe(true);
    expect(s.evidence.some((e) => e.label.includes('not confirmed damage'))).toBe(true);
    expect(s.detail).toContain('nothing spends until you approve activation');
  });

  it('says the signal is already covered when a paused storm draft exists', () => {
    const s = stormResponseSuggestion(
      [{ swathDate: '2026-11-28', featureCount: 1, maxHailIn: 1.5 }],
      [{ suggestionKind: 'storm_response', status: 'created_paused' }],
    );
    expect(s.detail).toContain('already covers');
  });
});

describe('leadSourceMixSuggestion', () => {
  it('is insufficient_data with no leads at all', () => {
    const s = leadSourceMixSuggestion([]);
    expect(s.dataStatus).toBe('insufficient_data');
    expect(s.evidence).toEqual([]);
  });

  it('cites per-source counts and never claims a cost per lead', () => {
    const s = leadSourceMixSuggestion([
      { sourceName: 'Permit Funnel', leadCount: 12 },
      { sourceName: 'Referral', leadCount: 3 },
    ]);
    expect(s.dataStatus).toBe('grounded');
    expect(s.evidence).toContainEqual({ label: 'Leads from Permit Funnel', value: '12' });
    expect(s.evidence).toContainEqual({ label: 'Leads from Facebook Ads', value: '0' });
    expect(s.detail).toContain('cannot be compared');
  });
});

describe('permitPipelineSuggestion', () => {
  it('is insufficient_data with no funnel rows', () => {
    expect(permitPipelineSuggestion([]).dataStatus).toBe('insufficient_data');
  });

  it('grounds on funnel stage counts and is honest about ZIPs', () => {
    const s = permitPipelineSuggestion([
      { stage: 'new', count: 7 },
      { stage: 'called', count: 2 },
    ]);
    expect(s.dataStatus).toBe('grounded');
    expect(s.evidence).toContainEqual({ label: 'Tracked permit-funnel leads', value: '9' });
    expect(s.detail).toContain('not stored with ZIP codes');
  });
});

describe('metaOpportunityScoreSuggestion', () => {
  it('is insufficient_data while unconnected and names the connection', () => {
    const s = metaOpportunityScoreSuggestion(false);
    expect(s.dataStatus).toBe('insufficient_data');
    expect(s.detail).toContain('Connect Ads first');
  });

  it('stays insufficient_data even when connected until the live read is verified', () => {
    const s = metaOpportunityScoreSuggestion(true);
    expect(s.dataStatus).toBe('insufficient_data');
    expect(s.detail).toContain('Nothing is estimated');
  });
});

describe('buildSuggestions', () => {
  it('returns all four suggestions in order with honest states on empty data', () => {
    const all = buildSuggestions({ swaths: [], leadSources: [], funnel: [], drafts: [], connected: false });
    expect(all.map((s) => s.kind)).toEqual([
      'storm_response',
      'lead_source_mix',
      'permit_pipeline',
      'meta_opportunity_score',
    ]);
    expect(all.every((s) => s.dataStatus === 'insufficient_data')).toBe(true);
    expect(all.every((s) => s.evidence.length === 0)).toBe(true);
  });
});
