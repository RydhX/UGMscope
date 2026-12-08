import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT, 'raw-data');
const OUT_DIR = path.join(ROOT, 'public', 'data');

// UGM Area of Interest (AOI) bounding box
const AOI = {
  south: -7.7785,
  west: 110.3700,
  north: -7.7630,
  east: 110.3845,
};

const round5 = (n) => Math.round(n * 1e5) / 1e5;

/**
 * Deterministic hash in [0, 1) from a string seed.
 */
function hash01(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

/**
 * Approximate ring area in square meters near latitude -7.77.
 */
function approxRingAreaSqM(ring) {
  if (!ring || ring.length < 4) return 0;
  const mPerDegLat = 110574;
  const mPerDegLon = 111320 * Math.cos((-7.7758 * Math.PI) / 180);
  let area = 0;
  for (let i = 0, len = ring.length - 1; i < len; i++) {
    const x1 = ring[i][0] * mPerDegLon;
    const y1 = ring[i][1] * mPerDegLat;
    const x2 = ring[i + 1][0] * mPerDegLon;
    const y2 = ring[i + 1][1] * mPerDegLat;
    area += x1 * y2 - x2 * y1;
  }
  return Math.abs(area) * 0.5;
}

/**
 * Sutherland-Hodgman 2D polygon ring clipping against axis-aligned AOI box.
 */
function clipRingToAOI(ring) {
  if (!ring || ring.length < 4) return null;
  // Remove closing duplicate vertex for Sutherland-Hodgman
  let pts = ring.slice(0, -1);
  if (pts.length < 3) return null;

  const edges = [
    { inside: (p) => p[0] >= AOI.west, intersect: (a, b) => [AOI.west, a[1] + ((b[1] - a[1]) * (AOI.west - a[0])) / (b[0] - a[0])] },
    { inside: (p) => p[0] <= AOI.east, intersect: (a, b) => [AOI.east, a[1] + ((b[1] - a[1]) * (AOI.east - a[0])) / (b[0] - a[0])] },
    { inside: (p) => p[1] >= AOI.south, intersect: (a, b) => [a[0] + ((b[0] - a[0]) * (AOI.south - a[1])) / (b[1] - a[1]), AOI.south] },
    { inside: (p) => p[1] <= AOI.north, intersect: (a, b) => [a[0] + ((b[0] - a[0]) * (AOI.north - a[1])) / (b[1] - a[1]), AOI.north] },
  ];

  for (const edge of edges) {
    const input = pts;
    pts = [];
    if (input.length === 0) return null;
    let prev = input[input.length - 1];
    for (const curr of input) {
      const currIn = edge.inside(curr);
      const prevIn = edge.inside(prev);
      if (currIn) {
        if (!prevIn) pts.push(edge.intersect(prev, curr));
        pts.push(curr);
      } else if (prevIn) {
        pts.push(edge.intersect(prev, curr));
      }
      prev = curr;
    }
  }

  if (pts.length < 3) return null;

  // Round to 5 decimal places and deduplicate consecutive vertices
  const rounded = [];
  for (const p of pts) {
    const rp = [round5(p[0]), round5(p[1])];
    const last = rounded[rounded.length - 1];
    if (!last || last[0] !== rp[0] || last[1] !== rp[1]) {
      rounded.push(rp);
    }
  }
  if (rounded.length < 3) return null;

  const first = rounded[0];
  const last = rounded[rounded.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    rounded.push([first[0], first[1]]);
  }
  if (rounded.length < 4) return null;
  if (approxRingAreaSqM(rounded) < 2.0) return null;

  return rounded;
}

function clipPolygonCoords(coords) {
  if (!coords || !coords.length) return null;
  const outer = clipRingToAOI(coords[0]);
  if (!outer) return null;
  const rings = [outer];
  for (let i = 1; i < coords.length; i++) {
    const hole = clipRingToAOI(coords[i]);
    if (hole) rings.push(hole);
  }
  return rings;
}

function clipGeometryPolygonOrMulti(geom) {
  if (!geom) return null;
  if (geom.type === 'Polygon') {
    const clipped = clipPolygonCoords(geom.coordinates);
    return clipped ? { type: 'Polygon', coordinates: clipped } : null;
  }
  if (geom.type === 'MultiPolygon') {
    const polys = [];
    for (const polyCoords of geom.coordinates) {
      const clipped = clipPolygonCoords(polyCoords);
      if (clipped) polys.push(clipped);
    }
    if (polys.length === 0) return null;
    if (polys.length === 1) return { type: 'Polygon', coordinates: polys[0] };
    return { type: 'MultiPolygon', coordinates: polys };
  }
  return null;
}

/**
 * Liang-Barsky segment clipping against AOI bbox.
 */
function clipSegment(p0, p1) {
  let t0 = 0;
  let t1 = 1;
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];

  const checks = [
    [-dx, p0[0] - AOI.west],
    [dx, AOI.east - p0[0]],
    [-dy, p0[1] - AOI.south],
    [dy, AOI.north - p0[1]],
  ];

  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }

  return [
    [p0[0] + t0 * dx, p0[1] + t0 * dy],
    [p0[0] + t1 * dx, p0[1] + t1 * dy],
  ];
}

