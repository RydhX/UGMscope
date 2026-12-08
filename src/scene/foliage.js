import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { getAOILocalBounds, latLonToLocal } from '../gis/projection.js';
import {
  createBuildingIndex,
  createRng,
  createRoadIndex,
  isFreeSpot,
  pointInRing,
  polygonArea,
  projectRoads,
  walkPolyline,
} from './placement.js';

const TREE_ROADS = ['pancasila', 'kaliurang', 'cik di tiro', 'grafika'];
const MAX_ROAD_TREES = 320;
const MAX_LANDUSE_TREES = 560;
const MAX_LANDMARK_TREES = 70;
const TARGET_TOTAL_TREES = 1200;

// Landmark clusters (Bundaran perimeter, GIK, Wisma Kagama): centers/radii in local meters
const LANDMARK_RINGS = [
  { x: 0, z: 0, rMin: 29, rMax: 52, n: 26 }, // Bundaran perimeter
  { x: -20, z: -110, rMin: 0, rMax: 60, n: 18 }, // GIK forecourt / Pancasila edge
  { x: 60, z: -95, rMin: 0, rMax: 45, n: 16 }, // Wisma Kagama grounds
];

function paintGeometry(geom, bottomHex, topHex, y0, y1) {
  const g = geom.index ? geom.toNonIndexed() : geom;
  const pos = g.attributes.position;
  const cB = new THREE.Color(bottomHex);
  const cT = new THREE.Color(topHex);
  const tmp = new THREE.Color();
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const t = Math.min(1, Math.max(0, (pos.getY(i) - y0) / (y1 - y0)));
    tmp.copy(cB).lerp(cT, t);
    col[i * 3] = tmp.r;
    col[i * 3 + 1] = tmp.g;
    col[i * 3 + 2] = tmp.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  if (g.attributes.uv) g.deleteAttribute('uv');
  return g;
}

function buildTrunkGeometry() {
  const g = new THREE.CylinderGeometry(0.11, 0.2, 2.8, 5, 1);
  g.translate(0, 1.4, 0);
  return paintGeometry(g, 0x4a3a2c, 0x6b5640, 0, 2.8);
}

function buildCanopyGeometry() {
  const a = new THREE.IcosahedronGeometry(1.75, 0);
  a.scale(1, 0.86, 1);
  a.translate(0, 3.7, 0);
  const b = new THREE.IcosahedronGeometry(1.2, 0);
  b.translate(0.35, 5.0, 0.2);
  const c = new THREE.TetrahedronGeometry(1.0, 0);
  c.translate(-0.8, 4.4, -0.45);
  const pa = paintGeometry(a, 0x9fb88a, 0xd0e4b6, 2.4, 4.8);
  const pb = paintGeometry(b, 0xa9c494, 0xdcf0c0, 4.0, 6.2);
  const pc = paintGeometry(c, 0x95b080, 0xc6dcab, 3.4, 5.4);
  const merged = mergeGeometries([pa, pb, pc], false);
  pa.dispose();
  pb.dispose();
  pc.dispose();
  return merged;
}

/**
 * Wind sway: tiny vertex displacement injected via onBeforeCompile.
 * Weighted by local vertex height (position.y) and phase-shifted by instance world XZ.
 */
