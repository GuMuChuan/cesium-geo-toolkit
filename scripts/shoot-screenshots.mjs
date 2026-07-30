// Capture the README screenshots automatically.
//
// Same approach as record-demo.mjs: drive the LIVE site through the globals the
// app exposes (`window.viewer`, `window.tools`) instead of clicking pixels on a
// 3D globe. Hand-taken screenshots pick up OS notification toasts and whatever
// window happens to be in front; a headless browser produces clean, repeatable
// frames at a fixed viewport, which is what a portfolio README wants.
//
// Usage:  node scripts/shoot-screenshots.mjs [url]
// Output: docs/screenshots/{overview,points,track}.png

import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { mkdir } from 'node:fs/promises'

const __dirname = dirname(fileURLToPath(import.meta.url))
// Production by default: the ion token whitelists that domain, so world terrain
// and Bing imagery load. On localhost they 403 into a flat grey ellipsoid.
const URL = process.argv[2] || 'https://cesium-geo-toolkit.pages.dev'
const OUT_DIR = join(__dirname, '..', 'docs', 'screenshots')
const VIEW = { width: 1600, height: 900 }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Fly the Cesium camera and wait for the flight plus tile loading to settle. */
async function flyTo(page, [lon, lat, height, heading = 0, pitch = -35], seconds = 2) {
  await page.evaluate(
    ({ lon, lat, height, heading, pitch, seconds }) => {
      const { Cartesian3, Math: CMath } = window.Cesium
      window.viewer.camera.flyTo({
        destination: Cartesian3.fromDegrees(lon, lat, height),
        orientation: {
          heading: CMath.toRadians(heading),
          pitch: CMath.toRadians(pitch),
        },
        duration: seconds,
      })
    },
    { lon, lat, height, heading, pitch, seconds }
  )
  await sleep(seconds * 1000 + 500)
  await waitForTiles(page)
}

/**
 * Wait until the globe stops streaming tiles, so no shot catches a half-loaded
 * blurry surface. Falls through after a timeout rather than hanging forever.
 */
async function waitForTiles(page, timeout = 20000) {
  try {
    await page.waitForFunction(() => window.viewer?.scene.globe.tilesLoaded === true, {
      timeout,
    })
  } catch {
    console.log('[shoot] tiles still loading, continuing anyway')
  }
  // One extra beat for the final frame to render after tilesLoaded flips.
  await sleep(800)
}

async function shoot(page, name) {
  const path = join(OUT_DIR, `${name}.png`)
  await page.screenshot({ path })
  console.log(`[shoot] ${name}.png`)
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true })
  console.log(`[shoot] launching Chromium, target = ${URL}`)
  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--ignore-gpu-blocklist'],
  })
  const context = await browser.newContext({
    viewport: VIEW,
    deviceScaleFactor: 2, // retina-crisp PNGs for the README
  })
  const page = await context.newPage()
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('[page-error]', m.text())
  })

  await page.goto(URL, { waitUntil: 'domcontentloaded' })

  // Boot gate: globals present, panel visible, then the terrain upgrade
  // resolved — shooting before that captures the flat ellipsoid.
  await page.waitForFunction(() => window.viewer && window.tools, { timeout: 60000 })
  await page.waitForFunction(
    () => document.getElementById('status')?.dataset.state === 'ready',
    { timeout: 60000 }
  )
  const status = await page.evaluate(() => document.getElementById('status').textContent)
  console.log(`[shoot] status: ${status}`)
  await waitForTiles(page)

  // 1. Overview — terrain relief, panel idle.
  await flyTo(page, [-112.12, 35.78, 42000, 0, -28])
  await shoot(page, 'overview')

  // 2. Point cloud — 50k primitives. Click the real button so the panel shows
  //    its pressed state and hint text, matching what a user sees.
  await page.click('#btnPoints')
  await sleep(3500)
  // The app's own flyTo frames the field top-down from 90 km, where 50k points
  // in a 0.6° box collapse into one solid slab. An oblique closer view reads as
  // a data layer draped over the canyon: individual points, visible relief.
  // Stand south of the field (it spans 35.9–36.4°N) and look north, so the
  // points recede into the middle distance with the canyon inside them, rather
  // than piling up along the bottom edge with the canyon out of frame.
  await flyTo(page, [-112.1, 35.6, 46000, 0, -28], 2.5)
  await shoot(page, 'points')
  await page.click('#btnPoints')
  await sleep(1200)

  // 3. Track playback — the clock opens at 70% so the trail is already drawn.
  await page.click('#btnTrack')
  await sleep(4000)
  await waitForTiles(page)
  await shoot(page, 'track')

  await context.close()
  await browser.close()
  console.log(`[shoot] done → ${OUT_DIR}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
