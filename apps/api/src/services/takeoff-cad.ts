import { dwgToDxf, looksLikeDwg } from './plan-dwg';

export type CadPoint = [x: number, y: number];
type CadStroke =
  | { kind: 'polyline'; points: CadPoint[]; closed: boolean }
  | { kind: 'arc'; center: CadPoint; radius: number; start: number; sweep: number };
type Group = [code: number, value: string];
type CadVertex = { point: CadPoint; bulge: number };
const unitLabels: Record<number, string> = {
  1: 'inches',
  2: 'feet',
  3: 'miles',
  4: 'millimeters',
  5: 'centimeters',
  6: 'meters',
  7: 'kilometers',
  8: 'microinches',
  9: 'mils',
  10: 'yards',
  13: 'micrometers',
  14: 'decimeters',
};
const TAU = 2 * Math.PI;
const maxGroups = 150_000;
const maxStrokes = 20_000;
const pointLimit = 1_000_000_000;

export class TakeoffCadError extends Error {
  constructor(readonly code: 'invalid_cad' | 'unsupported_cad' | 'cad_too_complex') {
    super(code);
  }
}

function parseGroups(contents: string) {
  const lines = contents
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split(/\r?\n/);
  if (lines.length % 2 !== 0 || contents.includes('\0')) throw new TakeoffCadError('invalid_cad');
  if (lines.length > maxGroups * 2) throw new TakeoffCadError('cad_too_complex');
  const groups: Group[] = [];
  for (let index = 0; index < lines.length; index += 2) {
    const key = lines[index]!.trim();
    if (!/^\d{1,4}$/.test(key)) throw new TakeoffCadError('invalid_cad');
    groups.push([Number(key), lines[index + 1]!.trim()]);
  }
  if (groups.at(-1)?.[0] !== 0 || groups.at(-1)?.[1] !== 'EOF')
    throw new TakeoffCadError('invalid_cad');
  return groups;
}

function sectionsOf(groups: Group[]) {
  const sections = new Map<string, Group[]>();
  for (let index = 0; index < groups.length - 1; index += 1) {
    const [code, value] = groups[index]!;
    if (code === 999) continue;
    if (code !== 0 || value !== 'SECTION' || groups[index + 1]?.[0] !== 2)
      throw new TakeoffCadError('invalid_cad');
    const name = groups[++index]![1];
    if (sections.has(name)) throw new TakeoffCadError('invalid_cad');
    const first = index + 1;
    while (index < groups.length && !(groups[index]?.[0] === 0 && groups[index]?.[1] === 'ENDSEC'))
      index += 1;
    if (index === groups.length) throw new TakeoffCadError('invalid_cad');
    sections.set(name, groups.slice(first, index));
  }
  return sections;
}

function numeric(raw: string | undefined) {
  if (!raw || !/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(raw))
    throw new TakeoffCadError('invalid_cad');
  const result = Number(raw);
  if (!Number.isFinite(result) || Math.abs(result) > pointLimit)
    throw new TakeoffCadError('cad_too_complex');
  return result;
}

function get(groups: Group[], code: number) {
  return groups.find(([key]) => key === code)?.[1];
}

function numberOr(groups: Group[], code: number, fallback: number) {
  const raw = get(groups, code);
  return raw === undefined ? fallback : numeric(raw);
}

function ensurePlanar(groups: Group[]) {
  const nonPlanar =
    numberOr(groups, 67, 0) !== 0 ||
    numberOr(groups, 210, 0) !== 0 ||
    numberOr(groups, 220, 0) !== 0 ||
    numberOr(groups, 230, 1) !== 1 ||
    numberOr(groups, 39, 0) !== 0;
  const layout = get(groups, 410);
  if (nonPlanar || (layout && layout.toLowerCase() !== 'model'))
    throw new TakeoffCadError('unsupported_cad');
}

function readVertex(vertex: Group[]): CadVertex {
  if ([40, 41].some((code) => numberOr(vertex, code, 0) !== 0))
    throw new TakeoffCadError('unsupported_cad');
  return {
    point: [numeric(get(vertex, 10)), numeric(get(vertex, 20))],
    bulge: numberOr(vertex, 42, 0),
  };
}

function bulgeArc(from: CadPoint, to: CadPoint, bulge: number): CadStroke {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const chord = Math.hypot(dx, dy);
  if (!chord) throw new TakeoffCadError('invalid_cad');
  const distance = (1 - bulge * bulge) / (4 * bulge);
  const radius = chord * (1 + bulge * bulge) / (4 * Math.abs(bulge));
  if (!Number.isFinite(radius) || radius > pointLimit)
    throw new TakeoffCadError('cad_too_complex');
  const center: CadPoint = [(from[0] + to[0]) / 2 - dy * distance, (from[1] + to[1]) / 2 + dx * distance];
  return {
    kind: 'arc',
    center,
    radius,
    start: Math.atan2(from[1] - center[1], from[0] - center[0]),
    sweep: 4 * Math.atan(bulge),
  };
}

