import * as THREE from 'three';

export const LIGHTING_PRESETS = {
  siang: {
    id: 'siang',
    label: 'Siang',
    background: 0xdbe8f5,
    fogColor: 0xdbe8f5,
    fogNear: 1350,
    fogFar: 3400,
    hemiSky: 0x7ea8d8,
    hemiGround: 0x3b444f,
    hemiIntensity: 1.35,
    sunColor: 0xfff1d6,
    sunIntensity: 2.6,
    // ~36° elevation: horizontal run 462 → y = 462 * tan(36°) ≈ 336
    sunOffset: new THREE.Vector3(360, 336, 290),
    nightFactor: 0.0,
  },
  senja: {
    id: 'senja',
    label: 'Senja',
    background: 0xf0dcd0,
    fogColor: 0xebd4c7,
    fogNear: 1150,
    fogFar: 3100,
    hemiSky: 0xffd7ba,
    hemiGround: 0x7b6d68,
    hemiIntensity: 1.05,
    sunColor: 0xff9454,
    sunIntensity: 2.05,
    sunOffset: new THREE.Vector3(-460, 230, 260),
    nightFactor: 0.55,
  },
  malam: {
    id: 'malam',
    label: 'Malam',
    background: 0x131b28,
    fogColor: 0x131b28,
    fogNear: 1100,
    fogFar: 3000,
    hemiSky: 0x4b6b94,
    hemiGround: 0x1a202c,
    hemiIntensity: 0.95,
    sunColor: 0x9ab8e6,
    sunIntensity: 1.05,
    sunOffset: new THREE.Vector3(-280, 460, -240),
    nightFactor: 1.0,
  },
};

export function createLightingController(scene, onNightFactorChange) {
  const initial = LIGHTING_PRESETS.siang;

  const bgColor = new THREE.Color(initial.background);
  const fogColor = new THREE.Color(initial.fogColor);
  scene.background = bgColor;
  scene.fog = new THREE.Fog(fogColor, initial.fogNear, initial.fogFar);

  const hemiLight = new THREE.HemisphereLight(
    initial.hemiSky,
    initial.hemiGround,
    initial.hemiIntensity
  );
  hemiLight.position.set(0, 300, 0);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(initial.sunColor, initial.sunIntensity);
  sunLight.position.copy(initial.sunOffset);
  sunLight.castShadow = true;

  // Hard performance cap: single lightweight 1024px directional shadow map
  sunLight.shadow.mapSize.set(1024, 1024);
  sunLight.shadow.camera.near = 60;
  sunLight.shadow.camera.far = 1650;
  const frustum = 460;
  sunLight.shadow.camera.left = -frustum;
  sunLight.shadow.camera.right = frustum;
  sunLight.shadow.camera.top = frustum;
  sunLight.shadow.camera.bottom = -frustum;
  sunLight.shadow.bias = -0.00045;
  sunLight.shadow.normalBias = 0.03;

  scene.add(sunLight);
  scene.add(sunLight.target);

  // Pre-allocated interpolation state (zero per-frame allocations)
  const targetBg = new THREE.Color(initial.background);
  const targetFog = new THREE.Color(initial.fogColor);
  const targetHemiSky = new THREE.Color(initial.hemiSky);
  const targetHemiGround = new THREE.Color(initial.hemiGround);
  const targetSunColor = new THREE.Color(initial.sunColor);
  const currentSunOffset = initial.sunOffset.clone();
  const targetSunOffset = initial.sunOffset.clone();

  let targetFogNear = initial.fogNear;
  let targetFogFar = initial.fogFar;
  let targetHemiInt = initial.hemiIntensity;
  let targetSunInt = initial.sunIntensity;
  let currentNightFactor = initial.nightFactor;
  let targetNightFactor = initial.nightFactor;
  let currentPresetId = 'siang';
  let transitioning = false;
  const nightListeners = onNightFactorChange ? [onNightFactorChange] : [];
  const emitNight = () => {
    for (let i = 0; i < nightListeners.length; i++) nightListeners[i](currentNightFactor);
  };

  function setPreset(id) {
    const p = LIGHTING_PRESETS[id];
    if (!p) return;
    currentPresetId = id;
    targetBg.setHex(p.background);
    targetFog.setHex(p.fogColor);
    targetHemiSky.setHex(p.hemiSky);
    targetHemiGround.setHex(p.hemiGround);
    targetSunColor.setHex(p.sunColor);
    targetSunOffset.copy(p.sunOffset);
    targetFogNear = p.fogNear;
    targetFogFar = p.fogFar;
    targetHemiInt = p.hemiIntensity;
    targetSunInt = p.sunIntensity;
    targetNightFactor = p.nightFactor;
    transitioning = true;
  }

  function update(dt, focusTarget) {
    if (transitioning) {
      const alpha = 1 - Math.exp(-4.5 * dt);
      bgColor.lerp(targetBg, alpha);
      fogColor.lerp(targetFog, alpha);
      scene.fog.color.copy(fogColor);
      scene.fog.near += (targetFogNear - scene.fog.near) * alpha;
      scene.fog.far += (targetFogFar - scene.fog.far) * alpha;

      hemiLight.color.lerp(targetHemiSky, alpha);
      hemiLight.groundColor.lerp(targetHemiGround, alpha);
      hemiLight.intensity += (targetHemiInt - hemiLight.intensity) * alpha;

      sunLight.color.lerp(targetSunColor, alpha);
      sunLight.intensity += (targetSunInt - sunLight.intensity) * alpha;
      currentSunOffset.lerp(targetSunOffset, alpha);

      currentNightFactor += (targetNightFactor - currentNightFactor) * alpha;
      emitNight();

      if (Math.abs(targetSunInt - sunLight.intensity) < 0.002 &&
          Math.abs(targetNightFactor - currentNightFactor) < 0.002) {
        currentNightFactor = targetNightFactor;
        emitNight();
        transitioning = false;
      }
    }

    // Keep lightweight 1024px shadow frustum anchored around camera target
    if (focusTarget) {
      sunLight.target.position.set(focusTarget.x, 0, focusTarget.z);
      sunLight.position.set(
        focusTarget.x + currentSunOffset.x,
        currentSunOffset.y,
        focusTarget.z + currentSunOffset.z
      );
    }
  }

  return {
    get currentPreset() {
      return currentPresetId;
    },
    get nightFactor() {
      return currentNightFactor;
    },
    setPreset,
    update,
    addNightListener(fn) {
      nightListeners.push(fn);
      fn(currentNightFactor);
    },
  };
}