/**
 * Clips a LineString to AOI and returns an array of rounded LineString coordinate arrays.
 */
function clipLineStringToAOI(coords) {
  if (!coords || coords.length < 2) return [];
  const polylines = [];
  let current = [];

  const pushPt = (pt) => {
    const rp = [round5(pt[0]), round5(pt[1])];
    const last = current[current.length - 1];
    if (!last || last[0] !== rp[0] || last[1] !== rp[1]) {
      current.push(rp);
    }
  };

  for (let i = 0; i < coords.length - 1; i++) {
    const seg = clipSegment(coords[i], coords[i + 1]);
    if (!seg) {
      if (current.length >= 2) polylines.push(current);
      current = [];
    } else {
      const [a, b] = seg;
      if (current.length === 0) {
        pushPt(a);
        pushPt(b);
      } else {
        const last = current[current.length - 1];
        const ra = [round5(a[0]), round5(a[1])];
        if (last[0] !== ra[0] || last[1] !== ra[1]) {
          if (current.length >= 2) polylines.push(current);
          current = [];
          pushPt(a);
        }
        pushPt(b);
      }
    }
  }
  if (current.length >= 2) polylines.push(current);
  return polylines;
}

/**
 * Compute building height in meters from OSM tags or deterministic 4-12 m fallback.
 */
function computeBuildingHeight(props, idStr, outerRing) {
  if (props.height) {
    const parsed = parseFloat(String(props.height).replace(/[^0-9.]/g, ''));
    if (Number.isFinite(parsed) && parsed >= 2.5 && parsed <= 80) {
      return Math.round(parsed * 10) / 10;
    }
  }
  const lvRaw = props['building:levels'];
  if (lvRaw) {
    const lv = parseFloat(String(lvRaw));
    if (Number.isFinite(lv) && lv >= 1 && lv <= 25) {
      return Math.round(lv * 3.5 * 10) / 10;
    }
  }

  // Smart deterministic fallback in [4.0, 12.0] meters based on building type & footprint area
  const bType = String(props.building || 'yes').toLowerCase();
  const area = approxRingAreaSqM(outerRing);
  const r = hash01(idStr);

  if (bType === 'roof' || bType === 'shed' || bType === 'garage') {
    return Math.round((4.0 + r * 1.5) * 10) / 10;
  }
  if (
    bType === 'university' ||
    bType === 'college' ||
    bType === 'hospital' ||
    bType === 'public' ||
    bType === 'commercial' ||
    area > 750
  ) {
    return Math.round((8.5 + r * 3.5) * 10) / 10; // 8.5 - 12.0 m
  }
  if (bType === 'school' || bType === 'office' || area > 260) {
    return Math.round((6.5 + r * 3.5) * 10) / 10; // 6.5 - 10.0 m
  }
  return Math.round((4.2 + r * 2.8) * 10) / 10; // 4.2 - 7.0 m
}

/**
 * Categorize OSM landuse/natural/leisure tags into 'water' | 'park' | 'grass'.
 */
