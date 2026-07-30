# Cesium Geo Toolkit

A developer-focused CesiumJS toolkit — the measurement, drawing and
large-scale-visualization building blocks that most Cesium projects actually
need, not another "spinning globe" demo. Every tool is written to production
standards: mutually-exclusive input handling, terrain-aware geometry, graceful
degradation without an API token, unit-tested geodesy, and a one-command Docker
deploy.

> Part 1 of a three-project capability line: **3D spatial visualization →
> real-time data → AI inference.** This repo is the 3D-visualization anchor.

**[▶ Live demo](https://cesium-geo-toolkit.pages.dev)** — no signup, runs in the
browser. The hosted build ships an ion token, so it loads world terrain and
satellite imagery; a token-free clone runs on OSM tiles over an ellipsoid.

![Mountain terrain with the full toolkit panel](docs/screenshots/overview.png)

Every screenshot below is captured from the live demo, showing the toolkit
running against real world terrain and imagery.

### 50,000 points, one draw batch

![50k coloured points draped over the terrain](docs/screenshots/points.png)

A `PointPrimitiveCollection` with distance-based LOD — 50k points stay
interactive where 50k Entities would stall the frame loop.

### Time-dynamic track playback

![Green flight track with the timeline scrubbing](docs/screenshots/track.png)

A `SampledPositionProperty` feeds Cesium's own clock, so the timeline and
animation widgets scrub, play and loop the route for free.

## Data sources & licensing

All data is public and cleanly licensed — no scraped or proprietary assets.

| Source | Used for | License |
| --- | --- | --- |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) raster tiles | Base imagery when no ion token is set | ODbL 1.0 — attribution shown in the Cesium credit bar |
| [Cesium ion](https://cesium.com/platform/cesium-ion/) World Imagery (Bing aerial) | Satellite base imagery when a token is present — what the hosted demo shows | Requires your own free ion token; assets under Cesium's terms |
| [Cesium ion](https://cesium.com/platform/cesium-ion/) World Terrain | Terrain upgrade (elevation profile, terrain-following distance) | Requires your own free ion token; assets under Cesium's terms |
| [Copernicus DEM 30 m](https://spacedata.copernicus.eu/) | Reference elevation model (via ion World Terrain) | Free, open, attribution required |

The point-cloud and track-playback scenes use **deterministic generated sample
data** (seeded, reproducible) so the demo runs offline with zero external
dependencies. Swap in real records through each layer's `load()` method.

## Features

- **Distance** — terrain-following geodesic measurement. Samples elevation along
  the great-circle path so a line over a ridge reports its true slope length,
  not the straight-line surface distance.
- **Area** — spherical-excess polygon area (correct at any latitude, unlike the
  planar shoelace formula) plus geodesic perimeter.
- **Elevation profile + slope** — sample terrain along a line and render a
  distance/elevation chart with gain, loss and max-grade stats.
- **50k-point rendering** — `PointPrimitiveCollection` with distance-based LOD.
  Tens of thousands of points batch into a handful of GPU buffers instead of
  choking on one Entity each — the fix for the classic "the map dies at a few
  thousand markers" complaint.
- **Track playback** — `SampledPositionProperty` driving the timeline/animation
  widgets; scrub, play and loop a time-dynamic route. CZML loading included.
- **Draw & edit** — interactive point/line/polygon drawing with drag-to-move
  vertices and **GeoJSON export** (you own your data).

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173
```

Optional — unlock world terrain:

```bash
cp .env.example .env
# paste a free token from https://ion.cesium.com/tokens
```

A token switches two things on: Bing aerial imagery instead of OSM tiles, and
world terrain instead of a smooth ellipsoid. Without one the app still runs
end-to-end; the elevation-profile tool reports "no terrain data" instead of a
profile.

## Run with Docker

```bash
docker compose up --build      # then open http://localhost:8080
```

The multi-stage build compiles the Vite bundle in Node and serves the static
output from nginx — no Node runtime in the final image. Pass a token at build
time if you want terrain baked in:

```bash
docker build --build-arg VITE_CESIUM_ION_TOKEN=your_token -t cesium-geo-toolkit .
```

## Scripts

| Command | Does |
| --- | --- |
| `npm run dev` | Vite dev server with HMR |
| `npm run build` | Production bundle into `dist/` (copies Cesium runtime assets) |
| `npm run preview` | Serve the production build locally |
| `npm test` | Run the Vitest unit suite (geodesy math) |
| `npm run lint` | ESLint (flat config) |
| `node scripts/shoot-screenshots.mjs` | Re-capture the README screenshots from the live site |
| `node scripts/record-demo.mjs` | Record a demo video of the full tool walkthrough |

## Architecture notes

- **Pure geodesy is isolated in `src/tools/geodesy.js`** — no Viewer/Scene
  references — so the math (geodesic densification, spherical-excess area, slope
  profiles, unit formatting) is unit-testable in plain Node. That's the only
  part worth testing, and it's the part that's easy to get subtly wrong.
- **Tools are mutually exclusive by construction.** Each interactive tool owns
  its own `ScreenSpaceEventHandler`; activating one deactivates the rest, so two
  tools never both consume the same click. Scene layers (points, track) are
  independent toggles because they add primitives rather than capture input.
- **Graceful degradation is a feature, not an afterthought.** The picking
  pipeline falls back depth-buffer → terrain-ray → ellipsoid; terrain sampling
  keeps the geodesic number when offline; the whole app runs token-free.

## CI

GitHub Actions (`.github/workflows/ci.yml`) runs lint → unit tests → production
build on every push and PR, and uploads the `dist/` artifact.

## License

MIT — see source headers for third-party data attribution requirements.
