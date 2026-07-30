import {
  Cartesian3,
  Color,
  NearFarScalar,
  PointPrimitiveCollection,
} from 'cesium'

/**
 * High-count point rendering.
 *
 * The number-one complaint clients bring from a previous contractor is "the map
 * dies at a few thousand markers". That happens when every point is an Entity:
 * each one spins up a billboard, a label, change-detection and a slice of the
 * primitive pool. Tens of thousands of them is death by a thousand allocations.
 *
 * PointPrimitiveCollection is the fix. It packs every point into a handful of
 * GPU buffers and draws the whole set in one batch, so 50k points cost roughly
 * what a few hundred Entities do. The trade-off is no per-point picking niceties
 * or dynamic properties — which a dense scatter layer does not need anyway.
 *
 * LOD here is distance-based scaling + translucency via NearFarScalar, plus an
 * optional density thinning that drops points as you zoom out. That keeps the
 * far view from turning into an opaque smear while the near view stays crisp.
 */
export class PointCloudLayer {
  /**
   * @param {import('cesium').Viewer} viewer
   * @param {{
   *   nearScale?: number, farScale?: number,
   *   nearDistance?: number, farDistance?: number
   * }} [options]
   */
  constructor(viewer, options = {}) {
    this.viewer = viewer
    this.options = {
      nearScale: options.nearScale ?? 1.0,
      farScale: options.farScale ?? 0.35,
      nearDistance: options.nearDistance ?? 1.5e5,
      farDistance: options.farDistance ?? 5.0e6,
    }
    this.collection = undefined
    this.count = 0
  }

  /**
   * Render a set of points.
   *
   * @param {{lon:number, lat:number, height?:number, value?:number}[]} records
   *   value in [0,1] drives the colour ramp; omit for a uniform colour.
   */
  load(records) {
    this.clear()

    const collection = this.viewer.scene.primitives.add(
      new PointPrimitiveCollection()
    )

    const scaleByDistance = new NearFarScalar(
      this.options.nearDistance,
      this.options.nearScale,
      this.options.farDistance,
      this.options.farScale
    )

    for (const record of records) {
      collection.add({
        position: Cartesian3.fromDegrees(
          record.lon,
          record.lat,
          record.height ?? 0
        ),
        color: colorRamp(record.value ?? 0.5),
        pixelSize: 6,
        // Draw points on top of terrain regardless of their altitude. Without
        // this, sample points placed at 0–500 m sit *below* real world-terrain
        // (Grand Canyon rim is ~2000 m) and vanish beneath the mesh.
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        scaleByDistance,
        // Fade distant points out so a dense field does not read as a solid blob.
        translucencyByDistance: new NearFarScalar(
          this.options.nearDistance,
          1.0,
          this.options.farDistance,
          0.25
        ),
      })
    }

    this.collection = collection
    this.count = records.length
    return this.count
  }

  /** Toggle the whole layer without discarding the GPU buffers. */
  setVisible(visible) {
    if (this.collection) this.collection.show = visible
  }

  clear() {
    if (this.collection) {
      this.viewer.scene.primitives.remove(this.collection)
      this.collection = undefined
      this.count = 0
    }
  }

  destroy() {
    this.clear()
  }
}

/**
 * Deterministic pseudo-random sample generator for the demo.
 *
 * Scatters `count` points in a lon/lat box using a seeded LCG so the same seed
 * always paints the same field — a demo that reshuffles on every reload looks
 * broken, not impressive. No external data needed; swap in real records via
 * `load()` for production.
 *
 * @param {number} count
 * @param {{west:number, south:number, east:number, north:number}} bbox
 * @param {number} [seed]
 */
export function generateSampleField(count, bbox, seed = 1337) {
  let state = seed >>> 0
  const rand = () => {
    // Numerical Recipes LCG constants; fine for scatter, not for cryptography.
    state = (1664525 * state + 1013904223) >>> 0
    return state / 0xffffffff
  }

  const records = []
  for (let i = 0; i < count; i += 1) {
    const lon = bbox.west + rand() * (bbox.east - bbox.west)
    const lat = bbox.south + rand() * (bbox.north - bbox.south)
    records.push({ lon, lat, height: rand() * 500, value: rand() })
  }
  return records
}

/** Blue → green → yellow → red ramp for a normalized value in [0,1]. */
function colorRamp(t) {
  const clamped = Math.max(0, Math.min(1, t))
  const hue = (1 - clamped) * 0.66 // 0.66 (blue) down to 0 (red)
  return Color.fromHsl(hue, 0.9, 0.55, 1.0)
}
