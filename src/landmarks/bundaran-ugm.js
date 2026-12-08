import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Sampled directly from OSM dual-carriageway Jalan Pancasila (ways 241573634 & 241573635):
// - Median centerline at z = -50.00 m sits at x = +21.23 m
// - Azimuth = 17.205 deg East of North (0.3003 rad -> Three.js Y-rotation = -0.3003 rad)
// - Perpendicular carriageway centerlines sit at lx = -9.96 m (northbound) & +9.96 m (southbound)
// - Rendered residential lane half-width = 2.40 m -> asphalt spans [-12.36, -7.56] & [+7.56, +12.36]
const PANCASILA_YAW = -0.3003;
const GATE_CENTER_X = 21.23;
const GATE_CENTER_Z = -50.0;

// -----------------------------------------------------------------------------
// GEOMETRY ATTRIBUTE NORMALIZATION HELPERS (FOR CLEAN BUFFER MERGING)
// -----------------------------------------------------------------------------

function paint(geom, hex) {
  const g = geom.index ? geom.toNonIndexed() : geom;
  if (geom.index) geom.dispose();
  if (g.attributes.uv) g.deleteAttribute('uv');
  if (!g.attributes.normal) g.computeVertexNormals();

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
  return g;
}

function stripIndexAndUV(geom) {
  const g = geom.index ? geom.toNonIndexed() : geom;
  if (geom.index) geom.dispose();
  if (g.attributes.uv) g.deleteAttribute('uv');
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}

function ensureNonIndexedUV(geom) {
  const g = geom.index ? geom.toNonIndexed() : geom;
  if (geom.index) geom.dispose();
  if (g.attributes.color) g.deleteAttribute('color');
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}

// -----------------------------------------------------------------------------
// PROCEDURAL CANVAS TEXTURES (ZERO EXTERNAL IMAGE REQUESTS)
// -----------------------------------------------------------------------------

/**
 * High-resolution 1024x256 procedural CanvasTexture for the curved monument wall:
 * dark banded andesite ashlar masonry with brushed silver-gold "UNIVERSITAS GADJAH MADA" lettering.
 */
