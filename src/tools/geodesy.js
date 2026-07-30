import { Cartesian3, Cartographic, Ellipsoid, EllipsoidGeodesic } from 'cesium'

/**
 * Pure geodesy helpers.
 *
 * Kept free of Viewer/Scene references on purpose: these are the only parts of
 * the measurement pipeline worth unit-testing, and they run in plain Node.
 */

/**
 * Walk the geodesic (shortest path on the ellipsoid) between two points and
 * return evenly spaced samples.
 *
 * Why not just lerp the Cartesians? A straight line in ECEF cuts *through* the
 * ellipsoid. Over 10 km the sag is ~2 m; over 500 km it is kilometres. Sampling
 * along the geodesic keeps every sample on the surface where terrain lives.
 *
 * @param {Cartesian3} start
 * @param {Cartesian3} end
 * @param {{ellipsoid?: Ellipsoid, maxStep?: number, maxSamples?: number}} [options]
 *   maxStep    target spacing in metres (finer = better terrain fidelity, slower)
 *   maxSamples hard cap so a 2000 km segment cannot spawn 40k samples
 * @returns {{surfaceDistance: number, samples: Cartographic[]}}
 *   samples have height 0 — the caller fills in terrain heights.
 */
export function densifyGeodesic(start, end, options = {}) {
  const ellipsoid = options.ellipsoid ?? Ellipsoid.WGS84
  const maxStep = options.maxStep ?? 50
  const maxSamples = options.maxSamples ?? 256

  const from = Cartographic.fromCartesian(start, ellipsoid)
  const to = Cartographic.fromCartesian(end, ellipsoid)

  // Degenerate segment: same pixel clicked twice, or a zero-length drag.
  if (Cartesian3.equalsEpsilon(start, end, 0, 1e-6)) {
    return { surfaceDistance: 0, samples: [from] }
  }

  const geodesic = new EllipsoidGeodesic(from, to, ellipsoid)
  const surfaceDistance = geodesic.surfaceDistance

  const count = Math.min(
    maxSamples,
    Math.max(2, Math.ceil(surfaceDistance / maxStep) + 1)
  )

  const samples = []
  for (let i = 0; i < count; i += 1) {
    const fraction = i / (count - 1)
    samples.push(geodesic.interpolateUsingFraction(fraction))
  }

  // interpolateUsingFraction ignores endpoint heights and returns height 0.
  // Restore the real endpoints so the caller's first/last sample is exact.
  samples[0] = from
  samples[samples.length - 1] = to

  return { surfaceDistance, samples }
}

/**
 * Sum 3D distances between consecutive samples.
 *
 * This is the "terrain-following" (slope) length: with heights filled in from
 * terrain it is always >= the surface distance, because climbing costs length.
 *
 * @param {Cartographic[]} samples
 * @param {Ellipsoid} [ellipsoid]
 * @returns {number} metres
 */
export function polylineLength3D(samples, ellipsoid = Ellipsoid.WGS84) {
  if (!Array.isArray(samples) || samples.length < 2) return 0

  let total = 0
  let previous = Cartographic.toCartesian(samples[0], ellipsoid)

  for (let i = 1; i < samples.length; i += 1) {
    const current = Cartographic.toCartesian(samples[i], ellipsoid)
    total += Cartesian3.distance(previous, current)
    previous = current
  }

  return total
}

/**
 * Signed area of a polygon on a sphere, in square metres.
 *
 * Uses the discrete Gauss–Bonnet / spherical-excess identity:
 *
 *   A = R²/2 · Σ (λᵢ₊₁ − λᵢ₋₁) · sin φᵢ
 *
 * Why not project to a plane and use the shoelace formula? Because that is only
 * valid over a few kilometres. A 200 km × 200 km polygon measured in plate
 * carrée is off by double digits of percent, and the error grows with latitude —
 * the classic "my area is wrong in Norway but fine in Kenya" bug report.
 *
 * The sign encodes winding order (positive = counter-clockwise seen from
 * outside), which callers can use to detect hole vs. shell. Most just take the
 * absolute value.
 *
 * Sphere, not ellipsoid: authalic-radius sphere keeps the error under ~0.1% for
 * any polygon, which is far below the pixel-level error of clicking on terrain.
 *
 * @param {Cartographic[]} ring longitude/latitude in radians, unclosed
 * @param {number} [radius] metres; defaults to the WGS84 authalic radius
 * @returns {number} signed square metres
 */
export function sphericalPolygonArea(ring, radius = 6371007.181) {
  if (!Array.isArray(ring) || ring.length < 3) return 0

  let total = 0
  const count = ring.length

  for (let i = 0; i < count; i += 1) {
    const previous = ring[(i - 1 + count) % count]
    const next = ring[(i + 1) % count]
    // Normalize the longitude span so a polygon crossing the antimeridian does
    // not pick up a spurious 2π and report a planet-sized area.
    total += normalizeLongitudeDelta(next.longitude - previous.longitude) *
      Math.sin(ring[i].latitude)
  }

  return (total * radius * radius) / 2
}

