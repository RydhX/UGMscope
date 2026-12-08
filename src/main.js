import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadBaseGISLayer } from './gis/base-layer.js';
import { createBundaranUGMLandmark } from './landmarks/bundaran-ugm.js';
import { createZona1Buildings } from './landmarks/zona1-buildings.js';
import { createLightingController } from './scene/lighting.js';
import { createFoliage } from './scene/foliage.js';
import { createStreetlights } from './scene/streetlights.js';
import { CAMERA_PRESETS, createHUD } from './ui/hud.js';

const app = document.getElementById('app');

const isMobile =
  /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
  window.matchMedia('(pointer: coarse)').matches;

const getCappedDPR = () =>
  Math.min(window.devicePixelRatio || 1, isMobile ? 1.25 : 1.0);

// Pure forward WebGL renderer (zero post-processing, zero heavy passes)
const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance',
  stencil: false,
  depth: true,
});
renderer.domElement.className = 'ugm-canvas';
renderer.setPixelRatio(getCappedDPR());
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.04;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = isMobile ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();

const perspCamera = new THREE.PerspectiveCamera(
  42,
  window.innerWidth / window.innerHeight,
  2,
  4000
);

let camera = perspCamera;

// Orthographic twin: fixed base frustum height; framing is driven by camera.zoom
const ORTHO_BASE_H = 400;
const orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 2, 4000);
function syncOrthoFrustum() {
  const aspect = window.innerWidth / window.innerHeight;
  orthoCamera.left = (-ORTHO_BASE_H * aspect) / 2;
  orthoCamera.right = (ORTHO_BASE_H * aspect) / 2;
  orthoCamera.top = ORTHO_BASE_H / 2;
  orthoCamera.bottom = -ORTHO_BASE_H / 2;
  orthoCamera.updateProjectionMatrix();
}
syncOrthoFrustum();
// Perspective distance <-> ortho zoom (same visible height at the target plane)
const distToZoom = (d) => ORTHO_BASE_H / (2 * d * Math.tan(THREE.MathUtils.degToRad(perspCamera.fov * 0.5)));
const zoomToDist = (z) => ORTHO_BASE_H / (2 * z * Math.tan(THREE.MathUtils.degToRad(perspCamera.fov * 0.5)));

// Start at Zona 1 Hero Landmark: Bundaran UGM & Gerbang Jl. Pancasila
const initialPreset = CAMERA_PRESETS[1];
perspCamera.position.set(
  initialPreset.position.x,
  initialPreset.position.y,
  initialPreset.position.z
);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(
  initialPreset.target.x,
  initialPreset.target.y,
  initialPreset.target.z
);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.screenSpacePanning = false;
controls.minDistance = 24;
controls.maxDistance = 1750;
controls.maxPolarAngle = Math.PI * 0.482;
controls.minZoom = distToZoom(controls.maxDistance);
controls.maxZoom = distToZoom(controls.minDistance);
controls.update();

// Zona 1 Procedural Hero Landmark at (0, 0, 0)
const bundaranLandmark = createBundaranUGMLandmark();
scene.add(bundaranLandmark.group);

let zona1Buildings = null;
let foliage = null;

// Editorial Siang / Senja / Malam lighting controller
const lighting = createLightingController(scene, (nightFactor) => {
  bundaranLandmark.setNightFactor(nightFactor);
  if (zona1Buildings) zona1Buildings.setNightFactor(nightFactor);
});

// Pre-allocated camera fly-to buffers (zero allocations in RAF)
const flyFromPos = new THREE.Vector3();
const flyToPos = new THREE.Vector3();
const flyFromTarget = new THREE.Vector3();
const flyToTarget = new THREE.Vector3();
const flyDir = new THREE.Vector3();
let flyFromZoom = 1;
let flyToZoom = 1;
let isFlying = false;
let flyElapsed = 0;
const flyDuration = 1.05;

function flyToPreset(preset) {
  flyFromPos.copy(camera.position);
  flyFromTarget.copy(controls.target);
  flyToPos.set(preset.position.x, preset.position.y, preset.position.z);
  flyToTarget.set(preset.target.x, preset.target.y, preset.target.z);
  flyFromZoom = orthoCamera.zoom;
  flyToZoom = distToZoom(flyToPos.distanceTo(flyToTarget));
  flyElapsed = 0;
  isFlying = true;
}

