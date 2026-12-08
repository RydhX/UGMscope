import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { getAOILocalBounds, latLonToLocal } from './projection.js';
import { isFootprintExcluded } from '../landmarks/exclusions.js';

const ROAD_STYLES = {
  trunk: { width: 12.0, y: 0.064, color: new THREE.Color(0x454b54) },
  primary: { width: 10.5, y: 0.058, color: new THREE.Color(0x4d535c) },
  primary_link: { width: 7.5, y: 0.054, color: new THREE.Color(0x50565f) },
  secondary: { width: 8.5, y: 0.049, color: new THREE.Color(0x565c66) },
  secondary_link: { width: 6.5, y: 0.046, color: new THREE.Color(0x5a606a) },
  tertiary: { width: 6.8, y: 0.042, color: new THREE.Color(0x626872) },
  tertiary_link: { width: 5.4, y: 0.039, color: new THREE.Color(0x666c76) },
  residential: { width: 4.8, y: 0.036, color: new THREE.Color(0x727780) },
  unclassified: { width: 4.8, y: 0.036, color: new THREE.Color(0x727780) },
  living_street: { width: 4.2, y: 0.034, color: new THREE.Color(0x747982) },
  service: { width: 3.3, y: 0.032, color: new THREE.Color(0x727780) },
  pedestrian: { width: 3.2, y: 0.030, color: new THREE.Color(0x9e988d) },
  footway: { width: 1.9, y: 0.028, color: new THREE.Color(0x9e988d) },
  cycleway: { width: 2.0, y: 0.028, color: new THREE.Color(0x9a958a) },
  path: { width: 1.7, y: 0.027, color: new THREE.Color(0xa19b90) },
  steps: { width: 1.8, y: 0.027, color: new THREE.Color(0x9c968b) },
};

const DEFAULT_ROAD_STYLE = { width: 4.0, y: 0.036, color: new THREE.Color(0x747982) };

const COLOR_PARK = new THREE.Color(0x3a6b35);
const COLOR_GRASS = new THREE.Color(0x4e7f42);
const COLOR_WATER = new THREE.Color(0x3e7494);

function applyUniformVertexColor(geom, color) {
  const count = geom.attributes.position.count;
  const colors = new Float32Array(count * 3);
  const r = color.r;
  const g = color.g;
  const b = color.b;
  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    colors[i3] = r;
    colors[i3 + 1] = g;
    colors[i3 + 2] = b;
  }
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  if (geom.attributes.uv) geom.deleteAttribute('uv');
  return geom;
}

const hexC = (arr) => arr.map((h) => new THREE.Color(h));
const LOW_ROOFS = hexC([0xa64b34, 0xb5583c, 0x8f3f2d, 0x9c523b, 0xa64b34, 0xb5583c, 0x8f3f2d, 0x6c737d]);
const LOW_WALLS = hexC([0xdcd6cb, 0xcfc8bc, 0xe3ddd2]);
const HIGH_ROOFS = hexC([0x757c85, 0x8a9099, 0x656c75]);
const HIGH_WALLS = hexC([0xd6d9de, 0xc9cdd4, 0xe0dcd4]);

function hash01(n) {
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  n ^= n >>> 16;
  return (n >>> 0) / 4294967296;
}

function applyBuildingVertexColors(geom, height) {
  const normals = geom.attributes.normal;
  const pos = geom.attributes.position;
  const count = pos.count;
  const colors = new Float32Array(count * 3);

  // Deterministic hash from footprint centroid (bbox center in XZ)
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const seed = (Math.round((minX + maxX) * 5) * 73856093) ^ (Math.round((minZ + maxZ) * 5) * 19349663);
  const r1 = hash01(seed);
  const r2 = hash01(seed + 101);
  const r3 = hash01(seed + 977);

  const low = height <= 7.5;
  const roofs = low ? LOW_ROOFS : HIGH_ROOFS;
  const walls = low ? LOW_WALLS : HIGH_WALLS;
  const roof = roofs[Math.floor(r1 * roofs.length)];
  const wall = walls[Math.floor(r2 * walls.length)];
  const jitter = 0.95 + r3 * 0.1;
  // Subtle vertical shading keeps tall silhouettes crisp
  const tall = Math.min(1, Math.max(0, (height - 4) / 30));

  const y0 = pos.getY(0);
  for (let i = 0; i < count; i++) {
    const isRoof = normals.getY(i) > 0.6;
    const c = isRoof ? roof : wall;
    let k = jitter;
    if (!isRoof) {
      const vy = Math.min(1, Math.max(0, pos.getY(i) / Math.max(height, 1)));
      k *= 1 - tall * 0.22 + tall * 0.22 * vy;
    }
    const i3 = i * 3;
    colors[i3] = c.r * k;
    colors[i3 + 1] = c.g * k;
    colors[i3 + 2] = c.b * k;
  }
  void y0;

  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  if (geom.attributes.uv) geom.deleteAttribute('uv');
  return geom;
}
/**
 * Converts a GeoJSON Polygon coordinate array (outer + holes) into a THREE.Shape
 * in (x, -z) space so rotateX(-Math.PI / 2) maps cleanly onto Three.js (x, 0, z).
 */
