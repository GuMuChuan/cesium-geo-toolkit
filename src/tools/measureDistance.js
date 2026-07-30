import {
  CallbackProperty,
  Cartesian2,
  Cartographic,
  Color,
  HorizontalOrigin,
  LabelStyle,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  VerticalOrigin,
  defined,
  sampleTerrainMostDetailed,
} from 'cesium'
import { densifyGeodesic, formatDistance, polylineLength3D } from './geodesy.js'
import { pickGlobePosition } from './pick.js'

const LINE_COLOR = Color.fromCssColorString('#39d98a')
const POINT_COLOR = Color.fromCssColorString('#ffffff')
const LABEL_BACKGROUND = Color.fromCssColorString('#12161cd9')

/**
 * Terrain-following distance measurement.
 *
 * Interaction contract (deliberately the same as QGIS / ArcGIS Pro so a client
 * needs no explanation):
 *   left click        add a vertex
 *   move              rubber-band preview to the cursor
 *   right click       finish the current line
 *   double click      finish the current line
 *   Esc               cancel the current line and remove it
 */
export class DistanceMeasureTool {
  constructor(viewer, { onUpdate } = {}) {
    this.viewer = viewer
    this.onUpdate = onUpdate

    this.active = false
    this.vertices = [] // Cartesian3, confirmed clicks
    this.floating = undefined // Cartesian3, follows the cursor
    this.totalMetres = 0

    // One entity per finished measurement plus the in-progress one, all owned
    // by this tool so `clear()` never touches entities other code added.
    this.entities = []
    this.session = undefined

    this.handler = undefined
    this._onKeyDown = this._onKeyDown.bind(this)
  }

  /** Whether a line is currently being drawn (vs. tool merely enabled). */
  get drawing() {
    return this.vertices.length > 0
  }

  activate() {
    if (this.active) return
    this.active = true

    // A dedicated handler, not the viewer's shared one. Ours can be destroyed
    // wholesale on deactivate without disturbing camera controls.
    this.handler = new ScreenSpaceEventHandler(this.viewer.scene.canvas)
    this.handler.setInputAction(
      (event) => this._onLeftClick(event),
      ScreenSpaceEventType.LEFT_CLICK
    )
    this.handler.setInputAction(
      (event) => this._onMouseMove(event),
      ScreenSpaceEventType.MOUSE_MOVE
    )
    this.handler.setInputAction(() => this.finish(), ScreenSpaceEventType.RIGHT_CLICK)
    this.handler.setInputAction(
      () => this.finish(),
      ScreenSpaceEventType.LEFT_DOUBLE_CLICK
    )

    window.addEventListener('keydown', this._onKeyDown)
    this.viewer.scene.canvas.style.cursor = 'crosshair'
    this._emit('Click to add points. Right-click to finish, Esc to cancel.')
  }

  deactivate() {
    if (!this.active) return
    this.active = false
    this.cancel()

    this.handler?.destroy()
    this.handler = undefined
    window.removeEventListener('keydown', this._onKeyDown)
    this.viewer.scene.canvas.style.cursor = 'default'
    this._emit('')
  }

  /** Remove every measurement this tool created. */
  clear() {
    this.cancel()
    for (const entity of this.entities) this.viewer.entities.remove(entity)
    this.entities.length = 0
    this.totalMetres = 0
    this._emit(this.active ? 'Cleared. Click to start a new measurement.' : '')
  }

  destroy() {
    this.deactivate()
    this.clear()
  }

  _onKeyDown(event) {
    if (event.key === 'Escape') this.cancel()
  }

  _onLeftClick(event) {
    const position = pickGlobePosition(this.viewer.scene, event.position)
    if (!defined(position)) {
      this._emit('That pixel is sky — click on the globe.')
      return
    }

    if (!this.drawing) this._beginSession()
    this.vertices.push(position)
    this.floating = position
    this._addVertexMarker(position)
    this._recompute()
  }

  _onMouseMove(event) {
    if (!this.drawing) return
    const position = pickGlobePosition(this.viewer.scene, event.endPosition)
    if (!defined(position)) return
    this.floating = position
    this._recompute()
  }

  /**
   * Create the in-progress line and its label.
   *
   * The positions come from a CallbackProperty with `isConstant = false`: Cesium
   * re-evaluates it every frame, so the rubber band follows the cursor without
   * us removing and re-adding the entity 60 times a second (which would thrash
   * the primitive pool and visibly flicker).
   */
  _beginSession() {
    const line = this.viewer.entities.add({
      polyline: {
        positions: new CallbackProperty(() => this._livePositions(), false),
        width: 3,
        clampToGround: true, // drape over terrain instead of tunnelling through it
        material: LINE_COLOR,
      },
    })

    const label = this.viewer.entities.add({
      position: new CallbackProperty(() => this.floating, false),
      label: {
        text: new CallbackProperty(() => formatDistance(this.totalMetres), false),
        font: '600 14px system-ui, sans-serif',
        fillColor: Color.WHITE,
        style: LabelStyle.FILL,
        showBackground: true,
        backgroundColor: LABEL_BACKGROUND,
        backgroundPadding: new Cartesian2(8, 5),
        horizontalOrigin: HorizontalOrigin.LEFT,
        verticalOrigin: VerticalOrigin.BOTTOM,
        pixelOffset: new Cartesian2(12, -12),
        disableDepthTestDistance: Number.POSITIVE_INFINITY, // never hidden by terrain
      },
    })

    this.session = { line, label, markers: [] }
    this.entities.push(line, label)
  }

