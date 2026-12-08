import { localToLatLon } from '../gis/projection.js';

export const CAMERA_PRESETS = [
  {
    id: 'overview',
    label: 'Overview UGM',
    position: { x: 165, y: 860, z: 420 },
    target: { x: 85, y: 0, z: -640 },
  },
  {
    id: 'bundaran',
    label: 'Bundaran & GIK',
    position: { x: 74, y: 66, z: 86 },
    target: { x: 8, y: 3, z: -28 },
  },
  {
    id: 'gsp',
    label: 'GSP & Balairung',
    position: { x: 275, y: 155, z: -465 },
    target: { x: 175, y: 8, z: -745 },
  },
  {
    id: 'tilc',
    label: 'TILC Vokasi',
    position: { x: -135, y: 115, z: 45 },
    target: { x: -230, y: 6, z: -115 },
  },
  {
    id: 'ft',
    label: 'FT UGM',
    position: { x: -255, y: 185, z: -920 },
    target: { x: -435, y: 8, z: -1185 },
  },
  {
    id: 'lembah',
    label: 'Lembah UGM',
    position: { x: 855, y: 160, z: -420 },
    target: { x: 690, y: 4, z: -655 },
  },
];

const LIGHTING_MODES = [
  { id: 'siang', label: 'Siang' },
  { id: 'senja', label: 'Senja' },
  { id: 'malam', label: 'Malam' },
];

export function createHUD({ container, onSelectCameraPreset, onSelectLighting, onToggleProjection, blurDefaultOn = true }) {
  const blurEl = document.createElement('div');
  blurEl.className = 'tilt-shift';
  blurEl.setAttribute('aria-hidden', 'true');
  blurEl.innerHTML = '<div class="tilt-band tilt-top"></div><div class="tilt-band tilt-bottom"></div>';
  blurEl.classList.toggle('is-off', !blurDefaultOn);
  container.appendChild(blurEl);

  const hudEl = document.createElement('div');
  hudEl.className = 'hud-root';

  hudEl.innerHTML = `
    <header class="hud-card hud-header" aria-label="UGMscope status">
      <div class="hud-brand-row">
        <span class="hud-brand-mark" aria-hidden="true"></span>
        <h1 class="hud-title">UGMscope</h1>
        <span class="hud-badge" id="hud-perf">60 FPS · 0 calls</span>
      </div>
      <div class="hud-meta-row">
        <span class="hud-coords" id="hud-coords">7.7760°S, 110.3761°E</span>
        <span class="hud-sep" aria-hidden="true">·</span>
        <span class="hud-zone">Yogyakarta</span>
      </div>
    </header>

    <nav class="hud-dock-wrap" aria-label="Kontrol kamera dan pencahayaan">
      <div class="hud-card hud-dock">
        <div class="hud-presets" role="group" aria-label="Lokasi Kampus">
          ${CAMERA_PRESETS.map(
            (p, idx) =>
              `<button type="button" class="hud-btn ${idx === 1 ? 'is-active' : ''}" data-preset="${p.id}">${p.label}</button>`
          ).join('')}
        </div>
        <div class="hud-divider" aria-hidden="true"></div>
        <div class="hud-lighting" role="group" aria-label="Waktu Pencahayaan">
          ${LIGHTING_MODES.map(
            (m, idx) =>
              `<button type="button" class="hud-seg-btn ${idx === 0 ? 'is-active' : ''}" data-light="${m.id}">${m.label}</button>`
          ).join('')}
        </div>
        <div class="hud-divider" aria-hidden="true"></div>
        <button type="button" class="hud-btn hud-blur-btn ${blurDefaultOn ? 'is-on' : ''}" id="hud-blur" aria-pressed="${blurDefaultOn}" title="Tilt-shift blur">Blur <span class="hud-blur-state">${blurDefaultOn ? 'ON' : 'OFF'}</span></button>
        <button type="button" class="hud-btn hud-proj-btn" id="hud-proj" aria-pressed="false" title="Perspective / Orthographic camera"><span class="hud-proj-state">Persp</span></button>
      </div>
    </nav>
  `;

  container.appendChild(hudEl);

  const perfEl = hudEl.querySelector('#hud-perf');
  const coordsEl = hudEl.querySelector('#hud-coords');
  const presetBtns = Array.from(hudEl.querySelectorAll('[data-preset]'));
  const lightBtns = Array.from(hudEl.querySelectorAll('[data-light]'));

  for (const btn of presetBtns) {
    btn.addEventListener('click', () => {
      const id = btn.dataset.preset;
      const preset = CAMERA_PRESETS.find((p) => p.id === id);
      if (!preset) return;
      for (const b of presetBtns) b.classList.toggle('is-active', b === btn);
      if (onSelectCameraPreset) onSelectCameraPreset(preset);
    });
  }

  for (const btn of lightBtns) {
    btn.addEventListener('click', () => {
      const id = btn.dataset.light;
      for (const b of lightBtns) b.classList.toggle('is-active', b === btn);
      hudEl.dataset.theme = id === 'malam' ? 'night' : 'light';
      if (onSelectLighting) onSelectLighting(id);
    });
  }

  const blurBtn = hudEl.querySelector('#hud-blur');
  const blurState = blurBtn.querySelector('.hud-blur-state');
  blurBtn.addEventListener('click', () => {
    const on = blurEl.classList.contains('is-off');
    blurEl.classList.toggle('is-off', !on);
    blurBtn.classList.toggle('is-on', on);
    blurBtn.setAttribute('aria-pressed', String(on));
    blurState.textContent = on ? 'ON' : 'OFF';
  });

  const projBtn = hudEl.querySelector('#hud-proj');
  const projState = projBtn.querySelector('.hud-proj-state');
  projBtn.addEventListener('click', () => {
    const ortho = !projBtn.classList.contains('is-on');
    projBtn.classList.toggle('is-on', ortho);
    projBtn.setAttribute('aria-pressed', String(ortho));
    projState.textContent = ortho ? 'Ortho' : 'Persp';
    if (onToggleProjection) onToggleProjection(ortho);
  });

  let lastFps = -1;
  let lastCalls = -1;
  let lastLat4 = '';
  let lastLon4 = '';

  return {
    clearActivePreset() {
      for (const b of presetBtns) b.classList.remove('is-active');
    },
    setActivePreset(id) {
      for (const b of presetBtns) b.classList.toggle('is-active', b.dataset.preset === id);
    },
    updateStats(fps, drawCalls) {
      if (fps !== lastFps || drawCalls !== lastCalls) {
        lastFps = fps;
        lastCalls = drawCalls;
        perfEl.textContent = `${fps} FPS · ${drawCalls} calls`;
      }
    },
    updateCoordinates(localX, localZ) {
      const { lat, lon } = localToLatLon(localX, localZ);
      const latStr = Math.abs(lat).toFixed(4);
      const lonStr = lon.toFixed(4);
      if (latStr !== lastLat4 || lonStr !== lastLon4) {
        lastLat4 = latStr;
        lastLon4 = lonStr;
        coordsEl.textContent = `${latStr}°S, ${lonStr}°E`;
      }
    },
  };
}
