import { latLonToLocal } from '../gis/projection.js';
import { isPointExcluded } from '../landmarks/exclusions.js';

// Must mirror ROAD_STYLES widths in gis/base-layer.js
const ROAD_WIDTH = {
  trunk: 12.0,
  primary: 10.5,
  primary_link: 7.5,
  secondary: 8.5,
  secondary_link: 6.5,
  tertiary: 6.8,
  tertiary_link: 5.4,
  residential: 4.8,
  unclassified: 4.8,
  living_street: 4.2,
  service: 3.3,
  pedestrian: 3.2,
  footway: 1.9,
  cycleway: 2.0,
  path: 1.7,
  steps: 1.8,
};

export function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Projects road features into local polylines with half-width. */
export function projectRoads(roadsFC) {
  const out = [];
  for (const feat of roadsFC?.features || []) {
    const coords = feat.geometry?.coordinates;
    if (!coords || coords.length < 2) continue;
    const hw = feat.properties?.hw || 'residential';
    const pts = coords.map((c) => latLonToLocal(c[1], c[0]));
    out.push({
      name: feat.properties?.n || '',
      hw,
      halfW: (ROAD_WIDTH[hw] ?? 4.0) * 0.5,
      pts,
    });
  }
  return out;
}

/** Spatial hash of road segments for fast clearance queries. */
export function createRoadIndex(roads, cell = 32) {
  const grid = new Map();
  const key = (cx, cz) => cx * 73856093 ^ cz * 19349663;
  for (const r of roads) {
    for (let i = 0; i < r.pts.length - 1; i++) {
      const a = r.pts[i];
      const b = r.pts[i + 1];
      const seg = { ax: a.x, az: a.z, bx: b.x, bz: b.z, halfW: r.halfW };
      const x0 = Math.floor((Math.min(a.x, b.x) - 8) / cell);
      const x1 = Math.floor((Math.max(a.x, b.x) + 8) / cell);
      const z0 = Math.floor((Math.min(a.z, b.z) - 8) / cell);
      const z1 = Math.floor((Math.max(a.z, b.z) + 8) / cell);
      for (let cx = x0; cx <= x1; cx++) {
        for (let cz = z0; cz <= z1; cz++) {
          const k = key(cx, cz);
          let arr = grid.get(k);
          if (!arr) grid.set(k, (arr = []));
          arr.push(seg);
        }
      }
    }
  }
  return {
    /** Smallest (distance to road centerline - road half width) around (x,z). */
    clearance(x, z) {
      const arr = grid.get(key(Math.floor(x / cell), Math.floor(z / cell)));
      let best = 1e9;
      if (!arr) return best;
      for (let i = 0; i < arr.length; i++) {
        const s = arr[i];
        const dx = s.bx - s.ax;
        const dz = s.bz - s.az;
        const l2 = dx * dx + dz * dz || 1;
        let t = ((x - s.ax) * dx + (z - s.az) * dz) / l2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = s.ax + dx * t - x;
        const pz = s.az + dz * t - z;
        const d = Math.sqrt(px * px + pz * pz) - s.halfW;
        if (d < best) best = d;
      }
      return best;
    },
  };
}

function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const zi = ring[i].z;
    const zj = ring[j].z;
    if (zi > z !== zj > z && x < ((ring[j].x - ring[i].x) * (z - zi)) / (zj - zi) + ring[i].x) {
      inside = !inside;
    }
  }
  return inside;
}

function distToRing(x, z, ring) {
  let best = 1e9;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const ax = ring[j].x;
    const az = ring[j].z;
    const dx = ring[i].x - ax;
    const dz = ring[i].z - az;
    const l2 = dx * dx + dz * dz || 1;
    let t = ((x - ax) * dx + (z - az) * dz) / l2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + dx * t - x;
    const pz = az + dz * t - z;
    const d = Math.sqrt(px * px + pz * pz);
    if (d < best) best = d;
  }
  return best;
}

/** Spatial hash of ALL building footprints (including hero ones). */
export function createBuildingIndex(buildingsFC, cell = 64) {
  const grid = new Map();
  const key = (cx, cz) => cx * 73856093 ^ cz * 19349663;
  for (const feat of buildingsFC?.features || []) {
    const g = feat.geometry;
    if (!g) continue;
    const polys =
      g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    for (const rings of polys) {
      const ring = rings[0]?.map((c) => latLonToLocal(c[1], c[0]));
      if (!ring || ring.length < 4) continue;
      let minX = 1e9;
      let maxX = -1e9;
      let minZ = 1e9;
      let maxZ = -1e9;
      for (const p of ring) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZ) maxZ = p.z;
      }
      const b = { ring, minX, maxX, minZ, maxZ };
      for (let cx = Math.floor(minX / cell); cx <= Math.floor(maxX / cell); cx++) {
        for (let cz = Math.floor(minZ / cell); cz <= Math.floor(maxZ / cell); cz++) {
          const k = key(cx, cz);
          let arr = grid.get(k);
          if (!arr) grid.set(k, (arr = []));
          arr.push(b);
        }
      }
    }
  }
  return {
    /** True when (x,z) lies inside a footprint or within `margin` meters of one. */
    blocked(x, z, margin = 2.0) {
      const arr = grid.get(key(Math.floor(x / cell), Math.floor(z / cell)));
      if (!arr) return false;
      for (let i = 0; i < arr.length; i++) {
        const b = arr[i];
        if (x < b.minX - margin || x > b.maxX + margin || z < b.minZ - margin || z > b.maxZ + margin) {
          continue;
        }
        if (pointInRing(x, z, b.ring)) return true;
        if (distToRing(x, z, b.ring) < margin) return true;
      }
      return false;
    },
  };
}

/** True when a spot is free of roads, buildings and hero exclusion circle/box zones. */
export function isFreeSpot(x, z, ctx, roadMargin, buildingMargin) {
  if (isPointExcluded(x, z)) return false;
  if (ctx.roadIndex.clearance(x, z) < roadMargin) return false;
  if (ctx.buildingIndex.blocked(x, z, buildingMargin)) return false;
  return true;
}

/**
 * Walks a polyline and emits points every `spacing` meters offset sideways.
 * side: +1 left, -1 right, 0 center. Calls cb(x, z, tx, tz) (tangent).
 */
export function walkPolyline(pts, spacing, offset, side, startPhase, cb) {
  let carry = startPhase;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-3) continue;
    const tx = dx / len;
    const tz = dz / len;
    let d = carry;
    while (d < len) {
      const nx = -tz;
      const nz = tx;
      cb(a.x + tx * d + nx * offset * side, a.z + tz * d + nz * offset * side, tx, tz, nx * side, nz * side);
      d += spacing;
    }
    carry = d - len;
  }
}

export function polygonArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j].x * ring[i].z - ring[i].x * ring[j].z;
  }
  return Math.abs(a) * 0.5;
}

export { pointInRing };
