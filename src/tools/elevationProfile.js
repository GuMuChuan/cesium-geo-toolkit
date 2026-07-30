import {
  CallbackProperty,
  Cartographic,
  Color,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  defined,
  sampleTerrainMostDetailed,
} from 'cesium'
import {
  buildElevationProfile,
  densifyGeodesic,
  formatDistance,
  formatSlope,
} from './geodesy.js'
import { pickGlobePosition } from './pick.js'

const LINE_COLOR = Color.fromCssColorString('#f6c65b')
const POINT_COLOR = Color.fromCssColorString('#ffffff')

/**
 * Elevation-profile and slope tool.
 *
 * Draw a two-or-more-point line, right-click to finish, and the tool samples
 * terrain along the geodesic and renders a distance/elevation chart plus slope
 * stats in an SVG panel. Requires terrain data (an ion token); on the bare
 * ellipsoid every height is 0 and it says so instead of drawing a flat line.
 *
 * Interaction mirrors the measurement tools so no client needs a tutorial:
 *   left click   add a vertex
 *   move         rubber-band preview
 *   right click  finish and compute the profile
 *   Esc          cancel
 */
export class ElevationProfileTool {
  constructor(viewer, { onUpdate, chartEl } = {}) {
    this.viewer = viewer
    this.onUpdate = onUpdate
    this.chartEl = chartEl

    this.active = false
    this.vertices = []
    this.floating = undefined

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
    this.handler.setInputAction(
      () => this.finish(),
      ScreenSpaceEventType.LEFT_DOUBLE_CLICK
    )

    window.addEventListener('keydown', this._onKeyDown)
    this.viewer.scene.canvas.style.cursor = 'crosshair'
    this._emit('Click two or more points, right-click to build the profile.')
  }

  deactivate() {
    if (!this.active) return
    this.active = false
    this.cancel()
    this._hideChart()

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
    this._hideChart()
    this._emit(this.active ? 'Cleared. Click to start a new profile.' : '')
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
    this._emit(`${this.vertices.length} point(s) · right-click to build the profile`)
  }

  _onMouseMove(event) {
    if (!this.drawing) return
    const position = pickGlobePosition(this.viewer.scene, event.endPosition)
    if (!defined(position)) return
    this.floating = position
  }

  _beginSession() {
    const line = this.viewer.entities.add({
      polyline: {
        positions: new CallbackProperty(() => this._livePositions(), false),
        width: 3,
        clampToGround: true,
        material: LINE_COLOR,
      },
    })
    this.session = { line, markers: [] }
    this.entities.push(line)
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

  _livePositions() {
    if (!this.drawing) return []
    if (!defined(this.floating)) return this.vertices.slice()
    return [...this.vertices, this.floating]
  }

  async finish() {
    if (!this.drawing) return
    if (this.vertices.length < 2) {
      this.cancel()
      this._emit('Need at least two points. Click to start again.')
      return
    }

    const points = this.vertices.slice()
    const { line } = this.session
    line.polyline.positions = points

    this.vertices = []
    this.floating = undefined
    this.session = undefined

    this._emit('Sampling terrain…')

    const { terrainProvider } = this.viewer
    if (!defined(terrainProvider?.availability)) {
      this._emit('No terrain data (add a Cesium ion token to profile elevations).')
      return
    }

    // Densify each segment, then drop the duplicated joint between segments.
    const cartographics = []
    for (let i = 1; i < points.length; i += 1) {
      const { samples } = densifyGeodesic(points[i - 1], points[i], { maxStep: 30 })
      cartographics.push(...(i === 1 ? samples : samples.slice(1)))
    }

    try {
      const sampled = await sampleTerrainMostDetailed(
        terrainProvider,
        cartographics.map((c) => Cartographic.clone(c))
      )
      const profile = buildElevationProfile(sampled, this.viewer.scene.globe.ellipsoid)
      this._renderChart(profile)
      this._emit(
        `${formatDistance(profile.totalDistance)} · ▲${formatDistance(
          profile.gain
        )} ▼${formatDistance(profile.loss)} · max slope ${formatSlope(
          profile.maxSlopeDeg
        )}`
      )
    } catch (err) {
      console.warn('Terrain sampling failed:', err)
      this._emit('Terrain sampling failed — try again.')
    }
  }

  cancel() {
    if (!this.session) {
      this.vertices = []
      this.floating = undefined
      return
    }
    const { line, markers } = this.session
    for (const entity of [line, ...markers]) {
      this.viewer.entities.remove(entity)
      const index = this.entities.indexOf(entity)
      if (index !== -1) this.entities.splice(index, 1)
    }
    this.session = undefined
    this.vertices = []
    this.floating = undefined
    if (this.active) this._emit('Cancelled. Click to start a new profile.')
  }

  /** Draw the distance/elevation chart into the SVG panel. */
  _renderChart(profile) {
    if (!this.chartEl) return
    const { points, minHeight, maxHeight, totalDistance } = profile
    if (points.length < 2) return this._hideChart()

    const W = 320
    const H = 120
    const padL = 38
    const padR = 8
    const padT = 8
    const padB = 20
    const plotW = W - padL - padR
    const plotH = H - padT - padB

    const spanY = Math.max(maxHeight - minHeight, 1)
    const x = (d) => padL + (d / (totalDistance || 1)) * plotW
    const y = (h) => padT + plotH - ((h - minHeight) / spanY) * plotH

    const path = points
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.distance).toFixed(1)},${y(p.height).toFixed(1)}`)
      .join(' ')
    const area = `${path} L${x(totalDistance).toFixed(1)},${(padT + plotH).toFixed(1)} L${padL},${(
      padT + plotH
    ).toFixed(1)} Z`

    this.chartEl.hidden = false
    this.chartEl.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" width="100%" role="img"
           aria-label="Elevation profile chart">
        <path d="${area}" fill="rgba(246,198,91,0.18)" stroke="none" />
        <path d="${path}" fill="none" stroke="#f6c65b" stroke-width="1.5" />
        <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${
      padT + plotH
    }" stroke="rgba(255,255,255,0.25)" />
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${
      padT + plotH
    }" stroke="rgba(255,255,255,0.25)" />
        <text x="2" y="${padT + 8}" fill="#9fb0c0" font-size="9">${maxHeight.toFixed(0)}m</text>
        <text x="2" y="${padT + plotH}" fill="#9fb0c0" font-size="9">${minHeight.toFixed(0)}m</text>
        <text x="${W - padR}" y="${H - 6}" fill="#9fb0c0" font-size="9"
              text-anchor="end">${formatDistance(totalDistance)}</text>
        <text x="${padL}" y="${H - 6}" fill="#9fb0c0" font-size="9">0</text>
      </svg>`
  }

  _hideChart() {
    if (!this.chartEl) return
    this.chartEl.hidden = true
    this.chartEl.innerHTML = ''
  }

  _emit(message) {
    this.onUpdate?.(message)
  }
}
