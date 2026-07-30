import {
  CallbackProperty,
  Cartesian2,
  Cartographic,
  Color,
  HeightReference,
  HorizontalOrigin,
  LabelStyle,
  PolygonHierarchy,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  VerticalOrigin,
  defined,
} from 'cesium'
import { formatArea, formatDistance, ringPerimeter, sphericalPolygonArea } from './geodesy.js'
import { pickGlobePosition } from './pick.js'

const FILL_COLOR = Color.fromCssColorString('#39a0d9').withAlpha(0.35)
const OUTLINE_COLOR = Color.fromCssColorString('#7fd4ff')
const POINT_COLOR = Color.fromCssColorString('#ffffff')
const LABEL_BACKGROUND = Color.fromCssColorString('#12161cd9')

/**
 * Terrain-clamped polygon area measurement.
 *
 * Same interaction contract as DistanceMeasureTool:
 *   left click     add a vertex
 *   move           rubber-band the open edge to the cursor
 *   right click    close the ring and commit
 *   double click   close the ring and commit
 *   Esc            discard the in-progress polygon
 */
export class AreaMeasureTool {
  constructor(viewer, { onUpdate } = {}) {
    this.viewer = viewer
    this.onUpdate = onUpdate

    this.active = false
    this.vertices = []
    this.floating = undefined
    this.metrics = { area: 0, perimeter: 0 }

    this.entities = []
    this.session = undefined

    this.handler = undefined
    this._onKeyDown = this._onKeyDown.bind(this)
  }

  get drawing() {
    return this.vertices.length > 0
  }

