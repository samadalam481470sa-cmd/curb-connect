import { describe, expect, it } from 'vitest';
import { readTakeoffDxf, takeoffCadPage } from './takeoff-cad';

function drawing(entities: (number | string)[]) {
  return [
    0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
    0, 'SECTION', 2, 'ENTITIES', ...entities, 0, 'ENDSEC', 0, 'EOF',
  ].join('\n');
}

describe('Takeoff DXF polyline bulges', () => {
  it.each([
    { bulge: 1, sweep: Math.PI, svgDirection: '0' },
    { bulge: -1, sweep: -Math.PI, svgDirection: '1' },
  ])('preserves sign $bulge on a lightweight polyline semicircle', ({ bulge, sweep, svgDirection }) => {
    const cad = readTakeoffDxf(drawing([
      0, 'LWPOLYLINE', 90, 2, 70, 0, 10, 0, 20, 0, 42, bulge, 10, 24, 20, 0,
    ]));
    expect(cad.units).toBe('millimeters');
    expect(cad.strokes).toEqual([{ kind: 'arc', center: [12, 0], radius: 12, start: Math.PI, sweep }]);
    const page = takeoffCadPage(cad.strokes);
    expect(page.width).toBe(1248);
    expect(page.height).toBeGreaterThanOrEqual(648);
    expect(page.height).toBeLessThanOrEqual(649);
    const path = page.paths[0];
    expect(path?.match(new RegExp(' A 600 600 0 0 ' + svgDirection + ' ', 'g'))).toHaveLength(2);
  });

  it('preserves the arc on the closing edge of a classic polyline', () => {
    const cad = readTakeoffDxf(drawing([
      0, 'POLYLINE', 70, 1,
      0, 'VERTEX', 10, 0, 20, 0,
      0, 'VERTEX', 10, 24, 20, 0,
      0, 'VERTEX', 10, 0, 20, 12, 42, -1,
      0, 'SEQEND',
    ]));
    expect(cad.strokes).toEqual([
      { kind: 'polyline', points: [[0, 0], [24, 0]], closed: false },
      { kind: 'polyline', points: [[24, 0], [0, 12]], closed: false },
      { kind: 'arc', center: [0, 6], radius: 6, start: Math.PI / 2, sweep: -Math.PI },
    ]);
  });

  it('rejects a curved edge with identical endpoints instead of inventing a radius', () => {
    expect(() => readTakeoffDxf(drawing([
      0, 'LWPOLYLINE', 90, 2, 10, 0, 20, 0, 42, 1, 10, 0, 20, 0,
    ]))).toThrow('invalid_cad');
  });
});
