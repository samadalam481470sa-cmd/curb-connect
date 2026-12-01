'use client';

// Product Ledger: one budget per job — worksheet, versioned estimates
// and actuals together. Lines group by division with takeoff
// quantities linked from stored plan measurements. A version locks as
// the baseline only after builder and customer both approve it
// (typed-name attestation). Locked lines change only through formal
// change orders, which create new versions; plan quantity changes
// show as prompts and are never auto-applied. Blank prices stay
// "Price missing" — nothing is invented.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  APPROVAL_PARTY_LABELS,
  BUDGET_LINE_CONFIDENCE_LABELS,
  BUDGET_LINE_KIND_LABELS,
  BUDGET_LINE_SOURCE_LABELS,
  BUDGET_VERSION_STATUS_LABELS,
  LEDGER_STATUS_LABELS,
  type ApprovalParty,
  type BudgetLedger,
  type BudgetLine,
  type LedgerChangeOrderAdjustment,
  type RecomputeBudgetResult,
} from '@fieldline/contracts';
import { ErrorNotice, PageHeader } from '../../components/common';
import { RouteGate } from '../../components/RouteGate';
import { errorHint } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';
import { prettyStatus } from '../builderOps/shared';
import {
  downloadPdf,
  downloadText,
  moneyLabel,
  parseMoneyToMinor,
  parseQuantity,
  quantityText,
  totalLabel,
} from './productLedger';

export function ProductLedgerView() {
  return (
    <RouteGate routeId="product-ledger">
      <Content />
    </RouteGate>
  );
}

interface AdjustmentDraft {
  costCode: string;
  label: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  delta: string;
  setAmount: string;
}

const emptyAdjustment = (): AdjustmentDraft => ({
  costCode: '',
  label: '',
  quantity: '',
  unit: '',
  unitPrice: '',
  delta: '',
  setAmount: '',
});