function createMonumentSignTexture() {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 256;
  const ctx = c.getContext('2d');

  // Dark andesite stone background
  ctx.fillStyle = '#2a313a';
  ctx.fillRect(0, 0, 1024, 256);

  // Subtle horizontal stone coursing bands & fine vertical ashlar joints
  for (let y = 0; y < 256; y += 16) {
    ctx.fillStyle = y % 32 === 0 ? 'rgba(255,255,255,0.038)' : 'rgba(0,0,0,0.085)';
    ctx.fillRect(0, y, 1024, 14);

    ctx.fillStyle = 'rgba(0,0,0,0.16)';
    const offset = (y / 16) % 2 === 0 ? 48 : 112;
    for (let x = offset; x < 1024; x += 128) {
      ctx.fillRect(x, y, 2, 16);
    }
  }

  // Subtle top & bottom architectural bronze-silver trim lines
  ctx.fillStyle = 'rgba(226, 212, 183, 0.34)';
  ctx.fillRect(36, 26, 952, 2);
  ctx.fillRect(36, 228, 952, 2);

  // Crisp metallic "UNIVERSITAS GADJAH MADA" lettering
  ctx.save();
  ctx.font = '700 56px Inter, "Segoe UI", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Deep architectural relief shadow
  ctx.fillStyle = 'rgba(0, 0, 0, 0.68)';
  ctx.fillText('UNIVERSITAS GADJAH MADA', 515, 134);

  // Brushed silver-gold metallic gradient
  const grad = ctx.createLinearGradient(0, 88, 0, 172);
  grad.addColorStop(0, '#f8fafc');
  grad.addColorStop(0.48, '#e5d4b3');
  grad.addColorStop(1, '#cbd5e1');
  ctx.fillStyle = grad;
  ctx.fillText('UNIVERSITAS GADJAH MADA', 512, 129);
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Packed 512x512 power-of-two procedural CanvasTexture combining:
 * - Band 1 (top y = 0..112): Black-and-white roundabout curb stripes (seamless horizontal wrapS)
 * - Band 2 (mid y = 128..384): Staggered architectural stone plaza pavers (seamless horizontal wrapS)
 * - Band 3 (bot y = 384..512, x = 192..320): Blue Indonesian roundabout circulation traffic sign
 */
function createSurfaceAtlasTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d');

  ctx.fillStyle = '#d3d8de';
  ctx.fillRect(0, 0, 512, 512);

  // 1. Top Band (y = 0..116): 8 alternating white & black curb blocks across full 512px width
  const stripeW = 64;
  for (let i = 0; i < 8; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#f1f5f9' : '#1e293b';
    ctx.fillRect(i * stripeW, 0, stripeW, 116);
    // Subtle joint line
    ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
    ctx.fillRect(i * stripeW, 0, 2, 116);
  }
  // Top bevel highlight & lower asphalt-edge weathering band
  ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.fillRect(0, 0, 512, 22);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.12)';
  ctx.fillRect(0, 84, 512, 32);

  // 2. Middle Band (y = 124..380): Staggered running-bond stone pavers across full 512px width
  ctx.fillStyle = '#dadfe5';
  ctx.fillRect(0, 124, 512, 256);

  const stepX = 32;
  const stepY = 16;
  let seed = 73;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  for (let row = 0; row < 16; row++) {
    const y = 124 + row * stepY;
    const offset = row % 2 === 0 ? 0 : stepX * 0.5;
    for (let x = -stepX; x < 512 + stepX; x += stepX) {
      const shade = rand();
      if (shade > 0.65) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.fillRect(x + offset, y, stepX, stepY);
      } else if (shade < 0.28) {
        ctx.fillStyle = 'rgba(51, 65, 85, 0.06)';
        ctx.fillRect(x + offset, y, stepX, stepY);
      }
      ctx.strokeStyle = 'rgba(71, 85, 105, 0.26)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x + offset, y, stepX, stepY);
    }
  }

  // 3. Bottom Band (x = 192..320, y = 384..512): Crisp 128x128 Blue Roundabout Sign
  ctx.fillStyle = '#1d4ed8';
  ctx.fillRect(184, 382, 144, 130);

  const cx = 256;
  const cy = 448;
  ctx.fillStyle = '#1d4ed8';
  ctx.beginPath();
  ctx.arc(cx, cy, 58, 0, Math.PI * 2);
  ctx.fill();

  ctx.lineWidth = 5.5;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  // 3 clockwise white circulation arcs + arrowheads
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#ffffff';
  ctx.lineWidth = 8.5;
  ctx.lineCap = 'round';
  for (let k = 0; k < 3; k++) {
    const baseA = (k * Math.PI * 2) / 3;
    const aStart = baseA + 0.22;
    const aEnd = baseA + (Math.PI * 2) / 3 - 0.36;
    ctx.beginPath();
    ctx.arc(cx, cy, 27, aStart, aEnd);
    ctx.stroke();

    // Arrowhead at aEnd pointing clockwise
    const tipA = aEnd + 0.14;
    const tx = cx + Math.cos(tipA) * 27;
    const ty = cy + Math.sin(tipA) * 27;
    const backA = aEnd - 0.18;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(cx + Math.cos(backA) * 35.5, cy + Math.sin(backA) * 35.5);
    ctx.lineTo(cx + Math.cos(backA) * 18.5, cy + Math.sin(backA) * 18.5);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// -----------------------------------------------------------------------------
// CUSTOM PROCEDURAL GEOMETRY BUILDERS
// -----------------------------------------------------------------------------

/**
 * Builds the 3D beveled roundabout curb ring (outer face + top ledge) mapped cleanly
 * to Band 1 of surfaceAtlasTex (32 black-and-white stripes around 64 radial segments).
 */
function createStripedCurbGeometry(rInner, rTopOuter, rBotOuter, yBot, yTop, segments = 64) {
  const positions = [];
  const uvs = [];

  // Atlas Band 1 V-coordinates (canvas y = 8..106 on 512px height)
  const vBot = 1 - 106 / 512;
  const vEdge = 1 - 36 / 512;
  const vInner = 1 - 8 / 512;

  const pushTri = (ax, ay, az, au, av, bx, by, bz, bu, bv, cx, cy, cz, cu, cv) => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    uvs.push(au, av, bu, bv, cu, cv);
  };

  for (let i = 0; i < segments; i++) {
    const t0 = i / segments;
    const t1 = (i + 1) / segments;
    const a0 = t0 * Math.PI * 2;
    const a1 = t1 * Math.PI * 2;

    // 4 horizontal repeats * 8 stripes in atlas = 32 crisp black-white curb blocks
    const u0 = t0 * 4.0;
    const u1 = t1 * 4.0;

    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);

    const blX = c0 * rBotOuter;
    const blZ = s0 * rBotOuter;
    const brX = c1 * rBotOuter;
    const brZ = s1 * rBotOuter;

    const tlX = c0 * rTopOuter;
    const tlZ = s0 * rTopOuter;
    const trX = c1 * rTopOuter;
    const trZ = s1 * rTopOuter;

    const ilX = c0 * rInner;
    const ilZ = s0 * rInner;
    const irX = c1 * rInner;
    const irZ = s1 * rInner;

    // Outer sloped face (outward normal)
    pushTri(blX, yBot, blZ, u0, vBot, tlX, yTop, tlZ, u0, vEdge, brX, yBot, brZ, u1, vBot);
    pushTri(tlX, yTop, tlZ, u0, vEdge, trX, yTop, trZ, u1, vEdge, brX, yBot, brZ, u1, vBot);

    // Top curb ledge (upward +Y normal)
    pushTri(tlX, yTop, tlZ, u0, vEdge, ilX, yTop, ilZ, u0, vInner, trX, yTop, trZ, u1, vEdge);
    pushTri(ilX, yTop, ilZ, u0, vInner, irX, yTop, irZ, u1, vInner, trX, yTop, trZ, u1, vEdge);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.computeVertexNormals();
  return geom;
}

/**
 * Projects planar (lx, lz) stone-paver UVs into Band 2 of surfaceAtlasTex
 * so rectangular decks, rounded end caps, and steps share seamless paver joints.
 */
function projectPlazaPavingUVs(geom, maxHalfWidth = 4.8) {
  const g = ensureNonIndexedUV(geom);
  const pos = g.attributes.position;
  const uvs = new Float32Array(pos.count * 2);

  // Band 2 safe vertical window: canvas y = 140..364 -> v in [0.289, 0.726]
  const vMin = 1 - 364 / 512;
  const vMax = 1 - 140 / 512;

  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i);
    const lz = pos.getZ(i);
    // Repeat every 4.2 m along boulevard axis (wrapS = RepeatWrapping)
    const u = (lz + 24.0) / 4.2;
    const tX = Math.min(1, Math.max(0, (lx + maxHalfWidth) / (maxHalfWidth * 2)));
    const v = vMin + tX * (vMax - vMin);
    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return g;
}

