'use client';

// Plan takeoff sheet viewer: renders one PDF page with pdf.js (pan by
// scrolling, zoom by magnification steps) and an SVG overlay for
// measurements. Points are stored in PDF points at scale 1, rotation 0 (the
// reference viewport), the same convention as the enterprise takeoff —
// clicks convert canvas → viewport → PDF point → reference point, and the
// overlay converts back, so page rotation is handled exactly.
//
// Tools: pan (scroll only), area / length / count (click to place points,
// double-click or the Finish button to close), calibrate / check (pick two
// points). Proposed (unaccepted AI) measurements render dashed. Vertices of
// the selected measurement can be dragged to edit.
import type { PlanTakeoffMeasurement, PlanTakeoffPoint, PlanTakeoffSheet } from '@fieldline/contracts';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { loadPrivatePdfEngine } from '../enterprise/loadPrivatePdf';

export type PlanTakeoffTool = 'pan' | 'area' | 'length' | 'count' | 'calibrate' | 'check';

const magnifications = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const maxCanvasPixels = 12_000_000;

const kindColors: Record<string, string> = {
  area: '#007c52',
  length: '#005ab5',
  count: '#9b3675',
};

type Viewport = ReturnType<PDFPageProxy['getViewport']>;
type RenderState =
  | { status: 'loading' | 'failed' }
  | { status: 'ready'; viewport: Viewport; reference: Viewport };

