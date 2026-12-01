'use client';

import { TakeoffMarkupExport } from './TakeoffMarkupExport';
import {
  TakeoffTileControls,
  TakeoffTileDrawing,
  useTakeoffTiles,
  type TileDrawing,
} from './TakeoffTiles';
import { areaDraftPreview, lengthDraftPreview, takeoffQuantity } from './takeoffDraftPreview';
import {
  MAX_TAKEOFF_AREA_POINTS,
  MAX_TAKEOFF_AREA_RING_VERTICES,
  MAX_TAKEOFF_LENGTH_VERTICES,
  MAX_TAKEOFF_COUNT_MARKERS,
  nearTakeoffMarker,
  snapTakeoffDirection,
  type EnterpriseTakeoffPoint,
  type EnterpriseTakeoffMarkerSymbol,
  type EnterpriseTakeoffSheet,
} from '@fieldline/contracts';
import {
  findTakeoffSymbols,
  snapToTakeoffSegments,
  type TakeoffSnapSegment,
  type TakeoffSnapTarget,
} from '@fieldline/geometry';
import { useSession } from '../../lib/session';
import { pdfDrawingGeometry } from './pdfSnapSegments';
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
} from 'pdfjs-dist';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import type { z } from 'zod';
import {
  calibrationPointLabels,
  parseCalibrationPoint,
  TakeoffCalibrationControls,
  type CalibrationPointKey,
  type CalibrationPoints,
} from './TakeoffCalibrationControls';
import { TakeoffLengthControls, type TakeoffLengthDraft } from './TakeoffLengthControls';
import {
  areaRings,
  replaceAreaRing,
  TakeoffAreaControls,
  type TakeoffAreaDraft,
} from './TakeoffAreaControls';
import {
  TakeoffCountControls,
  type SavedTakeoffCount,
  type TakeoffCountDraft,
} from './TakeoffCountControls';
import { TakeoffConditionControls } from './TakeoffConditionControls';
import { loadPrivatePdfEngine } from './loadPrivatePdf';

type Sheet = z.infer<typeof EnterpriseTakeoffSheet>;
const magnifications = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const preferenceKey = 'fieldpro.enterprise.takeoff.zoom';
const directionKey = 'fieldpro.enterprise.takeoff.constrain-direction';
const labelsKey = 'fieldpro.enterprise.takeoff.show-measurement-labels';
const geometryKey = 'fieldpro.enterprise.takeoff.snap-to-geometry';
const geometryTolerance = 8;
const maxCanvasPixels = 12_000_000;

const markerLabels = { referenceA: 'A', referenceB: 'B', checkA: 'C', checkB: 'D' };
type MeasurementLabel = { key: string; point: EnterpriseTakeoffPoint; text: string };
type Viewport = ReturnType<PDFPageProxy['getViewport']>;
type PageRender =
  { status: 'rendering' | 'failed' } | { status: 'ready'; viewport: Viewport; reference: Viewport };

function readZoom() {
  try {
    const zoom = Number(localStorage.getItem(preferenceKey));
    return magnifications.includes(zoom) ? zoom : 1;
  } catch {
    return 1;
  }
}

function rememberZoom(zoom: number) {
  try {
    localStorage.setItem(preferenceKey, String(zoom));
  } catch {
    // The viewer still works when storage is disabled.
  }
}