/**
 * Remaps a 0..1 planar UV geometry into Band 3's 128x128 Blue Roundabout Sign sub-rect.
 */
function remapRoundaboutSignUVs(geom) {
  const g = ensureNonIndexedUV(geom);
  const uv = g.attributes.uv;
  const uMin = 192 / 512;
  const uSpan = 128 / 512;
  const vMin = 0;
  const vSpan = 128 / 512;

  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uMin + uv.getX(i) * uSpan, vMin + uv.getY(i) * vSpan);
  }
  return g;
}

/**
 * Builds a solid 3D concave curved wall segment centered around (0, 0, zArcCenter)
 * facing South (+Z toward Bundaran UGM).
 */
function createCurvedArcBlock(zArcCenter, rFront, rBack, yBot, yTop, arcSpan, segments = 24) {
  const positions = [];

  const pushQuad = (ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz) => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    positions.push(cx, cy, cz, bx, by, bz, dx, dy, dz);
  };

  for (let i = 0; i < segments; i++) {
    const a0 = ((i / segments) - 0.5) * arcSpan;
    const a1 = (((i + 1) / segments) - 0.5) * arcSpan;

    const sin0 = Math.sin(a0);
    const cos0 = Math.cos(a0);
    const sin1 = Math.sin(a1);
    const cos1 = Math.cos(a1);

    const fx0 = sin0 * rFront;
    const fz0 = zArcCenter - cos0 * rFront;
    const fx1 = sin1 * rFront;
    const fz1 = zArcCenter - cos1 * rFront;

    const bx0 = sin0 * rBack;
    const bz0 = zArcCenter - cos0 * rBack;
    const bx1 = sin1 * rBack;
    const bz1 = zArcCenter - cos1 * rBack;

    // Front concave face (facing +Z toward arc center)
    pushQuad(fx0, yTop, fz0, fx0, yBot, fz0, fx1, yTop, fz1, fx1, yBot, fz1);
    // Back convex face (facing -Z toward flagpoles)
    pushQuad(bx1, yTop, bz1, bx1, yBot, bz1, bx0, yTop, bz0, bx0, yBot, bz0);
    // Top face (+Y)
    pushQuad(bx0, yTop, bz0, fx0, yTop, fz0, bx1, yTop, bz1, fx1, yTop, fz1);
    // Bottom face (-Y)
    pushQuad(fx0, yBot, fz0, bx0, yBot, bz0, fx1, yBot, fz1, bx1, yBot, bz1);

    // Left end cap (-X)
    if (i === 0) {
      pushQuad(bx0, yTop, bz0, bx0, yBot, bz0, fx0, yTop, fz0, fx0, yBot, fz0);
    }
    // Right end cap (+X)
    if (i === segments - 1) {
      pushQuad(fx1, yTop, fz1, fx1, yBot, fz1, bx1, yTop, bz1, bx1, yBot, bz1);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.computeVertexNormals();
  return geom;
}

/**
 * Builds the curved front monument sign plaque with left-to-right (0..1) UVs
 * for crisp "UNIVERSITAS GADJAH MADA" lettering facing Bundaran UGM (+Z).
 */
function createCurvedSignPlaqueGeometry(zArcCenter, rFace, yBot, yTop, arcSpan, segments = 24) {
  const positions = [];
  const uvs = [];

  for (let i = 0; i < segments; i++) {
    const s0 = i / segments;
    const s1 = (i + 1) / segments;
    const a0 = (s0 - 0.5) * arcSpan;
    const a1 = (s1 - 0.5) * arcSpan;

    const x0 = Math.sin(a0) * rFace;
    const z0 = zArcCenter - Math.cos(a0) * rFace;
    const x1 = Math.sin(a1) * rFace;
    const z1 = zArcCenter - Math.cos(a1) * rFace;

    // Triangle 1: TL -> BL -> TR
    positions.push(x0, yTop, z0, x0, yBot, z0, x1, yTop, z1);
    uvs.push(s0, 1, s0, 0, s1, 1);

    // Triangle 2: TR -> BL -> BR
    positions.push(x1, yTop, z1, x0, yBot, z0, x1, yBot, z1);
    uvs.push(s1, 1, s0, 0, s1, 0);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.computeVertexNormals();
  return geom;
}

/**
 * Builds a cylindrical segment aligned between two 3D points (for curved lamp arms).
 */
function createTubeSegment(p1, p2, r1, r2, radialSegments = 8) {
  const dir = new THREE.Vector3().subVectors(p2, p1);
  const len = dir.length();
  const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);

  const cyl = new THREE.CylinderGeometry(r2, r1, len, radialSegments);
  const quat = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    dir.normalize()
  );
  const mat = new THREE.Matrix4().compose(mid, quat, new THREE.Vector3(1, 1, 1));
  cyl.applyMatrix4(mat);
  return cyl;
}

// -----------------------------------------------------------------------------
// MAIN ZONA 1 HERO LANDMARK BUILDER
// -----------------------------------------------------------------------------

