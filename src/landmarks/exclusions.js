/**
 * Hero Landmark exclusion zones and exact OSM building ID sets (origin = Bundaran UGM).
 * OSM buildings matching EXCLUDED_BUILDING_IDS or falling inside EXCLUSION_ZONES
 * are skipped by base-layer.js to prevent z-fighting and overlap with procedural hero landmarks.
 */

export const ZONA1_HERO_IDS = {
  // 1. GIK UGM (Gelanggang Inovasi & Kreativitas) + Joglo GIK + West Kantin Pavilion (3 polygons)
  gik: [
    'w1481205072', // Main sweeping GIK UGM complex (30,547 m², 154 vertices)
    'w1435095708', // Joglo GIK (1,718 m², eastern pine-courtyard Javanese pavilion)
    'w1481205073', // GIK Western Kantin / Upper Pavilion block (1,050 m²)
  ],

  // 2. Wisma Kagama compound directly East of Jl. Pancasila (8 polygons)
  wismaKagama: [
    'w189171595', // Wisma Kagama main north hospitality & conference wing
    'w121211661', // Wisma KAGAMA main south Pendopo / Limasan multipurpose hall
    'w362692420', // Courtyard guest pavilion NW
    'w362692545', // Courtyard guest pavilion NE
    'w362692457', // Courtyard guest pavilion SW
    'w362692367', // Courtyard guest pavilion SE
    'w362692436', // South annex wing west
    'w362692405', // South annex wing east
  ],

  // 3. RS Panti Rapih hospital complex SE of Bundaran, East of Jl. Cik Di Tiro (51 polygons)
  pantiRapih: [
    'r8338672',
    'r15594834',
    'w783799127',
    'w783799126',
    'w362134621',
    'w410430102',
    'w362134616',
    'w362133315',
    'w362134620',
    'w410430104',
    'w410430110',
    'w362133310',
    'w362134071',
    'w362133326',
    'w362134429',
    'w410430106',
    'w410430105',
    'w362134064',
    'w362134295',
    'w362134499',
    'w362133406',
    'w362133683',
    'w362134224',
    'w362134381',
    'w1482644791',
    'w362134309',
    'w410430107',
    'w362133875',
    'w362134423', // Elevated hospital skybridge (layer=1)
    'w410430112',
    'w362133964',
    'w362133685',
    'w410430111',
    'w410430113',
    'w362134578',
    'w362134538',
    'w362134307',
    'w1482380278',
    'w1482318888',
    'w362133297',
    'w362134211',
    'w1482366877',
    'w362133765',
    'w362133879',
    'w362134583',
    'w362133781',
    'w1482622735',
    'w1482380281',
    'w362134197',
    'w362133838',
    'w1485111797',
  ],
};

export const EXCLUDED_BUILDING_IDS = new Set([
  ...ZONA1_HERO_IDS.gik,
  ...ZONA1_HERO_IDS.wismaKagama,
  ...ZONA1_HERO_IDS.pantiRapih,
]);

export const EXCLUSION_ZONES = [
  {
    id: 'zona-1-bundaran-ugm',
    type: 'circle',
    x: 0,
    z: 0,
    radius: 25,
  },
  {
    id: 'zona-1-gerbang-pancasila',
    type: 'box',
    minX: -2,
    maxX: 44,
    minZ: -70,
    maxZ: -30,
  },
];

function pointInZone(x, z, zone) {
  if (zone.type === 'circle') {
    const dx = x - zone.x;
    const dz = z - zone.z;
    return dx * dx + dz * dz <= zone.radius * zone.radius;
  }
  if (zone.type === 'box') {
    return x >= zone.minX && x <= zone.maxX && z >= zone.minZ && z <= zone.maxZ;
  }
  return false;
}

export function isPointExcluded(x, z) {
  for (let i = 0; i < EXCLUSION_ZONES.length; i++) {
    if (pointInZone(x, z, EXCLUSION_ZONES[i])) return true;
  }
  return false;
}

/**
 * Checks whether an OSM building ID or projected outer ring [{ x, z }, ...] is excluded.
 */
export function isFootprintExcluded(localPts, featureId = null) {
  if (featureId && EXCLUDED_BUILDING_IDS.has(featureId)) return true;
  if (!localPts || localPts.length === 0) return false;
  let sumX = 0;
  let sumZ = 0;
  for (let i = 0; i < localPts.length; i++) {
    const p = localPts[i];
    if (isPointExcluded(p.x, p.z)) return true;
    sumX += p.x;
    sumZ += p.z;
  }
  return isPointExcluded(sumX / localPts.length, sumZ / localPts.length);
}