export function TakeoffPdfViewer({
  url,
  projectId,
  planId,
  takeoffPath,
  sheetPath,
  sheet,
  siblings,
  revisionLabel,
  onView,
  onClose,
}: {
  url: string;
  projectId: string;
  planId: string;
  takeoffPath: string;
  sheetPath: string;
  sheet: Sheet;
  siblings: readonly Sheet[];
  revisionLabel: string;
  onView: (id: string) => void;
  onClose: () => void;
}) {
  const session = useSession();
  const tileState = useTakeoffTiles(sheetPath, sheet.sourceVersionId);
  const tileManifest = tileState.query.data?.manifest;
  const tiles: TileDrawing | undefined = tileManifest
    ? {
        path: tileState.path,
        sourceVersionId: sheet.sourceVersionId,
        manifest: tileManifest,
      }
    : undefined;
  const [snapEnabled, setSnapEnabled] = useState(() => {
    try {
      return localStorage.getItem(geometryKey) !== 'false';
    } catch {
      return true;
    }
  });
  const canSnap = session.can('estimate:write');
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [zoom, setZoom] = useState(readZoom);
  const [turn, setTurn] = useState(0);
  const [available, setAvailable] = useState({ width: 0, height: 0 });
  const [draft, setDraft] = useState<{ sheetId: string; points: CalibrationPoints } | null>(null);
  const [lengthDraft, setLengthDraft] = useState<{
    sheetId: string;
    data: TakeoffLengthDraft;
  } | null>(null);
  const [areaDraft, setAreaDraft] = useState<{ sheetId: string; data: TakeoffAreaDraft } | null>(
    null,
  );
  const [countDraft, setCountDraft] = useState<{ sheetId: string; data: TakeoffCountDraft } | null>(
    null,
  );
  const [shownCount, setShownCount] = useState<SavedTakeoffCount | null>(null);
  const [symbolProposal, setSymbolProposal] = useState<{
    sheetId: string;
    point: EnterpriseTakeoffPoint;
  } | null>(null);
  const previewSymbol = useCallback(
    (point: EnterpriseTakeoffPoint | null) => {
      setSymbolProposal(point ? { sheetId: sheet.id, point } : null);
    },
    [sheet.id],
  );
  const [constrain, setConstrain] = useState(() => {
    try {
      return localStorage.getItem(directionKey) === 'true';
    } catch {
      return false;
    }
  });
  const [showLabels, setShowLabels] = useState(() => {
    try {
      return localStorage.getItem(labelsKey) !== 'false';
    } catch {
      return true;
    }
  });
  const [preferenceError, setPreferenceError] = useState('');
  const [capture, setCapture] = useState<{ sheetId: string; key: CalibrationPointKey } | null>(
    null,
  );
  const captureButton = useRef<HTMLButtonElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  useEffect(() => {
    heading.current?.focus();
  }, []);
  useEffect(() => {
    const viewport = frame.current;
    if (!viewport) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setAvailable({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(viewport);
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
      if (active)
        setLoadError('This PDF revision could not be opened. Retry or download the source PDF.');
    });
    return () => {
      active = false;
      void loading?.destroy().catch(() => undefined);
    };
  }, [url, attempt]);

  const rotation = (sheet.rotation + turn) % 360;
  const quarterTurn = rotation % 180 !== 0;
  const width = quarterTurn ? sheet.heightPoints : sheet.widthPoints;
  const height = quarterTurn ? sheet.widthPoints : sheet.heightPoints;
  const fitScale = Math.min(
    Math.max(1, available.width - 20) / width,
    Math.max(1, available.height - 20) / height,
  );
  const scale = fitScale * zoom;
  const zoomIndex = magnifications.indexOf(zoom);
  const points = draft?.sheetId === sheet.id ? draft.points : {};
  const activeCapture = capture?.sheetId === sheet.id ? capture.key : null;
  const measurement = lengthDraft?.sheetId === sheet.id ? lengthDraft.data : null;
  const drawingLength = measurement !== null && !measurement.finished;
  const pathPoints = measurement?.vertices.map(parseCalibrationPoint) ?? [];
  const area = areaDraft?.sheetId === sheet.id ? areaDraft.data : null;
  const drawingArea = area !== null && area.activeRing !== null;
  const areaPoints = area ? areaRings(area).map((ring) => ring.map(parseCalibrationPoint)) : [];
  const calibrationPath = sheetPath + '/calibration';
  const categoryPath = takeoffPath + '/categories';
  const count = countDraft?.sheetId === sheet.id ? countDraft.data : null;
  const savedCount = shownCount?.sheetId === sheet.id ? shownCount : null;
  const countPoints = count
    ? count.points.map(parseCalibrationPoint)
    : (savedCount?.markers.filter((marker) => !marker.removedAt).map((marker) => marker.point) ??
      []);
  const lengthResults = lengthDraftPreview(pathPoints, measurement?.calibration.scale, sheet);
  const areaResults = areaDraftPreview(areaPoints, area?.calibration.scale, sheet);
  const annotations: MeasurementLabel[] = [];
  if (showLabels) {
    const lengthAnchor = lengthResults.vertices.at(-1);
    if (measurement && lengthResults.preview && lengthAnchor) {
      annotations.push({
        key: 'length',
        point: lengthAnchor,
        text:
          takeoffQuantity.format(lengthResults.preview.length) + ' ' + measurement.calibration.unit,
      });
    }
    const areaAnchor = areaResults.exterior[0];
    if (area?.activeRing === null && areaResults.preview && areaAnchor) {
      annotations.push({
        key: 'area',
        point: areaAnchor,
        text: takeoffQuantity.format(areaResults.preview.netArea) + ' sq ' + area.calibration.unit,
      });
    }
    const activeCountPoints = countPoints.filter((point) => point !== null);
    const countAnchor = activeCountPoints.at(-1);
    if (countAnchor) {
      const total = activeCountPoints.length;
      annotations.push({
        key: 'count',
        point: countAnchor,
        text: total === 1 ? '1 object' : total + ' objects',
      });
    }
  }
  const drawingCount = count !== null && !count.pendingNearby && !count.saving;
  const canCapture = activeCapture !== null || drawingLength || drawingArea || drawingCount;

  function editCount(data: TakeoffCountDraft | null) {
    setCountDraft(data ? { sheetId: sheet.id, data } : null);
  }

  async function scanSymbols() {
    if (!pdf || !count) return [];
    const drawing = await pdfDrawingGeometry(pdf, sheet.pageNumber);
    const existing = countPoints.filter((point) => point !== null);
    return findTakeoffSymbols(count.symbol, drawing).filter(
      (point) => !nearTakeoffMarker(point, existing, 2),
    );
  }

  function placeCountMarker(point: EnterpriseTakeoffPoint) {
    if (
      !count ||
      count.pendingNearby ||
      count.saving ||
      count.points.length >= MAX_TAKEOFF_COUNT_MARKERS
    )
      return;
    const existing = countPoints.filter(
      (vertex): vertex is EnterpriseTakeoffPoint => vertex !== null,
    );
    if (nearTakeoffMarker(point, existing, 8 / scale)) {
      editCount({ ...count, pendingNearby: point });
      return;
    }
    editCount({ ...count, points: [...count.points, { x: String(point.x), y: String(point.y) }] });
  }

  function drawPoint(point: EnterpriseTakeoffPoint) {
    if (activeCapture) capturePoint(point);
    else if (drawingLength) addVertex(point);
    else if (drawingArea) addAreaPoint(point);
    else if (drawingCount) placeCountMarker(point);
  }

  function setMeasurement(data: TakeoffLengthDraft | null) {
    setLengthDraft(data ? { sheetId: sheet.id, data } : null);
  }

  function setAreaMeasurement(data: TakeoffAreaDraft | null) {
    setAreaDraft(data ? { sheetId: sheet.id, data } : null);
  }

  function addAreaPoint(point: EnterpriseTakeoffPoint) {
    if (!area || area.activeRing === null) return;
    const allRings = areaRings(area);
    const ring = allRings[area.activeRing];
    if (
      !ring ||
      ring.length >= MAX_TAKEOFF_AREA_RING_VERTICES ||
      allRings.reduce((total, vertices) => total + vertices.length, 0) >= MAX_TAKEOFF_AREA_POINTS
    )
      return;
    const last = parseCalibrationPoint(ring.at(-1));
    if (last && Math.hypot(point.x - last.x, point.y - last.y) < 0.000001) return;
    setAreaMeasurement(
      replaceAreaRing(area, area.activeRing, [...ring, { x: String(point.x), y: String(point.y) }]),
    );
  }

  function closeAreaRing() {
    if (area && area.activeRing !== null && (areaRings(area)[area.activeRing]?.length ?? 0) >= 3)
      setAreaMeasurement({ ...area, activeRing: null });
  }

  function addVertex(point: EnterpriseTakeoffPoint) {
    if (
      !measurement ||
      measurement.finished ||
      measurement.vertices.length >= MAX_TAKEOFF_LENGTH_VERTICES
    )
      return;
    const last = parseCalibrationPoint(measurement.vertices.at(-1));
    const next = constrain && last ? snapTakeoffDirection(last, point, sheet) : point;
    if (last && Math.hypot(next.x - last.x, next.y - last.y) < 0.000001) return;
    setMeasurement({
      ...measurement,
      vertices: [...measurement.vertices, { x: String(next.x), y: String(next.y) }],
    });
  }

  function finishMeasurement() {
    if (measurement && measurement.vertices.length >= 2)
      setMeasurement({ ...measurement, finished: true });
  }

  function savePreference(key: string, enabled: boolean, commit: (enabled: boolean) => void) {
    try {
      localStorage.setItem(key, String(enabled));
      commit(enabled);
      setPreferenceError('');
    } catch {
      setPreferenceError('The device setting could not be saved. Try changing it again.');
    }
  }

  function acceptSnap(point: EnterpriseTakeoffPoint) {
    const last = pathPoints.at(-1);
    if (!constrain || !drawingLength || !last) return true;
    const aligned = snapTakeoffDirection(last, point, sheet);
    return Math.hypot(point.x - aligned.x, point.y - aligned.y) < 0.000001;
  }

  function capturePoint(point: EnterpriseTakeoffPoint) {
    if (!activeCapture) return;
    setDraft({
      sheetId: sheet.id,
      points: {
        ...points,
        [activeCapture]: {
          x: String(Math.min(sheet.widthPoints, Number(point.x.toFixed(6)))),
          y: String(Math.min(sheet.heightPoints, Number(point.y.toFixed(6)))),
        },
      },
    });
    setCapture(null);
    captureButton.current?.focus();
  }

  function changeZoom(value: number) {
    setZoom(value);
    rememberZoom(value);
  }

  function startPan(event: PointerEvent<HTMLDivElement>) {
    if (
      !pdf ||
      canCapture ||
      event.pointerType !== 'mouse' ||
      event.button !== 0 ||
      (event.target !== event.currentTarget && !(event.target instanceof HTMLCanvasElement))
    )
      return;
    const target = event.currentTarget;
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      left: target.scrollLeft,
      top: target.scrollTop,
    };
    target.setPointerCapture(event.pointerId);
  }

  function pan(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start) return;
    event.currentTarget.scrollLeft = start.left + start.x - event.clientX;
    event.currentTarget.scrollTop = start.top + start.y - event.clientY;
  }

  return (
    <section className="enterprise-takeoff-viewer" aria-label="Plan sheet viewer">
      <header className="enterprise-control-head">
        <div>
          <h4 ref={heading} tabIndex={-1}>
            Sheet {sheet.pageLabel}
          </h4>
          <p>
            {revisionLabel} · {sheet.sourceTitle} · Vault version {sheet.sourceRevision}
          </p>
        </div>
        <button type="button" onClick={onClose}>
          Close sheet
        </button>
      </header>
      <div className="enterprise-actions" aria-label="Sheet view controls">
        <button
          type="button"
          disabled={zoomIndex <= 0}
          onClick={() => changeZoom(magnifications[zoomIndex - 1] ?? zoom)}
        >
          Zoom out
        </button>
        <button
          type="button"
          disabled={zoomIndex >= magnifications.length - 1}
          onClick={() => changeZoom(magnifications[zoomIndex + 1] ?? zoom)}
        >
          Zoom in
        </button>
        <output aria-label="View zoom">{Math.round(zoom * 100)}% of fit</output>
        <button type="button" onClick={() => changeZoom(1)}>
          Fit sheet
        </button>
        <button type="button" onClick={() => setTurn((value) => (value + 90) % 360)}>
          Rotate clockwise
        </button>
        <label>
          <input
            type="checkbox"
            checked={showLabels}
            onChange={(event) => savePreference(labelsKey, event.target.checked, setShowLabels)}
          />
          Show measurement labels
        </label>
        {canSnap && (
          <label>
            <input
              type="checkbox"
              checked={snapEnabled}
              onChange={(event) =>
                savePreference(geometryKey, event.target.checked, setSnapEnabled)
              }
            />
            Snap to geometry
          </label>
        )}
      </div>
      {preferenceError && (
        <p role="alert" className="enterprise-error">
          {preferenceError}
        </p>
      )}
      <TakeoffTileControls state={tileState} />
      <TakeoffMarkupExport
        key={'markup:' + sheet.id}
        sheetPath={sheetPath}
        sheetId={sheet.id}
        planId={planId}
      />
      {activeCapture && (
        <p role="status">
          Select {calibrationPointLabels[activeCapture].toLowerCase()} on the drawing.
        </p>
      )}
      <div className="enterprise-takeoff-view-body">
        <nav aria-label="Sheets in this PDF" className="enterprise-takeoff-thumbnails">
          {siblings.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={item.id === sheet.id}
              onClick={() => {
                if (item.id === sheet.id) return;
                setDraft(null);
                setCapture(null);
                setLengthDraft(null);
                setAreaDraft(null);
                setCountDraft(null);
                setShownCount(null);
                onView(item.id);
              }}
            >
              {pdf && <SheetThumbnail pdf={pdf} sheet={item} />}
              <span>Sheet {item.pageLabel}</span>
            </button>
          ))}
        </nav>
        <div
          className="enterprise-takeoff-viewport"
          ref={frame}
          tabIndex={0}
          aria-label={'Drawing viewport for sheet ' + sheet.pageLabel}
          onPointerDown={startPan}
          onPointerMove={pan}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        >
          {!pdf && !loadError && <p role="status">Loading this PDF revision…</p>}
          {loadError && (
            <div>
              <p className="enterprise-error" role="alert">
                {loadError}
              </p>
              <button
                type="button"
                onClick={() => {
                  setLoadError('');
                  setAttempt((value) => value + 1);
                }}
              >
                Retry loading PDF
              </button>
              <a href={url}>Download source PDF</a>
            </div>
          )}
          {pdf && available.width > 0 && (
            <PlanCanvas
              key={sheet.id + ':' + scale + ':' + rotation}
              pdf={pdf}
              pageNumber={sheet.pageNumber}
              scale={scale}
              rotation={rotation}
              label={'Rendered drawing for sheet ' + sheet.pageLabel}
              tiles={tiles}
              markers={points}
              onPoint={canCapture ? drawPoint : undefined}
              onFinish={drawingLength ? finishMeasurement : drawingArea ? closeAreaRing : undefined}
              areaPoints={areaPoints}
              countPoints={countPoints}
              countSymbol={count?.symbol ?? savedCount?.symbol ?? 'circle'}
              symbolProposal={
                count && symbolProposal?.sheetId === sheet.id ? symbolProposal.point : null
              }
              activeAreaRing={area?.activeRing ?? null}
              pathPoints={pathPoints}
              annotations={annotations}
              snapEnabled={canSnap && snapEnabled}
              acceptSnap={acceptSnap}
            />
          )}
        </div>
      </div>
      <TakeoffCalibrationControls
        key={'calibration:' + sheet.id}
        path={calibrationPath}
        sheet={sheet}
        points={points}
        canPick={pdf !== null}
        canEdit={!measurement && !area && !count}
        onPoints={(next) => setDraft(next ? { sheetId: sheet.id, points: next } : null)}
        onPointInput={(key, point) => {
          setDraft({ sheetId: sheet.id, points: { ...points, [key]: point } });
          setCapture(null);
        }}
        onPick={(key, button) => {
          captureButton.current = button;
          setCapture({ sheetId: sheet.id, key });
          frame.current?.focus();
        }}
        onCancelPick={() => setCapture(null)}
      />
      <TakeoffLengthControls
        key={'length:' + sheet.id}
        path={sheetPath + '/lengths'}
        categoryPath={categoryPath}
        calibrationPath={calibrationPath}
        sheet={sheet}
        draft={measurement}
        results={lengthResults}
        canDraw={pdf !== null && !area && !count && draft?.sheetId !== sheet.id}
        constrain={constrain}
        onConstrain={(value) => savePreference(directionKey, value, setConstrain)}
        onDraft={setMeasurement}
        onFocusDrawing={() => frame.current?.focus()}
      />
      <TakeoffAreaControls
        key={'area:' + sheet.id}
        path={sheetPath + '/areas'}
        calibrationPath={calibrationPath}
        sheet={sheet}
        draft={area}
        results={areaResults}
        canDraw={pdf !== null && !measurement && !count && draft?.sheetId !== sheet.id}
        onDraft={setAreaMeasurement}
        onFocusDrawing={() => frame.current?.focus()}
      />
      <TakeoffCountControls
        key={'count:' + sheet.id}
        path={sheetPath + '/counts'}
        categoryPath={categoryPath}
        sheet={sheet}
        draft={count}
        canDraw={pdf !== null && !measurement && !area && draft?.sheetId !== sheet.id}
        onDraft={editCount}
        onFocusDrawing={() => frame.current?.focus()}
        onShow={setShownCount}
        scanSymbols={scanSymbols}
        onPreviewSymbol={previewSymbol}
        onConfirmSymbol={placeCountMarker}
      />
      <TakeoffConditionControls
        key={'conditions:' + sheet.id}
        projectId={projectId}
        sheetPath={sheetPath}
        taxonomyPath={takeoffPath + '/conditions'}
        sheetId={sheet.id}
      />
    </section>
  );
}