const hud = createHUD({
  container: app,
  onSelectCameraPreset(preset) {
    flyToPreset(preset);
  },
  onSelectLighting(modeId) {
    lighting.setPreset(modeId);
  },
  onToggleProjection(ortho) {
    setProjection(ortho);
  },
  blurDefaultOn: !isMobile,
});

function setProjection(ortho) {
  const next = ortho ? orthoCamera : perspCamera;
  if (next === camera) return;
  isFlying = false;
  flyDir.copy(camera.position).sub(controls.target);
  let dist = flyDir.length() || 1;
  flyDir.divideScalar(dist);
  if (ortho) {
    orthoCamera.zoom = THREE.MathUtils.clamp(distToZoom(dist), controls.minZoom, controls.maxZoom);
  } else {
    dist = THREE.MathUtils.clamp(zoomToDist(orthoCamera.zoom), controls.minDistance, controls.maxDistance);
  }
  next.position.copy(controls.target).addScaledVector(flyDir, dist);
  next.up.copy(camera.up);
  next.lookAt(controls.target);
  if (ortho) orthoCamera.updateProjectionMatrix();
  camera = next;
  controls.object = next;
  controls.update();
}

controls.addEventListener('start', () => {
  if (isFlying) {
    isFlying = false;
  }
});

// Lightweight loading indicator
const loaderEl = document.createElement('div');
loaderEl.className = 'hud-card hud-loader';
loaderEl.textContent = 'Memuat peta kampus UGM…';
app.appendChild(loaderEl);

loadBaseGISLayer()
  .then(({ group, buildingsFC, roadsFC, landuseFC }) => {
    scene.add(group);
    foliage = createFoliage({ roadsFC, landuseFC, buildingsFC });
    scene.add(foliage.group);
    const streetlights = createStreetlights({ roadsFC, buildingsFC });
    scene.add(streetlights.group);
    lighting.addNightListener((f) => streetlights.setNightFactor(f));
    console.info(
      `[UGMscope] trees=${foliage.count} (road ${foliage.counts.road}, landmark ${foliage.counts.landmark}, landuse ${foliage.counts.landuse}) lamps=${streetlights.count} (bundaran ${streetlights.bundaranLamps})`
    );
    zona1Buildings = createZona1Buildings(buildingsFC);
    zona1Buildings.setNightFactor(lighting.nightFactor);
    scene.add(zona1Buildings.group);
    loaderEl.classList.add('is-hidden');
    setTimeout(() => loaderEl.remove(), 300);
  })
  .catch((err) => {
    console.error('[UGMscope] Failed to load GIS layers:', err);
    loaderEl.textContent = 'Gagal memuat data GIS';
  });

window.addEventListener('resize', () => {
  perspCamera.aspect = window.innerWidth / window.innerHeight;
  perspCamera.updateProjectionMatrix();
  syncOrthoFrustum();
  renderer.setPixelRatio(getCappedDPR());
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Zero-allocation render loop
let prevTime = performance.now();
let fpsFrames = 0;
let fpsAccum = 0;
let displayedFps = 60;

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 * 0.5;
}

function animate(now) {
  requestAnimationFrame(animate);

  const rawDt = (now - prevTime) * 0.001;
  prevTime = now;
  const dt = rawDt > 0.1 ? 0.1 : rawDt;

  if (isFlying) {
    flyElapsed += dt;
    const u = flyElapsed >= flyDuration ? 1 : flyElapsed / flyDuration;
    const e = easeInOutCubic(u);
    camera.position.lerpVectors(flyFromPos, flyToPos, e);
    controls.target.lerpVectors(flyFromTarget, flyToTarget, e);
    if (camera === orthoCamera) {
      orthoCamera.zoom = flyFromZoom + (flyToZoom - flyFromZoom) * e;
      orthoCamera.updateProjectionMatrix();
    }
    if (u >= 1) isFlying = false;
  }

  controls.update();
  lighting.update(dt, controls.target);
  if (foliage) foliage.update(now * 0.001);

  renderer.render(scene, camera);

  // Telemetry update (throttled to ~2.5 Hz to avoid DOM layout churn)
  fpsFrames++;
  fpsAccum += rawDt;
  if (fpsAccum >= 0.4) {
    displayedFps = Math.min(60, Math.round(fpsFrames / fpsAccum));
    fpsFrames = 0;
    fpsAccum = 0;
    hud.updateStats(displayedFps, renderer.info.render.calls);
  }
  hud.updateCoordinates(controls.target.x, controls.target.z);
}

requestAnimationFrame(animate);
