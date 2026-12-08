import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { getAOILocalBounds, latLonToLocal } from '../gis/projection.js';
import { ZONA1_HERO_IDS } from './exclusions.js';

const GIK_ID_SET = new Set(ZONA1_HERO_IDS.gik);
const KAGAMA_ID_SET = new Set(ZONA1_HERO_IDS.wismaKagama);
const PANTI_ID_SET = new Set(ZONA1_HERO_IDS.pantiRapih);

// Major modern multi-story wings of RS Panti Rapih (Borromeus, Carolus/Central, NW 5-story wing, South Medical Towers)
const PANTI_MODERN_HEIGHTS = new Map([
  ['w410430102', 20.4], // Gedung Rawat Jalan Terpadu Borromeus (main east medical center)
  ['w362134621', 18.8], // Central multi-story inpatient block
  ['r8338672', 18.0],   // Northwest 5-story courtyard medical block facing Bundaran
  ['w410430104', 17.2], // Borromeus east wing
  ['w362134616', 15.2], // South central modern wing
  ['w410430110', 14.6], // Borromeus north podium wing
  ['w362134620', 14.2], // Southeast modern medical block
  ['w410430106', 13.4], // North Colombo outpatient wing west
  ['w410430105', 13.2], // North Colombo outpatient wing east
]);

// Frontage hospital buildings receiving a tasteful clinical red cross accent on their public facade
const PANTI_CROSS_TARGETS = new Set([
  'w783799127', // Historic main "RS Panti Rapih" north entrance building
  'r8338672',   // Northwest wing facing Bundaran UGM / Jl. Cik Di Tiro
  'w410430106', // North Borromeus frontage facing Jl. Colombo
]);

// -----------------------------------------------------------------------------
// 2D POLYGON & GEOMETRY UTILITIES (STRICTLY FOOTPRINT-DRIVEN)
// -----------------------------------------------------------------------------

function signedAreaUV(pts) {
  let area = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    // (u, v) = (x, -z)
    area += a.x * -b.z - b.x * -a.z;
  }
  return area * 0.5;
}

function projectRingClean(ring, wantCCW = true) {
  if (!ring || ring.length < 4) return null;
  const raw = [];
  for (let i = 0; i < ring.length - 1; i++) {
    const p = latLonToLocal(ring[i][1], ring[i][0]);
    const prev = raw[raw.length - 1];
    if (!prev || (p.x - prev.x) ** 2 + (p.z - prev.z) ** 2 > 0.0025) {
      raw.push(p);
    }
  }
  if (raw.length > 2) {
    const first = raw[0];
    const last = raw[raw.length - 1];
    if ((first.x - last.x) ** 2 + (first.z - last.z) ** 2 <= 0.0025) {
      raw.pop();
    }
  }
  if (raw.length < 3) return null;

  const isCCW = signedAreaUV(raw) > 0;
  if (isCCW !== wantCCW) raw.reverse();
  return raw;
}

function computePolyBounds(pts) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let sx = 0;
  let sz = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
    sx += p.x;
    sz += p.z;
  }
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    cx: sx / pts.length,
    cz: sz / pts.length,
    area: Math.abs(signedAreaUV(pts)),
  };
}

function pointInRing(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const zi = poly[i].z;
    const xj = poly[j].x;
    const zj = poly[j].z;
    const intersect =
      zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInFootprint(x, z, outer, holes) {
  if (!pointInRing(x, z, outer)) return false;
  for (let h = 0; h < holes.length; h++) {
    if (pointInRing(x, z, holes[h])) return false;
  }
  return true;
}

function distToSegment(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  if (l2 < 1e-8) return Math.hypot(px - ax, pz - az);
  let t = ((px - ax) * dx + (pz - az) * dz) / l2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function distToRing(px, pz, ring) {
  let best = Infinity;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const d = distToSegment(px, pz, a.x, a.z, b.x, b.z);
    if (d < best) best = d;
  }
  return best;
}

function distToFootprintBoundary(px, pz, outer, holes) {
  let d = distToRing(px, pz, outer);
  for (let h = 0; h < holes.length; h++) {
    const dh = distToRing(px, pz, holes[h]);
    if (dh < d) d = dh;
  }
  return d;
}

/**
 * Densifies a polygon ring by inserting collinear vertices along edges > maxSegLen.
 * Preserves 100.0% of the exact OSM polygon boundary shape.
 */
function densifyRing(ring, maxSegLen) {
  const out = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    out.push(a);
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len > maxSegLen) {
      const steps = Math.ceil(len / maxSegLen);
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        out.push({
          x: a.x + (b.x - a.x) * t,
          z: a.z + (b.z - a.z) * t,
        });
      }
    }
  }
  return out;
}

function ringsToShape(outer, holes) {
  const shape = new THREE.Shape();
  shape.moveTo(outer[0].x, -outer[0].z);
  for (let i = 1; i < outer.length; i++) {
    shape.lineTo(outer[i].x, -outer[i].z);
  }
  shape.closePath();

  for (let h = 0; h < holes.length; h++) {
    const hr = holes[h];
    if (!hr || hr.length < 3) continue;
    const path = new THREE.Path();
    path.moveTo(hr[0].x, -hr[0].z);
    for (let i = 1; i < hr.length; i++) {
      path.lineTo(hr[i].x, -hr[i].z);
    }
    path.closePath();
    shape.holes.push(path);
  }
  return shape;
}

/**
 * Triangulates a footprint (outer + holes) in 2D and recursively bisects the longest
 * triangle edge until all triangle edges <= maxEdgeLen, returning an array of 2D triangles
 * [[p0, p1, p2], ...] with CCW winding in (x, -z) -> +Y normal in 3D (x, y, z).
 */
function triangulateSubdivided(outer, holes, maxEdgeLen, maxPasses = 7) {
  const contourUV = outer.map((p) => new THREE.Vector2(p.x, -p.z));
  const holesUV = holes.map((hr) => hr.map((p) => new THREE.Vector2(p.x, -p.z)));
  const rawTris = THREE.ShapeUtils.triangulateShape(contourUV, holesUV);

  const allPts = [...outer];
  for (let h = 0; h < holes.length; h++) {
    allPts.push(...holes[h]);
  }

  let tris = rawTris.map(([i0, i1, i2]) => [allPts[i0], allPts[i1], allPts[i2]]);
  const maxL2 = maxEdgeLen * maxEdgeLen;

  for (let pass = 0; pass < maxPasses; pass++) {
    let splitAny = false;
    const next = [];
    for (let t = 0; t < tris.length; t++) {
      const [a, b, c] = tris[t];
      const dab = (b.x - a.x) ** 2 + (b.z - a.z) ** 2;
      const dbc = (c.x - b.x) ** 2 + (c.z - b.z) ** 2;
      const dca = (a.x - c.x) ** 2 + (a.z - c.z) ** 2;

      if (dab <= maxL2 && dbc <= maxL2 && dca <= maxL2) {
        next.push(tris[t]);
        continue;
      }

      splitAny = true;
      if (dab >= dbc && dab >= dca) {
        const m = { x: (a.x + b.x) * 0.5, z: (a.z + b.z) * 0.5 };
        next.push([a, m, c], [m, b, c]);
      } else if (dbc >= dab && dbc >= dca) {
        const m = { x: (b.x + c.x) * 0.5, z: (b.z + c.z) * 0.5 };
        next.push([b, m, a], [m, c, a]);
      } else {
        const m = { x: (c.x + a.x) * 0.5, z: (c.z + a.z) * 0.5 };
        next.push([c, m, b], [m, a, b]);
      }
    }
    tris = next;
    if (!splitAny) break;
  }

  return tris;
}

// -----------------------------------------------------------------------------
// BUFFER PACKING & AOI CLAMPING HELPERS
// -----------------------------------------------------------------------------

function createCollector(aoi) {
  const solidParts = [];
  const glassParts = [];
  const nightParts = [];
  let clampedCount = 0;

  function clampGeomToAOI(g) {
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let z = pos.getZ(i);
      if (x < aoi.minX) {
        x = aoi.minX;
        clampedCount++;
      } else if (x > aoi.maxX) {
        x = aoi.maxX;
        clampedCount++;
      }
      if (z < aoi.minZ) {
        z = aoi.minZ;
        clampedCount++;
      } else if (z > aoi.maxZ) {
        z = aoi.maxZ;
        clampedCount++;
      }
      pos.setX(i, x);
      pos.setZ(i, z);
    }
  }

  function normalizeColored(geom, hex) {
    const g = geom.index ? geom.toNonIndexed() : geom;
    if (geom.index) geom.dispose();
    if (g.attributes.uv) g.deleteAttribute('uv');
    clampGeomToAOI(g);
    if (!g.attributes.normal) g.computeVertexNormals();

    if (hex !== null) {
      const c = new THREE.Color(hex);
      const count = g.attributes.position.count;
      const colors = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        const i3 = i * 3;
        colors[i3] = c.r;
        colors[i3 + 1] = c.g;
        colors[i3 + 2] = c.b;
      }
      g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }
    return g;
  }

  function normalizeUncolored(geom) {
    const g = geom.index ? geom.toNonIndexed() : geom;
    if (geom.index) geom.dispose();
    if (g.attributes.uv) g.deleteAttribute('uv');
    if (g.attributes.color) g.deleteAttribute('color');
    clampGeomToAOI(g);
    if (!g.attributes.normal) g.computeVertexNormals();
    return g;
  }

  return {
    solidParts,
    glassParts,
    nightParts,
    get clampedCount() {
      return clampedCount;
    },
    pushSolid(geom, hex) {
      solidParts.push(normalizeColored(geom, hex));
    },
    pushSolidPrecolored(geom) {
      solidParts.push(normalizeColored(geom, null));
    },
    pushGlass(geom, hex) {
      glassParts.push(normalizeColored(geom, hex));
    },
    pushNight(geom) {
      nightParts.push(normalizeUncolored(geom));
    },
  };
}

