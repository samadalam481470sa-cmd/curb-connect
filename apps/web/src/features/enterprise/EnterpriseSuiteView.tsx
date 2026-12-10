'use client';

import { findWorkPackage, getRoute } from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useMemo, useState, type FormEvent } from 'react';
import { useApi, useSession, orgKey } from '../../lib/session';
import { errorHint } from '../../lib/api';
import { useProjectControls } from './useProjectControls';
import { RFITracker } from './RFITracker';
import { ChangeOrderPipeline } from './ChangeOrderPipeline';
import { ProjectList, SuiteStatus, type SubmittalRecord } from './schemas';
import { EnterpriseModuleNav } from './EnterpriseModuleNav';
import { EnterprisePunchList } from './EnterprisePunchList';
import { EnterpriseSchedule } from './EnterpriseSchedule';
import { EnterpriseDocumentVault } from './EnterpriseDocumentVault';
import { EnterpriseDailyLogs } from './EnterpriseDailyLogs';
import { EnterpriseBidding } from './EnterpriseBidding';
import { VendorOnboarding } from './VendorOnboarding';
import { VendorQualificationDesk } from './VendorQualificationDesk';
import { VendorProjectAssignments } from './VendorProjectAssignments';
import { VendorExpiryWarningControls } from './VendorExpiryWarningControls';
import { VendorBiddingInvitationPolicyControls } from './VendorBiddingInvitationPolicyControls';
import { EnterprisePurchasingSummary } from './EnterprisePurchasing';
import { EnterpriseTakeoff } from './EnterpriseTakeoff';
import { EnterpriseEstimating } from './EnterpriseEstimating';
import { PANELS, panelHref, type EnterpriseArea } from './modules';

export type { EnterpriseArea } from './modules';

function cents(value: string): number {
  const text = value.trim().replaceAll(',', '');
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(text))
    throw new Error('Enter a dollar amount with at most two decimals.');
  const neg = text.startsWith('-');
  const [whole, fraction = ''] = (neg ? text.slice(1) : text).split('.');
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(minor) || minor > 1_000_000_000_000)
    throw new Error('Amount exceeds the allowed limit.');
  return neg ? -minor : minor;
}
const money = (value: number) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  }).format(value / 100);
const statusText = (value: string) => value.replaceAll('_', ' ');
const SUB_FLOW: Record<string, string[]> = {
  required: ['submitted'],
  submitted: ['under_review'],
  under_review: ['approved', 'approved_as_noted', 'revise_and_resubmit', 'rejected'],
  revise_and_resubmit: ['submitted'],
  approved: [],
  approved_as_noted: [],
  rejected: [],
};