function SheetThumbnail({ pdf, sheet }: { pdf: PDFDocumentProxy; sheet: Sheet }) {
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="enterprise-takeoff-thumbnail" ref={host} aria-hidden="true">
      {visible && (
        <PlanCanvas
          pdf={pdf}
          pageNumber={sheet.pageNumber}
          scale={
            sheet.rotation % 180 === 0
              ? Math.min(88 / sheet.widthPoints, 72 / sheet.heightPoints)
              : Math.min(88 / sheet.heightPoints, 72 / sheet.widthPoints)
          }
          rotation={sheet.rotation}
        />
      )}
    </div>
  );
}

function PlanCanvas({
  pdf,
  pageNumber,
  scale,
  rotation,
  label,
  tiles,
  markers,
  onPoint,
  onFinish,
  pathPoints,
  areaPoints,
  activeAreaRing,
  countPoints,
  countSymbol,
  annotations,
  snapEnabled = false,
  acceptSnap,
  symbolProposal,
}: {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  rotation: number;
  label?: string;
  tiles?: TileDrawing;
  markers?: CalibrationPoints;
  onPoint?: ((point: EnterpriseTakeoffPoint) => void) | undefined;
  onFinish?: (() => void) | undefined;
  pathPoints?: (EnterpriseTakeoffPoint | null)[];
  areaPoints?: (EnterpriseTakeoffPoint | null)[][];
  activeAreaRing?: number | null;
  countPoints?: (EnterpriseTakeoffPoint | null)[];
  countSymbol?: EnterpriseTakeoffMarkerSymbol;
  annotations?: MeasurementLabel[];
  snapEnabled?: boolean;
  acceptSnap?: (point: EnterpriseTakeoffPoint) => boolean;
  symbolProposal?: EnterpriseTakeoffPoint | null;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<PageRender>({ status: 'rendering' });
  const [segments, setSegments] = useState<TakeoffSnapSegment[] | null>(null);
  const [snap, setSnap] = useState<TakeoffSnapTarget | null>(null);
  const capturing = Boolean(onPoint);
  useEffect(() => {
    if (!snapEnabled || !capturing) return;
    let active = true;
    void pdfDrawingGeometry(pdf, pageNumber)
      .then((drawing) => {
        if (active) setSegments(drawing.segments);
      })
      .catch(() => {
        if (active) setSegments([]);
      });
    return () => {
      active = false;
    };
  }, [capturing, snapEnabled, pdf, pageNumber]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let active = true;
    let task: RenderTask | undefined;
    async function render() {
      const page = await pdf.getPage(pageNumber);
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
      if (active)
        setState({
          status: 'ready',
          viewport,
          reference: page.getViewport({ scale: 1, rotation: 0 }),
        });
    }
    void render().catch(() => {
      if (active) setState({ status: 'failed' });
    });
    return () => {
      active = false;
      task?.cancel();
    };
  }, [pdf, pageNumber, scale, rotation]);

  function sheetPoint(event: MouseEvent<HTMLCanvasElement>) {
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

  function nearestGeometry(point: EnterpriseTakeoffPoint) {
    if (!snapEnabled || !segments?.length) return null;
    return snapToTakeoffSegments(point, segments, geometryTolerance / scale, acceptSnap);
  }

  function selectPoint(event: MouseEvent<HTMLCanvasElement>) {
    if (!onPoint || (onFinish && event.detail > 1)) return;
    const point = sheetPoint(event);
    if (!point) return;
    const target = nearestGeometry(point);
    setSnap(target);
    onPoint(target?.point ?? point);
  }

  function hintSnap(event: MouseEvent<HTMLCanvasElement>) {
    const point = sheetPoint(event);
    setSnap(point ? nearestGeometry(point) : null);
  }

  const indicator =
    snapEnabled && snap && state.status === 'ready'
      ? projectDrawingPoints([snap.point], state.viewport, state.reference)[0]
      : null;
  const proposedPosition =
    symbolProposal && state.status === 'ready'
      ? projectDrawingPoints([symbolProposal], state.viewport, state.reference)[0]
      : null;

  return (
    <>
      <div className={label ? 'enterprise-takeoff-drawing' : undefined}>
        <canvas
          ref={ref}
          role={label ? 'img' : undefined}
          aria-label={label}
          data-capturing={onPoint ? 'true' : undefined}
          data-geometry-snap={
            snapEnabled && capturing
              ? segments === null
                ? 'loading'
                : segments.length
                  ? 'ready'
                  : 'unavailable'
              : undefined
          }
          onPointerMove={snapEnabled && capturing ? hintSnap : undefined}
          onPointerLeave={snapEnabled && capturing ? () => setSnap(null) : undefined}
          onClick={onPoint ? selectPoint : undefined}
          onDoubleClick={onFinish}
          hidden={state.status !== 'ready'}
        />

        {tiles && state.status === 'ready' && (
          <TakeoffTileDrawing
            tiles={tiles}
            scale={scale}
            rotation={rotation as 0 | 90 | 180 | 270}
            viewportWidth={Math.ceil(state.viewport.width)}
            viewportHeight={Math.ceil(state.viewport.height)}
          />
        )}
        {indicator && snap && (
          <span
            className="enterprise-takeoff-snap"
            role="status"
            data-snap-kind={snap.kind}
            style={{ left: indicator.x + 'px', top: indicator.y + 'px' }}
          >
            {snap.kind === 'endpoint' ? 'Snapped to drawing endpoint' : 'Snapped to drawing line'}
          </span>
        )}
        {state.status === 'ready' && pathPoints && pathPoints.length > 0 && (
          <DrawingPath points={pathPoints} viewport={state.viewport} reference={state.reference} />
        )}
        {state.status === 'ready' && areaPoints && areaPoints.length > 0 && (
          <DrawingArea
            rings={areaPoints}
            activeRing={activeAreaRing ?? null}
            viewport={state.viewport}
            reference={state.reference}
          />
        )}
        {state.status === 'ready' && countPoints && countPoints.length > 0 && (
          <DrawingCount
            points={countPoints}
            symbol={countSymbol ?? 'circle'}
            viewport={state.viewport}
            reference={state.reference}
          />
        )}
        {proposedPosition && (
          <SymbolProposalMarker position={proposedPosition} symbol={countSymbol ?? 'circle'} />
        )}
        {state.status === 'ready' &&
          annotations?.map(({ key, point, text }) => {
            const [position] = projectDrawingPoints([point], state.viewport, state.reference);
            if (!position) return null;
            return (
              <span
                key={key}
                aria-hidden="true"
                className="enterprise-takeoff-measurement-label"
                style={{ left: position.x + 'px', top: position.y + 'px' }}
              >
                {text}
              </span>
            );
          })}
        {state.status === 'ready' &&
          markers &&
          Object.entries(markers).map(([id, draft]) => {
            const point = parseCalibrationPoint(draft);
            if (
              !point ||
              point.x < 0 ||
              point.x > state.reference.width ||
              point.y < 0 ||
              point.y > state.reference.height
            )
              return null;
            const source = state.reference.convertToPdfPoint(point.x, point.y);
            const [x = 0, y = 0] = state.viewport.convertToViewportPoint(
              source[0] ?? 0,
              source[1] ?? 0,
            );
            return (
              <span
                key={id}
                aria-hidden="true"
                className="enterprise-takeoff-marker"
                style={{
                  left: (x / state.viewport.width) * 100 + '%',
                  top: (y / state.viewport.height) * 100 + '%',
                }}
              >
                {markerLabels[id as CalibrationPointKey]}
              </span>
            );
          })}
      </div>
      {label && snapEnabled && capturing && segments === null && (
        <p role="status">Detecting drawing geometry…</p>
      )}
      {label && snapEnabled && capturing && segments?.length === 0 && (
        <p role="status">No vector lines detected on this sheet.</p>
      )}
      {label && state.status === 'rendering' && <p role="status">Rendering sheet…</p>}
      {label && state.status === 'failed' && (
        <p role="alert" className="enterprise-error">
          This sheet could not be rendered.
        </p>
      )}
    </>
  );
}

function DrawingPath({
  points,
  viewport,
  reference,
}: {
  points: readonly (EnterpriseTakeoffPoint | null)[];
  viewport: Viewport;
  reference: Viewport;
}) {
  const plotted = projectDrawingPoints(points, viewport, reference);
  const path = plotted
    .map((point, index) => {
      if (!point) return '';
      return (index === 0 || !plotted[index - 1] ? 'M' : 'L') + point.x + ' ' + point.y;
    })
    .join(' ');
  return (
    <svg
      aria-hidden="true"
      className="enterprise-takeoff-path"
      viewBox={`0 0 ${viewport.width} ${viewport.height}`}
    >
      <path
        d={path}
        fill="none"
        stroke="#0f4c81"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
      {plotted.map(
        (point, index) =>
          point && (
            <circle
              key={index}
              cx={point.x}
              cy={point.y}
              r="4"
              fill="#0f4c81"
              stroke="white"
              strokeWidth="1"
            />
          ),
      )}
    </svg>
  );
}

function projectDrawingPoints(
  points: readonly (EnterpriseTakeoffPoint | null)[],
  viewport: Viewport,
  reference: Viewport,
) {
  return points.map((point) => {
    if (
      !point ||
      point.x < 0 ||
      point.x > reference.width ||
      point.y < 0 ||
      point.y > reference.height
    )
      return null;
    const [pdfX = 0, pdfY = 0] = reference.convertToPdfPoint(point.x, point.y);
    const [x = 0, y = 0] = viewport.convertToViewportPoint(pdfX, pdfY);
    return { x, y };
  });
}

function DrawingArea({
  rings,
  activeRing,
  viewport,
  reference,
}: {
  rings: readonly (readonly (EnterpriseTakeoffPoint | null)[])[];
  activeRing: number | null;
  viewport: Viewport;
  reference: Viewport;
}) {
  const paths = rings.map((ring, index) => {
    const points = projectDrawingPoints(ring, viewport, reference);
    const complete = points.length >= 3 && points.every((point) => point !== null);
    const segments = points
      .map((point, i) =>
        point ? (i === 0 || !points[i - 1] ? 'M' : 'L') + point.x + ' ' + point.y : '',
      )
      .join(' ');
    const closed = complete && activeRing !== index ? segments + ' Z' : '';
    return { points, segments, closed };
  });
  const fill = paths[0]?.closed ? paths.map(({ closed }) => closed).join(' ') : '';
  return (
    <svg
      aria-hidden="true"
      className="enterprise-takeoff-path enterprise-takeoff-area"
      viewBox={`0 0 ${viewport.width} ${viewport.height}`}
    >
      {fill && <path d={fill} fill="#087f7960" fillRule="evenodd" />}
      {paths.map(({ points, segments, closed }, index) => (
        <g key={index}>
          <path
            d={closed || segments}
            fill="none"
            stroke="#076b66"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
          {points.map(
            (point, i) =>
              point && (
                <circle
                  key={i}
                  cx={point.x}
                  cy={point.y}
                  r="4"
                  fill="#076b66"
                  stroke="white"
                  strokeWidth="1"
                />
              ),
          )}
        </g>
      ))}
    </svg>
  );
}

function SymbolProposalMarker({
  position: { x, y },
  symbol,
}: {
  position: EnterpriseTakeoffPoint;
  symbol: EnterpriseTakeoffMarkerSymbol;
}) {
  const marker = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    marker.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [x, y]);
  return (
    <span
      ref={marker}
      role="status"
      className="enterprise-takeoff-symbol-proposal"
      style={{ left: x + 'px', top: y + 'px' }}
    >
      Unverified {symbol}
    </span>
  );
}

function DrawingCount({
  points,
  symbol,
  viewport,
  reference,
}: {
  points: readonly (EnterpriseTakeoffPoint | null)[];
  symbol: EnterpriseTakeoffMarkerSymbol;
  viewport: Viewport;
  reference: Viewport;
}) {
  const plotted = projectDrawingPoints(points, viewport, reference);
  return (
    <svg
      aria-hidden="true"
      className="enterprise-takeoff-path enterprise-takeoff-count"
      viewBox={`0 0 ${viewport.width} ${viewport.height}`}
    >
      {plotted.map(
        (point, index) =>
          point && (
            <g
              key={index}
              transform={`translate(${point.x} ${point.y})`}
              fill="#713db3"
              stroke="white"
              strokeWidth="1.5"
            >
              {symbol === 'circle' && <circle r="7" />}
              {symbol === 'square' && <rect x="-7" y="-7" width="14" height="14" />}
              {symbol === 'triangle' && <path d="M0 -8 L8 7 H-8 Z" />}
              {symbol === 'cross' && <path d="M-2 -8 H2 V-2 H8 V2 H2 V8 H-2 V2 H-8 V-2 H-2 Z" />}
            </g>
          ),
      )}
    </svg>
  );
}
