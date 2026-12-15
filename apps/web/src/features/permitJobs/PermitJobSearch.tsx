'use client';
// Texas permit job search. Pulls public building permits, ranks early-stage jobs for one trade,
// builds builder profiles and writes outreach. Read-only: nothing is sent without the user.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LEGAL } from '@fieldline/contracts';
import { z } from 'zod';
import { ErrorNotice } from '../../components/common';
import { BuilderBook, BuilderBookEntry } from './BuilderBook';
import { PermitLeadMap } from './PermitLeadMap';
import { PoolRadar } from './PoolRadar';
import { FinishOuts } from './FinishOuts';
import { FunnelView } from './Funnel/FunnelView';
import { RoofAgeLeads } from './RoofAgeLeads';
import { ageLabel, newestPermitLabel } from './freshnessDisplay';
import { orgKey, useApi, useSession } from '../../lib/session';

const TRADES = {
  grading: 'Grading and site work',
  concrete: 'Concrete and curb cutting',
  roofing: 'Roofing',
  materials: 'Building materials supply',
  framing: 'Framing and lumber',
  hvac: 'HVAC',
  electrical: 'Electrical',
  plumbing: 'Plumbing',
  finish_out: 'Finish-out (floors, cabinets, fixtures)',
  general: 'General subcontracting',
} as const;
type Trade = keyof typeof TRADES;
const PROJECTS = {
  single_family: 'Single-family',
  townhome: 'Townhomes',
  multifamily: 'Multifamily',
  cottage: 'Cottages / ADUs',
  site_work: 'Land development / site work',
  commercial: 'Commercial',
  other: 'Other',
} as const;
type Project = keyof typeof PROJECTS;

const METRO_PICKS: Record<string, string[]> = {
  'All Texas live feeds': ['All Texas'],
  DFW: [
    'Dallas',
    'Fort Worth',
    'Carrollton',
    'Plano',
    'Frisco',
    'McKinney',
    'Arlington',
    'Irving',
    'Denton',
    'Lewisville',
  ],
  'Collin County': [
    'Plano',
    'Frisco',
    'McKinney',
    'Allen',
    'Prosper',
    'Celina',
    'Princeton',
    'Anna',
    'Wylie',
    'Murphy',
    'Melissa',
  ],
  Houston: ['Houston', 'Katy', 'Sugar Land', 'Pearland', 'Conroe', 'League City', 'Cypress'],
  Austin: ['Austin', 'Round Rock', 'Georgetown', 'Cedar Park', 'Pflugerville', 'Leander', 'Kyle'],
  'San Antonio': ['San Antonio', 'New Braunfels', 'Schertz', 'Boerne', 'Seguin'],
};

const City = z.object({ name: z.string(), county: z.string(), metro: z.string() });
const Catalog = z.object({
  liveSources: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      cities: z.array(z.string()),
      url: z.string(),
      note: z.string(),
    }),
  ),
  cities: z.array(City),
});
const SourceStatus = z.object({
  checkedAt: z.string(),
  sources: z.array(
    z.object({
      sourceId: z.string(),
      name: z.string(),
      status: z.enum(['live', 'stale', 'unavailable', 'unknown']),
      newestPermitDate: z.string().nullable(),
      count30d: z.number(),
      fieldHealth: z
        .object({ contractor: z.number(), value: z.number(), zip: z.number() })
        .nullable(),
      sourceUpdatedAt: z.string().nullable().optional(),
      lastCheckedAt: z.string(),
      message: z.string(),
    }),
  ),
});
const Lead = z.object({
  source: z.string(),
  sourceName: z.string(),
  permitNumber: z.string(),
  city: z.string(),
  address: z.string(),
  description: z.string(),
  status: z.string(),
  issuedAt: z.string().nullable(),
  appliedAt: z.string().nullable(),
  value: z.number(),
  contractor: z.string(),
  contractorPhone: z.string(),
  latitude: z.number().nullable().optional(),
  longitude: z.number().nullable().optional(),
  url: z.string(),
  projectType: z.string(),
  earlyStage: z.boolean(),
  stage: z.enum(['planning', 'application', 'permitted', 'completed', 'unknown']).optional(),
  tradeEvidence: z.enum(['recorded', 'not_observed', 'unknown', 'not_applicable']).optional(),
  possibleTradeOpening: z.boolean().optional(),
  contractorAssigned: z.boolean(),
  distanceLabel: z.string(),
  score: z.number(),
  grade: z.string(),
  reasons: z.array(z.string()),
});
const Profile = z.object({
  key: z.string(),
  name: z.string(),
  phone: z.string(),
  permitCount: z.number(),
  totalValue: z.number(),
  cities: z.array(z.string()),
  projectTypes: z.array(z.string()),
  latestPermitAt: z.string().nullable(),
  topScore: z.number(),
  grade: z.string(),
  intent: z.string(),
  permits: z.array(
    z.object({
      permitNumber: z.string(),
      address: z.string(),
      city: z.string(),
      value: z.number(),
      url: z.string(),
    }),
  ),
});
const Kit = z.object({
  forKey: z.string(),
  materials: z.array(z.string()),
  emails: z.array(z.object({ label: z.string(), subject: z.string(), body: z.string() })),
  callOpener: z.string(),
  followUps: z.array(z.object({ day: z.number(), channel: z.string(), message: z.string() })),
  pitchDeck: z.array(z.object({ title: z.string(), points: z.array(z.string()) })),
});
const Result = z.object({
  fetchedAt: z.string(),
  appliedFilters: z
    .object({
      minimumValue: z.number(),
      stages: z.array(z.string()),
      ruleInterpretation: z.array(z.string()),
      note: z.string(),
    })
    .optional(),
  summary: z.object({
    checked: z.number(),
    qualified: z.number(),
    totalValue: z.number(),
    builders: z.number(),
    gradeA: z.number(),
    possibleTradeOpenings: z.number().optional(),
    planningSignals: z.number().optional(),
    excluded: z.record(z.string(), z.number()),
    skippedCompanies: z.array(z.string()),
  }),
  feeds: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      status: z.string(),
      count: z.number(),
      latest: z.string().nullable(),
      message: z.string(),
      freshness: z.enum(['live', 'stale', 'unavailable', 'unknown']).optional(),
      fieldHealth: z
        .object({ contractor: z.number(), value: z.number(), zip: z.number() })
        .nullable()
        .optional(),
    }),
  ),
  leads: z.array(Lead),
  topLeads: z.array(Lead),
  profiles: z.array(Profile),
  builderBook: z.array(BuilderBookEntry).optional(),
  kits: z.array(Kit),
  video: z.object({ onScreen: z.array(z.string()), narration: z.string() }),
  citiesWithoutFeed: z.array(
    City.extend({ links: z.array(z.object({ label: z.string(), url: z.string() })) }),
  ),
});
type ResultT = z.infer<typeof Result>;