function injectWindSway(material, uTime, strength) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          float h = max(position.y, 0.0);
          float w = h * h * ${strength.toFixed(5)};
          #ifdef USE_INSTANCING
            vec2 wxz = vec2(instanceMatrix[3].x, instanceMatrix[3].z);
          #else
            vec2 wxz = vec2(0.0);
          #endif
          float ph = uTime * 1.55 + wxz.x * 0.045 + wxz.y * 0.037;
          transformed.x += (sin(ph) + 0.45 * sin(ph * 2.3 + 1.7)) * w;
          transformed.z += cos(ph * 0.83 + 0.6) * w * 0.7;
        }`
      );
  };
  material.customProgramCacheKey = () => 'ugm-wind-sway-' + strength;
}

/** Computes tree placements [{x,z,s}] avoiding roads and building footprints. */
export function computeTreePlacements({ roadsFC, landuseFC, buildingsFC }) {
  const roads = projectRoads(roadsFC);
  const ctx = {
    roadIndex: createRoadIndex(roads),
    buildingIndex: createBuildingIndex(buildingsFC),
  };
  const rng = createRng(20260807);
  const placed = [];
  const SPACING2 = 4.3 * 4.3;

  const tooClose = (x, z) => {
    for (let i = 0; i < placed.length; i++) {
      const dx = placed[i].x - x;
      const dz = placed[i].z - z;
      if (dx * dx + dz * dz < SPACING2) return true;
    }
    return false;
  };
  const tryPlace = (list, x, z) => {
    if (!isFreeSpot(x, z, ctx, 1.6, 2.4)) return false;
    if (tooClose(x, z)) return false;
    const p = { x, z, s: 0.8 + rng() * 0.6 };
    placed.push(p);
    list.push(p);
    return true;
  };

  // 1) Major road avenues (both sides, ~18 m spacing, jittered)
  const roadTrees = [];
  for (const r of roads) {
    if (!TREE_ROADS.some((n) => r.name.toLowerCase().includes(n))) continue;
    for (const side of [1, -1]) {
      walkPolyline(r.pts, 9 + rng() * 3, r.halfW + 3.2, side, rng() * 10, (x, z) => {
        tryPlace(roadTrees, x + (rng() - 0.5) * 1.6, z + (rng() - 0.5) * 1.6);
      });
    }
  }

  // 2) Landmark clusters
  const landmarkTrees = [];
  for (const c of LANDMARK_RINGS) {
    let made = 0;
    for (let tries = 0; tries < 400 && made < c.n; tries++) {
      const ang = rng() * Math.PI * 2;
      const rad = c.rMin + Math.sqrt(rng()) * (c.rMax - c.rMin);
      if (tryPlace(landmarkTrees, c.x + Math.cos(ang) * rad, c.z + Math.sin(ang) * rad)) made++;
    }
  }

  // 3) Park/grass landuse polygons
  const landuseCandidates = [];
  for (const feat of landuseFC?.features || []) {
    const t = feat.properties?.t;
    if (t !== 'park' && t !== 'grass') continue;
    const g = feat.geometry;
    const polys =
      g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    for (const rings of polys) {
      const ring = rings[0]?.map((c) => latLonToLocal(c[1], c[0]));
      if (!ring || ring.length < 4) continue;
      const area = polygonArea(ring);
      if (area < 250) continue;
      let minX = 1e9;
      let maxX = -1e9;
      let minZ = 1e9;
      let maxZ = -1e9;
      for (const p of ring) {
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minZ = Math.min(minZ, p.z);
        maxZ = Math.max(maxZ, p.z);
      }
      const want = Math.min(30, Math.max(2, Math.round(area / 380)));
      let got = 0;
      for (let tries = 0; tries < want * 14 && got < want; tries++) {
        const x = minX + rng() * (maxX - minX);
        const z = minZ + rng() * (maxZ - minZ);
        if (!pointInRing(x, z, ring)) continue;
        if (!isFreeSpot(x, z, ctx, 1.6, 2.4)) continue;
        landuseCandidates.push({ x, z, s: 0.8 + rng() * 0.6 });
        got++;
      }
    }
  }
  // Shuffle & cap landuse trees (spacing re-checked against everything placed so far)
  for (let i = landuseCandidates.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [landuseCandidates[i], landuseCandidates[j]] = [landuseCandidates[j], landuseCandidates[i]];
  }
  const landuseTrees = [];
  for (const c of landuseCandidates) {
    if (landuseTrees.length >= MAX_LANDUSE_TREES) break;
    if (tooClose(c.x, c.z)) continue;
    placed.push(c);
    landuseTrees.push(c);
  }

  const capped = (arr, max) => (arr.length > max ? arr.slice(0, max) : arr);
  const rt = capped(roadTrees, MAX_ROAD_TREES);
  const lm = capped(landmarkTrees, MAX_LANDMARK_TREES);

  // 4) Gap fill: tuck trees into open spots around campus & neighborhoods
  const gapTrees = [];
  const b = getAOILocalBounds();
  const need = TARGET_TOTAL_TREES - (rt.length + lm.length + landuseTrees.length);
  const maxTries = Math.max(0, need) * 40;
  for (let tries = 0; tries < maxTries && gapTrees.length < need; tries++) {
    const x = b.centerX + (rng() - 0.5) * b.width;
    const z = b.centerZ + (rng() - 0.5) * b.depth;
    // Slightly larger buffers than avenues so gap trees never crowd walls/roads
    if (!isFreeSpot(x, z, ctx, 2.2, 3.0)) continue;
    if (tooClose(x, z)) continue;
    const p = { x, z, s: 0.7 + rng() * 0.55 };
    placed.push(p);
    gapTrees.push(p);
  }
  return {
    all: [...rt, ...lm, ...landuseTrees, ...gapTrees],
    counts: { road: rt.length, landmark: lm.length, landuse: landuseTrees.length, gap: gapTrees.length },
  };
}

/**
 * Creates 2 InstancedMeshes (trunks + canopies) with GPU wind sway.
 */
export function createFoliage(data) {
  const { all, counts } = computeTreePlacements(data);
  const count = all.length;

  const uTime = { value: 0 };

  const trunkMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  const canopyMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.88,
    metalness: 0,
    flatShading: true,
  });
  injectWindSway(trunkMat, uTime, 0.0035);
  injectWindSway(canopyMat, uTime, 0.0105);

  const trunks = new THREE.InstancedMesh(buildTrunkGeometry(), trunkMat, count);
  const canopies = new THREE.InstancedMesh(buildCanopyGeometry(), canopyMat, count);
  trunks.name = 'foliage-trunks';
  canopies.name = 'foliage-canopies';
  trunks.frustumCulled = false;
  canopies.frustumCulled = false;
  // Shadow casting off to hold the <= 25 draw-call budget (shadow pass counts in renderer.info)
  canopies.castShadow = false;

  const rng = createRng(777);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const col = new THREE.Color();
  const tones = [0x285224, 0x35682c, 0x467c36, 0x1f421c, 0x53853b];

  for (let i = 0; i < count; i++) {
    const t = all[i];
    pos.set(t.x, 0.05, t.z);
    e.set(0, rng() * Math.PI * 2, 0);
    q.setFromEuler(e);
    const s = t.s;
    scl.set(s * (0.9 + rng() * 0.25), s * (0.85 + rng() * 0.35), s * (0.9 + rng() * 0.25));
    m.compose(pos, q, scl);
    trunks.setMatrixAt(i, m);
    canopies.setMatrixAt(i, m);

    col.setHex(tones[Math.floor(rng() * tones.length)]);
    col.offsetHSL((rng() - 0.5) * 0.03, 0, (rng() - 0.5) * 0.05);
    col.multiplyScalar(1.9); // canopy vertex colors are pale; instance tint carries the deep greens
    canopies.setColorAt(i, col);
    col.setHex(0xffffff).multiplyScalar(0.82 + rng() * 0.3);
    trunks.setColorAt(i, col);
  }
  trunks.instanceMatrix.needsUpdate = true;
  canopies.instanceMatrix.needsUpdate = true;
  if (trunks.instanceColor) trunks.instanceColor.needsUpdate = true;
  if (canopies.instanceColor) canopies.instanceColor.needsUpdate = true;

  const group = new THREE.Group();
  group.name = 'ugm-foliage';
  group.add(trunks, canopies);

  return {
    group,
    count,
    counts,
    drawCalls: 2,
    update(timeSeconds) {
      uTime.value = timeSeconds;
    },
  };
}