/**
 * Builds a custom non-indexed triangle soup BufferGeometry from flat [x,y,z,...] and optional per-triangle colors.
 */
function buildTriSoupGeometry(positions, triColors = null) {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (triColors) {
    geom.setAttribute('color', new THREE.Float32BufferAttribute(triColors, 3));
  }
  geom.computeVertexNormals();
  return geom;
}

function pushQuad(posArr, colArr, v0, v1, v2, v3, colorObj = null) {
  // Tri 1: v0, v1, v2; Tri 2: v0, v2, v3
  posArr.push(
    v0.x, v0.y, v0.z,
    v1.x, v1.y, v1.z,
    v2.x, v2.y, v2.z,
    v0.x, v0.y, v0.z,
    v2.x, v2.y, v2.z,
    v3.x, v3.y, v3.z
  );
  if (colArr && colorObj) {
    for (let k = 0; k < 6; k++) {
      colArr.push(colorObj.r, colorObj.g, colorObj.b);
    }
  }
}

function pushTri(posArr, colArr, v0, v1, v2, colorObj = null) {
  posArr.push(v0.x, v0.y, v0.z, v1.x, v1.y, v1.z, v2.x, v2.y, v2.z);
  if (colArr && colorObj) {
    for (let k = 0; k < 3; k++) {
      colArr.push(colorObj.r, colorObj.g, colorObj.b);
    }
  }
}

function extrudeFootprintSlab(shape, yBottom, thickness) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: false,
    steps: 1,
  });
  g.rotateX(-Math.PI / 2);
  g.translate(0, yBottom, 0);
  return g;
}

function hash01(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

/**
 * Checks whether an edge midpoint faces directly into an adjacent sibling footprint
 * (party wall), so we skip placing recessed glass / night windows inside shared walls.
 */
function isSharedPartyEdge(ax, az, bx, bz, outX, outZ, selfId, siblings) {
  const mx = (ax + bx) * 0.5 + outX * 0.42;
  const mz = (az + bz) * 0.5 + outZ * 0.42;
  for (let i = 0; i < siblings.length; i++) {
    const s = siblings[i];
    if (s.id === selfId) continue;
    if (
      mx < s.bounds.minX - 0.5 ||
      mx > s.bounds.maxX + 0.5 ||
      mz < s.bounds.minZ - 0.5 ||
      mz > s.bounds.maxZ + 0.5
    ) {
      continue;
    }
    if (pointInFootprint(mx, mz, s.outer, s.holes)) return true;
  }
  return false;
}

/**
 * Builds an analytical 4-plane hipped / Javanese Limasan terracotta roof (+ ridge beam & eave fascia)
 * directly from a 4-vertex CCW convex OSM quad [p0, p1, p2, p3].
 */
function buildQuadLimasanRoof(
  collector,
  quad,
  eaveY,
  roofRise,
  overhang,
  roofHex,
  ridgeHex,
  fasciaHex,
  twoTier = false
) {
  // Compute outward edge normals for each of the 4 quad edges
  const norms = [];
  const lens = [];
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    lens.push(len);
    norms.push({ x: -dz / len, z: dx / len });
  }

  // Offset each corner outward along miter of adjacent edge normals
  const eavePts = [];
  for (let i = 0; i < 4; i++) {
    const nPrev = norms[(i + 3) % 4];
    const nCurr = norms[i];
    let mx = nPrev.x + nCurr.x;
    let mz = nPrev.z + nCurr.z;
    const dot = mx * nCurr.x + mz * nCurr.z;
    const scale = dot > 0.35 ? overhang / dot : overhang;
    eavePts.push({
      x: quad[i].x + mx * scale,
      z: quad[i].z + mz * scale,
    });
  }

  const pos = [];
  const col = [];
  const cFascia = new THREE.Color(fasciaHex);
  const cRoof = new THREE.Color(roofHex);
  const cRidge = new THREE.Color(ridgeHex);
  const fasciaH = 0.24;

  // Thin crisp eave fascia band + underside soffit ring
  for (let i = 0; i < 4; i++) {
    const a = eavePts[i];
    const b = eavePts[(i + 1) % 4];
    const qa = quad[i];
    const qb = quad[(i + 1) % 4];
    pushQuad(
      pos,
      col,
      { x: a.x, y: eaveY - fasciaH, z: a.z },
      { x: b.x, y: eaveY - fasciaH, z: b.z },
      { x: b.x, y: eaveY, z: b.z },
      { x: a.x, y: eaveY, z: a.z },
      cFascia
    );
    // Soffit underside
    pushQuad(
      pos,
      col,
      { x: b.x, y: eaveY - fasciaH, z: b.z },
      { x: a.x, y: eaveY - fasciaH, z: a.z },
      { x: qa.x, y: eaveY - fasciaH, z: qa.z },
      { x: qb.x, y: eaveY - fasciaH, z: qb.z },
      cFascia
    );
  }

  // Determine principal axis: pair (e0+e2) vs pair (e1+e3)
  const pair02 = lens[0] + lens[2];
  const pair13 = lens[1] + lens[3];
  const p = pair02 >= pair13 ? eavePts : [eavePts[1], eavePts[2], eavePts[3], eavePts[0]];

  // p[0]->p[1] and p[2]->p[3] are the two longer edges; p[1]->p[2] and p[3]->p[0] are short ends
  const longLen = 0.5 * (Math.hypot(p[1].x - p[0].x, p[1].z - p[0].z) + Math.hypot(p[3].x - p[2].x, p[3].z - p[2].z));
  const shortLen = 0.5 * (Math.hypot(p[2].x - p[1].x, p[2].z - p[1].z) + Math.hypot(p[0].x - p[3].x, p[0].z - p[3].z));

  const midWest = { x: (p[0].x + p[3].x) * 0.5, z: (p[0].z + p[3].z) * 0.5 };
  const midEast = { x: (p[1].x + p[2].x) * 0.5, z: (p[1].z + p[2].z) * 0.5 };
  const insetFrac = Math.min(0.44, (shortLen * 0.48) / Math.max(longLen, 0.1));

  if (!twoTier) {
    const r0 = {
      x: midWest.x + (midEast.x - midWest.x) * insetFrac,
      y: eaveY + roofRise,
      z: midWest.z + (midEast.z - midWest.z) * insetFrac,
    };
    const r1 = {
      x: midEast.x - (midEast.x - midWest.x) * insetFrac,
      y: eaveY + roofRise,
      z: midEast.z - (midEast.z - midWest.z) * insetFrac,
    };

    const e0 = { x: p[0].x, y: eaveY, z: p[0].z };
    const e1 = { x: p[1].x, y: eaveY, z: p[1].z };
    const e2 = { x: p[2].x, y: eaveY, z: p[2].z };
    const e3 = { x: p[3].x, y: eaveY, z: p[3].z };

    pushQuad(pos, col, e0, e1, r1, r0, cRoof);
    pushTri(pos, col, e1, e2, r1, cRoof);
    pushQuad(pos, col, e2, e3, r0, r1, cRoof);
    pushTri(pos, col, e3, e0, r0, cRoof);

    // Subtle raised terracotta ridge cap beam (bubungan)
    const rDx = r1.x - r0.x;
    const rDz = r1.z - r0.z;
    const rLen = Math.hypot(rDx, rDz);
    if (rLen > 0.4) {
      const cap = new THREE.BoxGeometry(rLen + 0.35, 0.24, 0.36);
      cap.rotateY(-Math.atan2(rDz, rDx));
      cap.translate((r0.x + r1.x) * 0.5, eaveY + roofRise + 0.08, (r0.z + r1.z) * 0.5);
      collector.pushSolid(cap, ridgeHex);
    }
  } else {
    // Two-tier Javanese Limasan-Joglo roof (lower penanggap skirt + teak collar + steep upper limasan crown)
    const cx = (p[0].x + p[1].x + p[2].x + p[3].x) * 0.25;
    const cz = (p[0].z + p[1].z + p[2].z + p[3].z) * 0.25;
    const midScale = 0.54;
    const lowerTopY = eaveY + roofRise * 0.42;
    const stepTopY = lowerTopY + 0.45;
    const crownY = eaveY + roofRise;

    const mPts = p.map((pt) => ({
      x: cx + (pt.x - cx) * midScale,
      y: lowerTopY,
      z: cz + (pt.z - cz) * midScale,
    }));
    const uPts = p.map((pt) => ({
      x: cx + (pt.x - cx) * (midScale * 0.94),
      y: stepTopY,
      z: cz + (pt.z - cz) * (midScale * 0.94),
    }));

    const cTeak = new THREE.Color(0x7c4d2b);
    for (let i = 0; i < 4; i++) {
      const ni = (i + 1) % 4;
      pushQuad(
        pos,
        col,
        { x: p[i].x, y: eaveY, z: p[i].z },
        { x: p[ni].x, y: eaveY, z: p[ni].z },
        mPts[ni],
        mPts[i],
        cRoof
      );
      // Warm teak clerestory collar step
      pushQuad(pos, col, mPts[i], mPts[ni], uPts[ni], uPts[i], cTeak);
    }

    const uWest = { x: (uPts[0].x + uPts[3].x) * 0.5, z: (uPts[0].z + uPts[3].z) * 0.5 };
    const uEast = { x: (uPts[1].x + uPts[2].x) * 0.5, z: (uPts[1].z + uPts[2].z) * 0.5 };
    const crownInset = Math.min(0.40, insetFrac * 1.05);
    const r0 = {
      x: uWest.x + (uEast.x - uWest.x) * crownInset,
      y: crownY,
      z: uWest.z + (uEast.z - uWest.z) * crownInset,
    };
    const r1 = {
      x: uEast.x - (uEast.x - uWest.x) * crownInset,
      y: crownY,
      z: uEast.z - (uEast.z - uWest.z) * crownInset,
    };

    const cUpper = new THREE.Color(ridgeHex).lerp(cRoof, 0.55);
    pushQuad(pos, col, uPts[0], uPts[1], r1, r0, cUpper);
    pushTri(pos, col, uPts[1], uPts[2], r1, cUpper);
    pushQuad(pos, col, uPts[2], uPts[3], r0, r1, cUpper);
    pushTri(pos, col, uPts[3], uPts[0], r0, cUpper);

    const rDx = r1.x - r0.x;
    const rDz = r1.z - r0.z;
    const rLen = Math.hypot(rDx, rDz);
    if (rLen > 0.4) {
      const cap = new THREE.BoxGeometry(rLen + 0.45, 0.28, 0.42);
      cap.rotateY(-Math.atan2(rDz, rDx));
      cap.translate((r0.x + r1.x) * 0.5, crownY + 0.10, (r0.z + r1.z) * 0.5);
      collector.pushSolid(cap, ridgeHex);
    }
  }

  collector.pushSolidPrecolored(buildTriSoupGeometry(pos, col));
}

