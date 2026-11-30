'use client';

// Facebook Ads section (Meta Business Manager). The Meta connector is not
// connected today: the connection card names the exact owner steps, the
// performance view shows the honest empty state, and nothing here invents
// ad figures. Suggestions are grounded in stored Field Pro data with the
// evidence shown; campaign drafts are local and PAUSED by design —
// activation is a separate explicit approval that states the daily budget.
// Ad leads land in sales leads under the "Facebook Ads" source.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AdCampaignDraft, AdsSuggestion } from '@fieldline/contracts';
import { ErrorNotice, PageHeader } from '../../components/common';
import { RouteGate } from '../../components/RouteGate';
import { errorHint } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';
import { money, prettyStatus } from '../builderOps/shared';
import { connectorStateLabel, createAccountReady, parseBudgetMinor, parseZips } from './ads';

export function AdsView() {
  return (
    <RouteGate routeId="ads">
      <Content />
    </RouteGate>
  );
}

function Content() {
  const session = useSession();
  const { endpoints } = useApi();
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const canWrite = session.check('ads:write').allowed;
  const canManage = session.check('ads:manage').allowed;

  const status = useQuery({
    queryKey: orgKey(session.orgId, 'ads', 'status'),
    queryFn: () => endpoints.adsStatus(),
  });
  const connector = useQuery({
    queryKey: orgKey(session.orgId, 'ads', 'connector'),
    queryFn: () => endpoints.adsConnectorStatus(),
  });
  const connectorAccounts = useQuery({
    queryKey: orgKey(session.orgId, 'ads', 'connector-accounts'),
    queryFn: () => endpoints.adsConnectorAccounts(),
    enabled: connector.data?.state === 'connected' || connector.data?.state === 'no_ad_account',
  });
  const performance = useQuery({
    queryKey: orgKey(session.orgId, 'ads', 'performance'),
    queryFn: () => endpoints.adsPerformance(),
  });
  const suggestions = useQuery({
    queryKey: orgKey(session.orgId, 'ads', 'suggestions'),
    queryFn: () => endpoints.adsSuggestions(),
  });
  const drafts = useQuery({
    queryKey: orgKey(session.orgId, 'ads', 'drafts'),
    queryFn: () => endpoints.adsDrafts(),
  });
  const leads = useQuery({
    queryKey: orgKey(session.orgId, 'ads', 'leads'),
    queryFn: () => endpoints.adsLeads(),
  });

  const refresh = () => void queryClient.invalidateQueries({ queryKey: orgKey(session.orgId, 'ads') });
  const onError = (cause: unknown) => setError(errorHint(cause));
  const onDone = (message: string) => {
    setError('');
    setNote(message);
    refresh();
  };

  const recordStep = useMutation({
    mutationFn: (step: 'facebook_linked' | 'consent_approved') => endpoints.adsRecordStep(step),
    onSuccess: () => onDone('Step recorded. The connection state above is updated.'),
    onError,
  });

  const connectorStart = useMutation({
    mutationFn: () => endpoints.adsConnectorStart(),
    onSuccess: (result) => {
      if (result.authorizeUrl) {
        window.location.assign(result.authorizeUrl);
      } else {
        onDone(result.message);
      }
    },
    onError,
  });

  const connectorDisconnect = useMutation({
    mutationFn: () => endpoints.adsConnectorDisconnect(),
    onSuccess: () => onDone('Disconnected. Your stored Facebook access was removed.'),
    onError,
  });

  const selectAccount = useMutation({
    mutationFn: (adAccountId: string) => endpoints.adsConnectorSelectAccount(adAccountId),
    onSuccess: () => onDone('Ad account selected. Performance now reads from this account.'),
    onError,
  });

  const [newBusinessName, setNewBusinessName] = useState('');
  const [newCurrency, setNewCurrency] = useState('USD');
  const [newTimezone, setNewTimezone] = useState('America/Chicago');
  const createAccount = useMutation({
    mutationFn: () =>
      endpoints.adsConnectorCreateAccount({
        businessName: newBusinessName.trim(),
        currency: newCurrency.trim(),
        timezone: newTimezone.trim(),
      }),
    onSuccess: (result) => {
      setNewBusinessName('');
      onDone(result.message);
      if (result.metaUrl) window.open(result.metaUrl, '_blank', 'noopener');
    },
    onError,
  });

  const [adAccountId, setAdAccountId] = useState('');
  const [adAccountName, setAdAccountName] = useState('');
  const setAccount = useMutation({
    mutationFn: () =>
      endpoints.adsSetAccount({
        adAccountId: adAccountId.trim(),
        adAccountName: adAccountName.trim() || undefined,
      }),
    onSuccess: () => {
      setAdAccountId('');
      setAdAccountName('');
      onDone('Ad account saved.');
    },
    onError,
  });

  const [explanations, setExplanations] = useState<Record<string, string>>({});
  const explain = useMutation({
    mutationFn: (suggestionId: string) => endpoints.adsExplain(suggestionId),
    onSuccess: (result, suggestionId) => {
      setError('');
      setExplanations((prev) => ({ ...prev, [suggestionId]: result.explanation }));
    },
    onError,
  });

  const [draftName, setDraftName] = useState('');
  const [draftBudget, setDraftBudget] = useState('');
  const [draftZips, setDraftZips] = useState('');
  const [draftKind, setDraftKind] = useState<AdsSuggestion['kind'] | ''>('');
  const createDraft = useMutation({
    mutationFn: () =>
      endpoints.adsCreateDraft({
        name: draftName.trim(),
        objective: 'leads',
        dailyBudgetMinor: parseBudgetMinor(draftBudget),
        targetZips: parseZips(draftZips),
        suggestionKind: draftKind || null,
      }),
    onSuccess: () => {
      setDraftName('');
      setDraftBudget('');
      setDraftZips('');
      setDraftKind('');
      onDone('Draft saved locally and paused. Nothing spends.');
    },
    onError,
  });

  const createInMeta = useMutation({
    mutationFn: (draft: AdCampaignDraft) => endpoints.adsCreateDraftInMeta(draft.id),
    onSuccess: (result) => onDone(result.message),
    onError,
  });

  const [activateBudgets, setActivateBudgets] = useState<Record<string, string>>({});
  const activate = useMutation({
    mutationFn: (draft: AdCampaignDraft) => {
      const minor = parseBudgetMinor(activateBudgets[draft.id] ?? '');
      if (minor === null) throw new Error('Enter the daily budget in dollars to approve activation.');
      return endpoints.adsActivateDraft(draft.id, minor);
    },
    onSuccess: (result) => onDone(result.message),
    onError,
  });

  const [leadName, setLeadName] = useState('');
  const [leadEmail, setLeadEmail] = useState('');
  const [leadPhone, setLeadPhone] = useState('');
  const intake = useMutation({
    mutationFn: () =>
      endpoints.adsLeadIntake({
        name: leadName.trim(),
        email: leadEmail.trim() || undefined,
        phone: leadPhone.trim() || undefined,
        contactMethod: leadEmail.trim() ? 'email' : leadPhone.trim() ? 'phone' : 'none',
      }),
    onSuccess: (result) => {
      setLeadName('');
      setLeadEmail('');
      setLeadPhone('');
      onDone(result.message);
    },
    onError,
  });

  const statusData = status.data;
  const perf = performance.data;

  return (
    <div>
      <PageHeader
        title="Ads"
        description="Facebook and Instagram advertising through Meta Business Manager: connection state, campaign performance, grounded suggestions, paused campaign drafts, and ad leads."
      />
      {error ? <ErrorNotice error={error} /> : null}
      {note ? <p role="status">{note}</p> : null}

      <section aria-label="Connection">
        <h2>Connection</h2>
        {connector.data ? (
          <div>
            <p>
              <strong>{connectorStateLabel(connector.data.state)}</strong> — {connector.data.message}
            </p>
            {connector.data.state === 'not_configured' ? (
              <ol>
                {connector.data.ownerSetupSteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            ) : null}
            {connector.data.adAccount ? (
              <p>
                Ad account: {connector.data.adAccount.name} ({connector.data.adAccount.id})
                {connector.data.adAccount.currency ? ` · ${connector.data.adAccount.currency}` : ''}
                {connector.data.adAccount.timezone ? ` · ${connector.data.adAccount.timezone}` : ''}
              </p>
            ) : null}
            {canManage && connector.data.configured ? (
              <>
                {connector.data.state !== 'connected' && connector.data.state !== 'no_ad_account' ? (
                  <button type="button" disabled={connectorStart.isPending} onClick={() => connectorStart.mutate()}>
                    Connect with Facebook
                  </button>
                ) : null}
                {connector.data.state === 'connected' || connector.data.state === 'no_ad_account' ? (
                  <button
                    type="button"
                    disabled={connectorDisconnect.isPending}
                    onClick={() => connectorDisconnect.mutate()}
                  >
                    Disconnect Facebook
                  </button>
                ) : null}
              </>
            ) : null}
            {connectorAccounts.data?.accounts.length ? (
              <div>
                <p>Your ad accounts — pick the one this company advertises from:</p>
                <ul>
                  {connectorAccounts.data.accounts.map((a) => (
                    <li key={a.id}>
                      {a.name} ({a.id}){a.currency ? ` · ${a.currency}` : ''}
                      {a.status ? ` · ${a.status}` : ''}
                      {canManage && connectorAccounts.data.selectedAccountId !== a.id ? (
                        <button type="button" disabled={selectAccount.isPending} onClick={() => selectAccount.mutate(a.id)}>
                          Use this account
                        </button>
                      ) : null}
                      {connectorAccounts.data.selectedAccountId === a.id ? ' — selected' : ''}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {canManage && (connector.data.state === 'no_ad_account' || connector.data.state === 'connected') ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  createAccount.mutate();
                }}
              >
                <p>No ad account yet? Create one — you add the payment method on Meta's own screens.</p>
                <label>
                  Business name
                  <input value={newBusinessName} onChange={(e) => setNewBusinessName(e.target.value)} required />
                </label>
                <label>
                  Currency
                  <input value={newCurrency} onChange={(e) => setNewCurrency(e.target.value.toUpperCase())} maxLength={3} />
                </label>
                <label>
                  Timezone
                  <input value={newTimezone} onChange={(e) => setNewTimezone(e.target.value)} />
                </label>
                <button
                  type="submit"
                  disabled={createAccount.isPending || !createAccountReady(newBusinessName, newCurrency, newTimezone)}
                >
                  Create ad account
                </button>
              </form>
            ) : null}
          </div>
        ) : null}
        {status.isLoading ? <p>Loading connection state…</p> : null}
        {statusData ? (
          <>
            <p>
              <strong>{prettyStatus(statusData.state)}</strong> — {statusData.message}
            </p>
            <ol>
              {statusData.steps.map((step) => (
                <li key={step.id}>
                  {step.done ? 'Done: ' : 'To do: '}
                  {step.label}
                  {step.doneAt ? ` (${new Date(step.doneAt).toLocaleString()})` : ''}
                  {!step.done && canManage && step.id !== 'ad_account_set' ? (
                    <button
                      type="button"
                      disabled={recordStep.isPending}
                      onClick={() => recordStep.mutate(step.id as 'facebook_linked' | 'consent_approved')}
                    >
                      I did this step
                    </button>
                  ) : null}
                </li>
              ))}
            </ol>
            {statusData.adAccountId ? (
              <p>
                Ad account: {statusData.adAccountName ?? 'unnamed'} ({statusData.adAccountId})
              </p>
            ) : null}
            {canManage ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setAccount.mutate();
                }}
              >
                <label>
                  Meta ad account id
                  <input
                    value={adAccountId}
                    onChange={(e) => setAdAccountId(e.target.value)}
                    placeholder="123456789012345"
                    inputMode="numeric"
                  />
                </label>
                <label>
                  Account name (optional)
                  <input value={adAccountName} onChange={(e) => setAdAccountName(e.target.value)} />
                </label>
                <button type="submit" disabled={setAccount.isPending || !adAccountId.trim()}>
                  Save ad account
                </button>
              </form>
            ) : null}
          </>
        ) : null}
      </section>

      <section aria-label="Performance">
        <h2>Campaign performance</h2>
        {performance.isLoading ? <p>Loading performance…</p> : null}
        {perf ? (
          <>
            <p>{perf.message}</p>
            {perf.period ? (
              <p>
                Period: {perf.period.label} ({perf.period.since} to {perf.period.until})
              </p>
            ) : null}
            {perf.campaigns.length > 0 ? (
              <table>
                <thead>
                  <tr>
                    <th>Campaign</th>
                    <th>Status</th>
                    <th>Spend</th>
                    <th>Results</th>
                    <th>Cost per result</th>
                  </tr>
                </thead>
                <tbody>
                  {perf.campaigns.map((c) => (
                    <tr key={c.id}>
                      <td>{c.name}</td>
                      <td>{prettyStatus(c.status)}</td>
                      <td>{c.spendMinor === null ? 'Not returned' : money(c.spendMinor, c.currency)}</td>
                      <td>{c.results === null ? 'Not returned' : c.results}</td>
                      <td>
                        {c.costPerResultMinor === null
                          ? 'Not returned'
                          : money(c.costPerResultMinor, c.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p>No campaign figures to show. Figures appear here exactly as Meta returns them once Ads is connected — nothing is estimated.</p>
            )}
            {perf.deliveryErrors.length > 0 ? (
              <ul>
                {perf.deliveryErrors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
      </section>

      <section aria-label="Suggestions">
        <h2>Suggestions</h2>
        {suggestions.isLoading ? <p>Loading suggestions…</p> : null}
        {suggestions.data?.suggestions.map((s) => (
          <article key={s.id}>
            <h3>{s.title}</h3>
            <p>{s.detail}</p>
            {s.dataStatus === 'grounded' ? (
              <ul>
                {s.evidence.map((e) => (
                  <li key={e.label}>
                    {e.label}: <strong>{e.value}</strong>
                  </li>
                ))}
              </ul>
            ) : (
              <p>Insufficient data — no figures are invented for this suggestion.</p>
            )}
            <button type="button" disabled={explain.isPending} onClick={() => explain.mutate(s.id)}>
              Explain in plain words
            </button>
            {explanations[s.id] ? <p>{explanations[s.id]}</p> : null}
          </article>
        ))}
      </section>

      <section aria-label="Campaign drafts">
        <h2>Campaign drafts (paused)</h2>
        <p>Drafts are local records and spend nothing. Creating in Meta keeps them paused; activation is a separate approval that states the daily budget.</p>
        {drafts.data?.items.length === 0 ? <p>No drafts yet.</p> : null}
        {drafts.data?.items.map((d) => (
          <article key={d.id}>
            <h3>{d.name}</h3>
            <p>
              Status: {prettyStatus(d.status)} · Objective: {d.objective} · Daily budget:{' '}
              {d.dailyBudgetMinor === null ? 'not set' : money(d.dailyBudgetMinor)} · ZIPs:{' '}
              {d.targetZips.length > 0 ? d.targetZips.join(', ') : 'none entered'}
            </p>
            {canManage ? (
              <>
                <button type="button" disabled={createInMeta.isPending} onClick={() => createInMeta.mutate(d)}>
                  Create in Meta (paused)
                </button>
                <label>
                  Approve activation at $ per day
                  <input
                    value={activateBudgets[d.id] ?? ''}
                    onChange={(e) => setActivateBudgets((prev) => ({ ...prev, [d.id]: e.target.value }))}
                    inputMode="decimal"
                    placeholder="25.00"
                  />
                </label>
                <button
                  type="button"
                  disabled={activate.isPending || !activateBudgets[d.id]?.trim()}
                  onClick={() => activate.mutate(d)}
                >
                  Approve activation
                </button>
              </>
            ) : null}
          </article>
        ))}
        {canWrite ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              createDraft.mutate();
            }}
          >
            <label>
              Draft name
              <input value={draftName} onChange={(e) => setDraftName(e.target.value)} required />
            </label>
            <label>
              Daily budget in dollars (optional)
              <input
                value={draftBudget}
                onChange={(e) => setDraftBudget(e.target.value)}
                inputMode="decimal"
                placeholder="25.00"
              />
            </label>
            <label>
              Target ZIP codes (comma separated)
              <input value={draftZips} onChange={(e) => setDraftZips(e.target.value)} placeholder="75001, 75002" />
            </label>
            <label>
              Built from suggestion
              <select value={draftKind} onChange={(e) => setDraftKind(e.target.value as AdsSuggestion['kind'] | '')}>
                <option value="">None</option>
                <option value="storm_response">Storm response</option>
                <option value="lead_source_mix">Lead-source mix</option>
                <option value="permit_pipeline">Permit pipeline</option>
                <option value="meta_opportunity_score">Meta Opportunity Score</option>
              </select>
            </label>
            <button type="submit" disabled={createDraft.isPending || !draftName.trim()}>
              Save paused draft
            </button>
          </form>
        ) : null}
      </section>

      <section aria-label="Ad leads">
        <h2>Ad leads</h2>
        {leads.data ? (
          <>
            <p>
              {leads.data.totalAdLeads} lead{leads.data.totalAdLeads === 1 ? '' : 's'} recorded under the{' '}
              {leads.data.sourceName} source.
            </p>
            {leads.data.recent.length > 0 ? (
              <ul>
                {leads.data.recent.map((l) => (
                  <li key={l.id}>
                    {l.name} — {new Date(l.createdAt).toLocaleString()}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No ad leads recorded yet. When Meta is connected, ad leads land here and in sales leads automatically.</p>
            )}
          </>
        ) : null}
        {canWrite ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              intake.mutate();
            }}
          >
            <label>
              Lead name
              <input value={leadName} onChange={(e) => setLeadName(e.target.value)} required />
            </label>
            <label>
              Email
              <input value={leadEmail} onChange={(e) => setLeadEmail(e.target.value)} type="email" />
            </label>
            <label>
              Phone
              <input value={leadPhone} onChange={(e) => setLeadPhone(e.target.value)} type="tel" />
            </label>
            <button type="submit" disabled={intake.isPending || !leadName.trim()}>
              Record ad lead
            </button>
          </form>
        ) : null}
      </section>
    </div>
  );
}