function downloadLeads(leads: ResultT['leads']) {
  const safe = (v: string | number | null | undefined) => {
    const text = String(v ?? '').replace(/^[\s]*[=+@-]/, (prefix) => "'" + prefix);
    return '"' + text.replace(/"/g, '""') + '"';
  };
  const fields = [
    'permitNumber',
    'city',
    'address',
    'description',
    'value',
    'contractor',
    'status',
    'issuedAt',
    'appliedAt',
    'stage',
    'tradeEvidence',
    'score',
    'url',
  ] as const;
  const csv = [
    fields.join(','),
    ...leads.map((p) => fields.map((field) => safe(p[field])).join(',')),
  ].join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'curb-connect-texas-job-leads.csv';
  a.click();
  URL.revokeObjectURL(url);
}

const Watch = z.object({
  watch: z
    .object({
      enabled: z.boolean(),
      schedule: z.enum(['morning', 'all_day']),
      lastRunAt: z.string().nullable(),
      lastMessage: z.string(),
      lastResult: Result.extend({
        newCount: z.number().optional(),
        leads: z.array(Lead.extend({ isNew: z.boolean().optional() })),
      })
        .nullable()
        .catch(null),
    })
    .nullable(),
});

const money = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
const date = (v: string | null) => (v ? new Date(v).toLocaleDateString('en-US') : 'Not listed');
const dateTime = (v: string) => new Date(v).toLocaleString('en-US');
const lines = (v: string) =>
  v
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="cc-btn cc-btn--sm"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? 'Copied' : 'Copy'}
    </button>
  );
}

const gradeClass = (grade: string) => {
  const g = grade.trim().toUpperCase();
  if (g.startsWith('A')) return 'cc-ps__grade cc-ps__grade--a';
  if (g.startsWith('B')) return 'cc-ps__grade cc-ps__grade--b';
  if (g.startsWith('C')) return 'cc-ps__grade cc-ps__grade--c';
  return 'cc-ps__grade';
};

const SOURCE_STATUS_LABEL = {
  live: 'Live',
  stale: 'Stale',
  unavailable: 'Unavailable',
  unknown: 'Not checked yet',
} as const;