function classifyLanduse(props) {
  if (!props) return null;
  const nat = String(props.natural || '').toLowerCase();
  const lu = String(props.landuse || '').toLowerCase();
  const lei = String(props.leisure || '').toLowerCase();
  const wat = String(props.water || '').toLowerCase();
  const ww = String(props.waterway || '').toLowerCase();

  if (
    nat === 'water' ||
    wat !== '' ||
    lu === 'basin' ||
    lu === 'reservoir' ||
    ww === 'riverbank'
  ) {
    return 'water';
  }
  if (
    lei === 'park' ||
    lei === 'garden' ||
    lei === 'nature_reserve' ||
    lu === 'forest' ||
    lu === 'orchard' ||
    nat === 'wood' ||
    nat === 'scrub' ||
    nat === 'tree_row'
  ) {
    return 'park';
  }
  if (
    lu === 'grass' ||
    lu === 'meadow' ||
    lu === 'village_green' ||
    lu === 'recreation_ground' ||
    lu === 'farmland' ||
    lu === 'greenfield' ||
    lei === 'pitch' ||
    lei === 'stadium' ||
    lei === 'track' ||
    lei === 'playground' ||
    nat === 'grassland'
  ) {
    return 'grass';
  }
  return null;
}

/**
 * Ensure raw-data/ugm-landuse.geojson has actual landuse/water polygon features
 * (recovers automatically via Overpass API if raw export accidentally duplicated roads).
 */
