import 'cesium/Build/Cesium/Widgets/widgets.css'
import './style.css'
import * as Cesium from 'cesium'
import { JulianDate, Cartesian3 } from 'cesium'
import { createViewer, tryUpgradeTerrain, HOME_VIEW } from './viewer.js'
import { DistanceMeasureTool } from './tools/measureDistance.js'
import { AreaMeasureTool } from './tools/measureArea.js'
import { ElevationProfileTool } from './tools/elevationProfile.js'
import { DrawEditTool } from './tools/drawEdit.js'
import { PointCloudLayer, generateSampleField } from './tools/pointCloudLayer.js'
import { TrackPlayback, generateSampleTrack } from './tools/trackPlayback.js'

// Injected by vite.config.js `define`. Must be set BEFORE the Viewer is built,
// otherwise Cesium resolves Workers/Assets against the page root and 404s.
window.CESIUM_BASE_URL = CESIUM_BASE_URL
// Exposed for automation/debugging (see scripts/record-demo.mjs).
window.Cesium = Cesium

const statusEl = document.getElementById('status')

function setStatus(text, state) {
  statusEl.textContent = text
  if (state) statusEl.dataset.state = state
  else delete statusEl.dataset.state
}

/**
 * Wire every tool to the panel.
 *
 * The interactive tools (distance, area, profile, draw) are mutually exclusive:
 * each owns a ScreenSpaceEventHandler and two live handlers both receive every
 * click, so activating one deactivates the rest. The scene layers (points,
 * track) are independent toggles — they add primitives, they do not capture
 * input — so they live outside the exclusion set.
 */
function registerTools(viewer) {
  const toolsEl = document.getElementById('tools')
  const hintEl = document.getElementById('hint')
  const chartEl = document.getElementById('chart')
  const setHint = (message) => {
    hintEl.textContent = message
  }

  const draw = new DrawEditTool(viewer, { onUpdate: setHint })

  // Exclusive interactive tools. `mode` lets the three draw buttons share one
  // tool instance while each selecting a different geometry.
  const registry = [
    { id: 'distance', btn: 'btnMeasure', tool: new DistanceMeasureTool(viewer, { onUpdate: setHint }) },
    { id: 'area', btn: 'btnArea', tool: new AreaMeasureTool(viewer, { onUpdate: setHint }) },
    { id: 'profile', btn: 'btnProfile', tool: new ElevationProfileTool(viewer, { onUpdate: setHint, chartEl }) },
    { id: 'drawPoint', btn: 'btnDrawPoint', tool: draw, mode: 'point' },
    { id: 'drawLine', btn: 'btnDrawLine', tool: draw, mode: 'line' },
    { id: 'drawPolygon', btn: 'btnDrawPolygon', tool: draw, mode: 'polygon' },
  ]
  for (const entry of registry) entry.button = document.getElementById(entry.btn)

  let activeEntry

  function select(target) {
    activeEntry = target
    for (const entry of registry) {
      const on = entry === target
      entry.button.setAttribute('aria-pressed', String(on))
    }
    // Deactivate any tool that is not the target's tool, then activate target.
    const targetTool = target?.tool
    for (const entry of registry) {
      if (entry.tool !== targetTool && entry.tool.active) entry.tool.deactivate()
    }
    if (target) {
      if (!target.tool.active) target.tool.activate()
      if (target.mode) target.tool.setMode(target.mode)
    }
    if (!target) setHint('')
  }

  for (const entry of registry) {
    entry.button.addEventListener('click', () => {
      const alreadyActive = activeEntry === entry
      select(alreadyActive ? undefined : entry)
    })
  }

  // Export the drawn shapes as a downloadable GeoJSON file.
  document.getElementById('btnExport').addEventListener('click', () => {
    const geojson = draw.toGeoJSON()
    if (geojson.features.length === 0) {
      setHint('Nothing to export — draw something first.')
      return
    }
    const blob = new Blob([JSON.stringify(geojson, null, 2)], {
      type: 'application/geo+json',
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'shapes.geojson'
    link.click()
    URL.revokeObjectURL(url)
    setHint(`Exported ${geojson.features.length} feature(s) to shapes.geojson.`)
  })

  // --- independent scene layers ------------------------------------------
  const points = new PointCloudLayer(viewer)
  const pointsBtn = document.getElementById('btnPoints')
  let pointsOn = false
  pointsBtn.addEventListener('click', () => {
    pointsOn = !pointsOn
    pointsBtn.setAttribute('aria-pressed', String(pointsOn))
    if (pointsOn) {
      const field = generateSampleField(50000, {
        west: -112.4, south: 35.9, east: -111.8, north: 36.4,
      })
      const count = points.load(field)
      // Fly to the field so the points are always in view — without this the
      // layer loads correctly but stays off-screen if the camera drifted away.
      viewer.camera.flyTo({
        destination: Cartesian3.fromDegrees(-112.1, 36.15, 90000),
        duration: 1.5,
      })
      setHint(`Rendered ${count.toLocaleString()} points via PointPrimitiveCollection.`)
    } else {
      points.clear()
      setHint('Point layer cleared.')
    }
  })

  const track = new TrackPlayback(viewer)
  const trackBtn = document.getElementById('btnTrack')
  let trackOn = false
  trackBtn.addEventListener('click', () => {
    trackOn = !trackOn
    trackBtn.setAttribute('aria-pressed', String(trackOn))
    if (trackOn) {
      const start = JulianDate.now()
      const waypoints = generateSampleTrack(start, { lon: -112.3, lat: 36.0 })
      track.load(waypoints)
      // Open partway through the flight so the trail is already drawn. Starting
      // at t=0 is technically correct but shows a lone dot with no route behind
      // it, which reads as "nothing happened" until a minute of clock time has
      // elapsed.
      viewer.clock.currentTime = JulianDate.addSeconds(
        start,
        JulianDate.secondsDifference(
          waypoints[waypoints.length - 1].time,
          start
        ) * 0.7,
        new JulianDate()
      )
      // The track spans ~100 km; 60 km altitude clipped one end out of frame.
      viewer.camera.flyTo({
        destination: Cartesian3.fromDegrees(-111.9, 36.3, 150000),
        duration: 1.5,
      })
      setHint('Track playing — drag the timeline at the bottom to scrub.')
    } else {
      // clear() restores the clock it captured on load, so no manual reset here.
      track.clear()
      setHint('Track cleared.')
    }
  })

  // Clear wipes every tool's geometry plus the scene layers.
  document.getElementById('btnClear').addEventListener('click', () => {
    for (const entry of registry) entry.tool.clear()
    points.clear()
    track.clear()
    pointsOn = trackOn = false
    pointsBtn.setAttribute('aria-pressed', 'false')
    trackBtn.setAttribute('aria-pressed', 'false')
    select(undefined)
    viewer.camera.flyTo({ ...HOME_VIEW, duration: 1.2 })
    setHint('Cleared everything.')
  })

  toolsEl.hidden = false
  window.tools = { draw, points, track, ...Object.fromEntries(registry.map((e) => [e.id, e.tool])) }
}

async function boot() {
  try {
    const viewer = await createViewer('cesiumContainer')
    window.viewer = viewer

    const terrain = await tryUpgradeTerrain(viewer)
    setStatus(
      terrain.upgraded
        ? 'Ready — world terrain loaded.'
        : 'Ready — OSM imagery on ellipsoid (no ion token).',
      'ready'
    )

    registerTools(viewer)
  } catch (err) {
    console.error(err)
    setStatus(`Failed to initialize: ${err.message}`, 'error')
  }
}

boot()