/**
 * Builds a clean multi-wing pitched terracotta roof over ANY arbitrary concave or multi-hole
 * OSM polygon using exact boundary-distance height field over subdivided footprint triangles.
 */
function buildPolygonDistancePitchedRoof(
  collector,
  outer,
  holes,
  eaveY,
  pitchSlope,
  maxRise,
  roofHex,
  eaveTrimHex
) {
  const denseOuter = densifyRing(outer, 6.2);
  const denseHoles = holes.map((hr) => densifyRing(hr, 6.2));
  const tris = triangulateSubdivided(denseOuter, denseHoles, 6.8, 5);

  const baseColor = new THREE.Color(roofHex);
  const peakColor = new THREE.Color(roofHex).offsetHSL(0, 0.02, 0.035);
  const tmpColor = new THREE.Color();

  const distCache = new Map();
  const evalRise = (pt) => {
    const key = `${Math.round(pt.x * 20)},${Math.round(pt.z * 20)}`;
    let v = distCache.get(key);
    if (v === undefined) {
      v = Math.min(maxRise, distToFootprintBoundary(pt.x, pt.z, outer, holes) * pitchSlope);
      distCache.set(key, v);
    }
    return v;
  };

  const pos = [];
  const col = [];

  for (let i = 0; i < tris.length; i++) {
    const [a, b, c] = tris[i];
    const ha = evalRise(a);
    const hb = evalRise(b);
    const hc = evalRise(c);

    const tAvg = (ha + hb + hc) / (3 * Math.max(maxRise, 0.1));
    tmpColor.copy(baseColor).lerp(peakColor, tAvg);

    pushTri(
      pos,
      col,
      { x: a.x, y: eaveY + ha, z: a.z },
      { x: b.x, y: eaveY + hb, z: b.z },
      { x: c.x, y: eaveY + hc, z: c.z },
      tmpColor
    );
  }

  collector.pushSolidPrecolored(buildTriSoupGeometry(pos, col));

  // Crisp perimeter cornice/eave band strictly matching the footprint shape
  const shape = ringsToShape(outer, holes);
  const cornice = extrudeFootprintSlab(shape, eaveY - 0.24, 0.26);
  collector.pushSolid(cornice, eaveTrimHex);
}

// =============================================================================
// 1. GIK UGM (GELANGGANG INOVASI & KREATIVITAS) + JOGLO GIK
// =============================================================================

/**
 * Smooth architectural sloped/tiered green-roof elevation profile across GIK UGM (w1481205072).
 * - Southern Bundaran tip (z = +5.4 .. -55 m): rises gracefully from 7.2 m up to 10.6 m
 * - Central sweeping campus wings (z = -55 .. -275 m): 10.6 m .. 11.6 m with subtle western spine crown
 * - Northern Blk. J terraces (z = -275 .. -448 m): 11.6 m .. 12.5 m
 */
function gikRoofHeight(x, z) {
  let h = 10.7;
  if (z > -58) {
    // Sweeping sloped green lawn ramp descending toward Bundaran UGM
    const t = Math.max(0, Math.min(1, (5.5 - z) / 63.5));
    const smooth = t * t * (3 - 2 * t);
    h = 7.25 + smooth * 3.45;
  } else if (z > -270) {
    const u = (-58 - z) / 212;
    h = 10.7 + u * 0.85;
  } else {
    const v = Math.min(1, (-270 - z) / 178);
    h = 11.55 + v * 0.95;
  }
  // Subtle monumental architectural crown sloping gently down toward Jl. Pancasila park edge
  const crossCrown = Math.max(-0.35, Math.min(0.45, (-x - 15) * 0.008));
  return h + crossCrown;
}

