'use client';

// Drywall Materials: estimate board, joint compound and framing from
// stored House Studio rooms and/or plan-takeoff measurements using
// entered assumptions only (sheet size, coverage, piece length, waste,
// prices). Blank inputs show as missing and are named — no default
// coverage rates, no invented quantities. Inventory by job site reads
// ordered quantities from stored purchase orders and on-site quantities
// from entered receipts. Deliveries anchor to stored schedule tasks;
// timing conflicts are flagged, never auto-rescheduled. Completing the
// work creates one draft invoice tied to the original PO; sending it
// stays on the Billing screen's mailer-gated flow.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DRYWALL_ESTIMATE_STATUS_LABELS,
  DRYWALL_MATERIAL_LABELS,
  type DrywallEstimate,
  type DrywallMaterialKey,
} from '@fieldline/contracts';
import { ErrorNotice, PageHeader } from '../../components/common';
import { RouteGate } from '../../components/RouteGate';
import { errorHint } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';
import { prettyStatus } from '../builderOps/shared';
import {
  parseDecimal,
  parsePriceToMinor,
  parseWastePercent,
  priceLabel,
  quantityLabel,
  stillNeededLabel,
} from './drywall';

export function DrywallView() {
  return (
    <RouteGate routeId="drywall">
      <Content />
    </RouteGate>
  );
}

const MATERIAL_OPTIONS: { value: DrywallMaterialKey; label: string }[] = [
  { value: 'board', label: DRYWALL_MATERIAL_LABELS.board },
  { value: 'compound', label: DRYWALL_MATERIAL_LABELS.compound },
  { value: 'framing', label: DRYWALL_MATERIAL_LABELS.framing },
];