/**
 * Builds Zona 1 Hero Landmark snapped to exact OSM geometry:
 * 1. Bundaran UGM central island at (0, 0, 0) nested cleanly inside the R = 19.67 m OSM primary
 *    roundabout ring (inner asphalt edge ~14.42 m -> striped curb outer face at 13.55 m, zero asphalt disc).
 * 2. Gerbang & Plaza Jl. Pancasila dead-center on the dual-carriageway median (21.23, 0, -50.00)
 *    at yaw -0.3003 rad (plaza width <= 10.8 m), curved "UNIVERSITAS GADJAH MADA" monument wall,
 *    7 flagpoles, and twin steel-louver gateway pylons at lx = ±16.20 m cleanly straddling the road.
 */
export function createBundaranUGMLandmark() {
  const solidParts = []; // Matte stone, concrete, foliage, charcoal louvers (1 draw call)
  const steelParts = []; // Brushed metallic steel masts, flagpoles, handrails, portal frames (1 draw call)
  const atlasParts = []; // Striped curb, plaza stone paving, blue roundabout sign (1 draw call)
  const lampParts = [];  // Emissive street lamps & architectural uplights (1 draw call)

  const rotY = new THREE.Matrix4();
  const rotX = new THREE.Matrix4();

  // ===========================================================================
  // 1. BUNDARAN UGM CENTRAL ISLAND AT (0, 0, 0)
  //    (Strictly inside r <= 13.55 m, zero overlapping grey asphalt disc)
  // ===========================================================================

  // Detailed black-and-white striped outer curb (outer bottom radius = 13.55 m, top = 13.42 m)
  atlasParts.push(createStripedCurbGeometry(12.92, 13.42, 13.55, 0.02, 0.45, 64));

  // Solid curb inner backing ring (casts crisp perimeter shadow for the island)
  const curbBacking = new THREE.CylinderGeometry(13.36, 13.48, 0.41, 48);
  curbBacking.translate(0, 0.225, 0);
  solidParts.push(paint(curbBacking, 0xd8dde3));

  // Outer lush manicured grass lawn ring (r = 12.94 m)
  const outerLawn = new THREE.CylinderGeometry(12.94, 12.94, 0.44, 48);
  outerLawn.translate(0, 0.24, 0);
  solidParts.push(paint(outerLawn, 0x89ba5e));

  // Low circular stone planter border around Tier 1 hedge
  const tier1Rim = new THREE.CylinderGeometry(10.62, 10.76, 0.24, 44);
  tier1Rim.translate(0, 0.54, 0);
  solidParts.push(paint(tier1Rim, 0xe4e8ed));

  // Tier 1: Manicured mid-green hedge ring
  const hedge1 = new THREE.CylinderGeometry(9.95, 10.42, 0.96, 40);
  hedge1.translate(0, 0.94, 0);
  solidParts.push(paint(hedge1, 0x568d3e));

  // Low stone planter rim around Tier 2 hedge
  const tier2Rim = new THREE.CylinderGeometry(7.64, 7.78, 0.24, 36);
  tier2Rim.translate(0, 1.46, 0);
  solidParts.push(paint(tier2Rim, 0xdfe4ea));

  // Tier 2: Accent golden-green manicured hedge ring
  const hedge2 = new THREE.CylinderGeometry(7.02, 7.42, 0.88, 36);
  hedge2.translate(0, 1.82, 0);
  solidParts.push(paint(hedge2, 0x99b842));

  // Tier 3: Central dark-green crown shrub
  const hedge3 = new THREE.CylinderGeometry(3.85, 4.35, 0.84, 32);
  hedge3.translate(0, 2.52, 0);
  solidParts.push(paint(hedge3, 0x3b6e35));

  // 16 warm coral-terracotta flowering shrub accents arranged on upper hedge terrace
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const fl = new THREE.DodecahedronGeometry(0.44, 0);
    fl.translate(Math.cos(a) * 5.55, 2.38, Math.sin(a) * 5.55);
    solidParts.push(paint(fl, i % 2 === 0 ? 0xea6a47 : 0xf08256));
  }

  // Central stepped andesite & concrete lamp pedestal
  const pedLower = new THREE.CylinderGeometry(1.75, 2.05, 0.46, 16);
  pedLower.translate(0, 3.05, 0);
  solidParts.push(paint(pedLower, 0x383f48));

  const pedUpper = new THREE.CylinderGeometry(1.12, 1.35, 0.34, 16);
  pedUpper.translate(0, 3.45, 0);
  solidParts.push(paint(pedUpper, 0xe6eaef));

  // Center Twin-Lamp Pole (tall tapered brushed-steel mast + twin curved arms)
  const mastFlange = new THREE.CylinderGeometry(0.30, 0.42, 0.62, 12);
  mastFlange.translate(0, 3.92, 0);
  steelParts.push(paint(mastFlange, 0x94a3b8));

  const mastHeight = 10.4;
  const centerPole = new THREE.CylinderGeometry(0.13, 0.22, mastHeight, 12);
  centerPole.translate(0, 4.2 + mastHeight * 0.5, 0);
  steelParts.push(paint(centerPole, 0xcbd5e1));

  const mastCrown = new THREE.CylinderGeometry(0.20, 0.18, 0.36, 12);
  mastCrown.translate(0, 14.55, 0);
  steelParts.push(paint(mastCrown, 0x94a3b8));

  // Twin symmetric curved steel arms aligned along boulevard vista
  rotY.makeRotationY(PANCASILA_YAW);
  for (const dir of [-1, 1]) {
    const pts = [
      new THREE.Vector3(dir * 0.12, 13.85, 0),
      new THREE.Vector3(dir * 0.68, 14.48, 0),
      new THREE.Vector3(dir * 1.48, 14.88, 0),
      new THREE.Vector3(dir * 2.28, 14.96, 0),
    ];
    for (let s = 0; s < pts.length - 1; s++) {
      const seg = createTubeSegment(pts[s], pts[s + 1], 0.085 - s * 0.012, 0.073 - s * 0.012, 8);
      seg.applyMatrix4(rotY);
      steelParts.push(paint(seg, 0xcbd5e1));
    }

    // Aerodynamic dark luminaire hood
    const hood = new THREE.CylinderGeometry(0.22, 0.38, 0.22, 12);
    hood.scale(1.25, 1.0, 0.92);
    hood.translate(dir * 2.42, 15.0, 0);
    hood.applyMatrix4(rotY);
    solidParts.push(paint(hood, 0x2a2f36));

    // Warm glowing lamp globe/lens beneath hood
    const bulb = new THREE.SphereGeometry(0.27, 12, 10);
    bulb.scale(1.18, 0.78, 0.88);
    bulb.translate(dir * 2.42, 14.82, 0);
    bulb.applyMatrix4(rotY);
    lampParts.push(stripIndexAndUV(bulb));
  }

  // Subtle roundabout island details:
  // (a) 6 low architectural garden bollard lights around outer lawn perimeter (r = 11.75 m)
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.52;
    const bx = Math.cos(a) * 11.75;
    const bz = Math.sin(a) * 11.75;

    const bollardPost = new THREE.CylinderGeometry(0.08, 0.10, 0.58, 8);
    bollardPost.translate(bx, 0.72, bz);
    solidParts.push(paint(bollardPost, 0x2f3640));

    const bollardCap = new THREE.CylinderGeometry(0.12, 0.12, 0.07, 8);
    bollardCap.translate(bx, 1.13, bz);
    steelParts.push(paint(bollardCap, 0x94a3b8));

    const bollardLens = new THREE.CylinderGeometry(0.085, 0.085, 0.11, 8);
    bollardLens.translate(bx, 1.05, bz);
    lampParts.push(stripIndexAndUV(bollardLens));
  }

  // (b) Blue Indonesian Roundabout Traffic Sign on South Perimeter (z = +12.15 m, safely < 13.55 m)
  const rbPost = new THREE.CylinderGeometry(0.048, 0.055, 2.35, 8);
  rbPost.translate(0, 1.58, 12.15);
  steelParts.push(paint(rbPost, 0xcbd5e1));

  const rbBack = new THREE.CylinderGeometry(0.58, 0.58, 0.04, 24);
  rotX.makeRotationX(Math.PI * 0.5);
  rbBack.applyMatrix4(rotX);
  rbBack.translate(0, 2.62, 12.19);
  solidParts.push(paint(rbBack, 0xe2e8f0));

  const rbSignFace = new THREE.CircleGeometry(0.56, 24);
  rbSignFace.translate(0, 2.62, 12.23);
  atlasParts.push(remapRoundaboutSignUVs(rbSignFace));

  // ===========================================================================
  // 2. GERBANG & PLAZA JL. PANCASILA
  //    Anchored dead-center on OSM median (21.23, 0, -50.00) at yaw -0.3003 rad
  // ===========================================================================
  const gateGroupMatrix = new THREE.Matrix4().multiplyMatrices(
    new THREE.Matrix4().makeTranslation(GATE_CENTER_X, 0, GATE_CENTER_Z),
    new THREE.Matrix4().makeRotationY(PANCASILA_YAW)
  );

  const pushGateSolid = (geom, hex) => {
    geom.applyMatrix4(gateGroupMatrix);
    solidParts.push(paint(geom, hex));
  };

  const pushGateSteel = (geom, hex = 0xcbd5e1) => {
    geom.applyMatrix4(gateGroupMatrix);
    steelParts.push(paint(geom, hex));
  };

  const pushGatePaving = (geom, maxHalfW = 4.8) => {
    const mapped = projectPlazaPavingUVs(geom, maxHalfW);
    mapped.applyMatrix4(gateGroupMatrix);
    atlasParts.push(mapped);
  };

  const pushGateLamp = (geom) => {
    geom.applyMatrix4(gateGroupMatrix);
    lampParts.push(stripIndexAndUV(geom));
  };

  // ---------------------------------------------------------------------------
  // 2A. Elevated Terraced Stone Plaza (strictly <= 11.2 m width: 10.8 m apron / 9.6 m body,
  //     leaving > 2.15 m clean margin from ±7.56 m inner OSM carriageway asphalt edges)
  // ---------------------------------------------------------------------------
  const apronW = 10.8; // <= 11.2 m guardrail
  const apronRectLen = 23.6;
  const plazaW = 9.6;
  const plazaRectLen = 22.8;

  // Lower stone terrace curb apron (y = 0.02..0.28) + rounded north/south caps
  const apronBody = new THREE.BoxGeometry(apronW, 0.26, apronRectLen);
  apronBody.translate(0, 0.15, 0);
  pushGateSolid(apronBody, 0xcfd5dc);

  for (const capZ of [apronRectLen * 0.5, -apronRectLen * 0.5]) {
    const apronCap = new THREE.CylinderGeometry(apronW * 0.5, apronW * 0.5, 0.26, 28);
    apronCap.translate(0, 0.15, capZ);
    pushGateSolid(apronCap, 0xcfd5dc);
  }

  // Main dark-andesite elevated plaza island body (y = 0.28..0.68) + rounded north/south caps
  const plazaBody = new THREE.BoxGeometry(plazaW, 0.40, plazaRectLen);
  plazaBody.translate(0, 0.48, 0);
  pushGateSolid(plazaBody, 0x383f48);

  for (const capZ of [plazaRectLen * 0.5, -plazaRectLen * 0.5]) {
    const cap = new THREE.CylinderGeometry(plazaW * 0.5, plazaW * 0.5, 0.40, 28);
    cap.translate(0, 0.48, capZ);
    pushGateSolid(cap, 0x383f48);

    // Top stone-paver cap surface (y = 0.68..0.76)
    const capPaving = new THREE.CylinderGeometry(plazaW * 0.5 - 0.22, plazaW * 0.5 - 0.22, 0.08, 28);
    capPaving.translate(0, 0.72, capZ);
    pushGatePaving(capPaving, plazaW * 0.5);
  }

  // Top stone-paver main deck surface (y = 0.68..0.76)
  const plazaTop = new THREE.BoxGeometry(plazaW - 0.44, 0.08, plazaRectLen);
  plazaTop.translate(0, 0.72, 0);
  pushGatePaving(plazaTop, plazaW * 0.5);

  // Stepped south approach stairs facing Bundaran (+Z local: lz = +12.0..+15.0)
  for (let s = 0; s < 3; s++) {
    const stepW = 3.8 + s * 0.35;
    const stepY = 0.62 - s * 0.13;
    const stepZ = 12.2 + s * 0.95;

    const riser = new THREE.BoxGeometry(stepW, 0.14, 1.05);
    riser.translate(0, stepY - 0.03, stepZ);
    pushGateSolid(riser, 0x383f48);

    const tread = new THREE.BoxGeometry(stepW - 0.08, 0.05, 0.98);
    tread.translate(0, stepY + 0.065, stepZ);
    pushGatePaving(tread, plazaW * 0.5);
  }

  // Brushed stainless-steel handrails flanking the south approach steps
  for (const hx of [-1.45, 1.45]) {
    const topRail = createTubeSegment(
      new THREE.Vector3(hx, 1.56, 9.2),
      new THREE.Vector3(hx, 1.22, 14.6),
      0.038,
      0.038,
      8
    );
    pushGateSteel(topRail, 0xdbe4ee);

    for (const [pz, ph, py] of [
      [9.5, 0.82, 1.15],
      [12.0, 0.78, 1.00],
      [14.4, 0.86, 0.80],
    ]) {
      const stanchion = new THREE.CylinderGeometry(0.032, 0.036, ph, 8);
      stanchion.translate(hx, py, pz);
      pushGateSteel(stanchion, 0xcbd5e1);
    }
  }

  // Circular central amphitheater / plaza medallion motif at lz = +1.8 m
  const medallionOuter = new THREE.CylinderGeometry(3.45, 3.65, 0.12, 32);
  medallionOuter.translate(0, 0.82, 1.8);
  pushGateSolid(medallionOuter, 0xe6eaef);

  const medallionRing = new THREE.CylinderGeometry(2.55, 2.65, 0.05, 32);
  medallionRing.translate(0, 0.905, 1.8);
  pushGateSolid(medallionRing, 0x464e59);

  const medallionCore = new THREE.CylinderGeometry(2.15, 2.20, 0.05, 28);
  medallionCore.translate(0, 0.955, 1.8);
  pushGateSolid(medallionCore, 0xf1f4f8);

  // ---------------------------------------------------------------------------
  // 2B. Stepped Planter Boxes & Manicured Shrubs
  // ---------------------------------------------------------------------------
  const southPlanters = [
    [-2.75, 11.4, 2.45, 3.5, 0x568d3e],
    [2.75, 11.4, 2.45, 3.5, 0x568d3e],
    [-2.95, 6.4, 2.15, 2.65, 0x6ea149],
    [2.95, 6.4, 2.15, 2.65, 0x6ea149],
    // Rear north terrace planters framing the 7 flagpoles
    [-2.45, -12.0, 2.55, 3.8, 0x4b7f39],
    [2.45, -12.0, 2.55, 3.8, 0x4b7f39],
  ];

  for (const [px, pz, pw, pd, bushHex] of southPlanters) {
    const planterBox = new THREE.BoxGeometry(pw, 0.54, pd);
    planterBox.translate(px, 1.03, pz);
    pushGateSolid(planterBox, 0x383f48);

    const planterRim = new THREE.BoxGeometry(pw + 0.12, 0.08, pd + 0.12);
    planterRim.translate(px, 1.32, pz);
    pushGateSolid(planterRim, 0xd8dde3);

    const bush = new THREE.BoxGeometry(pw - 0.32, 0.78, pd - 0.32);
    bush.translate(px, 1.66, pz);
    pushGateSolid(bush, bushHex);
  }

  // ---------------------------------------------------------------------------
  // 2C. Curved Monument Wall ("UNIVERSITAS GADJAH MADA") Facing Bundaran (+Z)
  // ---------------------------------------------------------------------------
  const zArcCenter = 6.2; // Concave focus embracing the circular plaza medallion
  const wallArcSpan = 0.74; // ~8.28 m chord width across r = 11.45 m

  // Curved stepped dark-granite plinth base beneath monument wall
  const monPlinth = createCurvedArcBlock(zArcCenter, 11.18, 12.68, 0.76, 1.02, wallArcSpan + 0.05, 24);
  pushGateSolid(monPlinth, 0x454d58);

  // Recessed warm architectural LED uplight strip along front plinth
  const monUplight = createCurvedArcBlock(zArcCenter, 11.24, 11.33, 1.02, 1.07, wallArcSpan - 0.04, 20);
  pushGateLamp(monUplight);

  // Main solid curved dark-andesite monument wall body
  const monWallBody = createCurvedArcBlock(zArcCenter, 11.42, 12.50, 1.02, 3.32, wallArcSpan, 24);
  pushGateSolid(monWallBody, 0x2f363f);

  // Cantilevered curved stone cornice cap
  const monCornice = createCurvedArcBlock(zArcCenter, 11.31, 12.58, 3.32, 3.46, wallArcSpan + 0.03, 24);
  pushGateSolid(monCornice, 0xdce1e7);

  // Curved front sign plaque (3.5 cm proud of stone face -> zero z-fighting at all distances)
  const monumentSignGeom = createCurvedSignPlaqueGeometry(
    zArcCenter,
    11.385,
    1.08,
    3.26,
    wallArcSpan - 0.025,
    24
  );
  monumentSignGeom.applyMatrix4(gateGroupMatrix);

  // ---------------------------------------------------------------------------
  // 2D. 7 Tall Slender Silver Flagpoles Behind the Curved Monument Wall
  // ---------------------------------------------------------------------------
  for (let i = -3; i <= 3; i++) {
    const poleAngle = i * 0.115;
    const rPole = 14.35; // Concentric arc at lz ~ -8.15 m behind monument wall
    const fx = Math.sin(poleAngle) * rPole;
    const fz = zArcCenter - Math.cos(poleAngle) * rPole;

    // Andesite stone socket plinth
    const socket = new THREE.CylinderGeometry(0.15, 0.19, 0.28, 10);
    socket.translate(fx, 0.90, fz);
    pushGateSolid(socket, 0x383f48);

    // Brushed-steel base collar
    const collar = new THREE.CylinderGeometry(0.085, 0.11, 0.34, 8);
    collar.translate(fx, 1.18, fz);
    pushGateSteel(collar, 0x94a3b8);

    // Tall slender tapered silver flagpole (11.2 m height)
    const poleH = 11.2;
    const pole = new THREE.CylinderGeometry(0.038, 0.068, poleH, 8);
    pole.translate(fx, 1.2 + poleH * 0.5, fz);
    pushGateSteel(pole, 0xdbe4ee);

    // Top metallic ball finial
    const finial = new THREE.SphereGeometry(0.085, 8, 8);
    finial.translate(fx, 1.2 + poleH + 0.06, fz);
    pushGateSteel(finial, 0xf1f5f9);
  }

  // ---------------------------------------------------------------------------
  // 2E. Twin Steel-Louver Gateway Pylons at lx = ±16.20 m
  //     (Straddling outer OSM carriageway edges ±12.36 m with > 1.5 m clean clearance)
  // ---------------------------------------------------------------------------
  const pylonZ = -2.4;

  for (const side of [-1, 1]) {
    const px = side * 16.2;

    // Roadside stone plaza pad (width = 4.6 m -> inner edge at ±13.90 m, 1.54 m clear of asphalt)
    const pad = new THREE.BoxGeometry(4.6, 0.24, 10.6);
    pad.translate(px, 0.14, pylonZ);
    pushGateSolid(pad, 0xd8dde3);

    const subPlinth = new THREE.BoxGeometry(2.6, 0.20, 5.4);
    subPlinth.translate(px, 0.36, pylonZ);
    pushGateSolid(subPlinth, 0xe6eaef);

    // Dark granite/andesite double portal base columns
    for (const bz of [-1.6, 1.6]) {
      const col = new THREE.BoxGeometry(1.48, 4.15, 1.32);
      col.translate(px, 0.46 + 2.075, pylonZ + bz);
      pushGateSolid(col, 0x383f48);
    }

    // Horizontal dark-andesite portal lintel beam
    const lintel = new THREE.BoxGeometry(1.62, 0.90, 4.68);
    lintel.translate(px, 4.42, pylonZ);
    pushGateSolid(lintel, 0x383f48);

    // Warm architectural uplight cove strips (base & lintel crown)
    const baseCove = new THREE.BoxGeometry(1.15, 0.08, 1.82);
    baseCove.translate(px, 0.49, pylonZ);
    pushGateLamp(baseCove);

    const lintelCove = new THREE.BoxGeometry(1.26, 0.10, 3.85);
    lintelCove.translate(px, 4.91, pylonZ);
    pushGateLamp(lintelCove);

    // Pair of tall sleek vertical brushed-steel rectangular portal frames + angled top bars
    for (const fx of [-0.44, 0.44]) {
      // Taller north steel column (reaching y = 14.55 m)
      const legNorth = new THREE.BoxGeometry(0.28, 10.2, 0.35);
      legNorth.translate(px + fx, 9.45, pylonZ - 1.6);
      pushGateSteel(legNorth, 0xcbd5e1);

      // Stepped south steel column (reaching y = 12.95 m)
      const legSouth = new THREE.BoxGeometry(0.28, 8.6, 0.35);
      legSouth.translate(px + fx, 8.65, pylonZ + 1.4);
      pushGateSteel(legSouth, 0xcbd5e1);

      // Sloped top portal frame bar connecting south & north peaks
      const topBar = new THREE.BoxGeometry(0.30, 0.34, 3.65);
      rotX.makeRotationX(0.48);
      topBar.applyMatrix4(rotX);
      topBar.translate(px + fx, 13.75, pylonZ - 0.1);
      pushGateSteel(topBar, 0xdbe4ee);
    }

    // Transverse brushed-steel structural tie spacers between paired frames
    for (const [ty, tz] of [
      [14.35, -1.6],
      [12.75, 1.4],
      [9.2, -1.6],
      [8.4, 1.4],
    ]) {
      const tie = new THREE.BoxGeometry(0.88, 0.20, 0.24);
      tie.translate(px, ty, pylonZ + tz);
      pushGateSteel(tie, 0x94a3b8);
    }

    // 14 Stepped horizontal dark-charcoal louver fins rising inside the steel portal frame
    for (let i = 0; i < 14; i++) {
      const h = 5.15 + i * 0.45;
      const depth = Math.max(0.75, 3.22 - i * 0.16);
      const fin = new THREE.BoxGeometry(1.12, 0.14, depth);
      fin.translate(px, h, pylonZ - 0.18 - i * 0.06);
      pushGateSolid(fin, i % 2 === 0 ? 0x2a2f36 : 0x343a43);
    }

    // Low manicured tropical hedge planter along outer back edge of pylon pad
    const outerPlanter = new THREE.BoxGeometry(1.15, 0.38, 8.8);
    outerPlanter.translate(px + side * 1.62, 0.45, pylonZ);
    pushGateSolid(outerPlanter, 0x383f48);

    const outerHedge = new THREE.BoxGeometry(0.92, 0.62, 8.4);
    outerHedge.translate(px + side * 1.62, 0.92, pylonZ);
    pushGateSolid(outerHedge, 0x568d3e);
  }

  // ===========================================================================
  // 3. MERGE BY MATERIAL INTO 5 ULTRA-CLEAN MESHES (<= 7 RENDER CALLS TOTAL)
  // ===========================================================================
  const group = new THREE.Group();
  group.name = 'zona-1-bundaran-ugm';

  // 1. Matte Architectural Stone, Concrete, Hedges & Louvers (1 mesh)
  const mergedSolid = mergeGeometries(solidParts, false);
  solidParts.forEach((g) => g.dispose());

  const solidMesh = new THREE.Mesh(
    mergedSolid,
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.80,
      metalness: 0.08,
    })
  );
  solidMesh.name = 'bundaran-architecture';
  solidMesh.castShadow = true;
  solidMesh.receiveShadow = true;
  group.add(solidMesh);

  // 2. Brushed Metallic Steelwork: Twin-Lamp Pole, 7 Flagpoles, Handrails, Portal Frames (1 mesh)
  const mergedSteel = mergeGeometries(steelParts, false);
  steelParts.forEach((g) => g.dispose());

  const steelMesh = new THREE.Mesh(
    mergedSteel,
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.32,
      metalness: 0.76,
    })
  );
  steelMesh.name = 'bundaran-steelwork';
  steelMesh.castShadow = true;
  steelMesh.receiveShadow = true;
  group.add(steelMesh);

  // 3. Procedural Surface Atlas: Striped Curb, Plaza Stone Paving & Roundabout Sign (1 mesh)
  const mergedAtlas = mergeGeometries(atlasParts, false);
  atlasParts.forEach((g) => g.dispose());

  const surfaceAtlasTex = createSurfaceAtlasTexture();
  const atlasMesh = new THREE.Mesh(
    mergedAtlas,
    new THREE.MeshStandardMaterial({
      map: surfaceAtlasTex,
      roughness: 0.78,
      metalness: 0.04,
    })
  );
  atlasMesh.name = 'bundaran-textured-surfaces';
  atlasMesh.receiveShadow = true;
  group.add(atlasMesh);

  // 4. Curved "UNIVERSITAS GADJAH MADA" Monument Sign Plaque (1 mesh)
  const monumentSignTex = createMonumentSignTexture();
  const monumentSignMaterial = new THREE.MeshStandardMaterial({
    map: monumentSignTex,
    emissive: new THREE.Color(0xffe6b8),
    emissiveMap: monumentSignTex,
    emissiveIntensity: 0.02,
    roughness: 0.44,
    metalness: 0.22,
  });

  const monumentSignMesh = new THREE.Mesh(monumentSignGeom, monumentSignMaterial);
  monumentSignMesh.name = 'gerbang-monument-sign';
  monumentSignMesh.receiveShadow = true;
  group.add(monumentSignMesh);

  // 5. Emissive Luminaires & Architectural Uplights hooked to Siang / Senja / Malam (1 mesh)
  const mergedLamps = mergeGeometries(lampParts, false);
  lampParts.forEach((g) => g.dispose());

  const lampMaterial = new THREE.MeshStandardMaterial({
    color: 0xfff6e0,
    emissive: 0xffbf5e,
    emissiveIntensity: 0.12,
    roughness: 0.26,
    metalness: 0.0,
  });

  const lampMesh = new THREE.Mesh(mergedLamps, lampMaterial);
  lampMesh.name = 'bundaran-luminaires';
  group.add(lampMesh);

  return {
    group,
    setNightFactor(factor) {
      lampMaterial.emissiveIntensity = 0.12 + factor * 2.45;
      monumentSignMaterial.emissiveIntensity = 0.02 + factor * 0.44;
    },
  };
}
