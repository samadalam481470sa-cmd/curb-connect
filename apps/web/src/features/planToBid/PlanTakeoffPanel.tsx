'use client';

// Plan takeoff panel (Plan-to-Bid): upload a plan PDF, calibrate each sheet's
// scale, measure areas/lengths/counts directly on the sheet, link
// measurements to takeoff lines, apply material assemblies, export a
// marked-up plan, and review AI-proposed measurements.
//
// Honesty rules: an uncalibrated sheet produces no area/length quantities
// (the panel prompts to calibrate — never an assumed scale); AI proposals
// are dashed suggestions that never count until accepted; assembly prices
// are contractor-entered or "Price missing".
import {
  PLAN_TO_BID_TRADE_LABELS,
  PLAN_TO_BID_TRADES,
  checkScaleDimension,
  computeMeasurementQuantity,
  formatFeetInchesArch,
  parseFeetInches,
  type PlanTakeoffAssemblyLine,
  type PlanTakeoffMeasurement,
  type PlanTakeoffPoint,
  type PlanTakeoffSheet,
  type PlanToBidTrade,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { errorHint } from '../../lib/api';
import { API_PATHS } from '../../lib/endpoints';
import { useApi } from '../../lib/session';
import { PlanImportSection } from './PlanImportSection';
import type { PlanTakeoffTool } from './PlanTakeoffViewer';

const PlanTakeoffViewer = dynamic(
  () => import('./PlanTakeoffViewer').then((m) => m.PlanTakeoffViewer),
  { ssr: false, loading: () => <p role="status">Opening the sheet viewer…</p> },
);

const MAX_BYTES = 8 * 1024 * 1024;

const JobList = z.object({
  items: z.array(z.object({ id: z.string(), number: z.string(), title: z.string() })),
});
const OrderCreated = z.object({ id: z.string(), status: z.string() });

const money = (cents: number | null) =>
  cents === null ? 'Price missing' : `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const qtyText = (m: PlanTakeoffMeasurement) =>
  m.quantity === null
    ? 'Not measured (calibrate the sheet)'
    : `${m.quantity.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${m.unit}`;

const STATED_SCALES: Array<{ label: string; drawingInches: number; realFeet: number }> = [
  { label: `1/8" = 1'-0"`, drawingInches: 0.125, realFeet: 1 },
  { label: `3/16" = 1'-0"`, drawingInches: 0.1875, realFeet: 1 },
  { label: `1/4" = 1'-0"`, drawingInches: 0.25, realFeet: 1 },
  { label: `3/8" = 1'-0"`, drawingInches: 0.375, realFeet: 1 },
  { label: `1/2" = 1'-0"`, drawingInches: 0.5, realFeet: 1 },
  { label: `3/4" = 1'-0"`, drawingInches: 0.75, realFeet: 1 },
  { label: `1" = 1'-0"`, drawingInches: 1, realFeet: 1 },
  { label: `1 1/2" = 1'-0"`, drawingInches: 1.5, realFeet: 1 },
  { label: `3" = 1'-0"`, drawingInches: 3, realFeet: 1 },
];

export function PlanTakeoffPanel({
  organizationName,
  onMeasurementsChanged,
  onSendToTakeoff,
}: {
  organizationName: string;
  /** Called whenever the project's measurements load or change (line linkage sync). */
  onMeasurementsChanged: (measurements: PlanTakeoffMeasurement[]) => void;
  /** Create a takeoff line from a measurement; returns the new line id. */
  onSendToTakeoff: (measurement: PlanTakeoffMeasurement) => string;
}) {
  const { api, endpoints } = useApi();
  const queryClient = useQueryClient();
  const [projectId, setProjectId] = useState<string | null>(null);
  const [sheetId, setSheetId] = useState<string | null>(null);
  const [tool, setTool] = useState<PlanTakeoffTool>('pan');
  const [draftPoints, setDraftPoints] = useState<PlanTakeoffPoint[]>([]);
  const [pickPoints, setPickPoints] = useState<PlanTakeoffPoint[]>([]);
  const [draftLabel, setDraftLabel] = useState('');
  const [draftTrade, setDraftTrade] = useState<PlanToBidTrade | ''>('');
  const [showSaveForm, setShowSaveForm] = useState(false);
  const [realLengthText, setRealLengthText] = useState('');
  const [statedScaleIdx, setStatedScaleIdx] = useState(2);
  const [checkStatedText, setCheckStatedText] = useState('');
  const [checkResult, setCheckResult] = useState<{ computed: string; errorPercent: number } | null>(null);
  const [selectedMeasurementId, setSelectedMeasurementId] = useState<string | null>(null);
  const [localPoints, setLocalPoints] = useState<Record<string, PlanTakeoffPoint[]>>({});
  const [proposalsNote, setProposalsNote] = useState<string | null>(null);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [uploadName, setUploadName] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [assemblyForm, setAssemblyForm] = useState<{
    name: string;
    trade: PlanToBidTrade;
    unit: string;
    lines: PlanTakeoffAssemblyLine[];
  }>({ name: '', trade: 'interior_finishes', unit: 'SF', lines: [] });
  const [assemblyLineDraft, setAssemblyLineDraft] = useState({
    material: '',
    qtyPerUnit: '',
    unit: '',
    wastePercent: '0',
    dollars: '',
  });
  const [assemblyError, setAssemblyError] = useState<string | null>(null);
  const [orderJobId, setOrderJobId] = useState('');
  const [orderSupplier, setOrderSupplier] = useState('');
  const [orderNote, setOrderNote] = useState<string | null>(null);
  const dragTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const projects = useQuery({
    queryKey: ['plan-takeoff', 'projects'],
    queryFn: () => endpoints.planTakeoffProjects(),
    staleTime: 30_000,
  });

  const detail = useQuery({
    queryKey: ['plan-takeoff', 'project', projectId],
    queryFn: () => endpoints.planTakeoffProject(projectId!),
    enabled: projectId !== null,
  });

  const assemblies = useQuery({
    queryKey: ['plan-takeoff', 'assemblies'],
    queryFn: () => endpoints.planTakeoffAssemblies(),
    staleTime: 30_000,
  });

  const jobs = useQuery({
    queryKey: ['plan-takeoff', 'jobs'],
    queryFn: () => api.get('/v1/jobs', { schema: JobList }),
    staleTime: 60_000,
  });

  const sheets = detail.data?.sheets ?? [];
  const sheet: PlanTakeoffSheet | null =
    sheets.find((s) => s.id === sheetId) ?? sheets[0] ?? null;
  const measurements = useMemo(() => {
    const rows = detail.data?.measurements ?? [];
    return rows.map((m) => {
      const local = localPoints[m.id];
      if (!local) return m;
      const computed = computeMeasurementQuantity(m.kind, local, sheet?.unitsPerPoint ?? null);
      return { ...m, points: local, quantity: computed?.quantity ?? m.quantity };
    });
  }, [detail.data, localPoints, sheet]);
  const sheetMeasurements = measurements.filter((m) => m.sheetId === sheet?.id);

  useEffect(() => {
    if (detail.data) onMeasurementsChanged(detail.data.measurements);
  }, [detail.data, onMeasurementsChanged]);

  const invalidateProject = () =>
    void queryClient.invalidateQueries({ queryKey: ['plan-takeoff', 'project', projectId] });

  const createProject = useMutation({
    mutationFn: (input: { name: string; data: string; fileName: string }) =>
      endpoints.planTakeoffCreateProject({
        name: input.name,
        file: { mediaType: 'application/pdf', data: input.data, name: input.fileName },
      }),
    onSuccess: (data) => {
      setUploadError(null);
      setProjectId(data.project.id);
      setSheetId(data.sheets[0]?.id ?? null);
      void queryClient.invalidateQueries({ queryKey: ['plan-takeoff', 'projects'] });
    },
    onError: (err) => setUploadError(errorHint(err)),
  });

  const deleteProject = useMutation({
    mutationFn: (id: string) => endpoints.planTakeoffDeleteProject(id),
    onSuccess: () => {
      setProjectId(null);
      setSheetId(null);
      void queryClient.invalidateQueries({ queryKey: ['plan-takeoff', 'projects'] });
    },
  });

  const calibrate = useMutation({
    mutationFn: (input: Parameters<typeof endpoints.planTakeoffCalibrate>[2]) =>
      endpoints.planTakeoffCalibrate(projectId!, sheet!.id, input),
    onSuccess: () => {
      setPickPoints([]);
      setRealLengthText('');
      setCheckResult(null);
      invalidateProject();
    },
  });

  const createMeasurement = useMutation({
    mutationFn: () =>
      endpoints.planTakeoffCreateMeasurement(projectId!, {
        sheetId: sheet!.id,
        kind: tool as 'area' | 'length' | 'count',
        label: draftLabel.trim(),
        trade: draftTrade === '' ? null : draftTrade,
        points: draftPoints,
      }),
    onSuccess: () => {
      setDraftPoints([]);
      setDraftLabel('');
      setShowSaveForm(false);
      invalidateProject();
    },
  });

  const updateMeasurement = useMutation({
    mutationFn: (input: { id: string; patch: Parameters<typeof endpoints.planTakeoffUpdateMeasurement>[2] }) =>
      endpoints.planTakeoffUpdateMeasurement(projectId!, input.id, input.patch),
    onSuccess: () => invalidateProject(),
  });

  const deleteMeasurement = useMutation({
    mutationFn: (id: string) => endpoints.planTakeoffDeleteMeasurement(projectId!, id),
    onSuccess: () => {
      setSelectedMeasurementId(null);
      invalidateProject();
    },
  });

  const acceptMeasurement = useMutation({
    mutationFn: (id: string) => endpoints.planTakeoffAcceptMeasurement(projectId!, id),
    onSuccess: () => invalidateProject(),
  });

  const applyAssemblyMutation = useMutation({
    mutationFn: (input: { id: string; assemblyId: string | null }) =>
      endpoints.planTakeoffApplyAssembly(projectId!, input.id, { assemblyId: input.assemblyId }),
    onSuccess: () => invalidateProject(),
  });

  const createAssembly = useMutation({
    mutationFn: () =>
      endpoints.planTakeoffCreateAssembly({
        name: assemblyForm.name.trim(),
        trade: assemblyForm.trade,
        unit: assemblyForm.unit.trim(),
        lines: assemblyForm.lines,
      }),
    onSuccess: () => {
      setAssemblyError(null);
      setAssemblyForm({ name: '', trade: 'interior_finishes', unit: 'SF', lines: [] });
      void queryClient.invalidateQueries({ queryKey: ['plan-takeoff', 'assemblies'] });
    },
    onError: (err) => setAssemblyError(errorHint(err)),
  });

  const deleteAssembly = useMutation({
    mutationFn: (id: string) => endpoints.planTakeoffDeleteAssembly(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['plan-takeoff', 'assemblies'] });
      invalidateProject();
    },
  });

  const exportSheet = useMutation({
    mutationFn: () =>
      endpoints.planTakeoffExport(projectId!, {
        sheetId: sheet!.id,
        organizationName: organizationName.trim(),
      }),
    onSuccess: (data) => {
      const bytes = Uint8Array.from(atob(data.contentBase64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = data.filename;
      a.click();
      URL.revokeObjectURL(url);
      setExportNote(
        `Marked-up plan downloaded (${data.pages} page${data.pages === 1 ? '' : 's'}, ${data.measurements} measurements). It is labeled DRAFT and was not sent to anyone.`,
      );
    },
  });

  const askProposals = useMutation({
    mutationFn: () => endpoints.planTakeoffProposals(projectId!, sheet!.id),
    onSuccess: (data) => {
      setProposalsNote(data.note);
      invalidateProject();
    },
    onError: (err) => setProposalsNote(errorHint(err)),
  });

  const createOrder = useMutation({
    mutationFn: (measurement: PlanTakeoffMeasurement) => {
      const lines = (measurement.materialLines ?? [])
        .filter((l) => l.quantity !== null && l.quantity > 0)
        .map((l) => ({
          label: l.material,
          quantity: l.quantity!,
          unit: l.unit,
          unitPriceMinor: l.unitPriceCents,
        }));
      return api.post(
        '/v1/supplier-orders/manual',
        {
          jobId: orderJobId,
          supplierName: orderSupplier.trim(),
          reference: `Plan takeoff: ${measurement.label}`,
          lines,
        },
        { schema: OrderCreated },
      );
    },
    onSuccess: () =>
      setOrderNote('Supplier order draft created. It is a draft only — nothing was sent to the supplier.'),
    onError: (err) => setOrderNote(errorHint(err)),
  });

  const onUpload = (f: File | undefined) => {
    setUploadError(null);
    if (!f) return;
    if (f.type !== 'application/pdf') {
      setUploadError('Plan takeoff reads PDF plan sets. Upload a PDF exported from CAD.');
      return;
    }
    if (f.size > MAX_BYTES) {
      setUploadError('That file is larger than 8 MB. Export the plan pages alone, or a smaller file.');
      return;
    }
    const name = uploadName.trim() || f.name.replace(/\.pdf$/i, '');
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? '');
      createProject.mutate({ name, data: url.slice(url.indexOf(',') + 1), fileName: f.name });
    };
    reader.readAsDataURL(f);
  };

  const onAddPoint = (point: PlanTakeoffPoint) => {
    if (tool === 'calibrate' || tool === 'check') {
      setPickPoints((prev) => (prev.length >= 2 ? [point] : [...prev, point]));
      setCheckResult(null);
      return;
    }
    if (tool === 'area' || tool === 'length' || tool === 'count') {
      setDraftPoints((prev) => [...prev, point]);
    }
  };

  const draftQuantity = useMemo(() => {
    if (tool !== 'area' && tool !== 'length' && tool !== 'count') return null;
    return computeMeasurementQuantity(tool, draftPoints, sheet?.unitsPerPoint ?? null);
  }, [tool, draftPoints, sheet]);

  const onMoveVertex = (measurementId: string, vertexIndex: number, point: PlanTakeoffPoint) => {
    const current = measurements.find((m) => m.id === measurementId);
    if (!current) return;
    const nextPoints = current.points.map((p, i) => (i === vertexIndex ? point : p));
    setLocalPoints((prev) => ({ ...prev, [measurementId]: nextPoints }));
    if (dragTimer.current) clearTimeout(dragTimer.current);
    dragTimer.current = setTimeout(() => {
      updateMeasurement.mutate({ id: measurementId, patch: { points: nextPoints } });
      setLocalPoints((prev) => {
        const { [measurementId]: _done, ...rest } = prev;
        return rest;
      });
    }, 700);
  };

  const runCheck = () => {
    if (!sheet || pickPoints.length !== 2 || sheet.unitsPerPoint === null) return;
    const stated = parseFeetInches(checkStatedText);
    if (stated === null || stated <= 0) {
      setCheckResult(null);
      return;
    }
    try {
      const result = checkScaleDimension(pickPoints[0]!, pickPoints[1]!, sheet.unitsPerPoint, stated);
      setCheckResult({
        computed: formatFeetInchesArch(result.computedFeet),
        errorPercent: result.errorPercent,
      });
    } catch {
      setCheckResult(null);
    }
  };

  const addAssemblyLine = () => {
    const qty = Number(assemblyLineDraft.qtyPerUnit);
    const waste = Number(assemblyLineDraft.wastePercent);
    const dollars = assemblyLineDraft.dollars.trim() === '' ? null : Number(assemblyLineDraft.dollars);
    if (!assemblyLineDraft.material.trim() || !Number.isFinite(qty) || qty <= 0 || !assemblyLineDraft.unit.trim()) {
      setAssemblyError('Each material line needs a material, a quantity per unit above zero, and a unit.');
      return;
    }
    if (!Number.isFinite(waste) || waste < 0 || waste > 200) {
      setAssemblyError('Waste percent must be between 0 and 200.');
      return;
    }
    if (dollars !== null && (!Number.isFinite(dollars) || dollars < 0)) {
      setAssemblyError('Unit price must be zero or more, or left blank for "Price missing".');
      return;
    }
    setAssemblyError(null);
    setAssemblyForm((f) => ({
      ...f,
      lines: [
        ...f.lines,
        {
          material: assemblyLineDraft.material.trim(),
          qtyPerUnit: qty,
          unit: assemblyLineDraft.unit.trim(),
          wastePercent: waste,
          unitPriceCents: dollars === null ? null : Math.round(dollars * 100),
        },
      ],
    }));
    setAssemblyLineDraft({ material: '', qtyPerUnit: '', unit: '', wastePercent: '0', dollars: '' });
  };

  const sendToTakeoff = (measurement: PlanTakeoffMeasurement) => {
    const lineId = onSendToTakeoff(measurement);
    updateMeasurement.mutate({
      id: measurement.id,
      patch: { linkedLineKey: lineId, linkedLineLabel: measurement.label },
    });
  };

  return (
    <section aria-label="Plan takeoff">
      <h2>Measure on the plan</h2>
      <p className="web-muted web-small">
        Open a plan PDF, calibrate each sheet&apos;s scale, and trace areas, lengths and counts right on the drawing.
        Quantities come only from what you draw on a calibrated sheet — an uncalibrated sheet produces no quantities.
        AI suggestions stay dashed until you accept them.
      </p>

      <div className="cc-stack" style={{ gap: '0.5rem' }}>
        <label className="cc-field">
          Takeoff project
          <select
            className="cc-input"
            value={projectId ?? ''}
            onChange={(e) => {
              setProjectId(e.target.value || null);
              setSheetId(null);
              setDraftPoints([]);
              setPickPoints([]);
            }}
          >
            <option value="">Pick a project…</option>
            {(projects.data?.projects ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.sheetCount} sheet{p.sheetCount === 1 ? '' : 's'})
              </option>
            ))}
          </select>
        </label>
        <label className="cc-field">
          New project name (optional)
          <input
            className="cc-input"
            value={uploadName}
            maxLength={160}
            placeholder="Defaults to the file name"
            onChange={(e) => setUploadName(e.target.value)}
          />
        </label>
        <label className="cc-field">
          Plan PDF (up to 8 MB)
          <input
            className="cc-input"
            type="file"
            accept=".pdf,application/pdf"
            onChange={(e) => onUpload(e.target.files?.[0])}
          />
        </label>
        <p className="web-muted web-small">
          Only upload plans you have the right to use — your own designs, purchased plan sets, or client plans.
          Field Pro never fetches plans from other websites.
        </p>
        {createProject.isPending ? <p className="web-small">Uploading and reading sheets…</p> : null}
        {uploadError ? <p className="web-error" role="alert">{uploadError}</p> : null}
        {projectId ? (
          <div>
            <button
              type="button"
              className="cc-btn"
              disabled={deleteProject.isPending}
              onClick={() => deleteProject.mutate(projectId)}
            >
              Delete this takeoff project
            </button>
          </div>
        ) : null}
      </div>

      {projectId && detail.isPending ? <p className="web-small">Loading project…</p> : null}
      {projectId && detail.isError ? (
        <p className="web-error" role="alert">That takeoff project could not be loaded.</p>
      ) : null}

      {projectId && sheet ? (
        <>
          <div className="cc-stack" style={{ gap: '0.5rem', marginTop: '1rem' }}>
            <label className="cc-field">
              Sheet
              <select
                className="cc-input"
                value={sheet.id}
                onChange={(e) => {
                  setSheetId(e.target.value);
                  setDraftPoints([]);
                  setPickPoints([]);
                  setSelectedMeasurementId(null);
                }}
              >
                {sheets.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.pageLabel}
                    {s.scaleLabel ? ` — ${s.scaleLabel}` : ' — not calibrated'}
                  </option>
                ))}
              </select>
            </label>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }} role="group" aria-label="Measuring tools">
              {(
                [
                  ['pan', 'Pan'],
                  ['area', 'Area'],
                  ['length', 'Length'],
                  ['count', 'Count'],
                  ['calibrate', 'Calibrate'],
                  ['check', 'Check scale'],
                ] as Array<[PlanTakeoffTool, string]>
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className="cc-btn"
                  aria-pressed={tool === value}
                  style={tool === value ? { fontWeight: 700 } : undefined}
                  onClick={() => {
                    setTool(value);
                    setDraftPoints([]);
                    setPickPoints([]);
                    setShowSaveForm(false);
                    setCheckResult(null);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="web-muted web-small">
              {tool === 'pan' && 'Scroll to pan. Pick a measuring tool to draw on the sheet.'}
              {tool === 'area' && 'Click around the region, then Finish (or double-click) to close it.'}
              {tool === 'length' && 'Click along the run, then Finish (or double-click) to end it.'}
              {tool === 'count' && 'Click each item to count it, then Finish.'}
              {tool === 'calibrate' && 'Click the two ends of a dimension whose real length you know.'}
              {tool === 'check' && 'Click the two ends of a printed dimension to verify the scale (read-only).'}
            </p>
          </div>

          <PlanTakeoffViewer
            url={API_PATHS.planTakeoffSheetContent(projectId, sheet.id)}
            sheet={sheet}
            measurements={sheetMeasurements}
            tool={tool}
            draftPoints={draftPoints}
            pickPoints={pickPoints}
            selectedMeasurementId={selectedMeasurementId}
            onAddPoint={onAddPoint}
            onFinishDraft={() => setShowSaveForm(true)}
            onSelectMeasurement={setSelectedMeasurementId}
            onMoveVertex={onMoveVertex}
          />

          {tool === 'calibrate' ? (
            <div className="web-section" style={{ marginTop: '0.75rem' }}>
              <h3>Calibrate this sheet</h3>
              <p className="web-small">
                {pickPoints.length === 2
                  ? 'Two points picked. Enter the real length between them.'
                  : `Pick two points on a known dimension (${pickPoints.length}/2 picked).`}
              </p>
              <label className="cc-field">
                Real length (e.g. 12-6, 12&apos; 6&quot;, or 12.5)
                <input
                  className="cc-input"
                  value={realLengthText}
                  maxLength={40}
                  placeholder="e.g. 12-6"
                  onChange={(e) => setRealLengthText(e.target.value)}
                />
              </label>
              <div>
                <button
                  type="button"
                  className="cc-btn"
                  disabled={pickPoints.length !== 2 || calibrate.isPending}
                  onClick={() => {
                    const feet = parseFeetInches(realLengthText);
                    if (feet === null || feet <= 0) return;
                    calibrate.mutate({
                      method: 'two_point',
                      pointA: pickPoints[0]!,
                      pointB: pickPoints[1]!,
                      realLengthFeet: feet,
                      realLengthText: realLengthText.trim() || undefined,
                    });
                  }}
                >
                  {calibrate.isPending ? 'Saving…' : 'Set scale from these points'}
                </button>
              </div>
              {realLengthText.trim() && parseFeetInches(realLengthText) === null ? (
                <p className="web-error" role="alert">That length could not be read. Try 12-6 or 12.5.</p>
              ) : null}
              <h4>Or use the stated scale</h4>
              <label className="cc-field">
                Drawing scale
                <select
                  className="cc-input"
                  value={statedScaleIdx}
                  onChange={(e) => setStatedScaleIdx(Number(e.target.value))}
                >
                  {STATED_SCALES.map((s, i) => (
                    <option key={s.label} value={i}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
              <div>
                <button
                  type="button"
                  className="cc-btn"
                  disabled={calibrate.isPending}
                  onClick={() => {
                    const s = STATED_SCALES[statedScaleIdx]!;
                    calibrate.mutate({
                      method: 'stated',
                      drawingInches: s.drawingInches,
                      realFeet: s.realFeet,
                      label: s.label,
                    });
                  }}
                >
                  Set stated scale
                </button>
              </div>
              {sheet.scaleLabel ? (
                <p className="web-small">Current scale: {sheet.scaleLabel}. Recalibrating recomputes this sheet&apos;s quantities.</p>
              ) : null}
              {calibrate.isError ? (
                <p className="web-error" role="alert">That calibration could not be saved. Pick two different points and enter a real length.</p>
              ) : null}
            </div>
          ) : null}

          {tool === 'check' ? (
            <div className="web-section" style={{ marginTop: '0.75rem' }}>
              <h3>Check the scale</h3>
              {sheet.unitsPerPoint === null ? (
                <p className="web-small">This sheet is not calibrated yet — calibrate it first, then check.</p>
              ) : (
                <>
                  <p className="web-small">
                    {pickPoints.length === 2
                      ? 'Two points picked. Enter the length the drawing states for that dimension.'
                      : `Pick the two ends of a printed dimension (${pickPoints.length}/2 picked).`}
                  </p>
                  <label className="cc-field">
                    Stated length on the drawing
                    <input
                      className="cc-input"
                      value={checkStatedText}
                      maxLength={40}
                      placeholder="e.g. 12-6"
                      onChange={(e) => setCheckStatedText(e.target.value)}
                    />
                  </label>
                  <div>
                    <button type="button" className="cc-btn" disabled={pickPoints.length !== 2} onClick={runCheck}>
                      Compare
                    </button>
                  </div>
                  {checkResult ? (
                    <p className="web-small" role="status">
                      At the current scale that dimension measures <strong>{checkResult.computed}</strong> —{' '}
                      {checkResult.errorPercent.toFixed(1)}% off the stated length.
                      {checkResult.errorPercent > 1 ? (
                        <>
                          {' '}
                          <button
                            type="button"
                            className="cc-btn"
                            onClick={() => {
                              setTool('calibrate');
                              setRealLengthText(checkStatedText);
                            }}
                          >
                            Recalibrate from this dimension
                          </button>
                        </>
                      ) : (
                        ' The scale agrees with the drawing.'
                      )}
                    </p>
                  ) : null}
                </>
              )}
            </div>
          ) : null}

          {(tool === 'area' || tool === 'length' || tool === 'count') && draftPoints.length > 0 ? (
            <div className="web-section" style={{ marginTop: '0.75rem' }}>
              <h3>New {tool} measurement</h3>
              <p className="web-small">
                {draftPoints.length} point{draftPoints.length === 1 ? '' : 's'} placed
                {draftQuantity
                  ? ` · ${draftQuantity.quantity.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${draftQuantity.unit} so far`
                  : sheet.unitsPerPoint === null && tool !== 'count'
                    ? ' · calibrate the sheet to get a quantity'
                    : ''}
                .
              </p>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button type="button" className="cc-btn" onClick={() => setShowSaveForm(true)}>
                  Finish
                </button>
                <button
                  type="button"
                  className="cc-btn"
                  onClick={() => setDraftPoints((prev) => prev.slice(0, -1))}
                >
                  Undo point
                </button>
                <button
                  type="button"
                  className="cc-btn"
                  onClick={() => {
                    setDraftPoints([]);
                    setShowSaveForm(false);
                  }}
                >
                  Cancel
                </button>
              </div>
              {showSaveForm ? (
                <div className="cc-stack" style={{ gap: '0.5rem', marginTop: '0.5rem' }}>
                  <label className="cc-field">
                    Name
                    <input
                      className="cc-input"
                      value={draftLabel}
                      maxLength={160}
                      placeholder={tool === 'area' ? 'e.g. Kitchen floor' : tool === 'length' ? 'e.g. North wall' : 'e.g. Doors'}
                      onChange={(e) => setDraftLabel(e.target.value)}
                    />
                  </label>
                  <label className="cc-field">
                    Trade (optional)
                    <select
                      className="cc-input"
                      value={draftTrade}
                      onChange={(e) => setDraftTrade(e.target.value as PlanToBidTrade | '')}
                    >
                      <option value="">No trade yet</option>
                      {PLAN_TO_BID_TRADES.map((t) => (
                        <option key={t} value={t}>
                          {PLAN_TO_BID_TRADE_LABELS[t]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div>
                    <button
                      type="button"
                      className="cc-btn"
                      disabled={!draftLabel.trim() || createMeasurement.isPending}
                      onClick={() => createMeasurement.mutate()}
                    >
                      {createMeasurement.isPending ? 'Saving…' : 'Save measurement'}
                    </button>
                  </div>
                  {createMeasurement.isError ? (
                    <p className="web-error" role="alert">That measurement could not be saved. Areas need 3+ points, lengths 2+.</p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="web-section" style={{ marginTop: '0.75rem' }}>
            <h3>Measurements on this sheet</h3>
            {sheetMeasurements.length === 0 ? (
              <p className="web-small">No measurements yet. Calibrate the sheet, then trace with the Area, Length or Count tool.</p>
            ) : (
              <ul style={{ display: 'grid', gap: 8, listStyle: 'none', margin: 0, padding: 0 }}>
                {sheetMeasurements.map((m) => (
                  <li
                    key={m.id}
                    className="web-section"
                    style={{
                      padding: '8px 10px',
                      outline: m.id === selectedMeasurementId ? '2px solid #005ab5' : undefined,
                    }}
                  >
                    <button
                      type="button"
                      className="cc-btn"
                      onClick={() => setSelectedMeasurementId(m.id === selectedMeasurementId ? null : m.id)}
                    >
                      {m.label}
                    </button>{' '}
                    <span className="web-small">
                      {m.kind} · {qtyText(m)}
                      {m.trade ? ` · ${PLAN_TO_BID_TRADE_LABELS[m.trade]}` : ''}
                      {m.status === 'proposed' ? ' · AI suggestion — not counted yet' : ''}
                      {m.method === 'agent-accepted' ? ' · AI suggestion, accepted' : ''}
                      {m.linkedLineLabel ? ` · feeds takeoff line: ${m.linkedLineLabel}` : ''}
                    </span>
                    {m.id === selectedMeasurementId ? (
                      <div className="cc-stack" style={{ gap: '0.5rem', marginTop: '0.5rem' }}>
                        <p className="web-muted web-small">
                          Drag the white vertices on the sheet to edit. Provenance: {m.method === 'manual' ? 'measured by hand' : m.method === 'agent' ? 'AI suggestion' : 'AI suggestion, accepted by you'}
                          {m.scaleMethod ? ` · scale: ${m.scaleMethod === 'two_point' ? 'two-point calibration' : 'stated scale'}` : ''}.
                        </p>
                        <label className="cc-field">
                          Name
                          <input
                            className="cc-input"
                            defaultValue={m.label}
                            maxLength={160}
                            onBlur={(e) => {
                              const label = e.target.value.trim();
                              if (label && label !== m.label) updateMeasurement.mutate({ id: m.id, patch: { label } });
                            }}
                          />
                        </label>
                        <label className="cc-field">
                          Trade
                          <select
                            className="cc-input"
                            value={m.trade ?? ''}
                            onChange={(e) =>
                              updateMeasurement.mutate({
                                id: m.id,
                                patch: { trade: (e.target.value || null) as PlanToBidTrade | null },
                              })
                            }
                          >
                            <option value="">No trade yet</option>
                            {PLAN_TO_BID_TRADES.map((t) => (
                              <option key={t} value={t}>
                                {PLAN_TO_BID_TRADE_LABELS[t]}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="cc-field">
                          Material assembly
                          <select
                            className="cc-input"
                            value={m.assemblyId ?? ''}
                            onChange={(e) =>
                              applyAssemblyMutation.mutate({ id: m.id, assemblyId: e.target.value || null })
                            }
                          >
                            <option value="">No assembly</option>
                            {(assemblies.data?.assemblies ?? []).map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.name} ({PLAN_TO_BID_TRADE_LABELS[a.trade]}, per {a.unit})
                              </option>
                            ))}
                          </select>
                        </label>
                        {m.materialLines ? (
                          <div>
                            <strong className="web-small">Draft material lines</strong>
                            <ul className="web-small">
                              {m.materialLines.map((l, i) => (
                                <li key={i}>
                                  {l.material}:{' '}
                                  {l.quantity === null
                                    ? 'not measured yet'
                                    : `${l.quantity.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${l.unit}`}
                                  {l.wastePercent > 0 ? ` (incl. ${l.wastePercent}% waste)` : ''} · {money(l.unitPriceCents)}
                                  {l.amountCents !== null ? ` · ${money(l.amountCents)}` : ''}
                                </li>
                              ))}
                            </ul>
                            <div className="cc-stack" style={{ gap: '0.5rem' }}>
                              <label className="cc-field">
                                Job for the supplier order draft
                                <select
                                  className="cc-input"
                                  value={orderJobId}
                                  onChange={(e) => setOrderJobId(e.target.value)}
                                >
                                  <option value="">Pick a job…</option>
                                  {(jobs.data?.items ?? []).map((j) => (
                                    <option key={j.id} value={j.id}>
                                      {j.number} — {j.title}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <label className="cc-field">
                                Supplier name
                                <input
                                  className="cc-input"
                                  value={orderSupplier}
                                  maxLength={200}
                                  onChange={(e) => setOrderSupplier(e.target.value)}
                                />
                              </label>
                              <div>
                                <button
                                  type="button"
                                  className="cc-btn"
                                  disabled={!orderJobId || !orderSupplier.trim() || createOrder.isPending}
                                  onClick={() => createOrder.mutate(m)}
                                >
                                  {createOrder.isPending ? 'Creating…' : 'Create supplier order draft'}
                                </button>
                              </div>
                              {orderNote ? <p className="web-small">{orderNote}</p> : null}
                            </div>
                          </div>
                        ) : null}
                        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                          {m.status === 'proposed' ? (
                            <>
                              <button
                                type="button"
                                className="cc-btn"
                                disabled={acceptMeasurement.isPending}
                                onClick={() => acceptMeasurement.mutate(m.id)}
                              >
                                Accept suggestion
                              </button>
                              <button
                                type="button"
                                className="cc-btn"
                                disabled={deleteMeasurement.isPending}
                                onClick={() => deleteMeasurement.mutate(m.id)}
                              >
                                Reject
                              </button>
                            </>
                          ) : (
                            <>
                              <button type="button" className="cc-btn" onClick={() => sendToTakeoff(m)}>
                                Send to takeoff lines
                              </button>
                              <button
                                type="button"
                                className="cc-btn"
                                disabled={deleteMeasurement.isPending}
                                onClick={() => deleteMeasurement.mutate(m.id)}
                              >
                                Delete measurement
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <PlanImportSection
            projectId={projectId}
            sheet={sheet}
            measurements={sheetMeasurements}
            onProjectChanged={invalidateProject}
          />

          <div className="web-section" style={{ marginTop: '0.75rem' }}>
            <h3>AI proposals & export</h3>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="cc-btn"
                disabled={askProposals.isPending}
                onClick={() => askProposals.mutate()}
              >
                {askProposals.isPending ? 'Asking AI…' : 'Ask AI for measurement proposals'}
              </button>
              <button
                type="button"
                className="cc-btn"
                disabled={!organizationName.trim() || exportSheet.isPending}
                onClick={() => exportSheet.mutate()}
              >
                {exportSheet.isPending ? 'Rendering…' : 'Export marked-up plan (PDF)'}
              </button>
            </div>
            {!organizationName.trim() ? (
              <p className="web-muted web-small">Enter your organization name in the bid package section — it is printed on the export.</p>
            ) : null}
            {proposalsNote ? <p className="web-small">{proposalsNote}</p> : null}
            {exportNote ? <p className="web-small">{exportNote}</p> : null}
            {exportSheet.isError ? (
              <p className="web-error" role="alert">The marked-up plan could not be rendered. Try again.</p>
            ) : null}
          </div>
        </>
      ) : null}

      <div className="web-section" style={{ marginTop: '1rem' }}>
        <h3>Material assemblies</h3>
        <p className="web-muted web-small">
          An assembly turns a measurement into material quantities: measurement × per-unit × (1 + waste). Prices are
          yours to enter — blank stays “Price missing”.
        </p>
        {(assemblies.data?.assemblies ?? []).length === 0 ? (
          <p className="web-small">No assemblies yet. Build your first one below.</p>
        ) : (
          <ul className="web-small">
            {(assemblies.data?.assemblies ?? []).map((a) => (
              <li key={a.id}>
                <strong>{a.name}</strong> — {PLAN_TO_BID_TRADE_LABELS[a.trade]}, per {a.unit}:{' '}
                {a.lines.map((l) => `${l.material} ${l.qtyPerUnit} ${l.unit}`).join('; ')}{' '}
                <button
                  type="button"
                  className="cc-btn"
                  disabled={deleteAssembly.isPending}
                  onClick={() => deleteAssembly.mutate(a.id)}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="cc-stack" style={{ gap: '0.5rem' }}>
          <label className="cc-field">
            Assembly name
            <input
              className="cc-input"
              value={assemblyForm.name}
              maxLength={120}
              placeholder="e.g. Tile floor"
              onChange={(e) => setAssemblyForm((f) => ({ ...f, name: e.target.value }))}
            />
          </label>
          <label className="cc-field">
            Trade
            <select
              className="cc-input"
              value={assemblyForm.trade}
              onChange={(e) => setAssemblyForm((f) => ({ ...f, trade: e.target.value as PlanToBidTrade }))}
            >
              {PLAN_TO_BID_TRADES.map((t) => (
                <option key={t} value={t}>
                  {PLAN_TO_BID_TRADE_LABELS[t]}
                </option>
              ))}
            </select>
          </label>
          <label className="cc-field">
            Applies per (measurement unit)
            <input
              className="cc-input"
              value={assemblyForm.unit}
              maxLength={24}
              placeholder="SF, LF, or ea"
              onChange={(e) => setAssemblyForm((f) => ({ ...f, unit: e.target.value }))}
            />
          </label>
          {assemblyForm.lines.length > 0 ? (
            <ul className="web-small">
              {assemblyForm.lines.map((l, i) => (
                <li key={i}>
                  {l.material}: {l.qtyPerUnit} {l.unit} per unit, {l.wastePercent}% waste, {money(l.unitPriceCents)}
                </li>
              ))}
            </ul>
          ) : null}
          <label className="cc-field">
            Material
            <input
              className="cc-input"
              value={assemblyLineDraft.material}
              maxLength={160}
              placeholder="e.g. Floor tile"
              onChange={(e) => setAssemblyLineDraft((d) => ({ ...d, material: e.target.value }))}
            />
          </label>
          <label className="cc-field">
            Quantity per unit
            <input
              className="cc-input"
              type="number"
              min={0}
              step="any"
              value={assemblyLineDraft.qtyPerUnit}
              placeholder="e.g. 1"
              onChange={(e) => setAssemblyLineDraft((d) => ({ ...d, qtyPerUnit: e.target.value }))}
            />
          </label>
          <label className="cc-field">
            Material unit
            <input
              className="cc-input"
              value={assemblyLineDraft.unit}
              maxLength={24}
              placeholder="e.g. SF or bag"
              onChange={(e) => setAssemblyLineDraft((d) => ({ ...d, unit: e.target.value }))}
            />
          </label>
          <label className="cc-field">
            Waste %
            <input
              className="cc-input"
              type="number"
              min={0}
              max={200}
              step="any"
              value={assemblyLineDraft.wastePercent}
              onChange={(e) => setAssemblyLineDraft((d) => ({ ...d, wastePercent: e.target.value }))}
            />
          </label>
          <label className="cc-field">
            Unit price $ (optional)
            <input
              className="cc-input"
              type="number"
              min={0}
              step="any"
              value={assemblyLineDraft.dollars}
              placeholder="Price missing"
              onChange={(e) => setAssemblyLineDraft((d) => ({ ...d, dollars: e.target.value }))}
            />
          </label>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button type="button" className="cc-btn" onClick={addAssemblyLine}>
              Add material line
            </button>
            <button
              type="button"
              className="cc-btn"
              disabled={!assemblyForm.name.trim() || assemblyForm.lines.length === 0 || createAssembly.isPending}
              onClick={() => createAssembly.mutate()}
            >
              {createAssembly.isPending ? 'Saving…' : 'Save assembly'}
            </button>
          </div>
          {assemblyError ? <p className="web-error" role="alert">{assemblyError}</p> : null}
        </div>
      </div>
    </section>
  );
}