export function EnterpriseSuiteView({
  area = 'overview',
  fixedProjectId,
  initialTakeoffSheet,
}: {
  area?: EnterpriseArea;
  fixedProjectId?: string;
  initialTakeoffSheet?: { planId: string; sheetId: string };
}) {
  const { api } = useApi();
  const session = useSession();
  const prefix = orgKey(session.orgId, 'enterprise');
  const status = useQuery({
    queryKey: [...prefix, 'status'],
    queryFn: () => api.get('/v1/enterprise/status', { schema: SuiteStatus }),
  });
  const projects = useQuery({
    queryKey: [...prefix, 'projects'],
    queryFn: () => api.get('/v1/enterprise/projects', { schema: ProjectList }),
    enabled: status.data?.enabled === true && !fixedProjectId,
  });
  const [requestedProject, setRequestedProject] = useState('');
  const projectId =
    fixedProjectId ??
    (projects.data?.items.some((p) => p.id === requestedProject)
      ? requestedProject
      : (projects.data?.items[0]?.id ?? ''));
  const controls = useProjectControls(projectId, status.data?.enabled === true);
  const records = controls.recordsQuery;
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [projectName, setProjectName] = useState('');
  const [contractValue, setContractValue] = useState('0');
  const [rfiSubject, setRfiSubject] = useState('');
  const [rfiQuestion, setRfiQuestion] = useState('');
  const [rfiAssignee, setRfiAssignee] = useState('');
  const [coNumber, setCoNumber] = useState('');
  const [coTitle, setCoTitle] = useState('');
  const [coAmount, setCoAmount] = useState('0');
  const [subNumber, setSubNumber] = useState('');
  const [subTitle, setSubTitle] = useState('');
  const [subReviewer, setSubReviewer] = useState('');
  const [subDocument, setSubDocument] = useState('');
  const [sovNumber, setSovNumber] = useState('1');
  const [sovCode, setSovCode] = useState('03 30 00');
  const [sovDescription, setSovDescription] = useState('');
  const [sovScheduled, setSovScheduled] = useState('0');
  const [sovPrevious, setSovPrevious] = useState('0');
  const [sovCurrent, setSovCurrent] = useState('0');
  const [sovStored, setSovStored] = useState('0');
  const [sovRetainage, setSovRetainage] = useState('10');

  const section = useMemo(() => PANELS.find((p) => p.id === area) ?? PANELS[0]!, [area]);
  const refresh = async () => {
    const current = await status.refetch();
    // Disabling the suite must not refetch protected project records and produce a false error.
    if (current.data?.enabled) {
      await projects.refetch();
      if (projectId) await records.refetch();
    }
  };

  const perform = async (name: string, task: () => Promise<unknown>, after?: () => void) => {
    setBusy(name);
    setError('');
    setNotice('');
    try {
      await task();
      after?.();
      await refresh();
      setNotice(name + ' saved.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : errorHint(cause));
    } finally {
      setBusy('');
    }
  };

  const enableSuite = (enabled: boolean) =>
    void perform(enabled ? 'Suite enabled' : 'Suite disabled', () =>
      api.put('/v1/enterprise/status', { enabled }),
    );

  const createProject = (event: FormEvent) => {
    event.preventDefault();
    void perform(
      'Project',
      () =>
        api.post('/v1/enterprise/projects', {
          name: projectName.trim(),
          originalContractMinor: cents(contractValue),
        }),
      () => setProjectName(''),
    );
  };

  const createRfi = (event: FormEvent) => {
    event.preventDefault();
    void perform(
      'RFI draft',
      () =>
        api.post('/v1/enterprise/projects/' + projectId + '/rfis', {
          subject: rfiSubject.trim(),
          question: rfiQuestion.trim(),
          ballInCourt: rfiAssignee.trim(),
        }),
      () => {
        setRfiSubject('');
        setRfiQuestion('');
      },
    );
  };

  const createCo = (event: FormEvent) => {
    event.preventDefault();
    void perform(
      'Potential change order',
      () =>
        api.post('/v1/enterprise/projects/' + projectId + '/change-orders', {
          number: coNumber.trim(),
          title: coTitle.trim(),
          description: coTitle.trim(),
          amountDeltaMinor: cents(coAmount),
        }),
      () => {
        setCoNumber('');
        setCoTitle('');
      },
    );
  };

  const createSub = (event: FormEvent) => {
    event.preventDefault();
    void perform(
      'Submittal',
      () =>
        api.post('/v1/enterprise/projects/' + projectId + '/submittals', {
          number: subNumber.trim(),
          title: subTitle.trim(),
          reviewer: subReviewer.trim(),
          documentReference: subDocument.trim() || undefined,
        }),
      () => {
        setSubNumber('');
        setSubTitle('');
      },
    );
  };

  const createSov = (event: FormEvent) => {
    event.preventDefault();
    void perform(
      'SOV line',
      () =>
        api.post('/v1/enterprise/projects/' + projectId + '/sov', {
          lineNumber: Number(sovNumber),
          costCode: sovCode.trim(),
          description: sovDescription.trim(),
          scheduledMinor: cents(sovScheduled),
          previousMinor: cents(sovPrevious),
          currentMinor: cents(sovCurrent),
          storedMinor: cents(sovStored),
          retainageBps: Math.round(Number(sovRetainage) * 100),
        }),
      () => {
        setSovDescription('');
        setSovNumber(String(Number(sovNumber) + 1));
      },
    );
  };

  const updateSubmittalStatus = (item: SubmittalRecord, next: string) => {
    void perform('Submittal status', () =>
      api.patch(
        '/v1/enterprise/submittals/' + item.id + '/status',
        { status: next },
        { ifMatch: item.revision },
      ),
    );
  };

  const updateRfi = async (
    rfi: Parameters<typeof controls.updateRFIStatus>[0],
    next: Parameters<typeof controls.updateRFIStatus>[1],
    response?: string,
  ) => {
    await controls.updateRFIStatus(rfi, next, response);
  };

  const updateCo = async (
    order: Parameters<typeof controls.updateCOStatus>[0],
    next: Parameters<typeof controls.updateCOStatus>[1],
  ) => {
    await controls.updateCOStatus(order, next);
  };

  return (
    <main className="enterprise-suite">
      <div className="enterprise-hero">
        <div className="enterprise-kicker">FIELD PRO // ISOLATED ENTERPRISE ADD-ON</div>
        <h1>{section.label === 'Overview' ? 'Commercial Construction Suite' : section.label}</h1>
        <p>
          {section.description}. Existing roofing, curb cutting, billing and plumbing routes remain
          unchanged.
        </p>
        <a href="/roof" className="enterprise-back">
          ← Return to Roofing Mode
        </a>
      </div>

      <EnterpriseModuleNav area={area} />

      {status.isPending && (
        <div className="enterprise-panel">Loading company Enterprise Suite status…</div>
      )}
      {status.error && (
        <div className="enterprise-error" role="alert">
          Cannot load suite: {errorHint(status.error)}
        </div>
      )}
      {status.data && !status.data.enabled && (
        <section className="enterprise-panel" aria-label="Enterprise Suite activation">
          <h2>Commercial Suite is disabled for this company</h2>
          <p>
            Opt-in is required. No existing roofing settings or data are changed by enabling it.
          </p>
          {status.data.canManage ? (
            <button type="button" disabled={!!busy} onClick={() => enableSuite(true)}>
              Enable isolated Enterprise Suite
            </button>
          ) : (
            <p>Ask your organization owner or administrator to enable this add-on.</p>
          )}
        </section>
      )}

      {status.data?.enabled && (
        <>
          <div className="enterprise-banner">
            <strong>Enterprise workspace enabled</strong>
            <span>Tenant-isolated data · existing Roofing Mode preserved</span>
            {status.data.canManage && (
              <button type="button" disabled={!!busy} onClick={() => enableSuite(false)}>
                Disable access
              </button>
            )}
          </div>
          {area === 'field' &&
            session.flag('enterprise.jobsite_media') &&
            session.can('enterprise_media:read') &&
            session.can('review_task:read') && (
              <nav className="enterprise-media-toolbar" aria-label="Field execution actions">
                <Link href="/enterprise/media/review">Media review</Link>
              </nav>
            )}
          {fixedProjectId ? (
            <div className="enterprise-projectbar">
              {records.data?.project.name && <strong>{records.data.project.name}</strong>}
              <Link href={area === 'takeoff' ? '/enterprise/takeoff' : '/enterprise/estimating'}>
                Choose another project
              </Link>
            </div>
          ) : (
            <div className="enterprise-projectbar">
              <label>
                Commercial project
                <select
                  value={projectId}
                  onChange={(event) => {
                    setRequestedProject(event.target.value);
                    setError('');
                  }}
                >
                  {projects.data?.items.length ? (
                    projects.data.items.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))
                  ) : (
                    <option value="">Create a project</option>
                  )}
                </select>
              </label>
              <form onSubmit={createProject}>
                <input
                  aria-label="New commercial project name"
                  placeholder="New project name"
                  required
                  minLength={2}
                  maxLength={255}
                  value={projectName}
                  onChange={(event) => setProjectName(event.target.value)}
                />
                <input
                  aria-label="Original contract amount in dollars"
                  type="text"
                  inputMode="decimal"
                  value={contractValue}
                  onChange={(event) => setContractValue(event.target.value)}
                />
                <button disabled={!session.can('job:write') || !!busy} type="submit">
                  Add project
                </button>
              </form>
            </div>
          )}
          {projects.error && (
            <p className="enterprise-error">Projects could not load: {errorHint(projects.error)}</p>
          )}
          {records.error && !(fixedProjectId && area === 'takeoff') && (
            <p className="enterprise-error">Records could not load: {errorHint(records.error)}</p>
          )}
          {notice && (
            <p role="status" className="enterprise-success">
              {notice}
            </p>
          )}
          {error && (
            <p role="alert" className="enterprise-error">
              {error}
            </p>
          )}

          {area === 'overview' && (
            <section className="enterprise-grid" aria-label="Enterprise modules">
              {PANELS.filter((p) => p.id !== 'overview').map((panel) => (
                <a key={panel.id} className="enterprise-card" href={panelHref(panel)}>
                  <span>
                    {panel.id === 'blueprint'
                      ? 'SPECIFICATION ENGINE'
                      : panel.id === 'controls' ||
                          panel.id === 'costing' ||
                          panel.id === 'change-orders' ||
                          panel.id === 'scheduling' ||
                          panel.id === 'vault' ||
                          panel.id === 'bids'
                        ? 'CORE WORKFLOW'
                        : 'STAGED MODULE'}
                  </span>
                  <h2>{panel.label}</h2>
                  <p>{panel.description}</p>
                  <strong>Open section ↗</strong>
                </a>
              ))}
            </section>
          )}

          {area === 'controls' && !projectId && (
            <div className="enterprise-panel">
              Create a commercial project to start project controls.
            </div>
          )}
          {area === 'controls' && projectId && (
            <div className="enterprise-stack">
              <a
                className="enterprise-back"
                href={'/enterprise/projects/' + projectId + '/change-orders'}
              >
                Open this project’s change order queue
              </a>
              <section className="enterprise-panel">
                <h2>New RFI</h2>
                <form className="enterprise-form" onSubmit={createRfi}>
                  <input
                    aria-label="RFI subject"
                    required
                    placeholder="RFI subject"
                    value={rfiSubject}
                    onChange={(e) => setRfiSubject(e.target.value)}
                  />
                  <input
                    aria-label="Ball in court"
                    required
                    placeholder="Assigned reviewer / ball in court"
                    value={rfiAssignee}
                    onChange={(e) => setRfiAssignee(e.target.value)}
                  />
                  <textarea
                    aria-label="RFI question"
                    required
                    placeholder="Design clarification required"
                    value={rfiQuestion}
                    onChange={(e) => setRfiQuestion(e.target.value)}
                  />
                  <button type="submit" disabled={!session.can('job:write') || !!busy}>
                    Create RFI draft
                  </button>
                </form>
              </section>
              <RFITracker
                rfis={controls.rfis}
                busy={!!busy || controls.loading}
                canEdit={session.can('job:write')}
                canReview={session.can('review_task:decide')}
                onUpdateStatus={updateRfi}
              />
              <section className="enterprise-panel">
                <h2>New Potential Change Order</h2>
                <form className="enterprise-form" onSubmit={createCo}>
                  <input
                    aria-label="PCO number"
                    required
                    placeholder="PCO-001"
                    value={coNumber}
                    onChange={(e) => setCoNumber(e.target.value)}
                  />
                  <input
                    aria-label="Change order title"
                    required
                    placeholder="Change description"
                    value={coTitle}
                    onChange={(e) => setCoTitle(e.target.value)}
                  />
                  <label>
                    Cost delta (USD)
                    <input
                      type="text"
                      inputMode="decimal"
                      value={coAmount}
                      onChange={(e) => setCoAmount(e.target.value)}
                    />
                  </label>
                  <button type="submit" disabled={!session.can('job:write') || !!busy}>
                    Create PCO
                  </button>
                </form>
              </section>
              <ChangeOrderPipeline
                changeOrders={controls.changeOrders}
                busy={!!busy || controls.loading}
                canEdit={session.can('job:write')}
                canApprove={session.can('org:settings_update')}
                onUpdateStatus={updateCo}
              />
              <section className="enterprise-panel">
                <h2>Submittals & shop drawing references</h2>
                <p className="enterprise-muted">
                  External document references are manually provided, not verified vault uploads.
                </p>
                <form className="enterprise-form" onSubmit={createSub}>
                  <input
                    aria-label="Submittal number"
                    required
                    placeholder="SUB-001"
                    value={subNumber}
                    onChange={(e) => setSubNumber(e.target.value)}
                  />
                  <input
                    aria-label="Submittal title"
                    required
                    placeholder="Shop drawing title"
                    value={subTitle}
                    onChange={(e) => setSubTitle(e.target.value)}
                  />
                  <input
                    aria-label="Reviewer"
                    required
                    placeholder="Reviewer name"
                    value={subReviewer}
                    onChange={(e) => setSubReviewer(e.target.value)}
                  />
                  <input
                    aria-label="External document reference"
                    placeholder="Document reference (optional)"
                    value={subDocument}
                    onChange={(e) => setSubDocument(e.target.value)}
                  />
                  <button type="submit" disabled={!session.can('job:write') || !!busy}>
                    Add required submittal
                  </button>
                </form>
                <div className="enterprise-records">
                  {records.data?.submittals.map((row) => (
                    <article key={row.id}>
                      <div>
                        <strong>
                          {row.number} · {row.title}
                        </strong>
                        <span>
                          Revision {row.currentRevision} · {statusText(row.status)}
                        </span>
                        <p>
                          Reviewer: {row.reviewer} · reference{' '}
                          {row.documentReference || 'not supplied'}
                        </p>
                      </div>
                      <div className="enterprise-actions">
                        {(SUB_FLOW[row.status] ?? []).map((next) => (
                          <button
                            key={next}
                            type="button"
                            disabled={
                              !!busy ||
                              !session.can('job:write') ||
                              ([
                                'approved',
                                'approved_as_noted',
                                'revise_and_resubmit',
                                'rejected',
                              ].includes(next) &&
                                !session.can('review_task:decide'))
                            }
                            onClick={() => updateSubmittalStatus(row, next)}
                          >
                            {statusText(next)}
                          </button>
                        ))}
                      </div>
                    </article>
                  ))}
                  {!records.data?.submittals.length && <p>No submittals recorded.</p>}
                </div>
              </section>
            </div>
          )}

          {area === 'costing' && (
            <div className="enterprise-stack">
              {session.can('enterprise_budget:read') && (
                <nav className="enterprise-media-toolbar" aria-label="Costing actions">
                  <Link href={'/enterprise/finance/projects' + (projectId ? '?projectId=' + projectId : '')}>
                    Open Finance Projects
                  </Link>
                  {projectId && <Link href={'/enterprise/projects/' + projectId + '/budget'}>Open project budget</Link>}
                </nav>
              )}
              <section className="enterprise-panel">
                <h2>Schedule of Values · preliminary progress billing</h2>
                <p>
                  Contract values are stored separately from your existing invoice ledger. Only
                  approved enterprise change orders affect the revised contract.
                </p>
                {projectId ? (
                  <>
                    <div className="enterprise-kpis">
                      <div>
                        <span>Original contract</span>
                        <strong>{money(records.data?.summary.originalContractMinor ?? 0)}</strong>
                      </div>
                      <div>
                        <span>Approved changes</span>
                        <strong>{money(records.data?.summary.approvedChangeMinor ?? 0)}</strong>
                      </div>
                      <div>
                        <span>Revised contract</span>
                        <strong>{money(records.data?.summary.revisedContractMinor ?? 0)}</strong>
                      </div>
                      <div>
                        <span>Completed & stored</span>
                        <strong>{money(records.data?.summary.completedMinor ?? 0)}</strong>
                      </div>
                      <div>
                        <span>Retainage</span>
                        <strong>{money(records.data?.summary.retainageMinor ?? 0)}</strong>
                      </div>
                      <div>
                        <span>Earned less retainage</span>
                        <strong>
                          {money(records.data?.summary.earnedLessRetainageMinor ?? 0)}
                        </strong>
                      </div>
                    </div>
                    <form className="enterprise-form" onSubmit={createSov}>
                      <input
                        aria-label="SOV line number"
                        type="number"
                        min="1"
                        required
                        value={sovNumber}
                        onChange={(e) => setSovNumber(e.target.value)}
                      />
                      <input
                        aria-label="CSI cost code"
                        required
                        value={sovCode}
                        onChange={(e) => setSovCode(e.target.value)}
                      />
                      <input
                        aria-label="SOV description"
                        required
                        placeholder="Scope line description"
                        value={sovDescription}
                        onChange={(e) => setSovDescription(e.target.value)}
                      />
                      <label>
                        Scheduled $
                        <input
                          inputMode="decimal"
                          value={sovScheduled}
                          onChange={(e) => setSovScheduled(e.target.value)}
                        />
                      </label>
                      <label>
                        Previously complete $
                        <input
                          inputMode="decimal"
                          value={sovPrevious}
                          onChange={(e) => setSovPrevious(e.target.value)}
                        />
                      </label>
                      <label>
                        This period $
                        <input
                          inputMode="decimal"
                          value={sovCurrent}
                          onChange={(e) => setSovCurrent(e.target.value)}
                        />
                      </label>
                      <label>
                        Stored materials $
                        <input
                          inputMode="decimal"
                          value={sovStored}
                          onChange={(e) => setSovStored(e.target.value)}
                        />
                      </label>
                      <label>
                        Retainage %
                        <input
                          inputMode="decimal"
                          value={sovRetainage}
                          onChange={(e) => setSovRetainage(e.target.value)}
                        />
                      </label>
                      <button type="submit" disabled={!session.can('estimate:write') || !!busy}>
                        Add SOV line
                      </button>
                    </form>
                    <div className="enterprise-scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>Item</th>
                            <th>Cost code</th>
                            <th>Scope</th>
                            <th>Scheduled</th>
                            <th>Previous</th>
                            <th>Current</th>
                            <th>Stored</th>
                          </tr>
                        </thead>
                        <tbody>
                          {records.data?.sovLines.map((line) => (
                            <tr key={line.id}>
                              <td>{line.lineNumber}</td>
                              <td>{line.costCode}</td>
                              <td>{line.description}</td>
                              <td>{money(line.scheduledMinor)}</td>
                              <td>{money(line.previousMinor)}</td>
                              <td>{money(line.currentMinor)}</td>
                              <td>{money(line.storedMinor)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="enterprise-muted">
                      Preliminary progress summary only: not a licensed AIA G702/G703 form,
                      certified pay application, or synced accounting entry.
                    </p>
                  </>
                ) : (
                  <p>Create a project to add Schedule of Values lines.</p>
                )}
              </section>
              {projectId && session.can('supplier_order:read') && (
                <EnterprisePurchasingSummary key={projectId} projectId={projectId} />
              )}
            </div>
          )}
          {area === 'bim' && (
            <InfoPanel
              title="BIM & Parametric Studio"
              workPackageCode="148"
              details="The separate enterprise project foundation is installed. IFC/CAD conversion, watertight multistorey glTF, LOD streaming and accurate 2D alignment require a verified geometry pipeline and are not exposed as working yet."
            />
          )}
          {area === 'takeoff' &&
            (projectId ? (
              <EnterpriseTakeoff
                key={projectId + ':' + (initialTakeoffSheet?.sheetId ?? '')}
                projectId={projectId}
                showProjectLink={!fixedProjectId}
                initialSheet={initialTakeoffSheet}
              />
            ) : (
              <p className="enterprise-panel">
                Select or create a commercial project to import plan sheets.
              </p>
            ))}
          {area === 'estimating' && session.can('estimate:approve') && (
            <a href="/enterprise/estimating/assemblies">Manage estimate assemblies</a>
          )}
          {area === 'estimating' &&
            (projectId ? (
              <EnterpriseEstimating
                key={projectId}
                projectId={projectId}
                allowProjectLink={!fixedProjectId}
              />
            ) : (
              <p className="enterprise-panel">
                Select or create a commercial project to start an estimate.
              </p>
            ))}
          {area === 'scheduling' &&
            (projectId ? (
              <EnterpriseSchedule key={projectId} projectId={projectId} />
            ) : (
              <p className="enterprise-panel">
                Select or create a commercial project to schedule work.
              </p>
            ))}
          {area === 'bids' && (session.can('vendor_compliance:review') || session.can('org:settings_update')) && (
            <nav className="enterprise-projectbar" aria-label="Vendor management shortcuts">
              {session.can('vendor_compliance:review') && <Link href="/enterprise/vendors">Vendor directory</Link>}
              <Link href="/enterprise/vendors/onboarding">Vendor onboarding</Link>
            </nav>
          )}
          {area === 'bids' && session.orgId && session.can('org:settings_update') && (
            <>
              <VendorBiddingInvitationPolicyControls key={'vendor-bidding-invitations:' + session.orgId} orgId={session.orgId} />
              <VendorExpiryWarningControls key={'vendor-expiry-warning:' + session.orgId} orgId={session.orgId} />
            </>
          )}
          {area === 'bids' && session.orgId && session.can('vendor_compliance:review') && (
            <VendorQualificationDesk key={'vendor-qualification:' + session.orgId} orgId={session.orgId} />
          )}
          {area === 'bids' && session.orgId && session.can('org:settings_update') && (
            <VendorOnboarding key={'vendor-onboarding:' + session.orgId} orgId={session.orgId} />
          )}
          {area === 'bids' && projectId && session.can('vendor_assignment:manage') && (
            <Link href={'/enterprise/projects/' + projectId + '/dispatch'}>
              Open dispatch drafts
            </Link>
          )}
          {area === 'bids' && projectId && session.can('vendor_assignment:manage') && (
            <VendorProjectAssignments key={'vendor-assignment:' + projectId} projectId={projectId} />
          )}
          {area === 'bids' &&
            (projectId ? (
              <EnterpriseBidding key={projectId} projectId={projectId} />
            ) : (
              <p className="enterprise-panel">
                Select or create a commercial project to manage bid packages.
              </p>
            ))}
          {area === 'field' && (
            <div className="enterprise-stack">
              {projectId ? (
                <>
                  <EnterprisePunchList key={'punch-' + projectId} projectId={projectId} />
                  <EnterpriseDailyLogs key={'logs-' + projectId} projectId={projectId} />
                  {session.flag('enterprise.jobsite_media') &&
                    session.check('enterprise_media:read').allowed && (
                      <Link
                        className="enterprise-back"
                        href={'/enterprise/projects/' + projectId + '/media'}
                      >
                        Open jobsite media
                      </Link>
                    )}
                </>
              ) : (
                <p className="enterprise-panel">
                  Select or create a commercial project to track punch items.
                </p>
              )}
              <InfoPanel
                title="Mobile field tools"
                workPackageCode="146"
                details="Jobsite Media supports private project photo uploads when enabled. Floor-plan pins and offline synchronization are planned for Field Execution."
              />
            </div>
          )}
          {area === 'vault' &&
            (projectId ? (
              <EnterpriseDocumentVault key={projectId} projectId={projectId} />
            ) : (
              <p className="enterprise-panel">
                Select or create a commercial project to store documents.
              </p>
            ))}
        </>
      )}
    </main>
  );
}

function InfoPanel({
  title,
  details,
  workPackageCode,
}: {
  title: string;
  details: string;
  workPackageCode: string;
}) {
  const workPackage = findWorkPackage(workPackageCode);
  return (
    <section className="enterprise-panel enterprise-info">
      <div className="enterprise-kicker">STAGED MODULE · NOT YET RELEASED</div>
      <h2>{title}</h2>
      <p>{details}</p>
      {workPackage && (
        <a
          className="enterprise-back"
          href={getRoute('enterprise.blueprint').path + '?wp=' + workPackage.code}
        >
          Track work for {workPackage.title}
        </a>
      )}
      <p>
        All existing roofing, construction, billing and plumbing capabilities remain available in
        their original locations.
      </p>
    </section>
  );
}