function buildGIKMainComplex(collector, fp) {
  const { outer, holes } = fp;
  const shape = ringsToShape(outer, holes);

  // 1A. Ground stone colonnade plinth (y = 0.05 .. 0.52 m)
  collector.pushSolid(extrudeFootprintSlab(shape, 0.05, 0.47), 0xd4cfc5);

  // 1B. Sloped & Tiered Green Rooftop Park Deck strictly matching w1481205072 boundary
  const denseOuter = densifyRing(outer, 8.5);
  const denseHoles = holes.map((hr) => densifyRing(hr, 8.5));
  const roofTris = triangulateSubdivided(denseOuter, denseHoles, 14.0, 5);

  const roofPos = [];
  const roofCol = [];
  const cTurfRich = new THREE.Color(0x6b9652);
  const cTurfSun = new THREE.Color(0x82ab65);
  const cWalkway = new THREE.Color(0xcfc9bd);
  const tmpC = new THREE.Color();

  for (let i = 0; i < roofTris.length; i++) {
    const [a, b, c] = roofTris[i];
    const ya = gikRoofHeight(a.x, a.z) + 0.08;
    const yb = gikRoofHeight(b.x, b.z) + 0.08;
    const yc = gikRoofHeight(c.x, c.z) + 0.08;

    const mx = (a.x + b.x + c.x) / 3;
    const mz = (a.z + b.z + c.z) / 3;
    const dEdge = distToFootprintBoundary(mx, mz, outer, holes);

    // Concrete perimeter promenade walkway band (outer 2.6 m) framing lush terraced green lawn
    if (dEdge < 2.6) {
      tmpC.copy(cWalkway);
    } else {
      const band = 0.5 + 0.5 * Math.sin(mz * 0.055 + mx * 0.03);
      tmpC.copy(cTurfRich).lerp(cTurfSun, band);
    }

    pushTri(
      roofPos,
      roofCol,
      { x: a.x, y: ya, z: a.z },
      { x: b.x, y: yb, z: b.z },
      { x: c.x, y: yc, z: c.z },
      tmpC
    );
  }
  collector.pushSolidPrecolored(buildTriSoupGeometry(roofPos, roofCol));

  // 1C. Perimeter Monumental Facades:
  //     - Stepped warm-charcoal & cream cantilevered roof fascia + concrete rooftop parapet
  //     - Intermediate exposed concrete/cream horizontal floor slab band
  //     - Recessed dark-tinted reflective glass curtain walls
  //     - Monumental round warm-grey concrete colonnade pillars
  //     - Warm interior night-lit bays for Senja / Malam
  const wallSolidPos = [];
  const wallSolidCol = [];
  const glassPos = [];
  const glassCol = [];
  const nightPos = [];

  const cParapet = new THREE.Color(0xd7d1c6);
  const cCreamBand = new THREE.Color(0xe2dcd0);
  const cFasciaDark = new THREE.Color(0x3a3f47);
  const cMullion = new THREE.Color(0x28303a);
  const cDarkGlass = new THREE.Color(0x243242);
  const cUpperGlass = new THREE.Color(0x2c3e50);

  const n = denseOuter.length;
  for (let i = 0; i < n; i++) {
    const a = denseOuter[i];
    const b = denseOuter[(i + 1) % n];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.25) continue;

    const outX = -dz / len;
    const outZ = dx / len;
    const inX = -outX;
    const inZ = -outZ;

    const ha = gikRoofHeight(a.x, a.z);
    const hb = gikRoofHeight(b.x, b.z);

    // 1. Rooftop concrete parapet curb (flush at perimeter, 0.48 m tall, 0.42 m thick)
    const pTopA = ha + 0.48;
    const pTopB = hb + 0.48;
    const pw = 0.42;
    const ai = { x: a.x + inX * pw, z: a.z + inZ * pw };
    const bi = { x: b.x + inX * pw, z: b.z + inZ * pw };

    // Outer parapet face
    pushQuad(
      wallSolidPos,
      wallSolidCol,
      { x: a.x, y: ha, z: a.z },
      { x: b.x, y: hb, z: b.z },
      { x: b.x, y: pTopB, z: b.z },
      { x: a.x, y: pTopA, z: a.z },
      cParapet
    );
    // Parapet top cap
    pushQuad(
      wallSolidPos,
      wallSolidCol,
      { x: a.x, y: pTopA, z: a.z },
      { x: b.x, y: pTopB, z: b.z },
      { x: bi.x, y: pTopB, z: bi.z },
      { x: ai.x, y: pTopA, z: ai.z },
      cCreamBand
    );
    // Inner parapet face toward green roof
    pushQuad(
      wallSolidPos,
      wallSolidCol,
      { x: bi.x, y: hb, z: bi.z },
      { x: ai.x, y: ha, z: ai.z },
      { x: ai.x, y: pTopA, z: ai.z },
      { x: bi.x, y: pTopB, z: bi.z },
      cParapet
    );

    // 2. Deep stepped cantilevered charcoal/warm-grey roof overhang fascia (ha - 0.88 .. ha)
    const fBotA = ha - 0.88;
    const fBotB = hb - 0.88;
    pushQuad(
      wallSolidPos,
      wallSolidCol,
      { x: a.x, y: fBotA, z: a.z },
      { x: b.x, y: fBotB, z: b.z },
      { x: b.x, y: hb, z: b.z },
      { x: a.x, y: ha, z: a.z },
      cFasciaDark
    );

    // 3. Intermediate horizontal concrete/cream floor slab band (y = 4.35 .. 4.92 m)
    const midBot = 4.35;
    const midTop = 4.92;
    if (fBotA > midTop + 0.8 && fBotB > midTop + 0.8) {
      pushQuad(
        wallSolidPos,
        wallSolidCol,
        { x: a.x, y: midBot, z: a.z },
        { x: b.x, y: midBot, z: b.z },
        { x: b.x, y: midTop, z: b.z },
        { x: a.x, y: midTop, z: a.z },
        cCreamBand
      );
      // Thin dark reveal shadow trim beneath intermediate slab
      pushQuad(
        wallSolidPos,
        wallSolidCol,
        { x: a.x, y: midBot - 0.16, z: a.z },
        { x: b.x, y: midBot - 0.16, z: b.z },
        { x: b.x, y: midBot, z: b.z },
        { x: a.x, y: midBot, z: a.z },
        cFasciaDark
      );
    }

    // 4. Recessed dark-tinted reflective glass curtain wall (inset 0.65 m behind colonnade line)
    const rec = 0.65;
    const ga = { x: a.x + inX * rec, z: a.z + inZ * rec };
    const gb = { x: b.x + inX * rec, z: b.z + inZ * rec };

    // Soffit ceiling connecting outer fascia bottom to recessed glass top
    pushQuad(
      wallSolidPos,
      wallSolidCol,
      { x: b.x, y: fBotB, z: b.z },
      { x: a.x, y: fBotA, z: a.z },
      { x: ga.x, y: fBotA, z: ga.z },
      { x: gb.x, y: fBotB, z: gb.z },
      cFasciaDark
    );

    // Ground floor curtain wall (0.52 .. 4.20 m)
    const g1Top = Math.min(4.20, Math.min(fBotA, fBotB));
    if (g1Top > 0.7) {
      pushQuad(
        glassPos,
        glassCol,
        { x: ga.x, y: 0.52, z: ga.z },
        { x: gb.x, y: 0.52, z: gb.z },
        { x: gb.x, y: g1Top, z: gb.z },
        { x: ga.x, y: g1Top, z: ga.z },
        cDarkGlass
      );
    }

    // Upper floor curtain wall (4.92 .. fBot)
    if (fBotA > midTop + 0.5 && fBotB > midTop + 0.5) {
      pushQuad(
        glassPos,
        glassCol,
        { x: ga.x, y: midTop, z: ga.z },
        { x: gb.x, y: midTop, z: gb.z },
        { x: gb.x, y: fBotB, z: gb.z },
        { x: ga.x, y: fBotA, z: ga.z },
        cUpperGlass
      );
    }

    // 5. Monumental round exposed warm-grey concrete colonnade pillars & subtle night window bays
    if (len >= 3.2) {
      const mx = (a.x + b.x) * 0.5 + inX * 0.36;
      const mz = (a.z + b.z) * 0.5 + inZ * 0.36;
      const colTop = (fBotA + fBotB) * 0.5;
      const colH = colTop - 0.50;
      if (colH > 2.4 && i % 2 === 0) {
        const pillar = new THREE.CylinderGeometry(0.38, 0.42, colH, 8);
        pillar.translate(mx, 0.50 + colH * 0.5, mz);
        collector.pushSolid(pillar, 0x5c6066);
      }

      // Vertical dark aluminum curtain-wall mullion fin
      if (colH > 2.4) {
        const mul = new THREE.BoxGeometry(0.14, colH, 0.18);
        mul.rotateY(-Math.atan2(dz, dx));
        mul.translate((ga.x + gb.x) * 0.5, 0.50 + colH * 0.5, (ga.z + gb.z) * 0.5);
        collector.pushGlass(mul, cMullion.getHex());
      }

      // Subtle warm emissive night window strips (proud of recessed glass by 0.12 m)
      if (len >= 4.0 && (i * 7 + 3) % 3 !== 0) {
        const u0 = 0.16;
        const u1 = 0.84;
        const nOff = rec - 0.12;
        const wa = {
          x: a.x + dx * u0 + inX * nOff,
          z: a.z + dz * u0 + inZ * nOff,
        };
        const wb = {
          x: a.x + dx * u1 + inX * nOff,
          z: a.z + dz * u1 + inZ * nOff,
        };
        if (g1Top > 2.0) {
          pushQuad(
            nightPos,
            null,
            { x: wa.x, y: 1.05, z: wa.z },
            { x: wb.x, y: 1.05, z: wb.z },
            { x: wb.x, y: Math.min(3.85, g1Top - 0.25), z: wb.z },
            { x: wa.x, y: Math.min(3.85, g1Top - 0.25), z: wa.z }
          );
        }
        if ((i + 1) % 2 === 0 && fBotA > midTop + 1.8 && fBotB > midTop + 1.8) {
          const w2TopA = fBotA - 0.45;
          const w2TopB = fBotB - 0.45;
          pushQuad(
            nightPos,
            null,
            { x: wa.x, y: midTop + 0.42, z: wa.z },
            { x: wb.x, y: midTop + 0.42, z: wb.z },
            { x: wb.x, y: w2TopB, z: wb.z },
            { x: wa.x, y: w2TopA, z: wa.z }
          );
        }
      }
    }
  }

  if (wallSolidPos.length > 0) {
    collector.pushSolidPrecolored(buildTriSoupGeometry(wallSolidPos, wallSolidCol));
  }
  if (glassPos.length > 0) {
    collector.pushGlass(buildTriSoupGeometry(glassPos, glassCol), null);
  }
  if (nightPos.length > 0) {
    collector.pushNight(buildTriSoupGeometry(nightPos));
  }

  // 1D. Signature Southern Wing Faceted Cream Auditorium Hall Crown (Blk. H, Z = -132 .. -72)
  //     Strictly verified inside w1481205072 polygon before placement!
  const hallCenter = { x: -45.0, z: -104.0 };
  const hallYaw = 0.29; // Aligned with GIK southern wing spine
  const halfW = 10.2;
  const halfL = 26.5;
  const cosY = Math.cos(hallYaw);
  const sinY = Math.sin(hallYaw);
  const toWorld = (lx, lz) => ({
    x: hallCenter.x + lx * cosY - lz * sinY,
    z: hallCenter.z + lx * sinY + lz * cosY,
  });

  const hallQuad = [
    toWorld(-halfW, halfL),
    toWorld(halfW, halfL),
    toWorld(halfW, -halfL),
    toWorld(-halfW, -halfL),
  ];

  if (hallQuad.every((pt) => pointInFootprint(pt.x, pt.z, outer, holes))) {
    const baseY = 10.3;
    const eaveY = 12.6;
    const hallShape = ringsToShape(hallQuad, []);
    // Clerestory concrete base collar + dark clerestory glass strip
    collector.pushSolid(extrudeFootprintSlab(hallShape, baseY, 1.3), 0xdad4c8);
    collector.pushGlass(extrudeFootprintSlab(hallShape, baseY + 1.3, 1.0), 0x2c3e50);
    // Faceted warm-cream architectural pitched hall roof (matching satellite Photo 1)
    buildQuadLimasanRoof(
      collector,
      hallQuad,
      eaveY,
      3.1,
      0.45,
      0xe7e1d5,
      0xd2cbc0,
      0xc7c0b4,
      false
    );
  }

  // 1E. Central Wing Rooftop Skylight & Solar Louver Canopies (strictly verified inside w1481205072)
  for (let row = 0; row < 5; row++) {
    const sz = -208 - row * 7.2;
    const sx = 24.0;
    if (
      pointInFootprint(sx - 6, sz - 2, outer, holes) &&
      pointInFootprint(sx + 6, sz + 2, outer, holes)
    ) {
      const yDeck = gikRoofHeight(sx, sz);
      const panel = new THREE.BoxGeometry(11.2, 0.22, 3.8);
      panel.rotateY(-0.16);
      panel.translate(sx, yDeck + 0.34, sz);
      collector.pushGlass(panel, 0x2c3e50);
    }
  }
}

/**
 * GIK Western Upper Pavilion / Kompleks Kantin Block (w1481205073):
 * Interlocks cleanly above GIK's western terrace (y = 0.08 .. 13.7 m) with warm-grey concrete
 * fascia, horizontal louver bands, dark charcoal roof deck, and warm night-lit cafeteria glazing.
 */
function buildGIKWestPavilion(collector, fp) {
  const { outer, holes } = fp;
  const shape = ringsToShape(outer, holes);
  const topY = 13.75;

  // Base plinth & upper pavilion crown slab + dark-charcoal flat roof with concrete parapet
  collector.pushSolid(extrudeFootprintSlab(shape, 0.08, 0.48), 0xcfc9be);
  collector.pushGlass(extrudeFootprintSlab(shape, 0.56, 3.95), 0x243242);
  collector.pushSolid(extrudeFootprintSlab(shape, 4.51, 0.62), 0xdfd8cc);
  collector.pushGlass(extrudeFootprintSlab(shape, 5.13, 6.72), 0x2c3e50);
  collector.pushSolid(extrudeFootprintSlab(shape, 11.85, 1.35), 0x3c4149);
  collector.pushSolid(extrudeFootprintSlab(shape, 13.20, 0.55), 0xd8d2c6);

  // Subtle recessed dark charcoal roof membrane pad inside parapet
  const b = fp.bounds;
  const padW = (b.maxX - b.minX) * 0.62;
  const padD = (b.maxZ - b.minZ) * 0.62;
  if (
    pointInFootprint(b.cx - padW * 0.4, b.cz - padD * 0.4, outer, holes) &&
    pointInFootprint(b.cx + padW * 0.4, b.cz + padD * 0.4, outer, holes)
  ) {
    const deck = new THREE.BoxGeometry(padW, 0.14, padD);
    deck.rotateY(0.38);
    deck.translate(b.cx, topY + 0.05, b.cz);
    collector.pushSolid(deck, 0x2f343b);
  }

  // Night windows on outer western/northern perimeter faces
  const nightPos = [];
  for (let i = 0; i < outer.length; i++) {
    const a = outer[i];
    const p2 = outer[(i + 1) % outer.length];
    const dx = p2.x - a.x;
    const dz = p2.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 4.5) continue;
    const outX = -dz / len;
    const outZ = dx / len;
    const wa = { x: a.x + dx * 0.18 + outX * 0.12, z: a.z + dz * 0.18 + outZ * 0.12 };
    const wb = { x: a.x + dx * 0.82 + outX * 0.12, z: a.z + dz * 0.82 + outZ * 0.12 };
    pushQuad(
      nightPos,
      null,
      { x: wa.x, y: 12.15 - 5.9, z: wa.z },
      { x: wb.x, y: 12.15 - 5.9, z: wb.z },
      { x: wb.x, y: 11.35, z: wb.z },
      { x: wa.x, y: 11.35, z: wa.z }
    );
  }
  if (nightPos.length > 0) {
    collector.pushNight(buildTriSoupGeometry(nightPos));
  }
}

