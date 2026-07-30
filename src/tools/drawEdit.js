import {
  CallbackProperty,
  Cartographic,
  Color,
  PolygonHierarchy,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  defined,
} from 'cesium'
import { pickGlobePosition } from './pick.js'

const ACTIVE_COLOR = Color.fromCssColorString('#c792ea')
const VERTEX_COLOR = Color.fromCssColorString('#ffffff')
const FILL_COLOR = Color.fromCssColorString('#c792ea').withAlpha(0.3)

/**
 * Interactive draw + edit for points, lines and polygons.
 *
 * Two modes share one handler:
 *   - drawing: left-click adds vertices, right-click / double-click commits.
 *   - editing: with nothing being drawn, LEFT_DOWN on a vertex marker starts a
 *     drag; MOUSE_MOVE repositions it; LEFT_UP drops it. Camera rotation is
 *     suspended for the duration of the drag so the globe does not spin away
 *     under the cursor.
 *
 * Every committed shape keeps its vertex list live behind a CallbackProperty, so
 * dragging a handle updates the geometry in place with no rebuild. `toGeoJSON()`
 * exports the whole set as a FeatureCollection — the format every downstream GIS
 * expects, and a concrete "you own your data" deliverable for clients.
 */
export class DrawEditTool {
  constructor(viewer, { onUpdate } = {}) {
    this.viewer = viewer
    this.onUpdate = onUpdate

    this.active = false
    this.mode = 'line' // 'point' | 'line' | 'polygon'

    this.shapes = [] // committed shapes: {type, positions, entity, markers}
    this.draft = undefined // in-progress shape
    this.floating = undefined
    this.drag = undefined // {shape, index} while dragging a vertex

    this.handler = undefined
    this._onKeyDown = this._onKeyDown.bind(this)
  }

  setMode(mode) {
    this.mode = mode
    this._cancelDraft()
    this._emit(`Draw mode: ${mode}. Click on the globe to start.`)
  }

  activate() {
    if (this.active) return
    this.active = true

    const handler = new ScreenSpaceEventHandler(this.viewer.scene.canvas)
    handler.setInputAction((e) => this._onLeftClick(e), ScreenSpaceEventType.LEFT_CLICK)
    handler.setInputAction((e) => this._onMouseMove(e), ScreenSpaceEventType.MOUSE_MOVE)
    handler.setInputAction((e) => this._onLeftDown(e), ScreenSpaceEventType.LEFT_DOWN)
    handler.setInputAction(() => this._onLeftUp(), ScreenSpaceEventType.LEFT_UP)
    handler.setInputAction(() => this._commitDraft(), ScreenSpaceEventType.RIGHT_CLICK)
    handler.setInputAction(
      () => this._commitDraft(),
      ScreenSpaceEventType.LEFT_DOUBLE_CLICK
    )
    this.handler = handler

    window.addEventListener('keydown', this._onKeyDown)
    this.viewer.scene.canvas.style.cursor = 'crosshair'
    this._emit(`Draw mode: ${this.mode}. Click on the globe to start.`)
  }

  deactivate() {
    if (!this.active) return
    this.active = false
    this._cancelDraft()
    this._endDrag()

    this.handler?.destroy()
    this.handler = undefined
    window.removeEventListener('keydown', this._onKeyDown)
    this.viewer.scene.canvas.style.cursor = 'default'
    this._emit('')
  }

  clear() {
    this._cancelDraft()
    for (const shape of this.shapes) this._removeShape(shape)
    this.shapes.length = 0
    this._emit(this.active ? 'Cleared. Pick a mode and draw.' : '')
  }

  destroy() {
    this.deactivate()
    this.clear()
  }

  _onKeyDown(event) {
    if (event.key === 'Escape') this._cancelDraft()
  }

  /* --- drawing ------------------------------------------------------------- */

  _onLeftClick(event) {
    if (this.drag) return // a vertex drag consumes the click
    const position = pickGlobePosition(this.viewer.scene, event.position)
    if (!defined(position)) return

    if (this.mode === 'point') {
      this._commitPoint(position)
      return
    }

    if (!this.draft) this._beginDraft()
    this.draft.positions.push(position)
    this.floating = position
    this._addVertexMarker(this.draft, position)
    this._emit(
      `${this.draft.positions.length} point(s) · right-click to finish (${this.mode})`
    )
  }

  _onMouseMove(event) {
    const position = pickGlobePosition(this.viewer.scene, event.endPosition)
    if (!defined(position)) return

    if (this.drag) {
      // Live-move the dragged vertex and its marker.
      const { shape, index } = this.drag
      shape.positions[index] = position
      shape.markers[index].position = position
      return
    }

    if (this.draft) this.floating = position
  }
  /* --- vertex dragging ----------------------------------------------------- */

  _onLeftDown(event) {
    if (this.draft) return // mid-draw: LEFT_DOWN is part of adding a vertex
    const picked = this.viewer.scene.pick(event.position)
    if (!defined(picked?.id)) return

    // Find which committed shape/vertex this marker belongs to.
    for (const shape of this.shapes) {
      const index = shape.markers.indexOf(picked.id)
      if (index !== -1) {
        this.drag = { shape, index }
        // Freeze the camera so dragging does not also orbit the globe.
        this.viewer.scene.screenSpaceCameraController.enableRotate = false
        this.viewer.scene.canvas.style.cursor = 'grabbing'
        this._emit('Dragging vertex — release to drop.')
        return
      }
    }
  }