function polygonCoordsToShape(rings, checkExclusion = false, featureId = null) {
  const outerRing = rings[0];
  if (!outerRing || outerRing.length < 4) return null;

  const localOuter = [];
  for (let i = 0; i < outerRing.length - 1; i++) {
    const pt = latLonToLocal(outerRing[i][1], outerRing[i][0]);
    localOuter.push(pt);
  }
  if (localOuter.length < 3) return null;
  if (checkExclusion && isFootprintExcluded(localOuter, featureId)) return null;

  const shape = new THREE.Shape();
  shape.moveTo(localOuter[0].x, -localOuter[0].z);
  for (let i = 1; i < localOuter.length; i++) {
    shape.lineTo(localOuter[i].x, -localOuter[i].z);
  }
  shape.closePath();

  for (let h = 1; h < rings.length; h++) {
    const holeRing = rings[h];
    if (!holeRing || holeRing.length < 4) continue;
    const holePath = new THREE.Path();
    const p0 = latLonToLocal(holeRing[0][1], holeRing[0][0]);
    holePath.moveTo(p0.x, -p0.z);
    for (let i = 1; i < holeRing.length - 1; i++) {
      const p = latLonToLocal(holeRing[i][1], holeRing[i][0]);
      holePath.lineTo(p.x, -p.z);
    }
    holePath.closePath();
    shape.holes.push(holePath);
  }

  return shape;
}

/**
 * Builds the architectural diorama plinth slab (top surface strictly at y = 0.00).
 * Merged into 1 draw call.
 */
function buildDioramaPlinth() {
  const b = getAOILocalBounds();
  const pad = 12; // subtle architectural margin frame around clipped GIS edges
  const topThickness = 14;
  const subThickness = 5;

  const mainSlab = new THREE.BoxGeometry(b.width + pad * 2, topThickness, b.depth + pad * 2);
  mainSlab.translate(b.centerX, -topThickness * 0.5, b.centerZ);
  applyUniformVertexColor(mainSlab, new THREE.Color(0x9da19b));

  const subBase = new THREE.BoxGeometry(
    b.width + pad * 2 + 6,
    subThickness,
    b.depth + pad * 2 + 6
  );
  subBase.translate(b.centerX, -topThickness - subThickness * 0.5, b.centerZ);
  applyUniformVertexColor(subBase, new THREE.Color(0x6e726d));

  const merged = mergeGeometries([mainSlab, subBase], false);
  mainSlab.dispose();
  subBase.dispose();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.0,
  });

  const mesh = new THREE.Mesh(merged, mat);
  mesh.name = 'diorama-plinth';
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Builds merged Landuse (y = 0.02) and Water (y = 0.024) meshes (max 2 draw calls).
 */
function buildLanduseMeshes(landuseFC) {
  const greenGeoms = [];
  const waterGeoms = [];

  for (const feat of landuseFC?.features || []) {
    const cat = feat.properties?.t;
    const g = feat.geometry;
    if (!cat || !g) continue;

    const polyList =
      g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];

    for (const rings of polyList) {
      const shape = polygonCoordsToShape(rings, false);
      if (!shape) continue;
      const geom = new THREE.ShapeGeometry(shape);
      geom.rotateX(-Math.PI / 2);

      if (cat === 'water') {
        geom.translate(0, 0.024, 0);
        if (geom.attributes.uv) geom.deleteAttribute('uv');
        waterGeoms.push(geom);
      } else {
        const yOff = cat === 'park' ? 0.021 : 0.019;
        geom.translate(0, yOff, 0);
        applyUniformVertexColor(geom, cat === 'park' ? COLOR_PARK : COLOR_GRASS);
        greenGeoms.push(geom);
      }
    }
  }

  const meshes = [];

  if (greenGeoms.length > 0) {
    const mergedGreen = mergeGeometries(greenGeoms, false);
    greenGeoms.forEach((g) => g.dispose());
    const greenMesh = new THREE.Mesh(
      mergedGreen,
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.92,
        metalness: 0.0,
      })
    );
    greenMesh.name = 'gis-landuse-green';
    greenMesh.receiveShadow = true;
    meshes.push(greenMesh);
  }

  if (waterGeoms.length > 0) {
    const mergedWater = mergeGeometries(waterGeoms, false);
    waterGeoms.forEach((g) => g.dispose());
    const waterMesh = new THREE.Mesh(
      mergedWater,
      new THREE.MeshStandardMaterial({
        color: COLOR_WATER,
        roughness: 0.22,
        metalness: 0.08,
      })
    );
    waterMesh.name = 'gis-landuse-water';
    waterMesh.receiveShadow = true;
    meshes.push(waterMesh);
  }

  return meshes;
}