/**
 * Joglo GIK (w1435095708):
 * Authentic monumental Javanese Joglo pavilion fitted strictly to its 5-vertex OSM polygon:
 * - Stone pendopo plinth, perimeter stone/concrete columns & warm teak timber frieze band
 * - Three-tier stepped Javanese Joglo terracotta roof (Penanggap -> Penitih -> steep Brunjung peak)
 */
function buildJogloGIK(collector, fp) {
  const { outer, holes, bounds } = fp;
  const shape = ringsToShape(outer, holes);

  // 1. Stone pendopo floor plinth (y = 0.06 .. 0.62 m)
  collector.pushSolid(extrudeFootprintSlab(shape, 0.06, 0.56), 0xd2cdc3);

  // 2. Perimeter colonnade pillars, recessed community hall glazing, and warm teak timber frieze
  const dense = densifyRing(outer, 6.2);
  const solidPos = [];
  const solidCol = [];
  const glassPos = [];
  const glassCol = [];
  const nightPos = [];

  const cTeak = new THREE.Color(0x8e5a31);
  const cTeakDark = new THREE.Color(0x6e4322);
  const cHallGlass = new THREE.Color(0x243242);

  // Principal orientation from longest edge for central Joglo ridge bar
  let bestLen = 0;
  let axisX = 1;
  let axisZ = 0;
  for (let i = 0; i < outer.length; i++) {
    const a = outer[i];
    const b = outer[(i + 1) % outer.length];
    const l = Math.hypot(b.x - a.x, b.z - a.z);
    if (l > bestLen) {
      bestLen = l;
      axisX = (b.x - a.x) / l;
      axisZ = (b.z - a.z) / l;
    }
  }

  for (let i = 0; i < dense.length; i++) {
    const a = dense[i];
    const b = dense[(i + 1) % dense.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.3) continue;
    const outX = -dz / len;
    const outZ = dx / len;
    const inX = -outX;
    const inZ = -outZ;

    // Warm vertical-slat teak timber frieze under eaves (y = 3.55 .. 4.98 m, inset 0.35 m)
    const fa = { x: a.x + inX * 0.35, z: a.z + inZ * 0.35 };
    const fb = { x: b.x + inX * 0.35, z: b.z + inZ * 0.35 };
    pushQuad(
      solidPos,
      solidCol,
      { x: fa.x, y: 3.55, z: fa.z },
      { x: fb.x, y: 3.55, z: fb.z },
      { x: fb.x, y: 4.98, z: fb.z },
      { x: fa.x, y: 4.98, z: fa.z },
      i % 2 === 0 ? cTeak : cTeakDark
    );

    // Recessed community hall glass wall (inset 1.55 m, y = 0.62 .. 3.55 m)
    const ga = { x: a.x + inX * 1.55, z: a.z + inZ * 1.55 };
    const gb = { x: b.x + inX * 1.55, z: b.z + inZ * 1.55 };
    pushQuad(
      glassPos,
      glassCol,
      { x: ga.x, y: 0.62, z: ga.z },
      { x: gb.x, y: 0.62, z: gb.z },
      { x: gb.x, y: 3.55, z: gb.z },
      { x: ga.x, y: 3.55, z: ga.z },
      cHallGlass
    );

    // Warm Joglo hall lantern glow in Senja / Malam (0.12 m proud of recessed glass)
    if (i % 2 === 0 && len >= 3.5) {
      const wa = { x: ga.x + dx * 0.18 + outX * 0.12, z: ga.z + dz * 0.18 + outZ * 0.12 };
      const wb = { x: ga.x + dx * 0.82 + outX * 0.12, z: ga.z + dz * 0.82 + outZ * 0.12 };
      pushQuad(
        nightPos,
        null,
        { x: wa.x, y: 0.95, z: wa.z },
        { x: wb.x, y: 0.95, z: wb.z },
        { x: wb.x, y: 3.20, z: wb.z },
        { x: wa.x, y: 3.20, z: wa.z }
      );
    }

    // Perimeter stone-base + warm-timber saka columns along the colonnade
    const colX = a.x + inX * 0.62;
    const colZ = a.z + inZ * 0.62;
    const pedestal = new THREE.BoxGeometry(0.56, 1.15, 0.56);
    pedestal.translate(colX, 0.62 + 0.575, colZ);
    collector.pushSolid(pedestal, 0x8b8e93);

    const timberCol = new THREE.BoxGeometry(0.38, 3.25, 0.38);
    timberCol.translate(colX, 1.77 + 1.625, colZ);
    collector.pushSolid(timberCol, 0x7d4c27);
  }

  // 3. Stepped 3-Tier Javanese Joglo Terracotta Roof fitted strictly to outer polygon
  // Compute outward-offset eave ring (+0.55 m)
  const nO = outer.length;
  const eaveNorms = [];
  for (let i = 0; i < nO; i++) {
    const a = outer[i];
    const b = outer[(i + 1) % nO];
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    eaveNorms.push({ x: -(b.z - a.z) / l, z: (b.x - a.x) / l });
  }

  const cx = bounds.cx;
  const cz = bounds.cz;
  const eaveRing = [];
  for (let i = 0; i < nO; i++) {
    const np = eaveNorms[(i + nO - 1) % nO];
    const nc = eaveNorms[i];
    const mx = np.x + nc.x;
    const mz = np.z + nc.z;
    const dot = mx * nc.x + mz * nc.z;
    const sc = dot > 0.35 ? 0.55 / dot : 0.55;
    eaveRing.push({ x: outer[i].x + mx * sc, y: 4.95, z: outer[i].z + mz * sc });
  }

  const tier1Top = outer.map((p) => ({
    x: cx + (p.x - cx) * 0.54,
    y: 7.35,
    z: cz + (p.z - cz) * 0.54,
  }));
  const tier2Bot = outer.map((p) => ({
    x: cx + (p.x - cx) * 0.50,
    y: 7.82,
    z: cz + (p.z - cz) * 0.50,
  }));
  const tier2Top = outer.map((p) => ({
    x: cx + (p.x - cx) * 0.24,
    y: 10.35,
    z: cz + (p.z - cz) * 0.24,
  }));
  // Steep iconic central Brunjung crown converging to a compact Joglo apex ring
  const brunjungApex = outer.map((p) => ({
    x: cx + (p.x - cx) * 0.05 + axisX * ((p.x - cx) * axisX + (p.z - cz) * axisZ) * 0.08,
    y: 13.15,
    z: cz + (p.z - cz) * 0.05 + axisZ * ((p.x - cx) * axisX + (p.z - cz) * axisZ) * 0.08,
  }));

  const cTerra1 = new THREE.Color(0xb65939);
  const cTerra2 = new THREE.Color(0xc1613f);
  const cTerraCrown = new THREE.Color(0xa64b2e);

  for (let i = 0; i < nO; i++) {
    const ni = (i + 1) % nO;
    // Eave timber fascia
    pushQuad(
      solidPos,
      solidCol,
      { x: eaveRing[i].x, y: 4.72, z: eaveRing[i].z },
      { x: eaveRing[ni].x, y: 4.72, z: eaveRing[ni].z },
      eaveRing[ni],
      eaveRing[i],
      cTeakDark
    );
    // Tier 1: Penanggap wide lower terracotta slope
    pushQuad(solidPos, solidCol, eaveRing[i], eaveRing[ni], tier1Top[ni], tier1Top[i], cTerra1);
    // Teak timber step collar
    pushQuad(solidPos, solidCol, tier1Top[i], tier1Top[ni], tier2Bot[ni], tier2Bot[i], cTeakDark);
    // Tier 2: Penitih intermediate terracotta slope
    pushQuad(solidPos, solidCol, tier2Bot[i], tier2Bot[ni], tier2Top[ni], tier2Top[i], cTerra2);
    // Tier 3: Steep Brunjung Joglo crown
    pushQuad(
      solidPos,
      solidCol,
      tier2Top[i],
      tier2Top[ni],
      brunjungApex[ni],
      brunjungApex[i],
      cTerraCrown
    );
  }

  // Cap top of Brunjung Joglo ridge
  for (let i = 1; i < nO - 1; i++) {
    pushTri(solidPos, solidCol, brunjungApex[0], brunjungApex[i], brunjungApex[i + 1], cTerraCrown);
  }

  const ridgeCap = new THREE.BoxGeometry(4.4, 0.34, 0.56);
  ridgeCap.rotateY(-Math.atan2(axisZ, axisX));
  ridgeCap.translate(cx, 13.24, cz);
  collector.pushSolid(ridgeCap, 0x8f3e24);

  collector.pushSolidPrecolored(buildTriSoupGeometry(solidPos, solidCol));
  collector.pushGlass(buildTriSoupGeometry(glassPos, glassCol), null);
  if (nightPos.length > 0) {
    collector.pushNight(buildTriSoupGeometry(nightPos));
  }
}