function Content() {
  const session = useSession();
  const { endpoints } = useApi();
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const canWrite = session.check('drywall:write').allowed;
  const canInvoice = session.check('invoice:write').allowed;

  const [jobFilter, setJobFilter] = useState('');
  const [estimateId, setEstimateId] = useState('');

  // New-estimate form (entered assumptions only; blanks stay missing).
  const [label, setLabel] = useState('');
  const [wallHeight, setWallHeight] = useState('');
  const [includeCeilings, setIncludeCeilings] = useState(true);
  const [sheetSqFt, setSheetSqFt] = useState('');
  const [coverage, setCoverage] = useState('');
  const [pieceLength, setPieceLength] = useState('');
  const [spacing, setSpacing] = useState('');
  const [waste, setWaste] = useState('');
  const [boardPrice, setBoardPrice] = useState('');
  const [compoundPrice, setCompoundPrice] = useState('');
  const [framingPrice, setFramingPrice] = useState('');

  // Receipt form.
  const [receiptMaterial, setReceiptMaterial] = useState<DrywallMaterialKey>('board');
  const [receiptQty, setReceiptQty] = useState('');
  const [receiptUnit, setReceiptUnit] = useState('sheet');
  const [receiptOn, setReceiptOn] = useState('');

  // Delivery form.
  const [deliveryLabel, setDeliveryLabel] = useState('');
  const [deliveryOn, setDeliveryOn] = useState('');
  const [deliveryTask, setDeliveryTask] = useState('');
  const [deliveryMaterial, setDeliveryMaterial] = useState<DrywallMaterialKey>('board');
  const [deliveryQty, setDeliveryQty] = useState('');
  const [deliveryUnit, setDeliveryUnit] = useState('sheet');

  const jobs = useQuery({
    queryKey: orgKey(session.orgId, 'drywall', 'jobs'),
    queryFn: () => endpoints.steelJobs(),
  });
  const estimates = useQuery({
    queryKey: orgKey(session.orgId, 'drywall', 'estimates', jobFilter),
    queryFn: () => endpoints.drywallEstimates(jobFilter || undefined),
  });
  const estimate = useQuery({
    queryKey: orgKey(session.orgId, 'drywall', 'estimate', estimateId),
    queryFn: () => endpoints.drywallEstimate(estimateId),
    enabled: Boolean(estimateId),
  });
  const inventory = useQuery({
    queryKey: orgKey(session.orgId, 'drywall', 'inventory', estimateId),
    queryFn: () => endpoints.drywallInventory(estimateId),
    enabled: Boolean(estimateId),
  });
  const tasks = useQuery({
    queryKey: orgKey(session.orgId, 'drywall', 'tasks', estimateId),
    queryFn: () => endpoints.drywallScheduleTasks(estimateId),
    enabled: Boolean(estimateId),
  });
  const deliveries = useQuery({
    queryKey: orgKey(session.orgId, 'drywall', 'deliveries', estimateId),
    queryFn: () => endpoints.drywallDeliveries(estimateId),
    enabled: Boolean(estimateId),
  });

  const refresh = () => void queryClient.invalidateQueries({ queryKey: orgKey(session.orgId, 'drywall') });
  const onError = (cause: unknown) => setError(errorHint(cause));
  const onDone = (message: string) => {
    setError('');
    setNote(message);
    refresh();
  };

  const createEstimate = useMutation({
    mutationFn: (input: unknown) => endpoints.drywallCreateEstimate(input),
    onSuccess: (created: DrywallEstimate) => {
      setEstimateId(created.id);
      onDone('Estimate created from stored rooms/measurements. Missing inputs are named on it.');
    },
    onError,
  });
  const approveEstimate = useMutation({
    mutationFn: (id: string) => endpoints.drywallApproveEstimate(id),
    onSuccess: () => onDone('Estimate approved.'),
    onError,
  });
  const completeEstimate = useMutation({
    mutationFn: (id: string) => endpoints.drywallCompleteEstimate(id),
    onSuccess: (result) =>
      onDone(
        result.created
          ? `Work completed. Draft invoice ${result.invoiceNumber} created — review and send it from Billing.`
          : `Already completed. Draft invoice ${result.invoiceNumber} is on file.`,
      ),
    onError,
  });
  const createReceipt = useMutation({
    mutationFn: (input: unknown) => endpoints.drywallCreateReceipt(estimateId, input),
    onSuccess: () => onDone('Receipt recorded. On-site inventory now includes it.'),
    onError,
  });
  const createDelivery = useMutation({
    mutationFn: (input: unknown) => endpoints.drywallCreateDelivery(estimateId, input),
    onSuccess: () => onDone('Delivery planned. Timing flags show against the linked task.'),
    onError,
  });
  const updateDelivery = useMutation({
    mutationFn: ({ id, input }: { id: string; input: unknown }) =>
      endpoints.drywallUpdateDelivery(id, input),
    onSuccess: () => onDone('Delivery updated.'),
    onError,
  });

  const selected = estimate.data;
  const loading = jobs.isPending || estimates.isPending;
  const loadError = jobs.error ?? estimates.error;

  const submitEstimate = () => {
    if (!jobFilter) {
      setError('Pick a job first — the estimate is tied to one job site.');
      return;
    }
    if (!label.trim()) {
      setError('Give the estimate a label, for example "Main floor drywall".');
      return;
    }
    createEstimate.mutate({
      jobId: jobFilter,
      label: label.trim(),
      inputs: {
        wallHeightFt: parseDecimal(wallHeight),
        includeCeilings,
        boardSheetSqFt: parseDecimal(sheetSqFt),
        boardUnit: 'sheet',
        compoundCoverageSqFtPerUnit: parseDecimal(coverage),
        compoundUnit: 'bucket',
        framingPieceLengthFt: parseDecimal(pieceLength),
        framingUnit: 'stud',
        studSpacingIn: parseDecimal(spacing),
        wastePercent: parseWastePercent(waste),
        boardUnitPriceMinor: parsePriceToMinor(boardPrice),
        compoundUnitPriceMinor: parsePriceToMinor(compoundPrice),
        framingUnitPriceMinor: parsePriceToMinor(framingPrice),
      },
    });
  };

  return (
    <main>
      <PageHeader
        title="Drywall Materials"
        description="Board, joint compound and framing estimates from your house rooms and plan measurements, inventory by job site, and deliveries timed to your crew schedule."
      />
      {error && <ErrorNotice error={new Error(error)} title="Drywall materials" />}
      {note && (
        <p role="status" className="web-small">
          {note}
        </p>
      )}
      {loadError ? (
        <ErrorNotice error={loadError} title="Drywall materials" onRetry={refresh} />
      ) : loading ? (
        <p className="web-muted">Loading drywall materials…</p>
      ) : (
        <>
          <section aria-label="Job filter">
            <label>
              Job{' '}
              <select
                value={jobFilter}
                onChange={(e) => {
                  setJobFilter(e.target.value);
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
            <section aria-label="New estimate">
              <h2>New estimate</h2>
              <p className="web-muted">
                Quantities come from the job&apos;s House Studio rooms. Every rate below is your
                entered assumption — leave a field blank and it stays missing, never assumed.
              </p>
              <label>
                Label <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Main floor drywall" />
              </label>{' '}
              <label>
                Wall height (ft) <input value={wallHeight} onChange={(e) => setWallHeight(e.target.value)} inputMode="decimal" />
              </label>{' '}
              <label>
                <input type="checkbox" checked={includeCeilings} onChange={(e) => setIncludeCeilings(e.target.checked)} /> Include ceilings
              </label>{' '}
              <label>
                Sheet size (sq ft) <input value={sheetSqFt} onChange={(e) => setSheetSqFt(e.target.value)} inputMode="decimal" placeholder="e.g. 32" />
              </label>{' '}
              <label>
                Compound coverage (sq ft per bucket) <input value={coverage} onChange={(e) => setCoverage(e.target.value)} inputMode="decimal" />
              </label>{' '}
              <label>
                Framing piece length (ft) <input value={pieceLength} onChange={(e) => setPieceLength(e.target.value)} inputMode="decimal" />
              </label>{' '}
              <label>
                Stud spacing (in) <input value={spacing} onChange={(e) => setSpacing(e.target.value)} inputMode="decimal" />
              </label>{' '}
              <label>
                Waste % <input value={waste} onChange={(e) => setWaste(e.target.value)} inputMode="decimal" />
              </label>{' '}
              <label>
                Board price ($) <input value={boardPrice} onChange={(e) => setBoardPrice(e.target.value)} inputMode="decimal" />
              </label>{' '}
              <label>
                Compound price ($) <input value={compoundPrice} onChange={(e) => setCompoundPrice(e.target.value)} inputMode="decimal" />
              </label>{' '}
              <label>
                Framing price ($) <input value={framingPrice} onChange={(e) => setFramingPrice(e.target.value)} inputMode="decimal" />
              </label>{' '}
              <button type="button" onClick={submitEstimate} disabled={createEstimate.isPending}>
                Create estimate
              </button>
            </section>
          )}

          <section aria-label="Estimates">
            <h2>Estimates</h2>
            {(estimates.data?.items ?? []).length === 0 ? (
              <p className="web-muted">No drywall estimates yet for this job. Create one above.</p>
            ) : (
              <ul>
                {(estimates.data?.items ?? []).map((item) => (
                  <li key={item.id}>
                    <button type="button" onClick={() => setEstimateId(item.id)}>
                      {item.label}
                    </button>{' '}
                    {item.jobNumber} — {DRYWALL_ESTIMATE_STATUS_LABELS[item.status]}
                    {item.missingInputs.length > 0 && <> · Missing: {item.missingInputs.join(', ')}</>}
                    {item.invoiceNumber && <> · Invoice {item.invoiceNumber}</>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {estimateId && estimate.isPending && <p className="web-muted">Loading estimate…</p>}
          {estimateId && estimate.error && (
            <ErrorNotice error={estimate.error} title="Drywall estimate" onRetry={refresh} />
          )}

          {selected && (
            <>
              <section aria-label="Estimate detail">
                <h2>{selected.label}</h2>
                <p>
                  Status: {DRYWALL_ESTIMATE_STATUS_LABELS[selected.status]} · Board area:{' '}
                  {selected.results.boardAreaSqFt === null
                    ? 'Insufficient data'
                    : `${selected.results.boardAreaSqFt} sq ft`}{' '}
                  · Wall length:{' '}
                  {selected.results.wallLengthFt === null
                    ? 'Insufficient data'
                    : `${selected.results.wallLengthFt} ft`}
                </p>
                {selected.missingInputs.length > 0 && (
                  <p role="status">Missing inputs: {selected.missingInputs.join(', ')}. Enter them to complete the estimate — nothing is assumed.</p>
                )}
                <table>
                  <thead>
                    <tr>
                      <th>Material</th>
                      <th>Quantity</th>
                      <th>Unit price</th>
                      <th>Total</th>
                      <th>Basis</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selected.results.lines.map((line) => (
                      <tr key={line.materialKey}>
                        <td>{line.label}</td>
                        <td>{quantityLabel(line.quantity, line.unit)}</td>
                        <td>{priceLabel(line.unitPriceMinor, selected.currency)}</td>
                        <td>{priceLabel(line.totalMinor, selected.currency)}</td>
                        <td>{line.basis}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p>
                  Priced total: {priceLabel(selected.results.pricedTotalMinor, selected.currency)}
                  {selected.results.fullyPriced ? '' : ' (not every line is priced yet)'}
                </p>
                <h3>Source rooms</h3>
                {selected.sources.rooms.length === 0 ? (
                  <p className="web-muted">
                    No House Studio rooms on this estimate. Link the job to a saved house with rooms, or use takeoff measurements.
                  </p>
                ) : (
                  <ul>
                    {selected.sources.rooms.map((room) => (
                      <li key={room.roomId}>
                        {room.name} ({prettyStatus(room.kind)}, level {room.level}): {room.widthFt} × {room.depthFt} ft,
                        perimeter {room.perimeterFt} ft, wall area{' '}
                        {room.wallAreaSqFt === null ? 'missing (enter wall height)' : `${room.wallAreaSqFt} sq ft`}
                      </li>
                    ))}
                  </ul>
                )}
                {selected.sources.measurements.length > 0 && (
                  <>
                    <h3>Source measurements</h3>
                    <ul>
                      {selected.sources.measurements.map((m) => (
                        <li key={m.measurementId}>
                          {m.label}: {m.quantity === null ? 'no quantity (sheet not calibrated)' : `${m.quantity} ${m.unit}`}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                {canWrite && selected.status === 'draft' && (
                  <button type="button" onClick={() => approveEstimate.mutate(selected.id)} disabled={approveEstimate.isPending}>
                    Approve estimate
                  </button>
                )}{' '}
                {canWrite && canInvoice && selected.status !== 'completed' && (
                  <button type="button" onClick={() => completeEstimate.mutate(selected.id)} disabled={completeEstimate.isPending}>
                    Complete work — create draft invoice
                  </button>
                )}
                {selected.invoiceNumber && (
                  <p role="status">
                    Draft invoice {selected.invoiceNumber} created from this estimate. Review and send it from Billing — nothing was sent automatically.
                  </p>
                )}
              </section>

              <section aria-label="Site inventory">
                <h2>Inventory by job site</h2>
                {inventory.isPending ? (
                  <p className="web-muted">Loading inventory…</p>
                ) : inventory.error ? (
                  <ErrorNotice error={inventory.error} title="Site inventory" onRetry={refresh} />
                ) : inventory.data ? (
                  <>
                    <table>
                      <thead>
                        <tr>
                          <th>Material</th>
                          <th>Needed</th>
                          <th>Ordered (POs)</th>
                          <th>On site</th>
                          <th>Still needed</th>
                        </tr>
                      </thead>
                      <tbody>
                        {inventory.data.lines.map((line) => (
                          <tr key={line.materialKey}>
                            <td>{line.label}</td>
                            <td>{quantityLabel(line.needed, line.unit)}</td>
                            <td>{line.ordered} {line.unit}</td>
                            <td>{line.onSite} {line.unit}</td>
                            <td>{stillNeededLabel(line.stillNeeded, line.unit)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {inventory.data.notes.map((n) => (
                      <p key={n} className="web-muted">{n}</p>
                    ))}
                    {inventory.data.unmatchedPoLines.length > 0 && (
                      <>
                        <h3>PO lines not counted</h3>
                        <ul>
                          {inventory.data.unmatchedPoLines.map((po, i) => (
                            <li key={`${po.supplierOrderId}-${i}`}>
                              {po.label} — {po.quantity} {po.unit} ({po.supplierName}
                              {po.reference ? `, ${po.reference}` : ''})
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    <h3>Receipts</h3>
                    {inventory.data.receipts.length === 0 ? (
                      <p className="web-muted">No receipts recorded yet. On-site quantities come only from receipts you enter.</p>
                    ) : (
                      <ul>
                        {inventory.data.receipts.map((r) => (
                          <li key={r.id}>
                            {r.receivedOn}: {DRYWALL_MATERIAL_LABELS[r.materialKey]} — {r.quantity} {r.unit}
                            {r.note ? ` (${r.note})` : ''}
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                ) : null}
                {canWrite && (
                  <div>
                    <label>
                      Material{' '}
                      <select value={receiptMaterial} onChange={(e) => setReceiptMaterial(e.target.value as DrywallMaterialKey)}>
                        {MATERIAL_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                      </select>
                    </label>{' '}
                    <label>
                      Qty <input value={receiptQty} onChange={(e) => setReceiptQty(e.target.value)} inputMode="decimal" />
                    </label>{' '}
                    <label>
                      Unit <input value={receiptUnit} onChange={(e) => setReceiptUnit(e.target.value)} />
                    </label>{' '}
                    <label>
                      Received on <input type="date" value={receiptOn} onChange={(e) => setReceiptOn(e.target.value)} />
                    </label>{' '}
                    <button
                      type="button"
                      disabled={createReceipt.isPending}
                      onClick={() => {
                        const qty = parseDecimal(receiptQty);
                        if (qty === null || !receiptOn) {
                          setError('Enter a received quantity and date.');
                          return;
                        }
                        createReceipt.mutate({
                          materialKey: receiptMaterial,
                          quantity: qty,
                          unit: receiptUnit.trim() || 'sheet',
                          receivedOn: receiptOn,
                        });
                      }}
                    >
                      Record receipt
                    </button>
                  </div>
                )}
              </section>

              <section aria-label="Deliveries">
                <h2>Deliveries</h2>
                {deliveries.isPending ? (
                  <p className="web-muted">Loading deliveries…</p>
                ) : deliveries.error ? (
                  <ErrorNotice error={deliveries.error} title="Deliveries" onRetry={refresh} />
                ) : (deliveries.data?.items ?? []).length === 0 ? (
                  <p className="web-muted">No deliveries planned yet. Plan one below — larger jobs can have several.</p>
                ) : (
                  <ul>
                    {(deliveries.data?.items ?? []).map((d) => (
                      <li key={d.id}>
                        <strong>{d.label}</strong> — planned {d.plannedOn} · {prettyStatus(d.status)}
                        {d.scheduleTaskTitle && <> · Task: {d.scheduleTaskTitle} ({d.taskStartsOn} to {d.taskEndsOn})</>}
                        <br />
                        {d.materials.map((m) => `${DRYWALL_MATERIAL_LABELS[m.materialKey]} ${m.quantity} ${m.unit}`).join(', ')}
                        {d.flags.map((f) => (
                          <span key={f} role="status"> ⚠ {f}</span>
                        ))}
                        {canWrite && d.status === 'planned' && (
                          <>
                            {' '}
                            <button
                              type="button"
                              onClick={() => updateDelivery.mutate({ id: d.id, input: { status: 'delivered', deliveredOn: d.plannedOn } })}
                              disabled={updateDelivery.isPending}
                            >
                              Mark delivered
                            </button>{' '}
                            <button
                              type="button"
                              onClick={() => updateDelivery.mutate({ id: d.id, input: { status: 'cancelled' } })}
                              disabled={updateDelivery.isPending}
                            >
                              Cancel
                            </button>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {canWrite && (
                  <div>
                    <label>
                      Label <input value={deliveryLabel} onChange={(e) => setDeliveryLabel(e.target.value)} placeholder="First board drop" />
                    </label>{' '}
                    <label>
                      Planned on <input type="date" value={deliveryOn} onChange={(e) => setDeliveryOn(e.target.value)} />
                    </label>{' '}
                    <label>
                      Crew task{' '}
                      <select value={deliveryTask} onChange={(e) => setDeliveryTask(e.target.value)}>
                        <option value="">No task linked</option>
                        {(tasks.data?.items ?? []).map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.title} ({t.startsOn} to {t.endsOn})
                          </option>
                        ))}
                      </select>
                    </label>{' '}
                    <label>
                      Material{' '}
                      <select value={deliveryMaterial} onChange={(e) => setDeliveryMaterial(e.target.value as DrywallMaterialKey)}>
                        {MATERIAL_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                      </select>
                    </label>{' '}
                    <label>
                      Qty <input value={deliveryQty} onChange={(e) => setDeliveryQty(e.target.value)} inputMode="decimal" />
                    </label>{' '}
                    <label>
                      Unit <input value={deliveryUnit} onChange={(e) => setDeliveryUnit(e.target.value)} />
                    </label>{' '}
                    <button
                      type="button"
                      disabled={createDelivery.isPending}
                      onClick={() => {
                        const qty = parseDecimal(deliveryQty);
                        if (!deliveryLabel.trim() || !deliveryOn || qty === null) {
                          setError('Enter a delivery label, planned date, and quantity.');
                          return;
                        }
                        createDelivery.mutate({
                          label: deliveryLabel.trim(),
                          plannedOn: deliveryOn,
                          scheduleTaskId: deliveryTask || null,
                          materials: [{ materialKey: deliveryMaterial, quantity: qty, unit: deliveryUnit.trim() || 'sheet' }],
                        });
                      }}
                    >
                      Plan delivery
                    </button>
                  </div>
                )}
              </section>
            </>
          )}
        </>
      )}
    </main>
  );
}