const MARKED_ROADS = new Set(['trunk', 'primary', 'primary_link', 'secondary', 'secondary_link']);
const ROAD_TILE_METERS = 8; // one 256px texture repeat along the ribbon

/**
 * Procedural 256x256 seamless road texture (single CanvasTexture, 1 draw call).
 * u in [0, 0.5]: plain street (grain + faint curbs).
 * u in [0.5, 1]: marked arterial (grain + faint curbs + dashed center lane).
 * Brightness is a multiplier over the per-class vertex colors.
 */
function createRoadTexture() {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d');

  ctx.fillStyle = '#e6e6e6';
  ctx.fillRect(0, 0, S, S);

  // Seeded fine asphalt grain (wraps vertically/horizontally-safe: only 1px specks)
  let seed = 90210;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const img = ctx.getImageData(0, 0, S, S);
  const d = img.data;
  for (let i = 0; i < S * S; i++) {
    const n = (rand() - 0.5) * 22;
    d[i * 4] += n;
    d[i * 4 + 1] += n;
    d[i * 4 + 2] += n;
  }
  ctx.putImageData(img, 0, 0);

  // Faint curbs at both edges of each half (inset a few px from half borders)
  ctx.fillStyle = 'rgba(70,76,84,0.30)';
  for (const x0 of [0, 128]) {
    ctx.fillRect(x0, 0, 6, S);
    ctx.fillRect(x0 + 122, 0, 6, S);
  }
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  for (const x0 of [0, 128]) {
    ctx.fillRect(x0 + 6, 0, 2, S);
    ctx.fillRect(x0 + 120, 0, 2, S);
  }

  // Dashed center lane marking on the marked half: 3 m dash / 5 m gap over 8 m tile
  ctx.fillStyle = 'rgba(255,255,255,0.96)';
  ctx.fillRect(128 + 61, 0, 6, 96);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Extrudes all road LineStrings into flat mitered ribbons packed directly into 1 BufferGeometry (1 draw call).
 */
function buildRoadsMesh(roadsFC) {
  const positions = [];
  const normals = [];
  const colors = [];
  const uvs = [];
  const indices = [];
  let vertexOffset = 0;
  let featIdx = 0;

  const sortedFeatures = [...(roadsFC?.features || [])].sort((a, b) => {
    const ya = (ROAD_STYLES[a.properties?.hw] || DEFAULT_ROAD_STYLE).y;
    const yb = (ROAD_STYLES[b.properties?.hw] || DEFAULT_ROAD_STYLE).y;
    return ya - yb;
  });

  for (const feat of sortedFeatures) {
    const coords = feat.geometry?.coordinates;
    if (!coords || coords.length < 2) continue;

    const hw = feat.properties?.hw || 'residential';
    const style = ROAD_STYLES[hw] || DEFAULT_ROAD_STYLE;
    const halfW = style.width * 0.5;
    const y = style.y + (featIdx % 7) * 0.0007;
    featIdx++;
    const cr = style.color.r;
    const cg = style.color.g;
    const cb = style.color.b;
    const marked = MARKED_ROADS.has(hw);
    const uA = marked ? 0.5 : 0.0;
    const uB = marked ? 1.0 : 0.5;
    let distAcc = 0;

    // Project polyline points and drop sub-decimeter duplicates
    const pts = [];
    for (let i = 0; i < coords.length; i++) {
      const p = latLonToLocal(coords[i][1], coords[i][0]);
      const prev = pts[pts.length - 1];
      if (!prev || (p.x - prev.x) ** 2 + (p.z - prev.z) ** 2 > 0.04) {
        pts.push(p);
      }
    }
    if (pts.length < 2) continue;

    const n = pts.length;
    for (let i = 0; i < n; i++) {
      let tx = 0;
      let tz = 0;

      if (i === 0) {
        tx = pts[1].x - pts[0].x;
        tz = pts[1].z - pts[0].z;
        const len = Math.hypot(tx, tz) || 1;
        tx /= len;
        tz /= len;
      } else if (i === n - 1) {
        tx = pts[n - 1].x - pts[n - 2].x;
        tz = pts[n - 1].z - pts[n - 2].z;
        const len = Math.hypot(tx, tz) || 1;
        tx /= len;
        tz /= len;
      } else {
        let d0x = pts[i].x - pts[i - 1].x;
        let d0z = pts[i].z - pts[i - 1].z;
        const l0 = Math.hypot(d0x, d0z) || 1;
        d0x /= l0;
        d0z /= l0;

        let d1x = pts[i + 1].x - pts[i].x;
        let d1z = pts[i + 1].z - pts[i].z;
        const l1 = Math.hypot(d1x, d1z) || 1;
        d1x /= l1;
        d1z /= l1;

        tx = d0x + d1x;
        tz = d0z + d1z;
        const tl = Math.hypot(tx, tz);
        if (tl < 1e-4) {
          tx = d1x;
          tz = d1z;
        } else {
          tx /= tl;
          tz /= tl;
        }
      }

      // Left normal in XZ plane: (-tz, tx)
      const nx = -tz * halfW;
      const nz = tx * halfW;

      if (i > 0) distAcc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
      const vCoord = distAcc / ROAD_TILE_METERS;
      uvs.push(uA, vCoord, uB, vCoord);
      positions.push(pts[i].x + nx, y, pts[i].z + nz);
      positions.push(pts[i].x - nx, y, pts[i].z - nz);
      normals.push(0, 1, 0, 0, 1, 0);
      colors.push(cr, cg, cb, cr, cg, cb);
    }

    for (let i = 0; i < n - 1; i++) {
      const a = vertexOffset + i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      // Upward-facing winding (+Y normal in right-handed XZ: (b-a) x (c-a) -> +Y)
      indices.push(a, c, b);
      indices.push(b, c, d);
    }

    vertexOffset += n * 2;
  }

  if (positions.length === 0) return null;

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);

  const mesh = new THREE.Mesh(
    geom,
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: createRoadTexture(),
      roughness: 0.88,
      metalness: 0.0,
      side: THREE.DoubleSide,
      depthWrite: false, // <-- tambahin 1 baris ini doang
    })
  );
  mesh.name = 'gis-roads';
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Extrudes all non-excluded OSM building footprints at y = 0.05 merged into 1 single mesh (1 draw call).
 */
