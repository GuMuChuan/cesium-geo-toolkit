// Automated screen-recording of the Cesium Geo Toolkit demo.
//
// Drives the LIVE site with Playwright + Chromium and captures a ~80s webm.
// It relies on two globals the app exposes (see src/main.js): `window.viewer`
// (the Cesium Viewer) and `window.tools` (every registered tool + layers).
// Driving the camera and geometry through those globals is far more reliable
// than trying to click exact pixels on a 3D globe.
//
// Usage:  node scripts/record-demo.mjs [url]
// Output: scripts/recording/<hash>.webm  (convert to mp4 with ffmpeg after)

import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
// Record the PRODUCTION site by default: its domain is whitelisted on the ion
// token, so world terrain + Bing imagery actually load (localhost ports are not
// on the whitelist → 403 → flat ellipsoid, which is what broke the first take).
const URL = process.argv[2] || 'https://cesium-geo-toolkit.pages.dev'
const OUT_DIR = join(__dirname, 'recording')
const VIEW = { width: 1280, height: 720 }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Cesium camera views (lon, lat, height-in-metres) around the Grand Canyon.
const VIEWS = {
  intro: [-112.12, 35.7, 55000, -25, -22],
  canyon: [-112.1, 36.05, 18000, 0, -35],
  wide: [-112.1, 36.1, 90000, 0, -60],
}