  activate() {
    if (this.active) return
    this.active = true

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
    this.handler.setInputAction(() => this.finish(), ScreenSpaceEventType.LEFT_DOUBLE_CLICK)

    window.addEventListener('keydown', this._onKeyDown)
    this.viewer.scene.canvas.style.cursor = 'crosshair'
    this._emit('Click at least three points. Right-click to close the polygon.')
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

  clear() {
    this.cancel()
    for (const entity of this.entities) this.viewer.entities.remove(entity)
    this.entities.length = 0
    this._emit(this.active ? 'Cleared. Click to start a new polygon.' : '')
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
   * Build the live polygon, its outline and its label.
   *
   * The fill uses a CallbackProperty wrapped in PolygonHierarchy so the shape
   * re-evaluates each frame. `perPositionHeight` is deliberately OFF and the
   * polygon is clamped to ground: an area measurement should hug the terrain,
   * not float at the height of whichever vertex happened to be clicked highest.
   */
  _beginSession() {
    const polygon = this.viewer.entities.add({
      polygon: {
        hierarchy: new CallbackProperty(
          () => new PolygonHierarchy(this._livePositions()),
          false
        ),
        material: FILL_COLOR,
        // Draped on terrain. Cesium needs >= 3 positions or it renders nothing,
        // which is exactly the behaviour we want for the first two clicks.
      },
    })

    const outline = this.viewer.entities.add({
      polyline: {
        positions: new CallbackProperty(() => this._liveOutline(), false),
        width: 2,
        clampToGround: true,
        material: OUTLINE_COLOR,
      },
    })

    const label = this.viewer.entities.add({
      position: new CallbackProperty(() => this.floating, false),
      label: {
        text: new CallbackProperty(() => this._labelText(), false),
        font: '600 14px system-ui, sans-serif',
        fillColor: Color.WHITE,
        style: LabelStyle.FILL,
        showBackground: true,
        backgroundColor: LABEL_BACKGROUND,
        backgroundPadding: new Cartesian2(8, 5),
        horizontalOrigin: HorizontalOrigin.LEFT,
        verticalOrigin: VerticalOrigin.BOTTOM,
        pixelOffset: new Cartesian2(12, -12),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    })

    this.session = { polygon, outline, label, markers: [] }
    this.entities.push(polygon, outline, label)
  }

  _addVertexMarker(position) {
    const marker = this.viewer.entities.add({
      position,
      point: {
        pixelSize: 8,
        color: POINT_COLOR,
        outlineColor: OUTLINE_COLOR,
        outlineWidth: 2,
        heightReference: HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    })
    this.session.markers.push(marker)
    this.entities.push(marker)
  }

  _livePositions() {
    if (!this.drawing) return []
    if (!defined(this.floating)) return this.vertices.slice()
    return [...this.vertices, this.floating]
  }

  /** Outline is explicitly closed so the ring reads as an area, not a path. */
  _liveOutline() {
    const points = this._livePositions()
    if (points.length < 3) return points
    return [...points, points[0]]
  }

  _labelText() {
    const { area, perimeter } = this.metrics
    if (this._livePositions().length < 3) return formatDistance(perimeter)
    return `${formatArea(area)}\n${formatDistance(perimeter)} perimeter`
  }

  /**
   * Recompute area and perimeter from the current ring.
   *
   * Cheap enough to run on every mousemove — it is pure trigonometry over at
   * most a few dozen vertices, no terrain sampling, no tile requests.
   */
  _recompute() {
    const points = this._livePositions()
    const ellipsoid = this.viewer.scene.globe.ellipsoid
    const ring = points.map((position) => Cartographic.fromCartesian(position, ellipsoid))

    this.metrics = {
      area: points.length >= 3 ? Math.abs(sphericalPolygonArea(ring)) : 0,
      perimeter:
        points.length >= 3
          ? ringPerimeter(points, ellipsoid)
          : this._openLength(points, ellipsoid),
    }

    const count = this.vertices.length
    this._emit(
      count < 3
        ? `${count} point${count === 1 ? '' : 's'} · need at least three`
        : `${formatArea(this.metrics.area)} · ${count} points · right-click to close`
    )
  }

  _openLength(points, ellipsoid) {
    if (points.length < 2) return 0
    // Reuse ringPerimeter on a there-and-back path, then halve it: avoids a
    // second near-identical loop for the two-point case.
    return ringPerimeter(points, ellipsoid) / 2
  }

  /** Commit the polygon. Fewer than three vertices is discarded. */
  finish() {
    if (!this.drawing) return

    if (this.vertices.length < 3) {
      this.cancel()
      this._emit('A polygon needs three points. Click to start again.')
      return
    }

    const points = this.vertices.slice()
    const { polygon, outline, label } = this.session
    const ellipsoid = this.viewer.scene.globe.ellipsoid
    const ring = points.map((position) => Cartographic.fromCartesian(position, ellipsoid))

    const area = Math.abs(sphericalPolygonArea(ring))
    const perimeter = ringPerimeter(points, ellipsoid)

    // Freeze every callback so the committed polygon stops tracking the cursor.
    polygon.polygon.hierarchy = new PolygonHierarchy(points)
    outline.polyline.positions = [...points, points[0]]
    label.position = points[points.length - 1]
    label.label.text = `${formatArea(area)}\n${formatDistance(perimeter)} perimeter`

    this.vertices = []
    this.floating = undefined
    this.session = undefined
    this.metrics = { area: 0, perimeter: 0 }

    this._emit(`${formatArea(area)} · perimeter ${formatDistance(perimeter)}`)
  }

  cancel() {
    if (!this.session) {
      this.vertices = []
      this.floating = undefined
      return
    }

    const { polygon, outline, label, markers } = this.session
    for (const entity of [polygon, outline, label, ...markers]) {
      this.viewer.entities.remove(entity)
      const index = this.entities.indexOf(entity)
      if (index !== -1) this.entities.splice(index, 1)
    }

    this.session = undefined
    this.vertices = []
    this.floating = undefined
    this.metrics = { area: 0, perimeter: 0 }
    if (this.active) this._emit('Cancelled. Click to start a new polygon.')
  }

  _emit(message) {
    this.onUpdate?.(message)
  }
}
