/**
 * GeoJSON polygon checks and point-in-polygon, used to resolve an address to an area until PostGIS indexes take over.
 *
 * Why it exists: areas may be drawn on a map; a customer location must resolve to the area containing it.
 * Purpose: validate GeoJSON Polygon and MultiPolygon shapes; ray-casting point-in-polygon with holes.
 * Must never: accept open rings or coordinates outside longitude -180..180 and latitude -90..90.
 * Dependencies: none. Consumers: geography.service, tests.
 */
export type Position = [number, number];
export type Geometry =
  | { type: 'Polygon'; coordinates: Position[][] }
  | { type: 'MultiPolygon'; coordinates: Position[][][] };

function validRing(ring: unknown): ring is Position[] {
  if (!Array.isArray(ring) || ring.length < 4) return false;
  const ok = ring.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === 'number' && Number.isFinite(n)) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90);
  const [first, last] = [ring[0], ring[ring.length - 1]];
  return ok && first[0] === last[0] && first[1] === last[1];
}

export function validGeometry(value: unknown): value is Geometry {
  if (!value || typeof value !== 'object') return false;
  const g = value as { type?: unknown; coordinates?: unknown };
  if (g.type === 'Polygon') return Array.isArray(g.coordinates) && g.coordinates.length > 0 && g.coordinates.every(validRing);
  if (g.type === 'MultiPolygon') {
    return Array.isArray(g.coordinates) && g.coordinates.length > 0 && g.coordinates.every((poly) => Array.isArray(poly) && poly.length > 0 && poly.every(validRing));
  }
  return false;
}

function inRing([x, y]: Position, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inPolygon(point: Position, rings: Position[][]): boolean {
  return inRing(point, rings[0]) && !rings.slice(1).some((hole) => inRing(point, hole));
}

export function pointInGeometry(point: Position, geometry: Geometry): boolean {
  return geometry.type === 'Polygon' ? inPolygon(point, geometry.coordinates) : geometry.coordinates.some((poly) => inPolygon(point, poly));
}