  _addVertexMarker(position) {
    const marker = this.viewer.entities.add({
      position,
      point: {
        pixelSize: 8,
        color: POINT_COLOR,
        outlineColor: LINE_COLOR,
        outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    })
    this.session.markers.push(marker)
    this.entities.push(marker)
  }

  /** Confirmed vertices plus the cursor position, for the live polyline. */
  _livePositions() {
    if (!this.drawing) return []
    if (!defined(this.floating)) return this.vertices.slice()
    return [...this.vertices, this.floating]
  }

  /**
   * Recompute the running total.
   *
   * Two-pass on purpose:
   *   1. Geodesic surface distance — synchronous, good enough for the live label
   *      while the mouse is moving. Sampling terrain on every mousemove would
   *      fire hundreds of async tile requests per second.
   *   2. On finish, `_refineWithTerrain` re-measures against real elevations.
   */
  _recompute() {
    const points = this._livePositions()
    let total = 0
    for (let i = 1; i < points.length; i += 1) {
      total += densifyGeodesic(points[i - 1], points[i]).surfaceDistance
    }
    this.totalMetres = total
    this._emit(
      `${formatDistance(total)} · ${this.vertices.length} point${
        this.vertices.length === 1 ? '' : 's'
      } · right-click to finish`
    )
  }

  /**
   * Replace the surface distance with a terrain-following one.
   *
   * `sampleTerrainMostDetailed` streams the tiles it needs, so this is async and
   * can reject when offline — in that case we keep the geodesic number rather
   * than showing nothing.
   */
  async _refineWithTerrain(points) {
    const { terrainProvider } = this.viewer
    if (!defined(terrainProvider?.availability)) return undefined // ellipsoid: no data to sample

    const positions = []
    for (let i = 1; i < points.length; i += 1) {
      const { samples } = densifyGeodesic(points[i - 1], points[i])
      // Drop the duplicated joint between consecutive segments.
      positions.push(...(i === 1 ? samples : samples.slice(1)))
    }

    try {
      const sampled = await sampleTerrainMostDetailed(
        terrainProvider,
        positions.map((c) => Cartographic.clone(c))
      )
      return polylineLength3D(sampled, this.viewer.scene.globe.ellipsoid)
    } catch (err) {
      console.warn('Terrain sampling failed, keeping geodesic length:', err)
      return undefined
    }
  }

  /** Commit the current line. A single stray click is discarded, not left dangling. */
  async finish() {
    if (!this.drawing) return

    if (this.vertices.length < 2) {
      this.cancel()
      this._emit('Need at least two points. Click to start again.')
      return
    }

    const points = this.vertices.slice()
    const { line, label } = this.session

    // Freeze the callbacks: a finished measurement must not follow the cursor.
    line.polyline.positions = points
    label.position = points[points.length - 1]

    this.vertices = []
    this.floating = undefined
    this.session = undefined

    const geodesicTotal = this.totalMetres
    label.label.text = formatDistance(geodesicTotal)
    this._emit(`${formatDistance(geodesicTotal)} — sampling terrain…`)

    const refined = await this._refineWithTerrain(points)
    const final = refined ?? geodesicTotal
    label.label.text = formatDistance(final)

    const gain = final - geodesicTotal
    this._emit(
      defined(refined)
        ? `${formatDistance(final)} over terrain (+${formatDistance(
            Math.max(gain, 0)
          )} vs. straight surface path)`
        : `${formatDistance(final)} on the ellipsoid (no terrain data)`
    )
  }

  /** Drop the in-progress line without committing it. */
  cancel() {
    if (!this.session) {
      this.vertices = []
      this.floating = undefined
      return
    }

    const { line, label, markers } = this.session
    for (const entity of [line, label, ...markers]) {
      this.viewer.entities.remove(entity)
      const index = this.entities.indexOf(entity)
      if (index !== -1) this.entities.splice(index, 1)
    }

    this.session = undefined
    this.vertices = []
    this.floating = undefined
    this.totalMetres = 0
    if (this.active) this._emit('Cancelled. Click to start a new measurement.')
  }

  _emit(message) {
    this.onUpdate?.(message)
  }
}