function buildBuildingsMesh(buildingsFC) {
  const geoms = [];
  let skippedCount = 0;

  for (const feat of buildingsFC?.features || []) {
    const g = feat.geometry;
    if (!g) continue;
    const h = Number(feat.properties?.h) || 6.0;

    const polyList =
      g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];

    const featId = feat.properties?.id || null;
    for (const rings of polyList) {
      const shape = polygonCoordsToShape(rings, true, featId);
      if (!shape) {
        skippedCount++;
        continue;
      }

      const extrude = new THREE.ExtrudeGeometry(shape, {
        depth: h,
        bevelEnabled: false,
        steps: 1,
      });
      extrude.rotateX(-Math.PI / 2);
      extrude.translate(0, 0.05, 0);
      applyBuildingVertexColors(extrude, h);
      geoms.push(extrude);
    }
  }

  if (geoms.length === 0) return { mesh: null, count: 0, skippedCount };

  const merged = mergeGeometries(geoms, false);
  for (let i = 0; i < geoms.length; i++) {
    geoms[i].dispose();
  }

  const mesh = new THREE.Mesh(
    merged,
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.82,
      metalness: 0.02,
    })
  );
  mesh.name = 'gis-buildings';
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  return { mesh, count: geoms.length, skippedCount };
}

/**
 * Loads cleaned GIS layers from /data/ and assembles the merged base diorama group (< 5 draw calls).
 */
export async function loadBaseGISLayer() {
  const [buildingsRes, roadsRes, landuseRes] = await Promise.all([
    fetch(`${import.meta.env.BASE_URL}data/ugm-buildings.json`),
    fetch(`${import.meta.env.BASE_URL}data/ugm-roads.json`),
    fetch(`${import.meta.env.BASE_URL}data/ugm-landuse.json`),
  ]);

  const [buildingsFC, roadsFC, landuseFC] = await Promise.all([
    buildingsRes.json(),
    roadsRes.json(),
    landuseRes.json(),
  ]);

  const group = new THREE.Group();
  group.name = 'ugm-base-gis';

  // y = 0.00: Plinth
  group.add(buildDioramaPlinth());

  // y = 0.02: Landuse & Water
  const landuseMeshes = buildLanduseMeshes(landuseFC);
  for (const m of landuseMeshes) group.add(m);

  // y = 0.04: Roads
  const roadsMesh = buildRoadsMesh(roadsFC);
  if (roadsMesh) group.add(roadsMesh);

  // y = 0.05: Buildings
  const { mesh: buildingsMesh, count: buildingCount, skippedCount } =
    buildBuildingsMesh(buildingsFC);
  if (buildingsMesh) group.add(buildingsMesh);

  return {
    group,
    buildingsFC,
    roadsFC,
    landuseFC,
    stats: {
      buildingCount,
      skippedExcluded: skippedCount,
    },
  };
}