  _onLeftUp() {
    if (this.drag) this._endDrag()
  }

  _endDrag() {
    if (!this.drag) return
    this.drag = undefined
    this.viewer.scene.screenSpaceCameraController.enableRotate = true
    this.viewer.scene.canvas.style.cursor = this.active ? 'crosshair' : 'default'
    this._emit('Vertex moved.')
  }

  /* --- geometry building --------------------------------------------------- */

  _beginDraft() {
    const positions = []
    const live = () =>
      defined(this.floating) && this.draft?.positions === positions
        ? [...positions, this.floating]
        : positions.slice()

    const shape = { type: this.mode, positions, markers: [], entity: undefined }

    if (this.mode === 'polygon') {
      shape.entity = this.viewer.entities.add({
        polygon: {
          hierarchy: new CallbackProperty(() => new PolygonHierarchy(live()), false),
          material: FILL_COLOR,
        },
        polyline: {
          positions: new CallbackProperty(() => {
            const pts = live()
            return pts.length >= 3 ? [...pts, pts[0]] : pts
          }, false),
          width: 2,
          clampToGround: true,
          material: ACTIVE_COLOR,
        },
      })
    } else {
      shape.entity = this.viewer.entities.add({
        polyline: {
          positions: new CallbackProperty(live, false),
          width: 3,
          clampToGround: true,
          material: ACTIVE_COLOR,
        },
      })
    }

    this.draft = shape
  }

  _addVertexMarker(shape, position) {
    const marker = this.viewer.entities.add({
      position: new CallbackProperty(() => {
        const index = shape.markers.indexOf(marker)
        return index === -1 ? position : shape.positions[index]
      }, false),
      point: {
        pixelSize: 10,
        color: VERTEX_COLOR,
        outlineColor: ACTIVE_COLOR,
        outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    })
    shape.markers.push(marker)
  }

  _commitPoint(position) {
    const shape = { type: 'point', positions: [position], markers: [], entity: undefined }
    this._addVertexMarker(shape, position)
    shape.entity = shape.markers[0]
    this.shapes.push(shape)
    this._emit('Point placed. Drag it to move.')
  }

  _commitDraft() {
    if (!this.draft) return
    const shape = this.draft
    const min = shape.type === 'polygon' ? 3 : 2
    if (shape.positions.length < min) {
      this._cancelDraft()
      this._emit(`A ${shape.type} needs at least ${min} points. Start again.`)
      return
    }

    // Freeze the live callbacks onto the final vertex list; markers stay live so
    // the shape remains editable by dragging.
    if (shape.type === 'polygon') {
      shape.entity.polygon.hierarchy = new CallbackProperty(
        () => new PolygonHierarchy(shape.positions.slice()),
        false
      )
      shape.entity.polyline.positions = new CallbackProperty(
        () => [...shape.positions, shape.positions[0]],
        false
      )
    } else {
      shape.entity.polyline.positions = new CallbackProperty(
        () => shape.positions.slice(),
        false
      )
    }

    this.shapes.push(shape)
    this.draft = undefined
    this.floating = undefined
    this._emit(`${shape.type} committed · drag any vertex to edit`)
  }

  _cancelDraft() {
    if (!this.draft) return
    this._removeShape(this.draft)
    this.draft = undefined
    this.floating = undefined
  }

  _removeShape(shape) {
    if (shape.entity) this.viewer.entities.remove(shape.entity)
    for (const marker of shape.markers) {
      if (marker !== shape.entity) this.viewer.entities.remove(marker)
    }
  }

  /* --- export -------------------------------------------------------------- */

  /**
   * Export every committed shape as a GeoJSON FeatureCollection.
   * Coordinates are [lon, lat] in degrees; polygons are closed per the spec.
   */
  toGeoJSON() {
    const ellipsoid = this.viewer.scene.globe.ellipsoid
    const toLonLat = (cartesian) => {
      const c = Cartographic.fromCartesian(cartesian, ellipsoid)
      return [
        (c.longitude * 180) / Math.PI,
        (c.latitude * 180) / Math.PI,
      ]
    }

    const features = this.shapes.map((shape) => {
      let geometry
      if (shape.type === 'point') {
        geometry = { type: 'Point', coordinates: toLonLat(shape.positions[0]) }
      } else if (shape.type === 'line') {
        geometry = { type: 'LineString', coordinates: shape.positions.map(toLonLat) }
      } else {
        const ring = shape.positions.map(toLonLat)
        ring.push(ring[0]) // GeoJSON polygons must be explicitly closed
        geometry = { type: 'Polygon', coordinates: [ring] }
      }
      return { type: 'Feature', properties: {}, geometry }
    })

    return { type: 'FeatureCollection', features }
  }

  _emit(message) {
    this.onUpdate?.(message)
  }
}

