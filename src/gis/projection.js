// Shared World Origin locked at exact OSM Bundaran UGM roundabout centroid -> Three.js (0, 0, 0)
// Fitted from OSM ways 1460805468..1460805473 (42 vertices, centerline radius = 19.67 m)
export const ORIGIN_LAT = -7.7760111;
export const ORIGIN_LON = 110.3760677;

export const AOI_BOUNDS = {
  south: -7.7785,
  west: 110.3700,
  north: -7.7630,
  east: 110.3845,
};

const DEG_TO_RAD = Math.PI / 180;
const PHI = ORIGIN_LAT * DEG_TO_RAD;

// WGS84 local tangent plane scale factors at latitude -7.7758 deg
export const METERS_PER_DEG_LAT =
  111132.92 - 559.82 * Math.cos(2 * PHI) + 1.175 * Math.cos(4 * PHI);
export const METERS_PER_DEG_LON =
  111412.84 * Math.cos(PHI) - 93.5 * Math.cos(3 * PHI);

/**
 * Projects WGS84 (lat, lon) to local Three.js meters relative to Bundaran UGM (0, 0, 0).
 * +X = East, -Z = North, +Y = Up.
 */
export function latLonToLocal(lat, lon) {
  return {
    x: (lon - ORIGIN_LON) * METERS_PER_DEG_LON,
    z: -(lat - ORIGIN_LAT) * METERS_PER_DEG_LAT,
  };
}

/**
 * Inverse projection from local Three.js (x, z) meters back to WGS84 (lat, lon).
 */
export function localToLatLon(x, z) {
  return {
    lat: ORIGIN_LAT - z / METERS_PER_DEG_LAT,
    lon: ORIGIN_LON + x / METERS_PER_DEG_LON,
  };
}

/**
 * Computes exact local meter bounds of the UGM AOI plinth.
 */
export function getAOILocalBounds() {
  const sw = latLonToLocal(AOI_BOUNDS.south, AOI_BOUNDS.west);
  const ne = latLonToLocal(AOI_BOUNDS.north, AOI_BOUNDS.east);
  return {
    minX: sw.x,
    maxX: ne.x,
    minZ: ne.z, // North is negative Z
    maxZ: sw.z, // South is positive Z
    width: ne.x - sw.x,
    depth: sw.z - ne.z,
    centerX: (sw.x + ne.x) * 0.5,
    centerZ: (sw.z + ne.z) * 0.5,
  };
}
