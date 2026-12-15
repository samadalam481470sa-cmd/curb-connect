// WGS84 local tangent-plane (East-North-Up) projection for lon/lat polygons (RF-023, RF-025).
//
// Each polygon is projected about one origin (default: the mean of its vertices) via geodetic ->
// ECEF -> ENU. The planar result keeps East/North and drops Up. For roof- and curb-sized extents
// (< 1 km) the planar distortion is below 1e-7 relative, far under imagery error. Uses
// trigonometric functions, so results may differ by ~1 ulp between JS engines (see numeric.ts).
import { GeometryError, isFiniteNumber } from './numeric';
import type { Point } from './polygon';

export interface LonLat {
  /** Longitude in decimal degrees, -180..180. */
  readonly lon: number;
  /** Latitude in decimal degrees, -90..90. */
  readonly lat: number;
}

export const WGS84 = Object.freeze({ a: 6378137, f: 1 / 298.257223563 });
const E2 = WGS84.f * (2 - WGS84.f);
const DEG = Math.PI / 180;

function checkLonLat(p: LonLat): void {
  if (
    !isFiniteNumber(p.lon) ||
    !isFiniteNumber(p.lat) ||
    Math.abs(p.lat) > 90 ||
    Math.abs(p.lon) > 180
  ) {
    throw new GeometryError('invalid_coordinate', `invalid lon/lat (${p.lon}, ${p.lat})`);
  }
}

function toEcef(p: LonLat, h = 0): [number, number, number] {
  const lat = p.lat * DEG;
  const lon = p.lon * DEG;
  const sinLat = Math.sin(lat);
  const n = WGS84.a / Math.sqrt(1 - E2 * sinLat * sinLat);
  const cosLat = Math.cos(lat);
  return [
    (n + h) * cosLat * Math.cos(lon),
    (n + h) * cosLat * Math.sin(lon),
    (n * (1 - E2) + h) * sinLat,
  ];
}

export interface TangentPlane {
  readonly origin: LonLat;
  /** Project lon/lat to planar meters (x = east, y = north) about the origin. */
  project(p: LonLat): Point;
  /**
   * Inverse of `project` for points on the ellipsoid surface (h = 0): planar meters -> lon/lat.
   * Solved by Newton iteration on `project` itself, so a round trip agrees to well under a
   * millimetre for roof- and curb-sized extents.
   */
  unproject(p: Point): LonLat;
}

export function tangentPlane(origin: LonLat): TangentPlane {
  checkLonLat(origin);
  const [ox, oy, oz] = toEcef(origin);
  const lat = origin.lat * DEG;
  const lon = origin.lon * DEG;
  const sLat = Math.sin(lat);
  const cLat = Math.cos(lat);
  const sLon = Math.sin(lon);
  const cLon = Math.cos(lon);
  const project = (p: LonLat): Point => {
    checkLonLat(p);
    const [x, y, z] = toEcef(p);
    const dx = x - ox;
    const dy = y - oy;
    const dz = z - oz;
    return { x: -sLon * dx + cLon * dy, y: -sLat * cLon * dx - sLat * sLon * dy + cLat * dz };
  };
  // Local metres per degree at the origin (meridional and prime-vertical radii of curvature).
  const w = Math.sqrt(1 - E2 * sLat * sLat);
  const mPerDegLat = ((WGS84.a * (1 - E2)) / (w * w * w)) * DEG;
  const mPerDegLon = (WGS84.a / w) * cLat * DEG;
  return {
    origin,
    project,
    unproject(target: Point): LonLat {
      if (!isFiniteNumber(target.x) || !isFiniteNumber(target.y)) {
        throw new GeometryError(
          'invalid_coordinate',
          `invalid planar point (${target.x}, ${target.y})`,
        );
      }
      // cos(90 degrees) is ~6e-17, not 0, so test the latitude itself.
      if (Math.abs(origin.lat) >= 90) {
        throw new GeometryError('invalid_argument', 'cannot unproject about a pole');
      }
      const wrapLon = (value: number): number =>
        value > 180 ? value - 360 : value < -180 ? value + 360 : value;
      let lon = wrapLon(origin.lon + target.x / mPerDegLon);
      let lat = origin.lat + target.y / mPerDegLat;
      for (let i = 0; i < 8; i++) {
        const q = project({ lon, lat });
        const ex = target.x - q.x;
        const ey = target.y - q.y;
        if (Math.abs(ex) < 1e-9 && Math.abs(ey) < 1e-9) break;
        lon = wrapLon(lon + ex / mPerDegLon);
        lat += ey / mPerDegLat;
      }
      return { lon, lat };
    },
  };
}

/** Mean lon/lat of a ring (used as the default tangent origin). */
export function meanLonLat(ring: readonly LonLat[]): LonLat {
  if (ring.length === 0) throw new GeometryError('invalid_argument', 'empty ring');
  // Unwrap longitudes relative to the first vertex so a ring crossing the
  // antimeridian (179.999 and -179.999) averages near 180, not near 0.
  const first = ring[0] as LonLat;
  checkLonLat(first);
  let lon = 0;
  let lat = 0;
  for (const p of ring) {
    checkLonLat(p);
    let delta = p.lon - first.lon;
    if (delta > 180) delta -= 360;
    else if (delta < -180) delta += 360;
    lon += first.lon + delta;
    lat += p.lat;
  }
  let meanLon = lon / ring.length;
  if (meanLon > 180) meanLon -= 360;
  else if (meanLon < -180) meanLon += 360;
  return { lon: meanLon, lat: lat / ring.length };
}

/** Project a lon/lat ring to planar meters; returns the plane so other rings can share it. */
export function projectRing(
  ring: readonly LonLat[],
  origin?: LonLat,
): { plane: TangentPlane; points: Point[] } {
  const plane = tangentPlane(origin ?? meanLonLat(ring));
  return { plane, points: ring.map((p) => plane.project(p)) };
}