async function ensureValidRawLanduse(rawLandusePath) {
  let raw = JSON.parse(fs.readFileSync(rawLandusePath, 'utf8'));
  const validCount = (raw.features || []).filter(
    (f) =>
      (f.geometry?.type === 'Polygon' || f.geometry?.type === 'MultiPolygon') &&
      classifyLanduse(f.properties) !== null
  ).length;

  if (validCount > 0) return raw;

  console.log(
    '[prep-ugm-data] raw-data/ugm-landuse.geojson contained 0 landuse/water polygons; fetching UGM AOI landuse & water from Overpass...'
  );

  const bbox = `${AOI.south - 0.001},${AOI.west - 0.001},${AOI.north + 0.001},${AOI.east + 0.001}`;
  const query = `[out:json][timeout:25];
(
  way["natural"~"^(water|wood|scrub|grassland)$"](${bbox});
  relation["natural"~"^(water|wood|scrub|grassland)$"](${bbox});
  way["water"](${bbox});
  relation["water"](${bbox});
  way["landuse"~"^(grass|meadow|forest|recreation_ground|village_green|orchard|basin|reservoir|farmland)$"](${bbox});
  relation["landuse"~"^(grass|meadow|forest|recreation_ground|village_green|orchard|basin|reservoir)$"](${bbox});
  way["leisure"~"^(park|pitch|garden|nature_reserve|stadium|playground)$"](${bbox});
  relation["leisure"~"^(park|pitch|garden|nature_reserve|stadium)$"](${bbox});
);
out geom;`;

  const endpoints = [
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass-api.de/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  ];

  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'User-Agent': 'UGMscope-DataPrep/1.0 (https://ugm.ac.id)',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'data=' + encodeURIComponent(query),
      });
      if (!res.ok) {
        console.warn(`[prep-ugm-data] ${url} HTTP ${res.status}`);
        continue;
      }
      const data = await res.json();
      const features = [];
      for (const el of data.elements || []) {
        if (!classifyLanduse(el.tags)) continue;
        if (el.type === 'way' && Array.isArray(el.geometry) && el.geometry.length >= 4) {
          const ring = el.geometry.map((pt) => [pt.lon, pt.lat]);
          const first = ring[0];
          const last = ring[ring.length - 1];
          if (first[0] === last[0] && first[1] === last[1]) {
            features.push({
              type: 'Feature',
              id: `way/${el.id}`,
              properties: el.tags,
              geometry: { type: 'Polygon', coordinates: [ring] },
            });
          }
        } else if (el.type === 'relation' && Array.isArray(el.members)) {
          const outers = [];
          for (const m of el.members) {
            if ((m.role === 'outer' || m.role === '') && Array.isArray(m.geometry) && m.geometry.length >= 4) {
              const ring = m.geometry.map((pt) => [pt.lon, pt.lat]);
              const first = ring[0];
              const last = ring[ring.length - 1];
              if (first[0] === last[0] && first[1] === last[1]) {
                outers.push([ring]);
              }
            }
          }
          if (outers.length === 1) {
            features.push({
              type: 'Feature',
              id: `relation/${el.id}`,
              properties: el.tags,
              geometry: { type: 'Polygon', coordinates: outers[0] },
            });
          } else if (outers.length > 1) {
            features.push({
              type: 'Feature',
              id: `relation/${el.id}`,
              properties: el.tags,
              geometry: { type: 'MultiPolygon', coordinates: outers },
            });
          }
        }
      }
      if (features.length > 0) {
        const fc = {
          type: 'FeatureCollection',
          generator: 'overpass-api',
          timestamp: new Date().toISOString(),
          features,
        };
        fs.writeFileSync(rawLandusePath, JSON.stringify(fc, null, 2));
        console.log(`[prep-ugm-data] Saved ${features.length} raw landuse/water features to raw-data/ugm-landuse.geojson`);
        return fc;
      }
    } catch (err) {
      console.warn(`[prep-ugm-data] Overpass mirror ${url} failed: ${err.message}`);
    }
  }

  return raw;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // 1. Buildings
  const rawBuildings = JSON.parse(
    fs.readFileSync(path.join(RAW_DIR, 'ugm-buildings.geojson'), 'utf8')
  );
  const cleanBuildings = [];
  let idx = 0;

  for (const feat of rawBuildings.features || []) {
    const geom = clipGeometryPolygonOrMulti(feat.geometry);
    if (!geom) continue;
    const props = feat.properties || {};
    const rawId = String(feat.id || props['@id'] || `b${idx}`);
    const shortId = rawId.replace('way/', 'w').replace('relation/', 'r');
    const outerRing = geom.type === 'Polygon' ? geom.coordinates[0] : geom.coordinates[0][0];
    const h = computeBuildingHeight(props, shortId, outerRing);
    const outProps = {
      id: shortId,
      b: String(props.building || 'yes'),
      h,
    };
    if (props.name) outProps.n = String(props.name).trim();

    cleanBuildings.push({
      type: 'Feature',
      properties: outProps,
      geometry: geom,
    });
    idx++;
  }

  // 2. Roads
  const rawRoads = JSON.parse(
    fs.readFileSync(path.join(RAW_DIR, 'ugm-roads.geojson'), 'utf8')
  );
  const cleanRoads = [];

  for (const feat of rawRoads.features || []) {
    const g = feat.geometry;
    if (!g) continue;
    const props = feat.properties || {};
    if (!props.highway) continue;

    const lines =
      g.type === 'LineString'
        ? [g.coordinates]
        : g.type === 'MultiLineString'
          ? g.coordinates
          : [];

    for (const line of lines) {
      const clippedSegments = clipLineStringToAOI(line);
      for (const seg of clippedSegments) {
        const outProps = { hw: String(props.highway) };
        if (props.name) outProps.n = String(props.name).trim();
        cleanRoads.push({
          type: 'Feature',
          properties: outProps,
          geometry: { type: 'LineString', coordinates: seg },
        });
      }
    }
  }

  // 3. Landuse & Water
  const rawLanduse = await ensureValidRawLanduse(path.join(RAW_DIR, 'ugm-landuse.geojson'));
  const cleanLanduse = [];

  for (const feat of rawLanduse.features || []) {
    const category = classifyLanduse(feat.properties);
    if (!category) continue;
    const geom = clipGeometryPolygonOrMulti(feat.geometry);
    if (!geom) continue;
    cleanLanduse.push({
      type: 'Feature',
      properties: { t: category },
      geometry: geom,
    });
  }

  const outputs = [
    { name: 'ugm-buildings.json', features: cleanBuildings },
    { name: 'ugm-roads.json', features: cleanRoads },
    { name: 'ugm-landuse.json', features: cleanLanduse },
  ];

  let totalBytes = 0;
  console.log('\n=== UGMscope Data Prep Summary ===');
  for (const out of outputs) {
    const outPath = path.join(OUT_DIR, out.name);
    const json = JSON.stringify({ type: 'FeatureCollection', features: out.features });
    fs.writeFileSync(outPath, json);
    const bytes = Buffer.byteLength(json, 'utf8');
    totalBytes += bytes;
    console.log(
      `  ${out.name.padEnd(20)} : ${String(out.features.length).padStart(5)} features | ${(bytes / 1024).toFixed(2)} KB`
    );
  }
  console.log(`  TOTAL PAYLOAD        : ${(totalBytes / 1024).toFixed(2)} KB (${(totalBytes / (1024 * 1024)).toFixed(3)} MB)\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