// =============================================================================
// 2. WISMA KAGAMA (JAVANESE-MODERN HOSPITALITY COMPOUND)
// =============================================================================

function buildWismaKagamaBuilding(collector, fp, siblings, idx) {
  const { id, outer, holes } = fp;
  const shape = ringsToShape(outer, holes);

  const isNorthHotel = id === 'w189171595';
  const isMainPendopo = id === 'w121211661';
  const isSouthAnnex = id === 'w362692436' || id === 'w362692405';

  // Micro height offset prevents any coplanar overlap on shared annex party walls
  const micro = (idx % 4) * 0.03;
  const wallH = isNorthHotel
    ? 7.85 + micro
    : isMainPendopo
      ? 5.15 + micro
      : isSouthAnnex
        ? 5.35 + micro
        : 4.15 + micro;

  const roofRise = isNorthHotel
    ? 4.65
    : isMainPendopo
      ? 5.65
      : isSouthAnnex
        ? 3.15
        : 2.35;

  // 1. Stone foundation plinth + warm off-white/cream plaster walls
  collector.pushSolid(extrudeFootprintSlab(shape, 0.05, 0.42), 0xc7c2b8);
  collector.pushSolid(extrudeFootprintSlab(shape, 0.47, wallH - 0.47), 0xf3ede0);

  // Mid-level cream cornice molding on 2-story North Wisma Kagama hotel wing
  if (isNorthHotel) {
    collector.pushSolid(extrudeFootprintSlab(shape, 4.15, 0.28), 0xe1d8c7);
  }

  // 2. Subtle dark-bronze window bays, white verandah pilasters & warm hospitality night windows
  const dense = densifyRing(outer, 5.2);
  const glassPos = [];
  const glassCol = [];
  const nightPos = [];
  const cBronzeGlass = new THREE.Color(0x2c3e50);

  for (let i = 0; i < dense.length; i++) {
    const a = dense[i];
    const b = dense[(i + 1) % dense.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 2.2) continue;

    const outX = -dz / len;
    const outZ = dx / len;
    if (isSharedPartyEdge(a.x, a.z, b.x, b.z, outX, outZ, id, siblings)) continue;

    const u0 = 0.20;
    const u1 = 0.80;
    const ga = { x: a.x + dx * u0 + outX * 0.09, z: a.z + dz * u0 + outZ * 0.09 };
    const gb = { x: a.x + dx * u1 + outX * 0.09, z: a.z + dz * u1 + outZ * 0.09 };

    const winTop1 = isNorthHotel ? 3.72 : wallH - 0.65;
    if ((i + idx) % 2 === 0) {
      pushQuad(
        nightPos,
        null,
        { x: ga.x, y: 1.08, z: ga.z },
        { x: gb.x, y: 1.08, z: gb.z },
        { x: gb.x, y: winTop1, z: gb.z },
        { x: ga.x, y: winTop1, z: ga.z }
      );
    } else {
      pushQuad(
        glassPos,
        glassCol,
        { x: ga.x, y: 1.08, z: ga.z },
        { x: gb.x, y: 1.08, z: gb.z },
        { x: gb.x, y: winTop1, z: gb.z },
        { x: ga.x, y: winTop1, z: ga.z },
        cBronzeGlass
      );
    }

    if (isNorthHotel) {
      if ((i + 1) % 2 === 0) {
        pushQuad(
          nightPos,
          null,
          { x: ga.x, y: 4.68, z: ga.z },
          { x: gb.x, y: 4.68, z: gb.z },
          { x: gb.x, y: wallH - 0.58, z: gb.z },
          { x: ga.x, y: wallH - 0.58, z: ga.z }
        );
      } else {
        pushQuad(
          glassPos,
          glassCol,
          { x: ga.x, y: 4.68, z: ga.z },
          { x: gb.x, y: 4.68, z: gb.z },
          { x: gb.x, y: wallH - 0.58, z: gb.z },
          { x: ga.x, y: wallH - 0.58, z: ga.z },
          cBronzeGlass
        );
      }
    }

    // Crisp off-white verandah pilaster accents on main buildings
    if (isMainPendopo || isNorthHotel) {
      const col = new THREE.BoxGeometry(0.32, wallH - 0.55, 0.32);
      col.translate(a.x + outX * 0.08, 0.47 + (wallH - 0.55) * 0.5, a.z + outZ * 0.08);
      collector.pushSolid(col, 0xfaf7f0);
    }
  }

  // 3. Covered Drop-Off Porch / Porte-Cochère on the West frontage (facing Jl. Pancasila)
  if ((isMainPendopo || isNorthHotel) && outer.length === 4) {
    // Find the westernmost edge (outward normal pointing most strongly -X toward Jl. Pancasila)
    let westIdx = -1;
    let minOutX = 0;
    for (let i = 0; i < 4; i++) {
      const a = outer[i];
      const b = outer[(i + 1) % 4];
      const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const ox = -(b.z - a.z) / l;
      if (ox < minOutX) {
        minOutX = ox;
        westIdx = i;
      }
    }
    if (westIdx >= 0) {
      const a = outer[westIdx];
      const b = outer[(westIdx + 1) % 4];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const l = Math.hypot(dx, dz) || 1;
      const outX = -dz / l;
      const outZ = dx / l;
      const mx = (a.x + b.x) * 0.5 + outX * 2.1;
      const mz = (a.z + b.z) * 0.5 + outZ * 2.1;
      const yaw = -Math.atan2(dz, dx);

      // Porte-cochère canopy slab + terracotta trim + twin white porch columns
      const porchW = Math.min(9.6, l * 0.42);
      const canopy = new THREE.BoxGeometry(porchW, 0.32, 4.2);
      canopy.rotateY(yaw);
      canopy.translate(mx, 3.65, mz);
      collector.pushSolid(canopy, 0xf6f1e7);

      const canopyCrown = new THREE.BoxGeometry(porchW + 0.4, 0.28, 4.5);
      canopyCrown.rotateY(yaw);
      canopyCrown.translate(mx, 3.92, mz);
      collector.pushSolid(canopyCrown, 0xb95c3c);

      for (const s of [-0.38, 0.38]) {
        const px = (a.x + b.x) * 0.5 + dx * s + outX * 3.7;
        const pz = (a.z + b.z) * 0.5 + dz * s + outZ * 3.7;
        const pillar = new THREE.BoxGeometry(0.36, 3.5, 0.36);
        pillar.translate(px, 1.80, pz);
        collector.pushSolid(pillar, 0xfaf7f0);
      }
    }
  }

  if (glassPos.length > 0) {
    collector.pushGlass(buildTriSoupGeometry(glassPos, glassCol), null);
  }
  if (nightPos.length > 0) {
    collector.pushNight(buildTriSoupGeometry(nightPos));
  }

  // 4. Fitted Terracotta Hipped / Limasan Roof matching the exact 4-vertex OSM quad
  if (outer.length === 4) {
    buildQuadLimasanRoof(
      collector,
      outer,
      wallH,
      roofRise,
      isMainPendopo || isNorthHotel ? 0.62 : 0.38,
      0xbc5e3d,
      0x9d472b,
      0xefe8da,
      isMainPendopo || isNorthHotel
    );
  } else {
    buildPolygonDistancePitchedRoof(
      collector,
      outer,
      holes,
      wallH,
      0.56,
      roofRise,
      0xbc5e3d,
      0xefe8da
    );
  }
}

// =============================================================================
// 3. RS PANTI RAPIH (MODERN CLINICAL TOWERS & HERITAGE HOSPITAL WINGS)
// =============================================================================

function addHospitalCrossEmblem(collector, cx, cy, cz, outX, outZ) {
  const yaw = Math.atan2(outX, outZ);
  // Crisp white backing plaque
  const plaque = new THREE.BoxGeometry(2.15, 2.15, 0.12);
  plaque.rotateY(yaw);
  plaque.translate(cx + outX * 0.08, cy, cz + outZ * 0.08);
  collector.pushSolid(plaque, 0xf8fafc);

  // Clinical crimson vertical & horizontal cross bars
  const vBar = new THREE.BoxGeometry(0.52, 1.56, 0.16);
  vBar.rotateY(yaw);
  vBar.translate(cx + outX * 0.14, cy, cz + outZ * 0.14);
  collector.pushSolid(vBar, 0xc92a2a);

  const hBar = new THREE.BoxGeometry(1.56, 0.52, 0.16);
  hBar.rotateY(yaw);
  hBar.translate(cx + outX * 0.14, cy, cz + outZ * 0.14);
  collector.pushSolid(hBar, 0xc92a2a);
}

function buildPantiSkybridge(collector, fp) {
  const { outer, holes } = fp;
  const shape = ringsToShape(outer, holes);
  // Elevated enclosed hospital skybridge spanning y = 4.65 .. 7.75 m
  collector.pushSolid(extrudeFootprintSlab(shape, 4.65, 0.65), 0xf1f5f9);
  collector.pushGlass(extrudeFootprintSlab(shape, 5.30, 1.75), 0x3b5978);
  collector.pushSolid(extrudeFootprintSlab(shape, 7.05, 0.72), 0xf8fafc);
}