function Content() {
  const session = useSession();
  const { endpoints } = useApi();
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const canWrite = session.check('budget_ledger:write').allowed;
  const canApprove = session.check('budget_ledger:approve').allowed;

  const [jobFilter, setJobFilter] = useState('');
  const [ledgerId, setLedgerId] = useState('');
  const [viewVersionId, setViewVersionId] = useState('');

  // Create-ledger form.
  const [label, setLabel] = useState('');
  const [seedFrom, setSeedFrom] = useState<'estimate' | 'job_cost' | 'none'>('none');
  const [estimateId, setEstimateId] = useState('');

  // Add-line form.
  const [lineCostCode, setLineCostCode] = useState('');
  const [lineDivision, setLineDivision] = useState('');
  const [lineTrade, setLineTrade] = useState('');
  const [lineLabel, setLineLabel] = useState('');
  const [lineKind, setLineKind] = useState<'work' | 'allowance'>('work');
  const [lineQty, setLineQty] = useState('');
  const [lineUnit, setLineUnit] = useState('');
  const [linePrice, setLinePrice] = useState('');
  const [lineAmount, setLineAmount] = useState('');

  // Edit-line form (one line at a time).
  const [editLineId, setEditLineId] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [editQty, setEditQty] = useState('');
  const [editAmount, setEditAmount] = useState('');

  // From-measurement form.
  const [measurementId, setMeasurementId] = useState('');
  const [measCostCode, setMeasCostCode] = useState('');
  const [measPrice, setMeasPrice] = useState('');

  // Approve form.
  const [party, setParty] = useState<ApprovalParty>('builder');
  const [signerName, setSignerName] = useState('');
  const [typedSignature, setTypedSignature] = useState('');
  const [consent, setConsent] = useState(false);

  // Change-order form.
  const [coTitle, setCoTitle] = useState('');
  const [coReason, setCoReason] = useState('');
  const [adjustments, setAdjustments] = useState<AdjustmentDraft[]>([emptyAdjustment()]);

  // Recompute form.
  const [overrideCode, setOverrideCode] = useState('');
  const [overridePrice, setOverridePrice] = useState('');
  const [refreshQuantities, setRefreshQuantities] = useState(true);
  const [recomputeResult, setRecomputeResult] = useState<RecomputeBudgetResult | null>(null);

  const jobs = useQuery({
    queryKey: orgKey(session.orgId, 'product-ledger', 'jobs'),
    queryFn: () => endpoints.steelJobs(),
  });
  const ledgers = useQuery({
    queryKey: orgKey(session.orgId, 'product-ledger', 'ledgers', jobFilter),
    queryFn: () => endpoints.budgetLedgers(jobFilter || undefined),
  });
  const estimates = useQuery({
    queryKey: orgKey(session.orgId, 'product-ledger', 'estimates', jobFilter),
    queryFn: () => endpoints.budgetLedgerEstimates(jobFilter),
    enabled: Boolean(jobFilter),
  });
  const detail = useQuery({
    queryKey: orgKey(session.orgId, 'product-ledger', 'detail', ledgerId),
    queryFn: () => endpoints.budgetLedger(ledgerId),
    enabled: Boolean(ledgerId),
  });
  const view = useQuery({
    queryKey: orgKey(session.orgId, 'product-ledger', 'view', ledgerId, viewVersionId),
    queryFn: () => endpoints.budgetLedgerView(ledgerId, viewVersionId || undefined),
    enabled: Boolean(ledgerId),
  });
  const measurements = useQuery({
    queryKey: orgKey(session.orgId, 'product-ledger', 'measurements', ledgerId),
    queryFn: () => endpoints.budgetLedgerMeasurements(ledgerId),
    enabled: Boolean(ledgerId),
  });
  const changeOrders = useQuery({
    queryKey: orgKey(session.orgId, 'product-ledger', 'change-orders', ledgerId),
    queryFn: () => endpoints.budgetLedgerChangeOrders(ledgerId),
    enabled: Boolean(ledgerId),
  });
  const planChanges = useQuery({
    queryKey: orgKey(session.orgId, 'product-ledger', 'plan-changes', ledgerId),
    queryFn: () => endpoints.budgetLedgerPlanChanges(ledgerId),
    enabled: Boolean(ledgerId),
  });
  const trail = useQuery({
    queryKey: orgKey(session.orgId, 'product-ledger', 'trail', ledgerId),
    queryFn: () => endpoints.budgetLedgerTrail(ledgerId),
    enabled: Boolean(ledgerId),
  });

  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: orgKey(session.orgId, 'product-ledger') });
  const onError = (cause: unknown) => setError(errorHint(cause));
  const onDone = (message: string) => {
    setError('');
    setNote(message);
    refresh();
  };

  const createLedger = useMutation({
    mutationFn: (input: unknown) => endpoints.budgetLedgerCreate(input),
    onSuccess: (created: BudgetLedger) => {
      setLedgerId(created.id);
      onDone('Ledger created with version 1. Add lines, then submit for dual-party approval.');
    },
    onError,
  });
  const addLine = useMutation({
    mutationFn: (input: unknown) => endpoints.budgetLedgerAddLine(ledgerId, input),
    onSuccess: () => onDone('Line added.'),
    onError,
  });
  const addFromMeasurement = useMutation({
    mutationFn: (input: unknown) => endpoints.budgetLedgerAddLineFromMeasurement(ledgerId, input),
    onSuccess: () => onDone('Line added from the plan measurement.'),
    onError,
  });
  const updateLine = useMutation({
    mutationFn: ({ line, input }: { line: BudgetLine; input: unknown }) =>
      endpoints.budgetLineUpdate(line.id, line.revision, input),
    onSuccess: () => {
      setEditLineId('');
      onDone('Line updated.');
    },
    onError,
  });
  const submit = useMutation({
    mutationFn: () => endpoints.budgetLedgerSubmit(ledgerId),
    onSuccess: () => onDone('Submitted. Both parties must approve before the version locks.'),
    onError,
  });
  const withdraw = useMutation({
    mutationFn: () => endpoints.budgetLedgerWithdraw(ledgerId),
    onSuccess: () => onDone('Withdrawn back to draft. Recorded approvals were cleared.'),
    onError,
  });
  const approve = useMutation({
    mutationFn: (input: unknown) => endpoints.budgetLedgerApprove(ledgerId, input),
    onSuccess: (result) =>
      onDone(
        result.locked
          ? 'Both parties approved — the baseline is locked. Lines now change only by change order.'
          : 'Approval recorded. The other party still needs to approve the same version.',
      ),
    onError,
  });
  const createChangeOrder = useMutation({
    mutationFn: (input: unknown) => endpoints.budgetLedgerCreateChangeOrder(ledgerId, input),
    onSuccess: (co) =>
      onDone(
        `Change order ${co.number} created as a draft. Send and sign it in Change Orders, then apply it here.`,
      ),
    onError,
  });
  const applyChangeOrder = useMutation({
    mutationFn: (coId: string) => endpoints.budgetLedgerApplyChangeOrder(ledgerId, coId),
    onSuccess: (result) =>
      onDone(
        result.created
          ? `Change order applied — budget version ${result.version.versionNumber} created as a draft. Submit and approve it to make it current.`
          : 'That change order was already applied.',
      ),
    onError,
  });
  const recompute = useMutation({
    mutationFn: (input: unknown) => endpoints.budgetLedgerRecompute(ledgerId, input),
    onSuccess: (result) => {
      setRecomputeResult(result);
      onDone(result.applied ? 'Recomputed amounts applied to the draft.' : 'Recompute preview ready — nothing was changed.');
    },
    onError,
  });
  const exportVersion = useMutation({
    mutationFn: ({ versionId, format }: { versionId: string; format: 'csv' | 'pdf' }) =>
      endpoints.budgetLedgerExport(ledgerId, versionId, format),
    onSuccess: (result) => {
      if (result.format === 'csv') downloadText(result.filename, result.csv);
      else downloadPdf(result.filename, result.contentBase64);
      onDone(`Exported ${result.filename}.`);
    },
    onError,
  });

  const selected = detail.data;
  const loading = jobs.isPending || ledgers.isPending;
  const loadError = jobs.error ?? ledgers.error;
  const latestVersion = selected?.versions[selected.versions.length - 1];
  const currency = selected?.ledger.currency ?? 'USD';
  const editLine = selected?.lines.find((l) => l.id === editLineId);

  const submitCreate = () => {
    if (!jobFilter) return setError('Pick a job first — a ledger belongs to one job.');
    if (!label.trim()) return setError('Give the ledger a label, for example "Main budget".');
    if (seedFrom === 'estimate' && !estimateId) {
      return setError('Pick the estimate to seed version 1 from, or choose another seed source.');
    }
    createLedger.mutate({
      jobId: jobFilter,
      label: label.trim(),
      seedFrom,
      estimateId: estimateId || null,
    });
  };

  const submitLine = () => {
    if (!lineCostCode.trim() || !lineLabel.trim()) {
      return setError('A line needs a cost code and a label.');
    }
    addLine.mutate({
      costCode: lineCostCode.trim(),
      division: lineDivision.trim() || null,
      trade: lineTrade.trim() || null,
      label: lineLabel.trim(),
      kind: lineKind,
      quantity: parseQuantity(lineQty),
      unit: lineUnit.trim() || null,
      unitPriceMinor: parseMoneyToMinor(linePrice),
      amountMinor: parseMoneyToMinor(lineAmount),
    });
  };

  const submitEdit = () => {
    if (!editLine) return;
    updateLine.mutate({
      line: editLine,
      input: {
        quantity: editQty.trim() === '' ? editLine.quantity : parseQuantity(editQty),
        unitPriceMinor: editPrice.trim() === '' ? editLine.unitPriceMinor : parseMoneyToMinor(editPrice),
        amountMinor: editAmount.trim() === '' ? editLine.amountMinor : parseMoneyToMinor(editAmount),
      },
    });
  };

  const submitMeasurementLine = () => {
    if (!measurementId) return setError('Pick a plan measurement first.');
    if (!measCostCode.trim()) return setError('Give the line a cost code.');
    addFromMeasurement.mutate({
      measurementId,
      costCode: measCostCode.trim(),
      unitPriceMinor: parseMoneyToMinor(measPrice),
    });
  };

  const submitApprove = () => {
    if (!signerName.trim() || !typedSignature.trim()) {
      return setError('Enter the signer name and type it again as the signature.');
    }
    if (!consent) return setError('Tick the consent box to record the approval.');
    approve.mutate({
      party,
      signerName: signerName.trim(),
      typedSignature: typedSignature.trim(),
      consent: true,
    });
  };

  const submitChangeOrder = () => {
    if (!coTitle.trim() || !coReason.trim()) {
      return setError('A change order needs a title and a reason.');
    }
    const parsed: LedgerChangeOrderAdjustment[] = [];
    for (const a of adjustments) {
      if (!a.costCode.trim()) continue;
      parsed.push({
        costCode: a.costCode.trim(),
        ...(a.label.trim() ? { label: a.label.trim() } : {}),
        quantity: parseQuantity(a.quantity),
        unit: a.unit.trim() || null,
        unitPriceMinor: parseMoneyToMinor(a.unitPrice),
        ...(a.delta.trim() ? { amountDeltaMinor: parseMoneyToMinor(a.delta) ?? undefined } : {}),
        ...(a.setAmount.trim() ? { setAmountMinor: parseMoneyToMinor(a.setAmount) ?? undefined } : {}),
      });
    }
    if (!parsed.length) return setError('Add at least one line adjustment with a cost code.');
    createChangeOrder.mutate({ title: coTitle.trim(), reason: coReason.trim(), adjustments: parsed });
  };

  const submitRecompute = (apply: boolean) => {
    const overrides =
      overrideCode.trim() && parseMoneyToMinor(overridePrice) !== null
        ? [{ costCode: overrideCode.trim(), unitPriceMinor: parseMoneyToMinor(overridePrice) as number }]
        : [];
    recompute.mutate({ overrides, refreshQuantities, apply });
  };

  const setAdjustment = (index: number, patch: Partial<AdjustmentDraft>) =>
    setAdjustments((prev) => prev.map((a, i) => (i === index ? { ...a, ...patch } : a)));

  return (
    <main>
      <PageHeader
        title="Product Ledger"
        description="One budget per job: worksheet, versioned estimates and actuals together. Both parties approve to lock the baseline; after that, lines change only by formal change order."
      />
      {error && <ErrorNotice error={new Error(error)} title="Product Ledger" />}
      {note && (
        <p role="status" className="web-small">
          {note}
        </p>
      )}
      {loadError ? (
        <ErrorNotice error={loadError} title="Product Ledger" onRetry={refresh} />
      ) : loading ? (
        <p className="web-muted">Loading ledgers…</p>
      ) : (
        <>
          <section aria-label="Job filter">
            <label>
              Job{' '}
              <select
                value={jobFilter}
                onChange={(e) => {
                  setJobFilter(e.target.value);
                  setLedgerId('');
                  setEstimateId('');
                }}
              >
                <option value="">Pick a job</option>
                {(jobs.data?.items ?? []).map((job) => (
                  <option key={job.id} value={job.id}>
                    {job.number} — {job.title}
                  </option>
                ))}
              </select>
            </label>
          </section>

          {canWrite && (
            <section aria-label="New ledger">
              <h2>New ledger</h2>
              <label>
                Label{' '}
                <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Main budget" />
              </label>{' '}
              <label>
                Seed version 1 from{' '}
                <select value={seedFrom} onChange={(e) => setSeedFrom(e.target.value as typeof seedFrom)}>
                  <option value="none">Nothing (empty worksheet)</option>
                  <option value="job_cost">Job cost budgets</option>
                  <option value="estimate">An estimate revision</option>
                </select>
              </label>{' '}
              {seedFrom === 'estimate' && (
                <label>
                  Estimate{' '}
                  <select value={estimateId} onChange={(e) => setEstimateId(e.target.value)}>
                    <option value="">Pick an estimate</option>
                    {(estimates.data?.items ?? []).map((est) => (
                      <option key={est.id} value={est.id}>
                        {est.number} — {prettyStatus(est.status)}
                        {est.currentRevisionNumber ? ` (rev ${est.currentRevisionNumber})` : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}{' '}
              <button type="button" onClick={submitCreate} disabled={createLedger.isPending}>
                Create ledger
              </button>
              {seedFrom === 'estimate' && (estimates.data?.items ?? []).length === 0 && (
                <p className="web-muted">No estimates on this job yet. Seed from job cost budgets or start empty.</p>
              )}
            </section>
          )}

          <section aria-label="Ledgers">
            <h2>Ledgers</h2>
            {(ledgers.data?.items ?? []).length === 0 ? (
              <p className="web-muted">No budget ledgers yet for this job. Create one above.</p>
            ) : (
              <ul>
                {(ledgers.data?.items ?? []).map((item) => (
                  <li key={item.id}>
                    <button type="button" onClick={() => setLedgerId(item.id)}>
                      {item.label}
                    </button>{' '}
                    {item.jobNumber} — {LEDGER_STATUS_LABELS[item.status]}
                    {item.baselineVersionNumber ? ` · Baseline v${item.baselineVersionNumber}` : ''}
                    {item.currentApprovedVersionNumber
                      ? ` · Current approved v${item.currentApprovedVersionNumber}`
                      : ''}
                    {item.estimateNumber ? ` · Estimate ${item.estimateNumber}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {ledgerId && detail.isPending && <p className="web-muted">Loading ledger…</p>}
          {ledgerId && detail.error && (
            <ErrorNotice error={detail.error} title="Budget ledger" onRetry={refresh} />
          )}

          {selected && (
            <>
              <section aria-label="Ledger detail">
                <h2>{selected.ledger.label}</h2>
                <p>
                  Status: {LEDGER_STATUS_LABELS[selected.ledger.status]}
                  {selected.ledger.baselineVersionNumber
                    ? ` · Baseline version ${selected.ledger.baselineVersionNumber}`
                    : ' · No baseline locked yet'}
                  {selected.ledger.currentApprovedVersionNumber
                    ? ` · Current approved version ${selected.ledger.currentApprovedVersionNumber}`
                    : ''}
                </p>
                {selected.linesLocked && selected.linesLockedReason && (
                  <p role="status">{selected.linesLockedReason}</p>
                )}
                <h3>Versions</h3>
                <table>
                  <thead>
                    <tr>
                      <th>Version</th>
                      <th>Status</th>
                      <th>Total</th>
                      <th>Change order</th>
                      <th>Export</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selected.versions.map((v) => (
                      <tr key={v.id}>
                        <td>
                          <button type="button" onClick={() => setViewVersionId(v.id)}>
                            v{v.versionNumber}
                          </button>
                        </td>
                        <td>{BUDGET_VERSION_STATUS_LABELS[v.status]}</td>
                        <td>{totalLabel(v.totalMinor, v.unpricedLineCount, currency)}</td>
                        <td>{v.changeOrderNumber ?? '—'}</td>
                        <td>
                          <button
                            type="button"
                            onClick={() => exportVersion.mutate({ versionId: v.id, format: 'csv' })}
                          >
                            CSV
                          </button>{' '}
                          <button
                            type="button"
                            onClick={() => exportVersion.mutate({ versionId: v.id, format: 'pdf' })}
                          >
                            PDF
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {selected.approvals.length > 0 && (
                  <>
                    <h3>Approvals</h3>
                    <ul>
                      {selected.approvals.map((a) => (
                        <li key={a.id}>
                          {APPROVAL_PARTY_LABELS[a.party]}: {a.signerName} — {a.approvedAt.slice(0, 10)}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </section>

              <section aria-label="Ledger view">
                <h2>Budget vs actual</h2>
                {view.isPending ? (
                  <p className="web-muted">Loading budget view…</p>
                ) : view.error ? (
                  <ErrorNotice error={view.error} title="Budget view" onRetry={refresh} />
                ) : view.data ? (
                  <>
                    <p>
                      Version {view.data.version.versionNumber} (
                      {BUDGET_VERSION_STATUS_LABELS[view.data.version.status]}) · Budget:{' '}
                      {totalLabel(view.data.totalBudgetMinor, view.data.unpricedLineCount, currency)} ·
                      Actual: {moneyLabel(view.data.totalActualMinor, currency)}
                      {view.data.varianceFromBaselineMinor !== null &&
                        ` · Variance from baseline: ${moneyLabel(view.data.varianceFromBaselineMinor, currency)}`}
                    </p>
                    {view.data.groups.length === 0 ? (
                      <p className="web-muted">No lines in this version yet.</p>
                    ) : (
                      view.data.groups.map((group) => (
                        <div key={group.division}>
                          <h3>
                            {group.division} — budget{' '}
                            {totalLabel(group.budgetMinor, group.unpricedLineCount, currency)}, actual{' '}
                            {moneyLabel(group.actualMinor, currency)}
                          </h3>
                          <table>
                            <thead>
                              <tr>
                                <th>Code</th>
                                <th>Line</th>
                                <th>Kind</th>
                                <th>Quantity</th>
                                <th>Unit price</th>
                                <th>Budget</th>
                                <th>Actual</th>
                                <th>Remaining</th>
                                <th>Source</th>
                                <th>Confidence</th>
                              </tr>
                            </thead>
                            <tbody>
                              {group.lines.map((line) => (
                                <tr key={line.id}>
                                  <td>{line.costCode}</td>
                                  <td>{line.label}</td>
                                  <td>{BUDGET_LINE_KIND_LABELS[line.kind]}</td>
                                  <td>{quantityText(line.quantity, line.unit)}</td>
                                  <td>{moneyLabel(line.unitPriceMinor, currency)}</td>
                                  <td>{moneyLabel(line.amountMinor, currency)}</td>
                                  <td>{moneyLabel(line.actualMinor, currency)}</td>
                                  <td>
                                    {line.remainingMinor === null
                                      ? 'Insufficient data'
                                      : moneyLabel(line.remainingMinor, currency)}
                                  </td>
                                  <td>{BUDGET_LINE_SOURCE_LABELS[line.sourceType]}</td>
                                  <td>{BUDGET_LINE_CONFIDENCE_LABELS[line.confidence]}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ))
                    )}
                    {view.data.unbudgetedActuals.length > 0 && (
                      <p>
                        Actuals with no budget line:{' '}
                        {view.data.unbudgetedActuals
                          .map((u) => `${u.costCode} ${moneyLabel(u.actualMinor, currency)}`)
                          .join(', ')}
                        .
                      </p>
                    )}
                    {view.data.estimate && (
                      <>
                        <h3>Linked estimate {view.data.estimate.number}</h3>
                        <ul>
                          {view.data.estimate.revisions.map((r) => (
                            <li key={r.id}>
                              Revision {r.revisionNumber} — {prettyStatus(r.status)} —{' '}
                              {moneyLabel(r.totalMinor, currency)}
                              {r.isCurrent ? ' (current)' : ''}
                              {r.isApproved ? ' (approved)' : ''}
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </>
                ) : null}
              </section>

              {canWrite && !selected.linesLocked && (
                <section aria-label="Edit lines">
                  <h2>Edit draft lines</h2>
                  <h3>Add a line</h3>
                  <label>
                    Cost code <input value={lineCostCode} onChange={(e) => setLineCostCode(e.target.value)} placeholder="03-300" />
                  </label>{' '}
                  <label>
                    Division <input value={lineDivision} onChange={(e) => setLineDivision(e.target.value)} placeholder="03 Concrete" />
                  </label>{' '}
                  <label>
                    Trade <input value={lineTrade} onChange={(e) => setLineTrade(e.target.value)} />
                  </label>{' '}
                  <label>
                    Label <input value={lineLabel} onChange={(e) => setLineLabel(e.target.value)} placeholder="Slab pour" />
                  </label>{' '}
                  <label>
                    Kind{' '}
                    <select value={lineKind} onChange={(e) => setLineKind(e.target.value as typeof lineKind)}>
                      <option value="work">Work</option>
                      <option value="allowance">Allowance</option>
                    </select>
                  </label>{' '}
                  <label>
                    Quantity <input value={lineQty} onChange={(e) => setLineQty(e.target.value)} inputMode="decimal" />
                  </label>{' '}
                  <label>
                    Unit <input value={lineUnit} onChange={(e) => setLineUnit(e.target.value)} placeholder="yd3" />
                  </label>{' '}
                  <label>
                    Unit price ($) <input value={linePrice} onChange={(e) => setLinePrice(e.target.value)} inputMode="decimal" />
                  </label>{' '}
                  <label>
                    Lump sum ($) <input value={lineAmount} onChange={(e) => setLineAmount(e.target.value)} inputMode="decimal" />
                  </label>{' '}
                  <button type="button" onClick={submitLine} disabled={addLine.isPending}>
                    Add line
                  </button>

                  <h3>Add from plan measurement</h3>
                  {(measurements.data?.items ?? []).length === 0 ? (
                    <p className="web-muted">
                      No active measurements on the linked takeoff project. Link a takeoff project when creating the ledger, or add lines by hand.
                    </p>
                  ) : (
                    <>
                      <label>
                        Measurement{' '}
                        <select value={measurementId} onChange={(e) => setMeasurementId(e.target.value)}>
                          <option value="">Pick a measurement</option>
                          {(measurements.data?.items ?? []).map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.label} — {quantityText(m.quantity, m.unit)}
                            </option>
                          ))}
                        </select>
                      </label>{' '}
                      <label>
                        Cost code <input value={measCostCode} onChange={(e) => setMeasCostCode(e.target.value)} />
                      </label>{' '}
                      <label>
                        Unit price ($) <input value={measPrice} onChange={(e) => setMeasPrice(e.target.value)} inputMode="decimal" />
                      </label>{' '}
                      <button type="button" onClick={submitMeasurementLine} disabled={addFromMeasurement.isPending}>
                        Add from measurement
                      </button>
                    </>
                  )}

                  <h3>Edit a line</h3>
                  <label>
                    Line{' '}
                    <select value={editLineId} onChange={(e) => setEditLineId(e.target.value)}>
                      <option value="">Pick a line</option>
                      {selected.lines.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.costCode} — {l.label}
                        </option>
                      ))}
                    </select>
                  </label>{' '}
                  {editLine && (
                    <>
                      <label>
                        Quantity (now {quantityText(editLine.quantity, editLine.unit)}){' '}
                        <input value={editQty} onChange={(e) => setEditQty(e.target.value)} inputMode="decimal" />
                      </label>{' '}
                      <label>
                        Unit price $ (now {moneyLabel(editLine.unitPriceMinor, currency)}){' '}
                        <input value={editPrice} onChange={(e) => setEditPrice(e.target.value)} inputMode="decimal" />
                      </label>{' '}
                      <label>
                        Lump sum $ (now {moneyLabel(editLine.amountMinor, currency)}){' '}
                        <input value={editAmount} onChange={(e) => setEditAmount(e.target.value)} inputMode="decimal" />
                      </label>{' '}
                      <button type="button" onClick={submitEdit} disabled={updateLine.isPending}>
                        Save line
                      </button>
                    </>
                  )}
                </section>
              )}

              <section aria-label="Approval">
                <h2>Dual-party approval</h2>
                {latestVersion?.status === 'draft' && canWrite && (
                  <button type="button" onClick={() => submit.mutate()} disabled={submit.isPending}>
                    Submit version {latestVersion.versionNumber} for approval
                  </button>
                )}
                {latestVersion?.status === 'pending_approval' && (
                  <>
                    <p>
                      Version {latestVersion.versionNumber} is awaiting approval. Builder and customer
                      must both approve the same version before it locks.
                    </p>
                    {canApprove && (
                      <>
                        <label>
                          Party{' '}
                          <select value={party} onChange={(e) => setParty(e.target.value as ApprovalParty)}>
                            <option value="builder">Builder</option>
                            <option value="customer">Customer</option>
                          </select>
                        </label>{' '}
                        <label>
                          Signer name{' '}
                          <input value={signerName} onChange={(e) => setSignerName(e.target.value)} />
                        </label>{' '}
                        <label>
                          Type name to sign{' '}
                          <input value={typedSignature} onChange={(e) => setTypedSignature(e.target.value)} />
                        </label>{' '}
                        <label>
                          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />{' '}
                          I agree to this budget version
                        </label>{' '}
                        <button type="button" onClick={submitApprove} disabled={approve.isPending}>
                          Record approval
                        </button>
                      </>
                    )}
                    {canWrite && (
                      <button type="button" onClick={() => withdraw.mutate()} disabled={withdraw.isPending}>
                        Withdraw to draft
                      </button>
                    )}
                  </>
                )}
                {latestVersion?.status === 'approved' && (
                  <p>Version {latestVersion.versionNumber} is approved and locked. Use a change order to change it.</p>
                )}
              </section>

              <section aria-label="Change orders">
                <h2>Change orders</h2>
                {changeOrders.isPending ? (
                  <p className="web-muted">Loading change orders…</p>
                ) : changeOrders.error ? (
                  <ErrorNotice error={changeOrders.error} title="Change orders" onRetry={refresh} />
                ) : (changeOrders.data?.items ?? []).length === 0 ? (
                  <p className="web-muted">No change orders on this job yet.</p>
                ) : (
                  <ul>
                    {(changeOrders.data?.items ?? []).map((co) => (
                      <li key={co.id}>
                        {co.number} — {co.title} — {prettyStatus(co.status)} — delta{' '}
                        {moneyLabel(co.amountDeltaMinor, currency)}
                        {co.appliedVersionNumber
                          ? ` · Applied as version ${co.appliedVersionNumber}`
                          : co.status === 'accepted' && canWrite
                            ? (
                              <>
                                {' '}
                                <button
                                  type="button"
                                  onClick={() => applyChangeOrder.mutate(co.id)}
                                  disabled={applyChangeOrder.isPending}
                                >
                                  Apply to ledger
                                </button>
                              </>
                            )
                            : ' · Sign it in Change Orders, then apply it here'}
                      </li>
                    ))}
                  </ul>
                )}
                {canWrite && (
                  <>
                    <h3>New change order</h3>
                    <label>
                      Title <input value={coTitle} onChange={(e) => setCoTitle(e.target.value)} />
                    </label>{' '}
                    <label>
                      Reason <input value={coReason} onChange={(e) => setCoReason(e.target.value)} />
                    </label>
                    {adjustments.map((a, i) => (
                      <div key={i}>
                        <label>
                          Cost code{' '}
                          <input value={a.costCode} onChange={(e) => setAdjustment(i, { costCode: e.target.value })} />
                        </label>{' '}
                        <label>
                          Label (new lines){' '}
                          <input value={a.label} onChange={(e) => setAdjustment(i, { label: e.target.value })} />
                        </label>{' '}
                        <label>
                          Qty{' '}
                          <input value={a.quantity} onChange={(e) => setAdjustment(i, { quantity: e.target.value })} inputMode="decimal" />
                        </label>{' '}
                        <label>
                          Unit{' '}
                          <input value={a.unit} onChange={(e) => setAdjustment(i, { unit: e.target.value })} />
                        </label>{' '}
                        <label>
                          Unit price ${' '}
                          <input value={a.unitPrice} onChange={(e) => setAdjustment(i, { unitPrice: e.target.value })} inputMode="decimal" />
                        </label>{' '}
                        <label>
                          Delta ${' '}
                          <input value={a.delta} onChange={(e) => setAdjustment(i, { delta: e.target.value })} inputMode="decimal" />
                        </label>{' '}
                        <label>
                          Set amount ${' '}
                          <input value={a.setAmount} onChange={(e) => setAdjustment(i, { setAmount: e.target.value })} inputMode="decimal" />
                        </label>
                      </div>
                    ))}
                    <button type="button" onClick={() => setAdjustments((p) => [...p, emptyAdjustment()])}>
                      Add adjustment
                    </button>{' '}
                    <button type="button" onClick={submitChangeOrder} disabled={createChangeOrder.isPending}>
                      Create change order
                    </button>
                  </>
                )}
              </section>

              <section aria-label="Plan changes">
                <h2>Plan changes</h2>
                {planChanges.isPending ? (
                  <p className="web-muted">Checking plan quantities…</p>
                ) : planChanges.error ? (
                  <ErrorNotice error={planChanges.error} title="Plan changes" onRetry={refresh} />
                ) : planChanges.data ? (
                  planChanges.data.prompts.length === 0 ? (
                    <p className="web-muted">Plan quantities still match the budget. Nothing to review.</p>
                  ) : (
                    <ul>
                      {planChanges.data.prompts.map((p, i) => (
                        <li key={i}>{p}</li>
                      ))}
                    </ul>
                  )
                ) : null}
              </section>

              <section aria-label="Recompute">
                <h2>Recompute costs</h2>
                <p className="web-muted">
                  Recompute amounts from stored quantities with your entered unit-cost override.
                  Preview first — applying writes only to an open draft.
                </p>
                <label>
                  Override cost code{' '}
                  <input value={overrideCode} onChange={(e) => setOverrideCode(e.target.value)} />
                </label>{' '}
                <label>
                  Override unit price ${' '}
                  <input value={overridePrice} onChange={(e) => setOverridePrice(e.target.value)} inputMode="decimal" />
                </label>{' '}
                <label>
                  <input
                    type="checkbox"
                    checked={refreshQuantities}
                    onChange={(e) => setRefreshQuantities(e.target.checked)}
                  />{' '}
                  Refresh quantities from plan measurements
                </label>{' '}
                <button type="button" onClick={() => submitRecompute(false)} disabled={recompute.isPending}>
                  Preview
                </button>{' '}
                {canWrite && !selected.linesLocked && (
                  <button type="button" onClick={() => submitRecompute(true)} disabled={recompute.isPending}>
                    Apply to draft
                  </button>
                )}
                {recomputeResult ? (
                  <>
                    <p className="web-small" role="status">
                      {recomputeResult.applied
                        ? 'Applied to the draft.'
                        : 'Preview only — nothing was changed.'}{' '}
                      Total {totalLabel(recomputeResult.beforeTotalMinor, recomputeResult.unpricedLineCount, currency)}{' '}
                      → {totalLabel(recomputeResult.afterTotalMinor, recomputeResult.unpricedLineCount, currency)}.
                    </p>
                    {recomputeResult.notes.map((n, i) => (
                      <p key={i} className="web-small web-muted">
                        {n}
                      </p>
                    ))}
                    <table>
                      <thead>
                        <tr>
                          <th>Cost code</th>
                          <th>Line</th>
                          <th>Before</th>
                          <th>After</th>
                          <th>Confidence</th>
                          <th>Basis</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recomputeResult.lines.map((l) => (
                          <tr key={l.lineId}>
                            <td>{l.costCode}</td>
                            <td>{l.label}</td>
                            <td>
                              {quantityText(l.before.quantity, null)} × {moneyLabel(l.before.unitPriceMinor, currency)} ={' '}
                              {moneyLabel(l.before.amountMinor, currency)}
                            </td>
                            <td>
                              {l.changed ? (
                                <>
                                  {quantityText(l.after.quantity, null)} × {moneyLabel(l.after.unitPriceMinor, currency)}{' '}
                                  = {moneyLabel(l.after.amountMinor, currency)}
                                </>
                              ) : (
                                <span className="web-muted">No change</span>
                              )}
                            </td>
                            <td>{BUDGET_LINE_CONFIDENCE_LABELS[l.after.confidence]}</td>
                            <td className="web-small">{l.basis}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                ) : null}
              </section>

              <section aria-label="Audit trail">
                <h2>Audit trail</h2>
                {trail.isPending ? (
                  <p className="web-muted">Loading trail…</p>
                ) : trail.error ? (
                  <ErrorNotice error={trail.error} title="Audit trail" onRetry={refresh} />
                ) : (trail.data?.items ?? []).length === 0 ? (
                  <p className="web-muted">No recorded changes yet.</p>
                ) : (
                  <ul>
                    {(trail.data?.items ?? []).map((entry) => (
                      <li key={entry.id}>
                        {entry.occurredAt.slice(0, 16).replace('T', ' ')} — {prettyStatus(entry.action)}
                        {entry.after ? ` — ${JSON.stringify(entry.after)}` : ''}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </>
      )}
    </main>
  );
}