export function PermitJobSearch() {
  const { api } = useApi();
  const { orgId } = useSession();
  const [trade, setTrade] = useState<Trade>('grading');
  const [projects, setProjects] = useState<Project[]>([]);
  const [cities, setCities] = useState('Dallas, Austin, Carrollton, Plano, Frisco');
  const [homeCity, setHomeCity] = useState('Carrollton');
  const [days, setDays] = useState(30);
  const [minValue, setMinValue] = useState(0);
  const [rule, setRule] = useState('');
  const [stages, setStages] = useState<string[]>([]);
  const [skip, setSkip] = useState('');
  const [skipPublic, setSkipPublic] = useState(true);
  const [earlyOnly, setEarlyOnly] = useState(true);
  const [company, setCompany] = useState('');
  const [yourName, setYourName] = useState('');
  const [booking, setBooking] = useState('');
  const [feeds, setFeeds] = useState('');
  const [openKit, setOpenKit] = useState<string | null>(null);

  const catalog = useQuery({
    queryKey: orgKey(orgId, 'permit-jobs', 'catalog'),
    queryFn: () => api.get('/v1/permit-leads/catalog', { schema: Catalog }),
    staleTime: 300000,
  });
  const sourceStatus = useQuery({
    queryKey: orgKey(orgId, 'permit-jobs', 'source-status'),
    queryFn: () => api.get('/v1/permit-leads/sources/status', { schema: SourceStatus }),
    staleTime: 300000,
  });
  const body = () => ({
    trade,
    projectTypes: projects,
    cities: lines(cities).slice(0, 40),
    homeCity,
    days,
    minValue,
    rule,
    stages,
    exclude: lines(skip).slice(0, 50),
    skipPublicOwners: skipPublic,
    earlyOnly,
    company,
    yourName,
    bookingLink: booking.trim(),
    customFeeds: feeds
      .split('\n')
      .map((l) => l.split('|').map((s) => s.trim()))
      .filter((p) => p.length === 2 && p[0] && p[1])
      .slice(0, 10)
      .map(([city, url]) => ({ city: city!, url: url! })),
  });
  const qc = useQueryClient();
  const [schedule, setSchedule] = useState<'morning' | 'all_day'>('morning');
  const watch = useQuery({
    queryKey: orgKey(orgId, 'permit-jobs', 'watch'),
    queryFn: () => api.get('/v1/permit-leads/watch', { schema: Watch }),
  });
  const saveWatch = useMutation({
    mutationFn: (enabled: boolean) =>
      api.put('/v1/permit-leads/watch', { enabled, schedule, search: body() }, { schema: Watch }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: orgKey(orgId, 'permit-jobs', 'watch') }),
  });
  const runNow = useMutation({
    mutationFn: () => api.post('/v1/permit-leads/watch/run', {}, { schema: Watch }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: orgKey(orgId, 'permit-jobs', 'watch') }),
  });
  // When the app is opened (or the laptop wakes and the page is shown again), run the saved check
  // if its last run is more than 3 hours old.
  const autoRan = useRef(0);
  const savedWatch = watch.data?.watch;
  useEffect(() => {
    const maybeRun = () => {
      if (document.visibilityState !== 'visible' || !savedWatch?.enabled || runNow.isPending)
        return;
      const last = savedWatch.lastRunAt ? Date.parse(savedWatch.lastRunAt) : 0;
      const nowMs = Date.now();
      if (nowMs - last < 3 * 3_600_000 || nowMs - autoRan.current < 3 * 3_600_000) return;
      autoRan.current = nowMs;
      runNow.mutate();
    };
    maybeRun();
    document.addEventListener('visibilitychange', maybeRun);
    return () => document.removeEventListener('visibilitychange', maybeRun);
  }, [savedWatch, runNow]);
  const search = useMutation({
    mutationFn: () => api.post('/v1/permit-leads/search', body(), { schema: Result }),
  });
  const pitchDeckPdf = useMutation({
    mutationFn: async (kit: { pitchDeck: { title: string; points: string[] }[] }) => {
      const data = await api.post(
        '/v1/permit-leads/pitch-deck-pdf',
        {
          organizationName: company,
          leadTitle: kit.pitchDeck[0]?.title ?? '',
          slides: kit.pitchDeck,
        },
        {
          schema: z.object({
            filename: z.string(),
            contentBase64: z.string(),
            sha256Hex: z.string(),
            pages: z.number(),
          }),
        },
      );
      const bytes = Uint8Array.from(atob(data.contentBase64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = data.filename;
      a.click();
      URL.revokeObjectURL(url);
      return data;
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setOpenKit(null);
    search.mutate();
  };
  const saved = watch.data?.watch ?? null;
  const r:
    | (ResultT & { newCount?: number; leads: (ResultT['leads'][number] & { isNew?: boolean })[] })
    | undefined = search.data ?? saved?.lastResult ?? undefined;

  const liveCount = sourceStatus.data?.sources.filter((s) => s.status === 'live').length;
  const staleCount = sourceStatus.data?.sources.filter((s) => s.status === 'stale').length;

  return (
    <div className="cc-ps">
      <header className="cc-page-head">
        <div>
          <div className="cc-eyebrow">Texas permits</div>
          <h1 id="permit-jobs-heading">Permit Job Search</h1>
          <p>
            Find construction opportunities from official city permits and planning-stage signals.
            Pick your trade and Texas cities — each result links to its public source, and
            contractor and trade availability must be verified before outreach. Some cities have no
            supported feed. Saved searches run through the existing server worker.
          </p>
          <p className="cc-ps__legal">
            This is the one Texas permit search — it also opens from <a href="/leads">Leads</a>{' '}
            (same screen, lead permissions apply there) and{' '}
            <a href="/permit-jobs">Permit Job Search</a>. Property owner?{' '}
            <a
              href={`mailto:${LEGAL.contactEmail}?subject=Removal%20request%20—%20Field%20Pro%20lead%20lists`}
            >
              Request removal of your information from our lead lists
            </a>
            .
          </p>
        </div>
        {sourceStatus.data && (
          <div className="cc-ps__head-meta" aria-label="Feed status summary">
            <span className="cc-chip cc-chip--green">
              <span className="cc-dot" aria-hidden="true" />
              {liveCount} live {liveCount === 1 ? 'feed' : 'feeds'}
            </span>
            {staleCount !== undefined && staleCount > 0 && (
              <span className="cc-chip cc-chip--amber">
                <span className="cc-dot cc-dot--warn" aria-hidden="true" />
                {staleCount} stale
              </span>
            )}
          </div>
        )}
      </header>

      <section className="cc-panel" aria-labelledby="permit-freshness-heading">
        <div className="cc-panel__head">
          <h2 className="cc-panel__title" id="permit-freshness-heading">
            Feed freshness
          </h2>
          {sourceStatus.data && (
            <span className="cc-chip">
              Last daily check {new Date(sourceStatus.data.checkedAt).toLocaleString('en-US')}
            </span>
          )}
        </div>
        <div className="cc-ps__panel-body">
          <p className="cc-ps__hint">
            Field Pro re-checks every live permit feed once a day, on its own server, and stores the
            newest permit it saw. A feed that stops publishing shows up here as stale instead of
            silently returning old leads.
          </p>
          {sourceStatus.isPending && <p className="cc-ps__hint">Checking feed freshness…</p>}
          {sourceStatus.isError && (
            <p className="cc-ps__hint">
              Freshness could not be loaded. Run a search below to check the feeds live.
            </p>
          )}
          {sourceStatus.data && (
            <ul className="cc-ps__fresh-grid">
              {sourceStatus.data.sources.map((s) => (
                <li className="cc-ps__fresh" key={s.sourceId}>
                  <div className="cc-ps__fresh-head">
                    <span
                      className={
                        s.status === 'live'
                          ? 'cc-dot'
                          : s.status === 'stale'
                            ? 'cc-dot cc-dot--warn'
                            : s.status === 'unavailable'
                              ? 'cc-dot cc-ps__dot--down'
                              : 'cc-dot cc-ps__dot--unknown'
                      }
                      aria-hidden="true"
                    />
                    <span className="cc-ps__fresh-name">{s.name}</span>
                    <span className={`cc-ps__status cc-ps__status--${s.status}`}>
                      {SOURCE_STATUS_LABEL[s.status]}
                    </span>
                  </div>
                  <p className="cc-ps__fresh-detail">
                    {newestPermitLabel(s.sourceId)}
                    {date(s.newestPermitDate)}
                    {ageLabel(s.newestPermitDate, s.lastCheckedAt)}
                    {s.status !== 'unknown' ? `, checked ${dateTime(s.lastCheckedAt)}` : ''}
                    {s.sourceUpdatedAt
                      ? `, city service last edited ${date(s.sourceUpdatedAt)}`
                      : ''}
                    {s.count30d > 0 ? `, ${s.count30d} permits in the last 30 days` : ''}
                    {s.fieldHealth
                      ? ` (contractor on ${Math.round(s.fieldHealth.contractor * 100)}%, value on ${Math.round(s.fieldHealth.value * 100)}%, zip on ${Math.round(s.fieldHealth.zip * 100)}%)`
                      : ''}
                    . {s.message}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="cc-panel" aria-labelledby="permit-search-heading">
        <div className="cc-panel__head">
          <h2 className="cc-panel__title" id="permit-search-heading">
            Search permits
          </h2>
        </div>
        <div className="cc-ps__panel-body">
          <form className="cc-ps__form" onSubmit={submit}>
            <fieldset className="cc-ps__group">
              <legend className="cc-ps__legend">Where and what</legend>
              <div className="cc-ps__grid cc-ps__grid--wide">
                <label className="cc-ps__field">
                  Your trade
                  <select
                    className="cc-input"
                    value={trade}
                    onChange={(e) => setTrade(e.target.value as Trade)}
                  >
                    {Object.entries(TRADES).map(([id, l]) => (
                      <option key={id} value={id}>
                        {l}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="cc-ps__field">
                  Your home base city
                  <input
                    className="cc-input"
                    list="tx-cities"
                    value={homeCity}
                    onChange={(e) => setHomeCity(e.target.value)}
                    maxLength={60}
                  />
                  <span className="cc-ps__field-hint">Ranks nearby jobs first.</span>
                  <datalist id="tx-cities">
                    {catalog.data?.cities.map((c) => (
                      <option key={c.name} value={c.name} />
                    ))}
                  </datalist>
                </label>
              </div>
              <div className="cc-ps__field">
                <span id="permit-project-types-label">
                  Project types{' '}
                  <span className="cc-ps__field-hint">(leave all off for every type)</span>
                </span>
                <div
                  className="cc-ps__chips"
                  role="group"
                  aria-labelledby="permit-project-types-label"
                >
                  {Object.entries(PROJECTS).map(([id, l]) => (
                    <label key={id} className="cc-ps__chip">
                      <input
                        type="checkbox"
                        checked={projects.includes(id as Project)}
                        onChange={(e) =>
                          setProjects((cur) =>
                            e.target.checked
                              ? [...cur, id as Project]
                              : cur.filter((x) => x !== id),
                          )
                        }
                      />
                      {l}
                    </label>
                  ))}
                </div>
              </div>
              <label className="cc-ps__field">
                Texas cities
                <textarea
                  className="cc-input"
                  rows={3}
                  value={cities}
                  onChange={(e) => setCities(e.target.value)}
                />
                <span className="cc-ps__field-hint">
                  Comma or one per line — any Texas city works.
                </span>
              </label>
              <div className="cc-ps__quick">
                <span className="cc-ps__quick-label" id="permit-quick-pick-label">
                  Quick pick
                </span>
                <div
                  className="cc-ps__chips"
                  role="group"
                  aria-labelledby="permit-quick-pick-label"
                >
                  {Object.entries(METRO_PICKS).map(([label, list]) => (
                    <button
                      key={label}
                      type="button"
                      className="cc-btn cc-btn--sm"
                      onClick={() => setCities(list.join(', '))}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </fieldset>

            <fieldset className="cc-ps__group">
              <legend className="cc-ps__legend">Filters</legend>
              <div className="cc-ps__grid">
                <label className="cc-ps__field">
                  Permits from the last
                  <select
                    className="cc-input"
                    value={days}
                    onChange={(e) => setDays(Number(e.target.value))}
                  >
                    {[7, 14, 30, 60, 90, 180, 365].map((d) => (
                      <option key={d} value={d}>
                        {d} days
                      </option>
                    ))}
                  </select>
                </label>
                <label className="cc-ps__field">
                  Minimum listed project value (USD)
                  <input
                    className="cc-input"
                    type="number"
                    min={0}
                    max={50000000000}
                    step={10000}
                    value={minValue}
                    onChange={(e) => setMinValue(Math.max(0, Number(e.target.value) || 0))}
                  />
                </label>
                <label className="cc-ps__field">
                  Plain-English rules
                  <input
                    className="cc-input"
                    value={rule}
                    onChange={(e) => setRule(e.target.value)}
                    maxLength={300}
                    placeholder="Only commercial projects over $1 million"
                  />
                  <span className="cc-ps__field-hint">
                    Limited, safe parser. Understands project type and minimum value. Select cities
                    and trade separately; unsupported words are ignored and the applied filters are
                    shown with results.
                  </span>
                </label>
              </div>
              <div className="cc-ps__field">
                <span id="permit-stages-label">
                  Project stages{' '}
                  <span className="cc-ps__field-hint">(leave all unchecked for every stage)</span>
                </span>
                <div className="cc-ps__chips" role="group" aria-labelledby="permit-stages-label">
                  {(['planning', 'application', 'permitted', 'completed', 'unknown'] as const).map(
                    (stage) => (
                      <label key={stage} className="cc-ps__chip">
                        <input
                          type="checkbox"
                          checked={stages.includes(stage)}
                          onChange={(e) =>
                            setStages((current) =>
                              e.target.checked
                                ? [...current, stage]
                                : current.filter((s) => s !== stage),
                            )
                          }
                        />
                        {stage.charAt(0).toUpperCase() + stage.slice(1)}
                      </label>
                    ),
                  )}
                </div>
              </div>
              <label className="cc-ps__field">
                Skip these builders or owners
                <textarea
                  className="cc-input"
                  rows={2}
                  value={skip}
                  onChange={(e) => setSkip(e.target.value)}
                  placeholder="Taylor Morrison, D.R. Horton"
                />
                <span className="cc-ps__field-hint">Comma or one per line.</span>
              </label>
              <div className="cc-ps__toggles">
                <label className="cc-ps__toggle">
                  <input
                    type="checkbox"
                    checked={skipPublic}
                    onChange={(e) => setSkipPublic(e.target.checked)}
                  />
                  Skip cities, counties, school districts and state agencies
                </label>
                <label className="cc-ps__toggle">
                  <input
                    type="checkbox"
                    checked={earlyOnly}
                    onChange={(e) => setEarlyOnly(e.target.checked)}
                  />
                  Early-stage jobs only (new construction, not finished)
                </label>
              </div>
            </fieldset>

            <fieldset className="cc-ps__group">
              <legend className="cc-ps__legend">Outreach details</legend>
              <div className="cc-ps__grid">
                <label className="cc-ps__field">
                  Your company name
                  <input
                    className="cc-input"
                    value={company}
                    onChange={(e) => setCompany(e.target.value)}
                    maxLength={120}
                  />
                  <span className="cc-ps__field-hint">Used in emails.</span>
                </label>
                <label className="cc-ps__field">
                  Your name
                  <input
                    className="cc-input"
                    value={yourName}
                    onChange={(e) => setYourName(e.target.value)}
                    maxLength={80}
                  />
                  <span className="cc-ps__field-hint">Used in emails.</span>
                </label>
                <label className="cc-ps__field">
                  Calendar booking link
                  <input
                    className="cc-input"
                    type="url"
                    value={booking}
                    onChange={(e) => setBooking(e.target.value)}
                    placeholder="https://"
                  />
                  <span className="cc-ps__field-hint">Optional, https.</span>
                </label>
              </div>
              <details className="cc-ps__details">
                <summary>Add another city&apos;s open-data permit feed</summary>
                <p className="cc-ps__hint">
                  Many Texas cities publish permits on an open-data site. Open the city&apos;s
                  permit dataset, choose API, and copy the link that ends in{' '}
                  <code>/resource/xxxx-xxxx.json</code>. One per line as <code>City | link</code>.
                </p>
                <label className="cc-ps__field">
                  City | feed URL, one per line
                  <textarea
                    className="cc-input"
                    rows={3}
                    value={feeds}
                    onChange={(e) => setFeeds(e.target.value)}
                    placeholder="Fort Worth | https://data.example.gov/resource/abcd-1234.json"
                  />
                </label>
              </details>
            </fieldset>

            <div className="cc-ps__submit-row">
              <button
                className="cc-btn cc-btn--primary cc-ps__submit"
                type="submit"
                disabled={search.isPending}
              >
                {search.isPending ? 'Reading Texas permits…' : 'Find permit jobs'}
              </button>
              {catalog.data && (
                <p className="cc-ps__live-note">
                  Live city feeds now: {catalog.data.liveSources.map((s) => s.name).join(' · ')}.
                  Every other Texas city gets official portal links and can be added with its
                  open-data feed.
                </p>
              )}
            </div>
          </form>
        </div>
      </section>

      <div className="cc-ps__duo">
        <section className="cc-panel" aria-labelledby="permit-watch-heading">
          <div className="cc-panel__head">
            <h2 className="cc-panel__title" id="permit-watch-heading">
              Daily automatic check
            </h2>
            {saved && (
              <span className={saved.enabled ? 'cc-chip cc-chip--green' : 'cc-chip'}>
                {saved.enabled ? 'On' : 'Off'}
              </span>
            )}
          </div>
          <div className="cc-ps__panel-body">
            <p className="cc-ps__hint">
              Save the search above and Field Pro runs it for you on its own server, even when the
              app is closed. Every morning at about 6:10 am Texas time it pulls new permits, ranks
              them and writes the outreach. It also runs every time the server starts or wakes up,
              if the last check is more than 3 hours old. Pick all day to also check every two
              hours, around the clock.
            </p>
            <div className="cc-ps__watch-controls">
              <label className="cc-ps__field">
                How often
                <select
                  className="cc-input"
                  value={schedule}
                  onChange={(e) => setSchedule(e.target.value as 'morning' | 'all_day')}
                >
                  <option value="morning">Every morning</option>
                  <option value="all_day">Every morning and every 2 hours (24/7)</option>
                </select>
              </label>
              <button
                type="button"
                className="cc-btn cc-btn--primary"
                disabled={saveWatch.isPending}
                onClick={() => saveWatch.mutate(true)}
              >
                {saved?.enabled
                  ? 'Update the daily check with this search'
                  : 'Turn on the daily check'}
              </button>
              {saved?.enabled && (
                <>
                  <button
                    type="button"
                    className="cc-btn"
                    disabled={runNow.isPending}
                    onClick={() => runNow.mutate()}
                  >
                    {runNow.isPending ? 'Checking permits…' : 'Run the check now'}
                  </button>
                  <button
                    type="button"
                    className="cc-btn"
                    disabled={saveWatch.isPending}
                    onClick={() => saveWatch.mutate(false)}
                  >
                    Turn off
                  </button>
                </>
              )}
            </div>
            {saved && (
              <p className="cc-ps__hint" aria-live="polite">
                Status:{' '}
                {saved.enabled
                  ? `On (${saved.schedule === 'all_day' ? 'every morning and every 2 hours' : 'every morning'})`
                  : 'Off'}
                . Last check:{' '}
                {saved.lastRunAt
                  ? new Date(saved.lastRunAt).toLocaleString('en-US')
                  : 'not run yet'}
                .{saved.lastMessage ? ` ${saved.lastMessage}` : ''}
              </p>
            )}
            {saveWatch.error && (
              <ErrorNotice error={saveWatch.error} title="Could not save the daily check" />
            )}
            {runNow.error && <ErrorNotice error={runNow.error} title="The check did not finish" />}
            {!search.data && saved?.lastResult && (
              <p className="cc-ps__hint">
                Showing the results from the last automatic check below.
              </p>
            )}
          </div>
        </section>

        <section className="cc-panel" aria-labelledby="gov-opportunities-heading">
          <div className="cc-panel__head">
            <h2 className="cc-panel__title" id="gov-opportunities-heading">
              Gov Opportunities
            </h2>
          </div>
          <div className="cc-ps__panel-body">
            <p className="cc-ps__hint">
              Field Pro also finds .gov listing opportunities for you — dead links on city and state
              resource pages you could replace, and whether your company is listed on SAM.gov and
              the Texas CMBL. It checks every morning on its own; you do no researching.
            </p>
            <p>
              <a className="cc-btn" href="/gov-opportunities">
                See your Gov Opportunities
              </a>
            </p>
          </div>
        </section>
      </div>

      {search.error && (
        <ErrorNotice
          error={search.error}
          title="Permit search failed"
          onRetry={() => search.mutate()}
        />
      )}

      {!r && !search.isPending && (
        <section className="cc-panel" aria-labelledby="permit-results-empty-heading">
          <div className="cc-panel__head">
            <h2 className="cc-panel__title" id="permit-results-empty-heading">
              Results
            </h2>
          </div>
          <div className="cc-ps__panel-body">
            <div className="cc-ps__empty">
              <p>
                No search run yet. Pick your trade and cities above, then choose{' '}
                <strong>Find permit jobs</strong> — or turn on the daily automatic check and Field
                Pro will run it for you every morning.
              </p>
            </div>
          </div>
        </section>
      )}
      {search.isPending && (
        <p className="cc-ps__hint" aria-live="polite">
          Reading Texas permits…
        </p>
      )}

      {r && (
        <>
          <section className="cc-panel" aria-live="polite" aria-labelledby="permit-results-heading">
            <div className="cc-panel__head">
              <h2 className="cc-panel__title" id="permit-results-heading">
                Results
              </h2>
              <span className="cc-chip">
                Fetched {new Date(r.fetchedAt).toLocaleString('en-US')}
              </span>
            </div>
            <div className="cc-ps__panel-body">
              <div className="cc-kpis">
                <div className="cc-kpi cc-kpi--accent">
                  <div className="cc-kpi__label">Permit value that fits you</div>
                  <div className="cc-kpi__value">{money(r.summary.totalValue)}</div>
                </div>
                <div className="cc-kpi">
                  <div className="cc-kpi__label">Qualified jobs</div>
                  <div className="cc-kpi__value">
                    {r.summary.qualified}
                    <small>of {r.summary.checked} checked</small>
                  </div>
                </div>
                <div className="cc-kpi">
                  <div className="cc-kpi__label">Builders to contact</div>
                  <div className="cc-kpi__value">{r.summary.builders}</div>
                </div>
                <div className="cc-kpi">
                  <div className="cc-kpi__label">Grade A jobs</div>
                  <div className="cc-kpi__value">{r.summary.gradeA}</div>
                </div>
                <div className="cc-kpi">
                  <div className="cc-kpi__label">Contractor listed, trade permit not observed</div>
                  <div className="cc-kpi__value">{r.summary.possibleTradeOpenings ?? 0}</div>
                </div>
                <div className="cc-kpi">
                  <div className="cc-kpi__label">Planning-stage records</div>
                  <div className="cc-kpi__value">{r.summary.planningSignals ?? 0}</div>
                </div>
              </div>
              <div className="cc-ps__results-head">
                <div className="cc-ps__meta-lines">
                  {r.appliedFilters && (
                    <p>
                      Applied:{' '}
                      {r.appliedFilters.ruleInterpretation.join(' · ') || 'manual search fields'}
                      {r.appliedFilters.minimumValue > 0
                        ? ' · Minimum ' + money(r.appliedFilters.minimumValue)
                        : ''}
                      {r.appliedFilters.stages.length
                        ? ' · Stages ' + r.appliedFilters.stages.join(', ')
                        : ''}
                      . {r.appliedFilters.note}
                    </p>
                  )}
                  {Object.keys(r.summary.excluded).length > 0 && (
                    <p>
                      Cut:{' '}
                      {Object.entries(r.summary.excluded)
                        .map(([k, n]) => `${k} (${n})`)
                        .join(' · ')}
                    </p>
                  )}
                  {r.summary.skippedCompanies.length > 0 && (
                    <p>Builders cut from the list: {r.summary.skippedCompanies.join(', ')}</p>
                  )}
                </div>
                <button
                  className="cc-btn"
                  type="button"
                  onClick={() => downloadLeads(r.leads)}
                  disabled={!r.leads.length}
                >
                  Export qualified leads CSV
                </button>
              </div>
              <ul className="cc-ps__feed-grid" aria-label="Feed results for this search">
                {r.feeds.map((f) => (
                  <li className="cc-ps__feed" key={f.id}>
                    <strong>{f.name}:</strong>{' '}
                    {f.status === 'ok'
                      ? `${f.count} permits, latest ${date(f.latest)}`
                      : f.status === 'stale'
                        ? `stale — ${f.count} permits, latest ${date(f.latest)}`
                        : f.status}
                    .{' '}
                    {f.fieldHealth && f.count > 0
                      ? `Contractor on ${Math.round(f.fieldHealth.contractor * 100)}%, value on ${Math.round(f.fieldHealth.value * 100)}%, zip on ${Math.round(f.fieldHealth.zip * 100)}%. `
                      : ''}
                    {f.message}
                  </li>
                ))}
              </ul>
            </div>
          </section>

          {r.citiesWithoutFeed.length > 0 && (
            <section className="cc-panel" aria-labelledby="permit-no-feed-heading">
              <div className="cc-panel__head">
                <h2 className="cc-panel__title" id="permit-no-feed-heading">
                  Cities without a live feed yet
                </h2>
              </div>
              <div className="cc-ps__panel-body">
                <p className="cc-ps__hint">
                  These cities do not publish an open permit feed Field Pro can read yet. Use the
                  official links, or add their open-data feed above.
                </p>
                <p className="cc-ps__hint">
                  Known gaps today (verified 2026-11-27): Garland and Grand Prairie publish no bulk
                  permit feed; Houston publishes a weekly Excel report — newest permits are normally
                  up to a week old, and no contractor or value is published; Carrollton publishes a
                  monthly PDF report — leads are ~4–5 weeks old; Irving&apos;s feeds stopped in
                  March 2025 and are shown as a historical layer only, never as current leads;
                  Denton&apos;s feed has not published new permits since January 2026. Field Pro
                  does not scrape city portals, so those cities stay on official links until a
                  public feed exists.
                </p>
                <div className="cc-ps__gap-grid">
                  {r.citiesWithoutFeed.map((c) => (
                    <div className="cc-ps__gap" key={c.name}>
                      <strong>
                        {c.name}
                        {c.county ? ` (${c.county} County)` : ''}
                      </strong>
                      <ul>
                        {c.links.map((l) => (
                          <li key={l.url}>
                            <a href={l.url} target="_blank" rel="noopener noreferrer">
                              {l.label}
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          )}

          <PermitLeadMap leads={r.leads} />

          <section className="cc-panel" aria-labelledby="permit-top-jobs-heading">
            <div className="cc-panel__head">
              <h2 className="cc-panel__title" id="permit-top-jobs-heading">
                Top jobs to call first
              </h2>
              {r.topLeads.length > 0 && (
                <span className="cc-chip">{String(r.topLeads.length)} ranked</span>
              )}
            </div>
            <div className="cc-ps__panel-body">
              {r.topLeads.length === 0 && (
                <div className="cc-ps__empty">
                  <p>No jobs fit these filters. Widen the days, project types or cities.</p>
                </div>
              )}
              <div className="cc-ps__cards">
                {r.topLeads.map((p, i) => {
                  const key = p.source + ':' + p.permitNumber;
                  const kit = r.kits.find((k) => k.forKey === key);
                  return (
                    <article className="cc-ps__card" key={key}>
                      <div className="cc-ps__card-top">
                        <span className="cc-ps__rank">#{i + 1}</span>
                        <span className={gradeClass(p.grade)}>Grade {p.grade}</span>
                        {'isNew' in p && p.isNew ? (
                          <span className="cc-ps__grade cc-ps__new">New</span>
                        ) : null}
                        <span className="cc-ps__score">
                          Score {p.score} · {p.distanceLabel}
                        </span>
                      </div>
                      <div className="cc-ps__address">
                        {p.address}, {p.city}
                      </div>
                      <p className="cc-ps__desc">
                        {p.description || 'No description on the permit'}
                      </p>
                      <div className="cc-ps__value-row">
                        {p.value > 0 ? (
                          <span className="cc-ps__value">{money(p.value)}</span>
                        ) : (
                          <span className="cc-ps__value cc-ps__value--missing">
                            Value not listed
                          </span>
                        )}
                        <span className="cc-ps__meta">
                          Permit {p.permitNumber} · {p.status || 'Status not listed'} · Updated{' '}
                          {date(p.appliedAt ?? p.issuedAt)}
                          {p.stage ? ' · Stage: ' + p.stage : ''}
                        </span>
                      </div>
                      <p className="cc-ps__meta">
                        <strong>Builder:</strong>{' '}
                        {p.contractor || 'Not named on permit — look up the owner'}
                        {p.contractorPhone
                          ? ` · ${p.contractorPhone} (phone as listed on the permit)`
                          : ''}
                      </p>
                      {p.tradeEvidence && p.tradeEvidence !== 'not_applicable' && (
                        <p className="cc-ps__meta">
                          <strong>Trade permit check:</strong>{' '}
                          {p.tradeEvidence === 'recorded'
                            ? 'Trade-specific permit observed in the returned records'
                            : p.tradeEvidence === 'not_observed'
                              ? 'No trade-specific permit observed in the returned records — not proof a subcontractor is available'
                              : 'Insufficient address data to compare trade permits'}
                        </p>
                      )}
                      <p className="cc-ps__why">
                        <strong>Why</strong> {p.reasons.join(' · ')}
                      </p>
                      <div className="cc-ps__card-actions">
                        <a
                          className="cc-btn cc-btn--sm"
                          href={p.url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Open city record
                        </a>
                        <a
                          className="cc-btn cc-btn--sm"
                          href={
                            'https://www.google.com/maps/search/?api=1&query=' +
                            encodeURIComponent(p.address + ', ' + p.city + ', TX')
                          }
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          View address in Maps
                        </a>
                        {kit && (
                          <button
                            type="button"
                            className="cc-btn cc-btn--sm"
                            aria-expanded={openKit === key}
                            onClick={() => setOpenKit(openKit === key ? null : key)}
                          >
                            {openKit === key
                              ? 'Hide contact draft'
                              : 'Contact contractor · Generate draft'}
                          </button>
                        )}
                      </div>
                      {kit && openKit === key && (
                        <div className="cc-ps__kit">
                          <h3>What they will need</h3>
                          <ul>
                            {kit.materials.map((m) => (
                              <li key={m}>{m}</li>
                            ))}
                          </ul>
                          <h3>Call opener</h3>
                          <p>
                            {kit.callOpener} <Copy text={kit.callOpener} />
                          </p>
                          <h3>Emails (review and copy; no messages sent automatically)</h3>
                          {kit.emails.map((em) => (
                            <div key={em.label}>
                              <p>
                                <strong>{em.label}:</strong> {em.subject}{' '}
                                <Copy text={`Subject: ${em.subject}\n\n${em.body}`} />
                              </p>
                              <pre className="cc-ps__email-body">{em.body}</pre>
                            </div>
                          ))}
                          <h3>Follow-up plan</h3>
                          <ul>
                            {kit.followUps.map((f) => (
                              <li key={f.day}>
                                Day {f.day} ({f.channel}): {f.message}
                              </li>
                            ))}
                          </ul>
                          <h3>One-page pitch</h3>
                          <p>
                            <button
                              type="button"
                              className="cc-btn cc-btn--sm"
                              disabled={pitchDeckPdf.isPending}
                              onClick={() => pitchDeckPdf.mutate(kit)}
                            >
                              {pitchDeckPdf.isPending
                                ? 'Rendering pitch deck PDF…'
                                : 'Download pitch deck PDF (draft)'}
                            </button>{' '}
                            <span className="web-muted">
                              One slide per page, labelled draft. Nothing is sent for you.
                            </span>
                          </p>
                          {pitchDeckPdf.isError && <ErrorNotice error={pitchDeckPdf.error} />}
                          {kit.pitchDeck.map((s) => (
                            <div key={s.title}>
                              <strong>{s.title}</strong>
                              <ul>
                                {s.points.map((pt) => (
                                  <li key={pt}>{pt}</li>
                                ))}
                              </ul>
                            </div>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
              <p className="cc-ps__hint">
                To send these from your own inbox every day, open{' '}
                <a href="/bidding">Bidding → Outreach</a>. Nothing is sent from this page.
              </p>
            </div>
          </section>

          <section className="cc-panel" aria-labelledby="permit-builders-heading">
            <div className="cc-panel__head">
              <h2 className="cc-panel__title" id="permit-builders-heading">
                Builder profiles
              </h2>
              {r.profiles.length > 0 && (
                <span className="cc-chip">
                  Showing {Math.min(r.profiles.length, 40)} of {r.profiles.length}
                </span>
              )}
            </div>
            <div className="cc-ps__panel-body">
              {r.profiles.length === 0 && (
                <div className="cc-ps__empty">
                  <p>No builders are named on the matching permits.</p>
                </div>
              )}
              <div className="cc-ps__cards">
                {r.profiles.slice(0, 40).map((b) => (
                  <article className="cc-ps__card" key={b.key}>
                    <div className="cc-ps__card-top">
                      <span className={gradeClass(b.grade)}>Grade {b.grade}</span>
                      <span className="cc-chip">{b.intent}</span>
                      <span className="cc-ps__score">Top score {b.topScore}</span>
                    </div>
                    <div className="cc-ps__address">{b.name}</div>
                    <div className="cc-ps__value-row">
                      <span className="cc-ps__value">{money(b.totalValue)}</span>
                      <span className="cc-ps__meta">
                        {b.permitCount} permits · {b.cities.join(', ')} · latest{' '}
                        {date(b.latestPermitAt)}
                        {b.phone ? ` · ${b.phone} (phone as listed on the permit)` : ''}
                      </span>
                    </div>
                    {b.projectTypes.length > 0 && (
                      <p className="cc-ps__meta">
                        <strong>Project types:</strong> {b.projectTypes.join(', ')}
                      </p>
                    )}
                    <ul className="cc-ps__permit-list">
                      {b.permits.slice(0, 5).map((p) => (
                        <li key={p.permitNumber}>
                          <a href={p.url} target="_blank" rel="noopener noreferrer">
                            {p.address}, {p.city}
                          </a>{' '}
                          — {p.value > 0 ? money(p.value) : 'value not listed'}
                        </li>
                      ))}
                    </ul>
                    <div className="cc-ps__card-actions">
                      <a
                        className="cc-btn cc-btn--sm"
                        href="https://comptroller.texas.gov/taxes/franchise/account-status/search"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Find owners and officers (Texas Comptroller)
                      </a>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          </section>

          {r.builderBook && <BuilderBook builders={r.builderBook} />}

          <section className="cc-panel" aria-labelledby="permit-video-heading">
            <div className="cc-panel__head">
              <h2 className="cc-panel__title" id="permit-video-heading">
                30–45 second video script
              </h2>
            </div>
            <div className="cc-ps__panel-body">
              <ol className="cc-ps__permit-list">
                {r.video.onScreen.map((t) => (
                  <li key={t}>On screen: {t}</li>
                ))}
              </ol>
              <p className="cc-ps__desc">
                {r.video.narration} <Copy text={r.video.narration} />
              </p>
            </div>
          </section>

          {r.leads.length > r.topLeads.length && (
            <section className="cc-panel" aria-labelledby="permit-all-jobs-heading">
              <div className="cc-panel__head">
                <h2 className="cc-panel__title" id="permit-all-jobs-heading">
                  All qualified jobs
                </h2>
                <span className="cc-chip">{r.leads.length} jobs</span>
              </div>
              <div className="cc-ps__panel-body">
                <div className="cc-table-wrap">
                  <table className="cc-table">
                    <thead>
                      <tr>
                        <th scope="col">Grade</th>
                        <th scope="col">Score</th>
                        <th scope="col">Address</th>
                        <th scope="col">City</th>
                        <th scope="col">Value</th>
                        <th scope="col">Builder</th>
                        <th scope="col">Issued</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.leads.map((p) => (
                        <tr key={p.source + p.permitNumber}>
                          <td>
                            <span className={gradeClass(p.grade)}>{p.grade}</span>
                          </td>
                          <td className="cc-num">{p.score}</td>
                          <td>
                            <a href={p.url} target="_blank" rel="noopener noreferrer">
                              {p.address}
                            </a>
                          </td>
                          <td>{p.city}</td>
                          <td className="cc-num">{p.value > 0 ? money(p.value) : '—'}</td>
                          <td>{p.contractor || '—'}</td>
                          <td>{date(p.issuedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          )}
        </>
      )}

      <PoolRadar />

      <FinishOuts />

      <FunnelView />

      <RoofAgeLeads />
    </div>
  );
}
