// Facebook Ads suggestions: grounded in stored Field Pro data only. Every
// suggestion either cites the exact figures it was built from or says
// "insufficient data" and names the gap — no invented metrics, no
// projections presented as facts. The AI hook may phrase these facts (see
// the explain endpoint); it never supplies numbers.
import type { AdsSuggestion } from '@fieldline/contracts';

export interface SwathFact {
  swathDate: string;
  featureCount: number;
  /** Max estimated hail size in inches across the day's features; null when none recorded. */
  maxHailIn: number | null;
}

export interface LeadSourceFact {
  sourceName: string;
  leadCount: number;
}

export interface FunnelFact {
  stage: string;
  count: number;
}

export interface DraftCoverageFact {
  suggestionKind: string | null;
  status: string;
}

const COVERING_STATUSES = new Set(['created_paused', 'activation_requested', 'active']);

export function stormResponseSuggestion(
  swaths: SwathFact[],
  drafts: DraftCoverageFact[],
): AdsSuggestion {
  const covering = drafts.some(
    (d) => d.suggestionKind === 'storm_response' && COVERING_STATUSES.has(d.status),
  );
  if (swaths.length === 0) {
    return {
      id: 'storm_response',
      kind: 'storm_response',
      title: 'Storm-response roofing campaign',
      detail:
        'Insufficient data: no stored hail swaths in the last 30 days, so there is no storm signal to build a campaign on yet. Swaths are recorded daily from NOAA MRMS radar estimates.',
      dataStatus: 'insufficient_data',
      evidence: [],
    };
  }
  const latest = swaths[0]!;
  const maxHail = swaths.reduce<number | null>(
    (acc, s) => (s.maxHailIn === null ? acc : Math.max(acc ?? 0, s.maxHailIn)),
    null,
  );
  const evidence = [
    { label: 'Most recent hail swath', value: latest.swathDate },
    { label: 'Swath days in the last 30 days', value: String(swaths.length) },
    {
      label: 'Largest estimated hail size (radar estimate, not confirmed damage)',
      value: maxHail === null ? 'not recorded' : `${maxHail.toFixed(2)} in`,
    },
    { label: 'Hail-path features on the latest day', value: String(latest.featureCount) },
  ];
  return {
    id: 'storm_response',
    kind: 'storm_response',
    title: 'Storm-response roofing campaign',
    detail: covering
      ? 'A storm-response campaign draft already covers this signal. Review it in Draft campaigns before approving any spend.'
      : 'Hail was recorded recently and no storm-response campaign covers it yet. A paused draft targeting the affected ZIPs can be built from this signal — you enter the ZIPs and budget, and nothing spends until you approve activation.',
    dataStatus: 'grounded',
    evidence,
  };
}

export function leadSourceMixSuggestion(sources: LeadSourceFact[]): AdsSuggestion {
  const total = sources.reduce((n, s) => n + s.leadCount, 0);
  if (total === 0) {
    return {
      id: 'lead_source_mix',
      kind: 'lead_source_mix',
      title: 'Lead-source mix',
      detail:
        'Insufficient data: no sales leads are recorded yet, so there is no lead-source history to compare an ads channel against.',
      dataStatus: 'insufficient_data',
      evidence: [],
    };
  }
  const adLeads = sources.find((s) => s.sourceName === 'Facebook Ads')?.leadCount ?? 0;
  const evidence = [
    ...sources.slice(0, 5).map((s) => ({ label: `Leads from ${s.sourceName}`, value: String(s.leadCount) })),
    { label: 'Leads from Facebook Ads', value: String(adLeads) },
  ];
  return {
    id: 'lead_source_mix',
    kind: 'lead_source_mix',
    title: 'Lead-source mix',
    detail:
      adLeads === 0
        ? 'Your recorded leads come from other sources and none from Facebook Ads yet. Cost per lead by source cannot be compared until Meta spend figures are connected — counts only are shown, nothing is estimated.'
        : 'Facebook Ads leads are recorded alongside your other sources. Cost per lead by source cannot be compared until Meta spend figures are connected — counts only are shown, nothing is estimated.',
    dataStatus: 'grounded',
    evidence,
  };
}

export function permitPipelineSuggestion(funnel: FunnelFact[]): AdsSuggestion {
  const total = funnel.reduce((n, f) => n + f.count, 0);
  if (total === 0) {
    return {
      id: 'permit_pipeline',
      kind: 'permit_pipeline',
      title: 'Permit pipeline coverage',
      detail:
        'Insufficient data: no permit-funnel leads are tracked yet, so there is no permit pipeline signal to compare against ad coverage.',
      dataStatus: 'insufficient_data',
      evidence: [],
    };
  }
  const fresh = funnel.find((f) => f.stage === 'new')?.count ?? 0;
  return {
    id: 'permit_pipeline',
    kind: 'permit_pipeline',
    title: 'Permit pipeline coverage',
    detail:
      'Your permit funnel has tracked leads. Permit leads are fetched live from city feeds and are not stored with ZIP codes here, so ZIP-level ad targeting cannot be grounded in permit data — enter target ZIPs yourself on a draft.',
    dataStatus: 'grounded',
    evidence: [
      { label: 'Tracked permit-funnel leads', value: String(total) },
      { label: 'Still in the new stage', value: String(fresh) },
    ],
  };
}

export function metaOpportunityScoreSuggestion(connected: boolean): AdsSuggestion {
  return {
    id: 'meta_opportunity_score',
    kind: 'meta_opportunity_score',
    title: "Meta's Opportunity Score recommendations",
    detail: connected
      ? 'Insufficient data: Meta recommendations appear here once the live Meta read is verified against your connected account. Nothing is estimated in the meantime.'
      : 'Insufficient data: Meta recommendations need the Facebook Ads connection (linked Facebook account, Business Manager consent, ad account). Connect Ads first — no recommendations are invented here.',
    dataStatus: 'insufficient_data',
    evidence: [],
  };
}

export function buildSuggestions(input: {
  swaths: SwathFact[];
  leadSources: LeadSourceFact[];
  funnel: FunnelFact[];
  drafts: DraftCoverageFact[];
  connected: boolean;
}): AdsSuggestion[] {
  return [
    stormResponseSuggestion(input.swaths, input.drafts),
    leadSourceMixSuggestion(input.leadSources),
    permitPipelineSuggestion(input.funnel),
    metaOpportunityScoreSuggestion(input.connected),
  ];
}