function polylineStrokes(vertices: CadVertex[], closed: boolean): CadStroke[] {
  const edges = closed ? vertices.length : vertices.length - 1;
  if (!vertices.slice(0, edges).some(({ bulge }) => bulge !== 0))
    return [{ kind: 'polyline', points: vertices.map(({ point }) => point), closed }];
  const strokes: CadStroke[] = [];
  for (let index = 0; index < edges; index += 1) {
    const { point, bulge } = vertices[index]!;
    const next = vertices[(index + 1) % vertices.length]!.point;
    strokes.push(bulge ? bulgeArc(point, next, bulge) : {
      kind: 'polyline', points: [point, next], closed: false,
    });
  }
  return strokes;
}

function polyline(groups: Group[]): CadStroke[] {
  const flags = numberOr(groups, 70, 0);
  if ((flags & ~129) !== 0 || numberOr(groups, 43, 0) !== 0)
    throw new TakeoffCadError('unsupported_cad');
  const vertices: Group[][] = [];
  for (const pair of groups) {
    if (pair[0] === 10) vertices.push([]);
    vertices.at(-1)?.push(pair);
  }
  if (vertices.length < 2 || vertices.length !== numberOr(groups, 90, vertices.length))
    throw new TakeoffCadError('invalid_cad');
  if (vertices.length > maxStrokes) throw new TakeoffCadError('cad_too_complex');
  return polylineStrokes(vertices.map(readVertex), Boolean(flags & 1));
}

function stroke(kind: string, groups: Group[]): CadStroke {
  ensurePlanar(groups);
  if (kind === 'LINE') {
    if (numberOr(groups, 30, 0) !== numberOr(groups, 31, 0))
      throw new TakeoffCadError('unsupported_cad');
    return {
      kind: 'polyline',
      points: [
        [numeric(get(groups, 10)), numeric(get(groups, 20))],
        [numeric(get(groups, 11)), numeric(get(groups, 21))],
      ],
      closed: false,
    };
  }
  if (kind === 'CIRCLE' || kind === 'ARC') {
    const center: CadPoint = [numeric(get(groups, 10)), numeric(get(groups, 20))];
    const radius = numeric(get(groups, 40));
    if (radius <= 0) throw new TakeoffCadError('invalid_cad');
    if (kind === 'CIRCLE') return { kind: 'arc', center, radius, start: 0, sweep: TAU };
    const degrees = (angle: number) => ((angle % 360) + 360) % 360;
    const start = degrees(numeric(get(groups, 50)));
    const sweep = degrees(numeric(get(groups, 51)) - start);
    if (!sweep) throw new TakeoffCadError('invalid_cad');
    return {
      kind: 'arc',
      center,
      radius,
      start: (start * Math.PI) / 180,
      sweep: (sweep * Math.PI) / 180,
    };
  }
  throw new TakeoffCadError('unsupported_cad');
}

function entityEnd(groups: Group[], start: number) {
  let end = start + 1;
  while (groups[end] && groups[end]![0] !== 0) end += 1;
  return end;
}

function classicPolyline(groups: Group[], header: Group[], start: number) {
  ensurePlanar(header);
  const flags = numberOr(header, 70, 0);
  const supportedFlags = [0, 1, 128, 129];
  if (
    !supportedFlags.includes(flags) ||
    [40, 41].some((code) => numberOr(header, code, 0) !== 0)
  )
    throw new TakeoffCadError('unsupported_cad');

  const vertices: CadVertex[] = [];
  let end = start;
  while (groups[end]?.[1] === 'VERTEX') {
    const next = entityEnd(groups, end);
    const vertex = groups.slice(end + 1, next);
    ensurePlanar(vertex);
    if ([30, 70].some((code) => numberOr(vertex, code, 0) !== 0))
      throw new TakeoffCadError('unsupported_cad');
    vertices.push(readVertex(vertex));
    if (vertices.length > maxStrokes) throw new TakeoffCadError('cad_too_complex');
    end = next;
  }
  if (vertices.length < 2 || groups[end]?.[1] !== 'SEQEND')
    throw new TakeoffCadError('invalid_cad');

  return {
    shapes: polylineStrokes(vertices, Boolean(flags & 1)),
    end: entityEnd(groups, end),
  };
}