function buildPantiModernWing(collector, fp, siblings, height, idx) {
  const { id, outer, holes, bounds } = fp;
  const shape = ringsToShape(outer, holes);
  const h = height + (idx % 3) * 0.04;
  const levels = Math.max(3, Math.round(h / 3.6));
  const floorH = (h - 0.65) / levels;

  // 1. Flat roof cap slab (only 1 ShapeGeometry triangulation per building — zero hidden internal floor caps!)
  const roofCap = new THREE.ShapeGeometry(shape);
  roofCap.rotateX(-Math.PI / 2);
  roofCap.translate(0, h + 0.55, 0);
  collector.pushSolid(roofCap, 0xe2e8f0);

  // Build vertical perimeter & courtyard-hole bands directly as lightweight wall quads
  const solidWallPos = [];
  const solidWallCol = [];
  const curtainGlassPos = [];
  const curtainGlassCol = [];
  const cPlinth = new THREE.Color(0xdbe2ea);
  const cSpandrelA = new THREE.Color(0xf6f8fa);
  const cSpandrelB = new THREE.Color(0xeef2f6);
  const cParapet = new THREE.Color(0xe2e8f0);
  const cCurtain = new THREE.Color(0x35526e);

  const allRings = [outer, ...holes];
  for (let rIdx = 0; rIdx < allRings.length; rIdx++) {
    const ring = allRings[rIdx];
    const nr = ring.length;
    for (let i = 0; i < nr; i++) {
      // outer is CCW in (x,-z), holes are CW in (x,-z), so a->b always faces outward into open air/courtyard!
      const a = ring[i];
      const b = ring[(i + 1) % nr];
      pushQuad(
        solidWallPos,
        solidWallCol,
        { x: a.x, y: 0.05, z: a.z },
        { x: b.x, y: 0.05, z: b.z },
        { x: b.x, y: 0.65, z: b.z },
        { x: a.x, y: 0.65, z: a.z },
        cPlinth
      );
      for (let lv = 0; lv < levels; lv++) {
        const yBase = 0.65 + lv * floorH;
        const yGlassTop = yBase + floorH * 0.58;
        const ySpanTop = yBase + floorH;
        pushQuad(
          curtainGlassPos,
          curtainGlassCol,
          { x: a.x, y: yBase, z: a.z },
          { x: b.x, y: yBase, z: b.z },
          { x: b.x, y: yGlassTop, z: b.z },
          { x: a.x, y: yGlassTop, z: a.z },
          cCurtain
        );
        pushQuad(
          solidWallPos,
          solidWallCol,
          { x: a.x, y: yGlassTop, z: a.z },
          { x: b.x, y: yGlassTop, z: b.z },
          { x: b.x, y: ySpanTop, z: b.z },
          { x: a.x, y: ySpanTop, z: a.z },
          lv % 2 === 0 ? cSpandrelA : cSpandrelB
        );
      }
      pushQuad(
        solidWallPos,
        solidWallCol,
        { x: a.x, y: h, z: a.z },
        { x: b.x, y: h, z: b.z },
        { x: b.x, y: h + 0.55, z: b.z },
        { x: a.x, y: h + 0.55, z: a.z },
        cParapet
      );
    }
  }
  collector.pushSolidPrecolored(buildTriSoupGeometry(solidWallPos, solidWallCol));
  collector.pushGlass(buildTriSoupGeometry(curtainGlassPos, curtainGlassCol), null);

  // 2. Horizontal metallic sun-shading louver bands, white vertical facade piers & night windows
  const dense = densifyRing(outer, 6.4);
  const louverPos = [];
  const louverCol = [];
  const nightPos = [];
  const cLouver = new THREE.Color(0x9aa8b8);

  let bestFrontScore = -Infinity;
  let bestFrontMid = null;
  let bestFrontOut = null;

  for (let i = 0; i < dense.length; i++) {
    const a = dense[i];
    const b = dense[(i + 1) % dense.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 2.5) continue;

    const outX = -dz / len;
    const outZ = dx / len;
    if (isSharedPartyEdge(a.x, a.z, b.x, b.z, outX, outZ, id, siblings)) continue;

    // Track most prominent north/west-facing public frontage edge for red hospital cross emblem
    if (len >= 5.0) {
      const score = (-outZ * 1.2 - outX * 0.6) * Math.min(len, 14);
      if (score > bestFrontScore) {
        bestFrontScore = score;
        bestFrontMid = { x: (a.x + b.x) * 0.5, z: (a.z + b.z) * 0.5 };
        bestFrontOut = { x: outX, z: outZ };
      }
    }

    // Crisp white vertical structural pier
    if (i % 2 === 0) {
      const pier = new THREE.BoxGeometry(0.38, h - 0.6, 0.28);
      pier.translate(a.x + outX * 0.08, 0.65 + (h - 0.6) * 0.5, a.z + outZ * 0.08);
      collector.pushSolid(pier, 0xf8fafc);
    }

    for (let lv = 0; lv < levels; lv++) {
      const yBase = 0.65 + lv * floorH;
      const louverY = yBase + floorH * 0.55;
      // Projecting horizontal sun-shading aluminum louver fin (0.28 m deep)
      const la = { x: a.x + outX * 0.26, z: a.z + outZ * 0.26 };
      const lb = { x: b.x + outX * 0.26, z: b.z + outZ * 0.26 };
      pushQuad(
        louverPos,
        louverCol,
        { x: a.x, y: louverY, z: a.z },
        { x: b.x, y: louverY, z: b.z },
        { x: lb.x, y: louverY, z: lb.z },
        { x: la.x, y: louverY, z: la.z },
        cLouver
      );
      pushQuad(
        louverPos,
        louverCol,
        { x: la.x, y: louverY - 0.11, z: la.z },
        { x: lb.x, y: louverY - 0.11, z: lb.z },
        { x: lb.x, y: louverY, z: lb.z },
        { x: la.x, y: louverY, z: la.z },
        cLouver
      );

      // Soft clinical night window illumination on alternating bays (0.12 m proud of curtain wall)
      if ((i + lv + idx) % 3 !== 0 && len >= 3.2) {
        const wa = { x: a.x + dx * 0.16 + outX * 0.12, z: a.z + dz * 0.16 + outZ * 0.12 };
        const wb = { x: a.x + dx * 0.84 + outX * 0.12, z: a.z + dz * 0.84 + outZ * 0.12 };
        pushQuad(
          nightPos,
          null,
          { x: wa.x, y: yBase + 0.22, z: wa.z },
          { x: wb.x, y: yBase + 0.22, z: wb.z },
          { x: wb.x, y: yBase + floorH * 0.48, z: wb.z },
          { x: wa.x, y: yBase + floorH * 0.48, z: wa.z }
        );
      }
    }
  }

  if (louverPos.length > 0) {
    collector.pushGlass(buildTriSoupGeometry(louverPos, louverCol), null);
  }
  if (nightPos.length > 0) {
    collector.pushNight(buildTriSoupGeometry(nightPos));
  }

  // 3. Clean Flat-Roof Mechanical Penthouse strictly verified inside the footprint
  //    Sample candidate interior points to handle courtyard-hole buildings (like r8338672) cleanly
  let bestPt = null;
  let bestClearance = 0;
  const steps = 5;
  for (let gx = 1; gx < steps; gx++) {
    for (let gz = 1; gz < steps; gz++) {
      const tx = bounds.minX + ((bounds.maxX - bounds.minX) * gx) / steps;
      const tz = bounds.minZ + ((bounds.maxZ - bounds.minZ) * gz) / steps;
      if (!pointInFootprint(tx, tz, outer, holes)) continue;
      const clr = distToFootprintBoundary(tx, tz, outer, holes);
      if (clr > bestClearance) {
        bestClearance = clr;
        bestPt = { x: tx, z: tz };
      }
    }
  }

  if (bestPt && bestClearance >= 3.8) {
    const pw = Math.min(11.5, bestClearance * 1.35);
    const pd = Math.min(7.5, bestClearance * 1.05);
    const ph = 2.35;
    const pent = new THREE.BoxGeometry(pw, ph, pd);
    pent.translate(bestPt.x, h + 0.55 + ph * 0.5, bestPt.z);
    collector.pushSolid(pent, 0xd5dde6);

    const louverBox = new THREE.BoxGeometry(pw + 0.16, 0.75, pd * 0.68);
    louverBox.translate(bestPt.x, h + 0.55 + ph * 0.55, bestPt.z);
    collector.pushGlass(louverBox, 0x6e7f91);
  }

  // 4. Tasteful Red Hospital Cross & Crimson Accent Trim on main public frontages
  if (PANTI_CROSS_TARGETS.has(id) && bestFrontMid && bestFrontOut) {
    addHospitalCrossEmblem(
      collector,
      bestFrontMid.x,
      h - 1.55,
      bestFrontMid.z,
      bestFrontOut.x,
      bestFrontOut.z
    );
  }
}