async function main() {
  console.log(`[rec] launching Chromium, target = ${URL}`)
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--ignore-gpu-blocklist'] })
  const context = await browser.newContext({
    viewport: VIEW,
    recordVideo: { dir: OUT_DIR, size: VIEW },
  })
  const page = await context.newPage()
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('[page-error]', m.text())
  })

  await page.goto(URL, { waitUntil: 'domcontentloaded' })

  // Wait until the app has booted: window.viewer + tools exist and the panel is
  // shown. Then wait for the terrain UPGRADE to resolve — on the production site
  // the status line flips to "world terrain loaded"; if we start recording
  // before that, the opening shot is still the flat ellipsoid.
  console.log('[rec] waiting for viewer + tools…')
  await page.waitForFunction(
    () => window.viewer && window.tools && !document.getElementById('tools').hidden,
    null,
    { timeout: 90000 }
  )
  console.log('[rec] waiting for world terrain…')
  const gotTerrain = await page
    .waitForFunction(
      () => /world terrain/i.test(document.getElementById('status')?.textContent || ''),
      null,
      { timeout: 30000 }
    )
    .then(() => true)
    .catch(() => false)
  if (!gotTerrain) {
    console.log('[rec]   ! terrain not confirmed — check ion token URL whitelist for this origin')
  }
  // Let terrain tiles + imagery stream in for a clean first frame.
  await sleep(7000)

  await runStoryboard(page)

  console.log('[rec] finishing…')
  await context.close() // flushes the video file
  await browser.close()

  // Playwright names the file by an internal hash; report the newest webm.
  const { readdirSync, statSync } = await import('node:fs')
  const files = readdirSync(OUT_DIR)
    .filter((f) => f.endsWith('.webm'))
    .map((f) => ({ f, t: statSync(join(OUT_DIR, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
  console.log(`[rec] DONE -> ${join(OUT_DIR, files[0]?.f ?? '(none)')}`)
}

// --- helpers -------------------------------------------------------------

// Fly the Cesium camera to a [lon, lat, height, heading?, pitch?] view and
// resolve after Cesium reports the flight complete (or a timeout elapses).
async function flyTo(page, view, durationSec = 2) {
  await page.evaluate(
    async ({ v, durationSec }) => {
      const C = window.Cesium || (await import('cesium'))
      const [lon, lat, height, heading = 0, pitch = -35] = v
      return new Promise((resolve) => {
        window.viewer.camera.flyTo({
          destination: C.Cartesian3.fromDegrees(lon, lat, height),
          orientation: {
            heading: C.Math.toRadians(heading),
            pitch: C.Math.toRadians(pitch),
            roll: 0,
          },
          duration: durationSec,
          complete: resolve,
          cancel: resolve,
        })
      })
    },
    { v: view, durationSec }
  )
  await sleep(durationSec * 1000 + 300)
}

// Slowly orbit the camera heading to show the terrain is real 3D.
async function orbit(page, degrees, steps = 30) {
  for (let i = 0; i < steps; i++) {
    await page.evaluate((d) => {
      const cam = window.viewer.camera
      cam.rotateRight(d)
    }, ((degrees * Math.PI) / 180) / steps)
    await sleep(70)
  }
}

// Add a vertex to an interactive tool by driving the tool instance directly.
//
// Why not page.mouse.click? The tool panel is a DOM overlay pinned to the top-
// left ~320px. A real click whose projected pixel lands under the panel hits a
// button instead of the canvas, so the vertex is never added — this is exactly
// why measurements were missing from the first recording. Cesium's own picking
// (scene.pick / pickEllipsoid) reads the WebGL scene, not the DOM, so feeding
// the tool a window coordinate via `_onLeftClick` places the vertex reliably
// wherever it is on screen, panel or no panel.
//
// `toolName` is a key on window.tools: distance | area | profile | draw.
// Returns { ok, vertices } so the caller can verify the click actually landed.
async function addVertexGeo(page, toolName, lon, lat) {
  const res = await page.evaluate(
    ({ toolName, lon, lat }) => {
      const C = window.Cesium
      const scene = window.viewer.scene
      const tool = window.tools[toolName]
      if (!tool) return { ok: false, reason: `no tool ${toolName}` }

      const carto = C.Cartographic.fromDegrees(lon, lat)
      let height = 0
      try {
        const s = scene.globe.getHeight(carto)
        if (Number.isFinite(s)) height = s
      } catch {
        // Terrain tile not resident yet — height 0 (ellipsoid) is the fallback.
      }
      const world = C.Cartesian3.fromDegrees(lon, lat, height)
      const toWindow =
        C.SceneTransforms.worldToWindowCoordinates ||
        C.SceneTransforms.wgs84ToWindowCoordinates
      const win = toWindow(scene, world)
      if (!win) return { ok: false, reason: 'offscreen' }

      tool._onLeftClick({ position: new C.Cartesian2(win.x, win.y) })
      // vertices for measure/profile; draft.positions for the draw tool.
      const count = tool.vertices?.length ?? tool.draft?.positions?.length ?? null
      return { ok: true, vertices: count }
    },
    { toolName, lon, lat }
  )
  if (!res.ok) console.log(`[rec]   ! addVertex(${toolName}) failed: ${res.reason}`)
  await sleep(650) // let the rubber-band + label re-render for the camera
  return res
}

// Commit the current geometry on a tool. distance/profile finish() are async
// (they sample terrain); page.evaluate awaits the returned promise.
async function finishTool(page, toolName) {
  await page.evaluate(async ({ toolName }) => {
    const tool = window.tools[toolName]
    if (tool?.finish) await tool.finish()
    else if (tool?._commitDraft) tool._commitDraft()
  }, { toolName })
  await sleep(900)
}

const clickBtn = async (page, id) => {
  await page.click(`#${id}`)
  await sleep(700)
}

// --- storyboard ----------------------------------------------------------

async function runStoryboard(page) {
  // [0:00-0:10] Opening — establish real 3D terrain by orbiting the canyon.
  console.log('[rec] scene: intro orbit')
  await flyTo(page, VIEWS.intro, 2)
  await orbit(page, 35)
  await sleep(800)

  // [0:10-0:24] Distance measurement — three points along the rim, then finish.
  console.log('[rec] scene: distance')
  await flyTo(page, VIEWS.canyon, 2)
  await clickBtn(page, 'btnMeasure')
  await addVertexGeo(page, 'distance', -112.14, 36.05)
  await addVertexGeo(page, 'distance', -112.08, 36.09)
  await addVertexGeo(page, 'distance', -112.02, 36.06)
  await sleep(1000)
  await finishTool(page, 'distance') // freeze the line + terrain-refined label
  await sleep(1800)

  // [0:24-0:38] Area measurement — a polygon patch, then close the ring.
  console.log('[rec] scene: area')
  await clickBtn(page, 'btnArea')
  await addVertexGeo(page, 'area', -112.13, 36.03)
  await addVertexGeo(page, 'area', -112.06, 36.04)
  await addVertexGeo(page, 'area', -112.06, 36.08)
  await addVertexGeo(page, 'area', -112.12, 36.08)
  await sleep(1000)
  await finishTool(page, 'area') // commit the polygon + area label
  await sleep(1800)

  // [0:38-0:52] Elevation profile — a line across the canyon; SVG chart pops.
  console.log('[rec] scene: elevation profile')
  await clickBtn(page, 'btnClear')
  await flyTo(page, VIEWS.canyon, 1.5)
  await clickBtn(page, 'btnProfile')
  await addVertexGeo(page, 'profile', -112.16, 36.02)
  await addVertexGeo(page, 'profile', -112.02, 36.12)
  await sleep(800)
  await finishTool(page, 'profile') // samples terrain, renders the SVG chart
  await sleep(3000) // hold on the chart

  // [0:52-1:06] 50k points — LOD point cloud, zoom to show it stays smooth.
  console.log('[rec] scene: point cloud')
  await clickBtn(page, 'btnClear')
  await clickBtn(page, 'btnPoints') // this flies to the field itself
  await sleep(2500)
  await flyTo(page, [-112.1, 36.15, 40000, 0, -50], 2) // zoom in on the swarm
  await sleep(1200)
  await flyTo(page, VIEWS.wide, 2) // pull back, LOD fades far points
  await sleep(1200)

  // [1:06-1:18] Track playback — timeline animates a moving target.
  console.log('[rec] scene: track playback')
  await clickBtn(page, 'btnClear')
  await clickBtn(page, 'btnTrack') // flies to the track + starts the clock
  await sleep(6000) // let the target travel a visible stretch

  // [1:18-1:30] Draw & edit — draw a polygon then drag a vertex.
  console.log('[rec] scene: draw & edit')
  await clickBtn(page, 'btnClear')
  await flyTo(page, VIEWS.canyon, 1.5)
  await clickBtn(page, 'btnDrawPolygon')
  await addVertexGeo(page, 'draw', -112.14, 36.03)
  await addVertexGeo(page, 'draw', -112.05, 36.04)
  await addVertexGeo(page, 'draw', -112.07, 36.1)
  await sleep(800)
  await finishTool(page, 'draw') // commit the polygon; markers stay editable
  await sleep(1200)
  // Live-edit: glide the first vertex to a new spot. Markers read positions[]
  // through a CallbackProperty, so mutating it animates the shape in place.
  await dragVertexLive(page, 0, -112.14, 36.03, -112.19, 35.99)
  await sleep(2000)

  // Closing — pull back to a hero 3D view.
  console.log('[rec] scene: outro')
  await clickBtn(page, 'btnClear')
  await flyTo(page, VIEWS.intro, 2)
  await sleep(1500)
}

// Animate a committed vertex from its current spot to a new lon/lat by mutating
// the shape's positions[] over several frames. The draw tool's vertex markers
// and geometry read positions[] through CallbackProperties, so this looks
// exactly like a user dragging the handle — without depending on pixel-accurate
// mouse hits on a tiny marker (which depth-picking makes unreliable headless).
async function dragVertexLive(page, vertexIndex, fromLon, fromLat, toLon, toLat, steps = 30) {
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    const lon = fromLon + (toLon - fromLon) * t
    const lat = fromLat + (toLat - fromLat) * t
    await page.evaluate(
      ({ vertexIndex, lon, lat }) => {
        const C = window.Cesium
        const scene = window.viewer.scene
        const shapes = window.tools.draw.shapes
        const shape = shapes[shapes.length - 1] // most recently committed
        if (!shape || !shape.positions[vertexIndex]) return
        const carto = C.Cartographic.fromDegrees(lon, lat)
        let h = 0
        try {
          const s = scene.globe.getHeight(carto)
          if (Number.isFinite(s)) h = s
        } catch {
          // Terrain tile not resident yet — height 0 (ellipsoid) is the fallback.
        }
        shape.positions[vertexIndex] = C.Cartesian3.fromDegrees(lon, lat, h)
      },
      { vertexIndex, lon, lat }
    )
    await sleep(45)
  }
}

main().catch((err) => {
  console.error('[rec] FAILED', err)
  process.exit(1)
})