function drawables(groups: Group[]) {
  const strokes: CadStroke[] = [];
  for (let index = 0; index < groups.length; index += 1) {
    const [code, kind] = groups[index]!;
    if (code === 999) continue;
    if (code !== 0) throw new TakeoffCadError('invalid_cad');
    const end = entityEnd(groups, index);
    const fields = groups.slice(index + 1, end);
    if (kind === 'POLYLINE') {
      const classic = classicPolyline(groups, fields, end);
      strokes.push(...classic.shapes);
      index = classic.end - 1;
    } else {
      if (kind === 'LWPOLYLINE') {
        ensurePlanar(fields);
        strokes.push(...polyline(fields));
      } else {
        strokes.push(stroke(kind, fields));
      }
      index = end - 1;
    }
    if (strokes.length > maxStrokes) throw new TakeoffCadError('cad_too_complex');
  }
  if (!strokes.length) throw new TakeoffCadError('unsupported_cad');
  return strokes;
}

export function readTakeoffDxf(contents: string) {
  const sections = sectionsOf(parseGroups(contents));
  const header = sections.get('HEADER') ?? [];
  const units = header.findIndex(([code, value]) => code === 9 && value === '$INSUNITS');
  const declared =
    units >= 0 && header[units + 1]?.[0] === 70 ? numeric(header[units + 1]?.[1]) : 0;
  const entities = sections.get('ENTITIES');
  if (!entities) throw new TakeoffCadError('invalid_cad');
  return { units: unitLabels[declared] ?? null, strokes: drawables(entities) };
}

export async function readTakeoffCad(bytes: Buffer, type: 'application/dxf' | 'image/vnd.dwg') {
  if (type === 'application/dxf') return readTakeoffDxf(bytes.toString('latin1'));
  if (!looksLikeDwg(bytes)) throw new TakeoffCadError('invalid_cad');
  const dxf = await dwgToDxf(bytes).catch(() => null);
  if (!dxf) throw new TakeoffCadError('unsupported_cad');
  return readTakeoffDxf(dxf);
}

function polar(center: CadPoint, radius: number, angle: number): CadPoint {
  return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)];
}

export function takeoffCadPage(strokes: CadStroke[]) {
  let lowX = Infinity;
  let lowY = Infinity;
  let highX = -Infinity;
  let highY = -Infinity;
  const add = ([x, y]: CadPoint) => {
    lowX = Math.min(lowX, x);
    lowY = Math.min(lowY, y);
    highX = Math.max(highX, x);
    highY = Math.max(highY, y);
  };
  for (const shape of strokes) {
    if (shape.kind === 'polyline') shape.points.forEach(add);
    else {
      const { center, radius, start, sweep } = shape;
      add(polar(center, radius, start));
      add(polar(center, radius, start + sweep));
      for (let axis = 0; axis < 4; axis += 1) {
        const angle = (axis * Math.PI) / 2;
        const offset = (angle - start) * Math.sign(sweep);
        const delta = ((offset % TAU) + TAU) % TAU;
        if (delta <= Math.abs(sweep)) add(polar(center, radius, angle));
      }
    }
  }
  const drawingWidth = highX - lowX;
  const drawingHeight = highY - lowY;
  const extent = Math.max(drawingWidth, drawingHeight);
  if (extent < 0.000001) throw new TakeoffCadError('invalid_cad');
  const margin = 24;
  const scale = 1200 / extent;
  const width = Math.max(96, Math.ceil(drawingWidth * scale) + 2 * margin);
  const height = Math.max(96, Math.ceil(drawingHeight * scale) + 2 * margin);
  const canvasPoint = ([x, y]: CadPoint): CadPoint => [
    (x - lowX) * scale + (width - drawingWidth * scale) / 2,
    (highY - y) * scale + (height - drawingHeight * scale) / 2,
  ];
  const text = (value: number) => Number(value.toFixed(5));
  const pair = (point: CadPoint) => canvasPoint(point).map(text).join(' ');
  const paths = strokes.map((shape) => {
    if (shape.kind === 'polyline') {
      return 'M ' + shape.points.map(pair).join(' L ') + (shape.closed ? ' Z' : '');
    }
    const { center, radius, start, sweep } = shape;
    const scaled = Math.max(0.00001, text(radius * scale));
    const begin = 'M ' + pair(polar(center, radius, start));
    const half = sweep / 2;
    const direction = sweep > 0 ? '0' : '1';
    const segment = (angle: number) =>
      ' A ' + scaled + ' ' + scaled + ' 0 0 ' + direction + ' ' + pair(polar(center, radius, angle));
    return begin + segment(start + half) + segment(start + sweep) + (sweep === TAU ? ' Z' : '');
  });
  return { width, height, paths };
}