/** Wrap a longitude difference into (−π, π]. */
function normalizeLongitudeDelta(delta) {
  let value = delta
  while (value > Math.PI) value -= 2 * Math.PI
  while (value < -Math.PI) value += 2 * Math.PI
  return value
}

/**
 * Geodesic perimeter of a closed ring, in metres.
 *
 * @param {Cartesian3[]} positions unclosed ring
 * @param {Ellipsoid} [ellipsoid]
 * @returns {number} metres
 */
export function ringPerimeter(positions, ellipsoid = Ellipsoid.WGS84) {
  if (!Array.isArray(positions) || positions.length < 2) return 0

  let total = 0
  for (let i = 0; i < positions.length; i += 1) {
    const from = positions[i]
    const to = positions[(i + 1) % positions.length]
    total += densifyGeodesic(from, to, { ellipsoid, maxSamples: 2 }).surfaceDistance
  }
  return total
}

/**
 * Build a distance/elevation profile from terrain-sampled Cartographics.
 *
 * Walks the polyline accumulating horizontal (geodesic) distance and reads the
 * height at each sample, so the caller gets an array ready to plot as an x/y
 * chart. Slope between consecutive samples is the rise over the *horizontal*
 * run — the convention every civil-engineering client expects — expressed both
 * as a ratio and in degrees.
 *
 * @param {Cartographic[]} samples height-filled samples along the line
 * @param {Ellipsoid} [ellipsoid]
 * @returns {{
 *   points: {distance:number, height:number, slope:number, slopeDeg:number}[],
 *   totalDistance:number, minHeight:number, maxHeight:number,
 *   gain:number, loss:number, maxSlopeDeg:number
 * }}
 */
export function buildElevationProfile(samples, ellipsoid = Ellipsoid.WGS84) {
  const points = []
  if (!Array.isArray(samples) || samples.length === 0) {
    return {
      points, totalDistance: 0, minHeight: 0, maxHeight: 0,
      gain: 0, loss: 0, maxSlopeDeg: 0,
    }
  }

  let distance = 0
  let gain = 0
  let loss = 0
  let maxSlopeDeg = 0
  let minHeight = samples[0].height
  let maxHeight = samples[0].height

  points.push({ distance: 0, height: samples[0].height, slope: 0, slopeDeg: 0 })

  for (let i = 1; i < samples.length; i += 1) {
    const previous = samples[i - 1]
    const current = samples[i]

    // Horizontal run: geodesic distance ignoring the height difference.
    const flatPrev = new Cartographic(previous.longitude, previous.latitude, 0)
    const flatCurr = new Cartographic(current.longitude, current.latitude, 0)
    const run = new EllipsoidGeodesic(flatPrev, flatCurr, ellipsoid).surfaceDistance
    distance += run

    const rise = current.height - previous.height
    if (rise > 0) gain += rise
    else loss -= rise

    // Guard the divide: coincident samples have zero run and undefined slope.
    const slope = run > 1e-6 ? rise / run : 0
    const slopeDeg = Math.atan(slope) * (180 / Math.PI)
    if (Math.abs(slopeDeg) > Math.abs(maxSlopeDeg)) maxSlopeDeg = slopeDeg

    if (current.height < minHeight) minHeight = current.height
    if (current.height > maxHeight) maxHeight = current.height

    points.push({ distance, height: current.height, slope, slopeDeg })
  }

  return {
    points,
    totalDistance: distance,
    minHeight,
    maxHeight,
    gain,
    loss,
    maxSlopeDeg,
  }
}

/** Format a slope for a UI label: percent grade plus degrees. */
export function formatSlope(slopeDeg) {
  if (!Number.isFinite(slopeDeg)) return '—'
  const grade = Math.tan(slopeDeg * (Math.PI / 180)) * 100
  return `${grade.toFixed(1)}% (${slopeDeg.toFixed(1)}°)`
}

/**
 * Format square metres for a UI label. Switches to km² at 1e6 and to hectares
 * in between, because that is what land-survey clients expect to read.
 */
export function formatArea(squareMetres) {
  if (!Number.isFinite(squareMetres)) return '—'
  const value = Math.abs(squareMetres)
  if (value < 10000) return `${value.toFixed(1)} m²`
  if (value < 1e6) return `${(value / 10000).toFixed(2)} ha`
  return `${(value / 1e6).toFixed(3)} km²`
}

/**
 * Format metres for a UI label. Sub-kilometre readings get one decimal metre,
 * longer ones switch to km — matching what surveying tools show.
 */
export function formatDistance(metres) {
  if (!Number.isFinite(metres)) return '—'
  if (metres < 1) return `${(metres * 100).toFixed(0)} cm`
  if (metres < 1000) return `${metres.toFixed(1)} m`
  return `${(metres / 1000).toFixed(3)} km`
}