function buildPantiHeritageWing(collector, fp, siblings, idx) {
  const { id, outer, holes, bounds } = fp;
  const shape = ringsToShape(outer, holes);

  const isMainHeritageFront = id === 'w783799127'; // Named "RS Panti Rapih" historic frontage
  const area = bounds.area;
  const r = hash01(id);

  const wallH = isMainHeritageFront
    ? 8.45
    : area > 850
      ? 7.45 + (idx % 3) * 0.04
      : area > 250
        ? 5.95 + r * 0.8
        : 4.55 + r * 0.7;

  const maxRise = isMainHeritageFront
    ? 3.45
    : area > 850
      ? 3.10
      : area > 250
        ? 2.45
        : 1.75;

  // 1. Cool stone plinth + clean white heritage hospital walls
  collector.pushSolid(extrudeFootprintSlab(shape, 0.05, 0.45), 0xcfd6de);
  collector.pushSolid(extrudeFootprintSlab(shape, 0.50, wallH - 0.50), 0xf6f6f2);

  if (wallH >= 7.0) {
    // Subtle heritage horizontal stringcourse band between 1st and 2nd stories
    collector.pushSolid(extrudeFootprintSlab(shape, 3.95, 0.24), 0xe2e6eb);
  }

  // 2. Blue-grey window bays & soft warm night hospital windows (skipping tiny utility sheds)
  if (area >= 65) {
    const dense = densifyRing(outer, 5.8);
    const glassPos = [];
    const glassCol = [];
    const nightPos = [];
    const cHospGlass = new THREE.Color(0x364f66);

    let northFrontMid = null;
    let northFrontOut = null;
    let bestNorthScore = -Infinity;

    for (let i = 0; i < dense.length; i++) {
      const a = dense[i];
      const b = dense[(i + 1) % dense.length];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 2.4) continue;

      const outX = -dz / len;
      const outZ = dx / len;
      if (isSharedPartyEdge(a.x, a.z, b.x, b.z, outX, outZ, id, siblings)) continue;

      if (isMainHeritageFront && len >= 5.0) {
        const score = -outZ * Math.min(len, 16);
        if (score > bestNorthScore) {
          bestNorthScore = score;
          northFrontMid = { x: (a.x + b.x) * 0.5, z: (a.z + b.z) * 0.5 };
          northFrontOut = { x: outX, z: outZ };
        }
      }

      const ga = { x: a.x + dx * 0.20 + outX * 0.09, z: a.z + dz * 0.20 + outZ * 0.09 };
      const gb = { x: a.x + dx * 0.80 + outX * 0.09, z: a.z + dz * 0.80 + outZ * 0.09 };
      const yTop1 = wallH >= 7.0 ? 3.55 : wallH - 0.65;

      if ((i + idx) % 3 === 0) {
        pushQuad(
          nightPos,
          null,
          { x: ga.x, y: 1.12, z: ga.z },
          { x: gb.x, y: 1.12, z: gb.z },
          { x: gb.x, y: yTop1, z: gb.z },
          { x: ga.x, y: yTop1, z: ga.z }
        );
      } else {
        pushQuad(
          glassPos,
          glassCol,
          { x: ga.x, y: 1.12, z: ga.z },
          { x: gb.x, y: 1.12, z: gb.z },
          { x: gb.x, y: yTop1, z: gb.z },
          { x: ga.x, y: yTop1, z: ga.z },
          cHospGlass
        );
      }

      if (wallH >= 7.0) {
        const yTop2 = wallH - 0.65;
        if ((i + idx + 1) % 3 === 0) {
          pushQuad(
            nightPos,
            null,
            { x: ga.x, y: 4.55, z: ga.z },
            { x: gb.x, y: 4.55, z: gb.z },
            { x: gb.x, y: yTop2, z: gb.z },
            { x: ga.x, y: yTop2, z: ga.z }
          );
        } else {
          pushQuad(
            glassPos,
            glassCol,
            { x: ga.x, y: 4.55, z: ga.z },
            { x: gb.x, y: 4.55, z: gb.z },
            { x: gb.x, y: yTop2, z: gb.z },
            { x: ga.x, y: yTop2, z: ga.z },
            cHospGlass
          );
        }
      }
    }

    if (glassPos.length > 0) {
      collector.pushGlass(buildTriSoupGeometry(glassPos, glassCol), null);
    }
    if (nightPos.length > 0) {
      collector.pushNight(buildTriSoupGeometry(nightPos));
    }

    // Tasteful red hospital cross + red entrance canopy accent on RS Panti Rapih main north frontage
    if (isMainHeritageFront && northFrontMid && northFrontOut) {
      addHospitalCrossEmblem(
        collector,
        northFrontMid.x,
        wallH - 1.45,
        northFrontMid.z,
        northFrontOut.x,
        northFrontOut.z
      );
      const yaw = Math.atan2(northFrontOut.x, northFrontOut.z);
      const canopy = new THREE.BoxGeometry(6.8, 0.28, 2.4);
      canopy.rotateY(yaw);
      canopy.translate(
        northFrontMid.x + northFrontOut.x * 1.15,
        3.85,
        northFrontMid.z + northFrontOut.z * 1.15
      );
      collector.pushSolid(canopy, 0xf8fafc);

      const redTrim = new THREE.BoxGeometry(6.9, 0.14, 2.46);
      redTrim.rotateY(yaw);
      redTrim.translate(
        northFrontMid.x + northFrontOut.x * 1.15,
        4.02,
        northFrontMid.z + northFrontOut.z * 1.15
      );
      collector.pushSolid(redTrim, 0xc92a2a);
    }
  }

  // 3. Muted Terracotta Pitched Roof strictly matching the OSM footprint
  if (outer.length === 4 && holes.length === 0) {
    buildQuadLimasanRoof(
      collector,
      outer,
      wallH,
      maxRise,
      0.32,
      0xb26249, // Muted heritage terracotta
      0x99503a,
      0xe9edf2,
      false
    );
  } else {
    buildPolygonDistancePitchedRoof(
      collector,
      outer,
      holes,
      wallH,
      0.52,
      maxRise,
      0xb26249,
      0xe9edf2
    );
  }
}

// =============================================================================
// MAIN ENTRYPOINT: ASSEMBLE & MERGE ALL 3 HERO COMPLEXES INTO 3 MESHES
// =============================================================================

export function createZona1Buildings(buildingsFC) {
  const aoi = getAOILocalBounds();
  const collector = createCollector(aoi);

  const gikFootprints = [];
  const kagamaFootprints = [];
  const pantiFootprints = [];

  for (const feat of buildingsFC?.features || []) {
    const id = feat.properties?.id;
    if (!id) continue;
    const isGik = GIK_ID_SET.has(id);
    const isKagama = !isGik && KAGAMA_ID_SET.has(id);
    const isPanti = !isGik && !isKagama && PANTI_ID_SET.has(id);
    if (!isGik && !isKagama && !isPanti) continue;

    const g = feat.geometry;
    if (!g) continue;
    const polyList =
      g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];

    for (const rings of polyList) {
      const outer = projectRingClean(rings[0], true);
      if (!outer) continue;
      const holes = [];
      for (let h = 1; h < rings.length; h++) {
        const hr = projectRingClean(rings[h], false);
        if (hr) holes.push(hr);
      }
      const record = {
        id,
        props: feat.properties,
        outer,
        holes,
        bounds: computePolyBounds(outer),
      };
      if (isGik) gikFootprints.push(record);
      else if (isKagama) kagamaFootprints.push(record);
      else if (isPanti) pantiFootprints.push(record);
    }
  }

  // 1. Build GIK UGM + Joglo GIK + West Pavilion (3 OSM polygons)
  for (let i = 0; i < gikFootprints.length; i++) {
    const fp = gikFootprints[i];
    if (fp.id === 'w1481205072') buildGIKMainComplex(collector, fp);
    else if (fp.id === 'w1435095708') buildJogloGIK(collector, fp);
    else if (fp.id === 'w1481205073') buildGIKWestPavilion(collector, fp);
  }

  // 2. Build Wisma Kagama Compound (8 OSM polygons)
  for (let i = 0; i < kagamaFootprints.length; i++) {
    buildWismaKagamaBuilding(collector, kagamaFootprints[i], kagamaFootprints, i);
  }

  // 3. Build RS Panti Rapih Complex within AOI (51 OSM polygons)
  for (let i = 0; i < pantiFootprints.length; i++) {
    const fp = pantiFootprints[i];
    if (fp.id === 'w362134423') {
      buildPantiSkybridge(collector, fp);
    } else if (PANTI_MODERN_HEIGHTS.has(fp.id)) {
      buildPantiModernWing(collector, fp, pantiFootprints, PANTI_MODERN_HEIGHTS.get(fp.id), i);
    } else {
      buildPantiHeritageWing(collector, fp, pantiFootprints, i);
    }
  }

  // Merge across ALL three complexes into 3 ultra-clean static meshes (<= 4 render calls total)
  const group = new THREE.Group();
  group.name = 'zona-1-hero-buildings';

  let meshCount = 0;

  // Mesh 1: Matte architectural walls, concrete, green roof, & terracotta roofs (castShadow: true)
  if (collector.solidParts.length > 0) {
    const mergedSolid = mergeGeometries(collector.solidParts, false);
    collector.solidParts.forEach((g) => g.dispose());

    const solidMesh = new THREE.Mesh(
      mergedSolid,
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.82,
        metalness: 0.05,
      })
    );
    solidMesh.name = 'zona1-hero-solid';
    solidMesh.castShadow = true;
    solidMesh.receiveShadow = true;
    group.add(solidMesh);
    meshCount++;
  }

  // Mesh 2: Reflective/tinted glass curtain walls & metallic sun-shading louvers (low roughness)
  if (collector.glassParts.length > 0) {
    const mergedGlass = mergeGeometries(collector.glassParts, false);
    collector.glassParts.forEach((g) => g.dispose());

    const glassMesh = new THREE.Mesh(
      mergedGlass,
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.3,
        metalness: 0.28,
      })
    );
    glassMesh.name = 'zona1-hero-glass';
    glassMesh.receiveShadow = true;
    group.add(glassMesh);
    meshCount++;
  }

  // Mesh 3: Subtle emissive night windows hooked into setNightFactor(factor)
  const nightWindowMat = new THREE.MeshStandardMaterial({
    color: 0x243242,
    emissive: new THREE.Color(0xffc773),
    emissiveIntensity: 0.0,
    roughness: 0.24,
    metalness: 0.35,
  });

  if (collector.nightParts.length > 0) {
    const mergedNight = mergeGeometries(collector.nightParts, false);
    collector.nightParts.forEach((g) => g.dispose());

    const nightMesh = new THREE.Mesh(mergedNight, nightWindowMat);
    nightMesh.name = 'zona1-hero-night-windows';
    group.add(nightMesh);
    meshCount++;
  }

  return {
    group,
    stats: {
      gikPolygons: gikFootprints.length,
      wismaKagamaPolygons: kagamaFootprints.length,
      pantiRapihPolygons: pantiFootprints.length,
      totalPolygons:
        gikFootprints.length + kagamaFootprints.length + pantiFootprints.length,
      meshesAdded: meshCount,
      clampedAOIVertices: collector.clampedCount,
    },
    setNightFactor(factor) {
      nightWindowMat.emissiveIntensity = factor * 1.65;
    },
  };
}