export function PlanTakeoffViewer({
  url,
  sheet,
  measurements,
  tool,
  draftPoints,
  pickPoints,
  selectedMeasurementId,
  onAddPoint,
  onFinishDraft,
  onSelectMeasurement,
  onMoveVertex,
}: {
  url: string;
  sheet: PlanTakeoffSheet;
  measurements: readonly PlanTakeoffMeasurement[];
  tool: PlanTakeoffTool;
  /** In-progress area/length/count points (sheet coordinates). */
  draftPoints: readonly PlanTakeoffPoint[];
  /** Points picked for calibration / scale check (0-2). */
  pickPoints: readonly PlanTakeoffPoint[];
  selectedMeasurementId: string | null;
  onAddPoint: (point: PlanTakeoffPoint) => void;
  onFinishDraft: () => void;
  onSelectMeasurement: (id: string | null) => void;
  onMoveVertex: (measurementId: string, vertexIndex: number, point: PlanTakeoffPoint) => void;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [state, setState] = useState<RenderState>({ status: 'loading' });
  const [zoom, setZoom] = useState(1);
  const [available, setAvailable] = useState({ width: 900, height: 600 });
  const [dragging, setDragging] = useState<{ measurementId: string; vertexIndex: number } | null>(null);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setAvailable({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    let loading: PDFDocumentLoadingTask | undefined;
    async function load() {
      const openPdf = await loadPrivatePdfEngine();
      if (!active) return;
      loading = openPdf(url);
      const document = await loading.promise;
      if (active) setPdf(document);
    }
    void load().catch(() => {
      if (active) setLoadError('This plan PDF could not be opened in the viewer.');
    });
    return () => {
      active = false;
      void loading?.destroy().catch(() => undefined);
    };
  }, [url]);

  const rotation = sheet.rotation;
  const quarterTurn = rotation % 180 !== 0;
  const pageWidth = quarterTurn ? sheet.heightPoints : sheet.widthPoints;
  const pageHeight = quarterTurn ? sheet.widthPoints : sheet.heightPoints;
  const fitScale = Math.min(
    Math.max(1, available.width - 20) / pageWidth,
    Math.max(1, available.height - 20) / pageHeight,
  );
  const scale = fitScale * zoom;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !pdf) return;
    let active = true;
    let task: RenderTask | undefined;
    async function render() {
      const page = await pdf!.getPage(sheet.pageNumber);
      if (!active || !canvas) return;
      const viewport = page.getViewport({ scale, rotation });
      const pixelRatio = Math.min(
        window.devicePixelRatio || 1,
        2,
        4096 / viewport.width,
        4096 / viewport.height,
        Math.sqrt(maxCanvasPixels / (viewport.width * viewport.height)),
      );
      canvas.width = Math.max(1, Math.floor(viewport.width * pixelRatio));
      canvas.height = Math.max(1, Math.floor(viewport.height * pixelRatio));
      canvas.style.width = Math.ceil(viewport.width) + 'px';
      canvas.style.height = Math.ceil(viewport.height) + 'px';
      task = page.render({
        canvas,
        viewport,
        transform: [pixelRatio, 0, 0, pixelRatio, 0, 0],
      });
      await task.promise;
      if (active) {
        setState({
          status: 'ready',
          viewport,
          reference: page.getViewport({ scale: 1, rotation: 0 }),
        });
      }
    }
    void render().catch(() => {
      if (active) setState({ status: 'failed' });
    });
    return () => {
      active = false;
      task?.cancel();
    };
  }, [pdf, sheet.pageNumber, scale, rotation]);

  /** Canvas click → sheet point (reference viewport coordinates). */
  function sheetPoint(event: MouseEvent<SVGSVGElement>): PlanTakeoffPoint | null {
    if (state.status !== 'ready') return null;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const source = state.viewport.convertToPdfPoint(
      ((event.clientX - rect.left) / rect.width) * state.viewport.width,
      ((event.clientY - rect.top) / rect.height) * state.viewport.height,
    );
    const [x = 0, y = 0] = state.reference.convertToViewportPoint(source[0] ?? 0, source[1] ?? 0);
    return {
      x: Math.min(state.reference.width, Math.max(0, x)),
      y: Math.min(state.reference.height, Math.max(0, y)),
    };
  }

  /** Sheet point → overlay pixel coordinates. */
  function toOverlay(point: PlanTakeoffPoint): { x: number; y: number } | null {
    if (state.status !== 'ready') return null;
    const source = state.reference.convertToPdfPoint(point.x, point.y);
    const [x = 0, y = 0] = state.viewport.convertToViewportPoint(source[0] ?? 0, source[1] ?? 0);
    return { x, y };
  }

  const pathFor = (points: readonly PlanTakeoffPoint[], close: boolean): string => {
    const parts: string[] = [];
    points.forEach((point, i) => {
      const p = toOverlay(point);
      if (!p) return;
      parts.push(`${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`);
    });
    return parts.join(' ') + (close && parts.length > 2 ? ' Z' : '');
  };

  const onSvgClick = (event: MouseEvent<SVGSVGElement>) => {
    if (tool === 'pan' || dragging) return;
    const point = sheetPoint(event);
    if (point) onAddPoint(point);
  };

  const onSvgDoubleClick = (event: MouseEvent<SVGSVGElement>) => {
    if (tool === 'area' || tool === 'length' || tool === 'count') {
      event.preventDefault();
      onFinishDraft();
    }
  };

  const onVertexPointerDown = (
    event: PointerEvent<SVGCircleElement>,
    measurementId: string,
    vertexIndex: number,
  ) => {
    event.stopPropagation();
    setDragging({ measurementId, vertexIndex });
  };

  const onSvgPointerMove = (event: MouseEvent<SVGSVGElement>) => {
    if (!dragging) return;
    const point = sheetPoint(event);
    if (point) onMoveVertex(dragging.measurementId, dragging.vertexIndex, point);
  };

  const zoomIndex = magnifications.indexOf(zoom);
  const overlayWidth = state.status === 'ready' ? state.viewport.width : pageWidth;
  const overlayHeight = state.status === 'ready' ? state.viewport.height : pageHeight;
  const draftColor = tool === 'calibrate' || tool === 'check' ? '#b45309' : (kindColors[tool] ?? '#005ab5');

  return (
    <div className="cc-stack" style={{ gap: '0.5rem' }}>
      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
        <button
          type="button"
          className="cc-btn"
          disabled={zoomIndex <= 0}
          onClick={() => setZoom(magnifications[Math.max(0, zoomIndex - 1)]!)}
          aria-label="Zoom out"
        >
          −
        </button>
        <span className="web-small">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          className="cc-btn"
          disabled={zoomIndex >= magnifications.length - 1}
          onClick={() => setZoom(magnifications[Math.min(magnifications.length - 1, zoomIndex + 1)]!)}
          aria-label="Zoom in"
        >
          +
        </button>
        <span className="web-muted web-small">
          Sheet {sheet.pageLabel} · {Math.round(sheet.widthPoints)} × {Math.round(sheet.heightPoints)} pt
          {sheet.scaleLabel ? ` · ${sheet.scaleLabel}` : ' · not calibrated'}
        </span>
      </div>
      <div
        ref={frameRef}
        style={{
          overflow: 'auto',
          maxHeight: 640,
          border: '1px solid var(--cc-border, #d4d4d8)',
          background: '#f4f4f5',
        }}
      >
        {loadError ? (
          <p className="web-error" role="alert" style={{ padding: '1rem' }}>
            {loadError}
          </p>
        ) : (
          <div style={{ position: 'relative', width: overlayWidth, height: overlayHeight }}>
            <canvas ref={canvasRef} style={{ display: 'block' }} />
            <svg
              width={overlayWidth}
              height={overlayHeight}
              viewBox={`0 0 ${overlayWidth} ${overlayHeight}`}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                cursor: tool === 'pan' ? 'default' : 'crosshair',
                touchAction: 'none',
              }}
              onClick={onSvgClick}
              onDoubleClick={onSvgDoubleClick}
              onPointerMove={onSvgPointerMove}
              onPointerUp={() => setDragging(null)}
              onPointerLeave={() => setDragging(null)}
              role="application"
              aria-label={`Plan sheet ${sheet.pageLabel}. ${tool === 'pan' ? 'Scroll to pan.' : 'Click to place measurement points.'}`}
            >
              {measurements.map((m) => {
                const color = kindColors[m.kind] ?? '#005ab5';
                const selected = m.id === selectedMeasurementId;
                const dashed = m.status === 'proposed';
                if (m.kind === 'count') {
                  return (
                    <g key={m.id} onClick={(e) => { e.stopPropagation(); onSelectMeasurement(m.id); }}>
                      {m.points.map((point, i) => {
                        const p = toOverlay(point);
                        if (!p) return null;
                        return (
                          <circle
                            key={i}
                            cx={p.x}
                            cy={p.y}
                            r={selected ? 8 : 6}
                            fill={color}
                            fillOpacity={dashed ? 0.35 : 0.85}
                            stroke="#fff"
                            strokeWidth={1.5}
                            strokeDasharray={dashed ? '3 2' : undefined}
                          />
                        );
                      })}
                    </g>
                  );
                }
                return (
                  <g key={m.id}>
                    <path
                      d={pathFor(m.points, m.kind === 'area')}
                      fill={m.kind === 'area' ? color : 'none'}
                      fillOpacity={dashed ? 0.08 : 0.18}
                      stroke={color}
                      strokeWidth={selected ? 3.5 : 2.5}
                      strokeDasharray={dashed ? '7 5' : undefined}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      onClick={(e) => { e.stopPropagation(); onSelectMeasurement(m.id); }}
                      style={{ cursor: 'pointer' }}
                    />
                    {selected
                      ? m.points.map((point, i) => {
                          const p = toOverlay(point);
                          if (!p) return null;
                          return (
                            <circle
                              key={i}
                              cx={p.x}
                              cy={p.y}
                              r={6}
                              fill="#fff"
                              stroke={color}
                              strokeWidth={2}
                              style={{ cursor: 'move' }}
                              onPointerDown={(e) => onVertexPointerDown(e, m.id, i)}
                            />
                          );
                        })
                      : null}
                  </g>
                );
              })}
              {draftPoints.length > 0 ? (
                <g>
                  {tool !== 'count' ? (
                    <path
                      d={pathFor(draftPoints, false)}
                      fill="none"
                      stroke={draftColor}
                      strokeWidth={2.5}
                      strokeDasharray="5 4"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  ) : null}
                  {draftPoints.map((point, i) => {
                    const p = toOverlay(point);
                    if (!p) return null;
                    return (
                      <circle key={i} cx={p.x} cy={p.y} r={5} fill={draftColor} stroke="#fff" strokeWidth={1.5} />
                    );
                  })}
                </g>
              ) : null}
              {pickPoints.length > 0 ? (
                <g>
                  {pickPoints.length === 2 ? (
                    <path
                      d={pathFor(pickPoints, false)}
                      fill="none"
                      stroke="#b45309"
                      strokeWidth={2.5}
                      strokeDasharray="6 4"
                    />
                  ) : null}
                  {pickPoints.map((point, i) => {
                    const p = toOverlay(point);
                    if (!p) return null;
                    return (
                      <g key={i}>
                        <circle cx={p.x} cy={p.y} r={8} fill="#b45309" stroke="#fff" strokeWidth={1.5} />
                        <text x={p.x} y={p.y + 4} textAnchor="middle" fontSize={10} fill="#fff" fontWeight={700}>
                          {i === 0 ? 'A' : 'B'}
                        </text>
                      </g>
                    );
                  })}
                </g>
              ) : null}
            </svg>
          </div>
        )}
      </div>
      {state.status === 'failed' ? (
        <p className="web-error" role="alert">
          This sheet could not be rendered. The measurements below still work from the stored points.
        </p>
      ) : null}
    </div>
  );
}
