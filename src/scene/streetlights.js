import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  createBuildingIndex,
  createRng,
  createRoadIndex,
  isFreeSpot,
  projectRoads,
  walkPolyline,
} from './placement.js';

const LAMP_ROADS = ['pancasila', 'kaliurang', 'cik di tiro', 'grafika', 'colombo', 'persatuan'];
const POLE_H = 6.4;
const ARM_LEN = 1.15;
const HEAD_Y = POLE_H + 0.05;
const MAX_LAMPS = 160;

function paint(geom, hex) {
  const g = geom.index ? geom.toNonIndexed() : geom;
  const c = new THREE.Color(hex);
  const col = new Float32Array(g.attributes.position.count * 3);
  for (let i = 0; i < col.length; i += 3) {
    col[i] = c.r;
    col[i + 1] = c.g;
    col[i + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  if (g.attributes.uv) g.deleteAttribute('uv');
  return g;
}

/** Classic UGM dark-green post: fluted base, tapered shaft, collar and cantilever arm (local +X). */
function buildPoleGeometry() {
  const GREEN = 0x1f4a34;
  const base = new THREE.CylinderGeometry(0.2, 0.26, 0.55, 8);
  base.translate(0, 0.275, 0);
  const shaft = new THREE.CylinderGeometry(0.075, 0.12, POLE_H, 8);
  shaft.translate(0, POLE_H * 0.5, 0);
  const collar = new THREE.CylinderGeometry(0.16, 0.16, 0.12, 8);
  collar.translate(0, 1.2, 0);
  const arm = new THREE.CylinderGeometry(0.045, 0.045, ARM_LEN, 6);
  arm.rotateZ(Math.PI / 2);
  arm.translate(ARM_LEN * 0.5, POLE_H - 0.05, 0);
  const parts = [base, shaft, collar, arm].map((g) => paint(g, GREEN));
  const merged = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return merged;
}

/** Lantern head at the arm tip. */
function buildHeadGeometry() {
  const lantern = new THREE.SphereGeometry(0.3, 10, 6);
  lantern.scale(1, 0.75, 1);
  lantern.translate(ARM_LEN, HEAD_Y - 0.12, 0);
  const cap = new THREE.ConeGeometry(0.36, 0.2, 10);
  cap.translate(ARM_LEN, HEAD_Y + 0.12, 0);
  const parts = [paint(lantern, 0xfff1cf), paint(cap, 0x1f4a34)];
  const merged = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return merged;
}

function createGlowTexture() {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0.0, 'rgba(255,236,190,1)');
  g.addColorStop(0.12, 'rgba(255,214,140,0.75)');
  g.addColorStop(0.35, 'rgba(255,184,96,0.28)');
  g.addColorStop(0.65, 'rgba(255,160,70,0.07)');
  g.addColorStop(1.0, 'rgba(255,150,60,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function computeLampPlacements({ roadsFC, buildingsFC }) {
  const roads = projectRoads(roadsFC);
  const ctx = { roadIndex: createRoadIndex(roads), buildingIndex: createBuildingIndex(buildingsFC) };
  const rng = createRng(4242);
  const lamps = []; // { x, z, yaw, scale }
  const SPACING2 = 14 * 14;
  const near = (x, z) => {
    for (let i = 0; i < lamps.length; i++) {
      const dx = lamps[i].x - x;
      const dz = lamps[i].z - z;
      if (dx * dx + dz * dz < SPACING2) return true;
    }
    return false;
  };
  // Arm local +X must point toward road center => direction (-nx,-nz) where n points away from road
  const push = (x, z, awayX, awayZ, scale) => {
    if (!isFreeSpot(x, z, ctx, 0.6, 1.2) || near(x, z)) return false;
    lamps.push({ x, z, yaw: Math.atan2(awayZ, -awayX), scale });
    return true;
  };

  let side = 1;
  for (const r of roads) {
    const name = r.name.toLowerCase();
    if (!LAMP_ROADS.some((n) => name.includes(n))) continue;
    const isPancasila = name.includes('pancasila');
    const spacing = isPancasila ? 30 : 46;
    // Pancasila: both shoulders (median-style dual rows); others alternate sides
    const sides = isPancasila ? [1, -1] : [(side = -side)];
    for (const s of sides) {
      walkPolyline(r.pts, spacing, r.halfW + 1.1, s, rng() * spacing, (x, z, tx, tz, nx, nz) => {
        push(x, z, nx, nz, 1.0);
      });
    }
  }

  // Bundaran perimeter luminaires (outside the landmark footprint), slightly taller
  const bundaranCount = lamps.length;
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2 + 0.17;
    const R = 32;
    push(Math.cos(a) * R, Math.sin(a) * R, Math.cos(a), Math.sin(a), 1.2);
  }
  const bundaranLamps = lamps.length - bundaranCount;

  return { lamps: lamps.slice(0, MAX_LAMPS + bundaranLamps), bundaranLamps };
}

export function createStreetlights(data) {
  const { lamps, bundaranLamps } = computeLampPlacements(data);
  const count = lamps.length;

  const poleMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.35 });
  const headMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.5,
    metalness: 0.0,
    emissive: new THREE.Color(0xffc56a),
    emissiveIntensity: 0.0,
  });
  const poles = new THREE.InstancedMesh(buildPoleGeometry(), poleMat, count);
  const heads = new THREE.InstancedMesh(buildHeadGeometry(), headMat, count);
  poles.name = 'streetlight-poles';
  heads.name = 'streetlight-heads';
  poles.frustumCulled = false;
  heads.frustumCulled = false;

  // Glow: camera-facing additive billboards (instance matrix carries head world position + size)
  const glowUniforms = {
    uMap: { value: createGlowTexture() },
    uOpacity: { value: 0 },
    uFadeNear: { value: 260 },
    uFadeFar: { value: 900 },
  };
  const glowMat = new THREE.ShaderMaterial({
    uniforms: glowUniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vFade;
      uniform float uFadeNear;
      uniform float uFadeFar;
      void main() {
        vUv = uv;
        float size = length(instanceMatrix[0].xyz);
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        vFade = 1.0 - smoothstep(uFadeNear, uFadeFar, -mv.z);
        mv.xy += position.xy * size;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform float uOpacity;
      varying vec2 vUv;
      varying float vFade;
      void main() {
        vec4 t = texture2D(uMap, vUv);
        gl_FragColor = vec4(t.rgb * t.a * uOpacity * vFade, 1.0);
      }
    `,
  });
  const glowGeo = new THREE.PlaneGeometry(1, 1);
  const glow = new THREE.InstancedMesh(glowGeo, glowMat, count);
  glow.name = 'streetlight-glow';
  glow.frustumCulled = false;
  glow.visible = false;
  glow.renderOrder = 5;

  const m = new THREE.Matrix4();
  const gm = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const qi = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const headLocal = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);

  for (let i = 0; i < count; i++) {
    const l = lamps[i];
    q.setFromAxisAngle(up, l.yaw);
    pos.set(l.x, 0.05, l.z);
    scl.setScalar(l.scale);
    m.compose(pos, q, scl);
    poles.setMatrixAt(i, m);
    heads.setMatrixAt(i, m);

    headLocal.set(ARM_LEN, HEAD_Y - 0.12, 0).applyMatrix4(m);
    const size = 4.6 * l.scale;
    gm.compose(headLocal, qi.identity(), scl.setScalar(size));
    glow.setMatrixAt(i, gm);
  }
  poles.instanceMatrix.needsUpdate = true;
  heads.instanceMatrix.needsUpdate = true;
  glow.instanceMatrix.needsUpdate = true;

  const group = new THREE.Group();
  group.name = 'ugm-streetlights';
  group.add(poles, heads, glow);

  return {
    group,
    count,
    bundaranLamps,
    drawCalls: 3,
    /** Hooked into lighting.js: 0 = Siang (off), 0.55 = Senja, 1 = Malam. */
    setNightFactor(factor) {
      const f = THREE.MathUtils.clamp((factor - 0.08) / 0.92, 0, 1);
      const eased = f * f * (3 - 2 * f);
      headMat.emissiveIntensity = eased * 2.6;
      glowUniforms.uOpacity.value = eased * 0.9;
      glow.visible = eased > 0.004;
    },
  };
}
