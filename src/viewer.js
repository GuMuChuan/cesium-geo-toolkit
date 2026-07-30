import {
  Viewer,
  Ion,
  OpenStreetMapImageryProvider,
  EllipsoidTerrainProvider,
  Cartesian3,
  Math as CesiumMath,
  ScreenSpaceEventType,
  createWorldTerrainAsync,
  createWorldImageryAsync,
  IonWorldImageryStyle,
} from 'cesium'

/**
 * Optional Cesium ion token.
 *
 * Deliberately optional: the toolkit must run for anyone who clones the repo
 * without signing up for an account. With a token we upgrade to world terrain;
 * without one we fall back to OSM imagery on a smooth ellipsoid.
 */
const ION_TOKEN = import.meta.env?.VITE_CESIUM_ION_TOKEN ?? ''

/** Camera home: Grand Canyon — dramatic relief makes terrain differences obvious. */
export const HOME_VIEW = {
  destination: Cartesian3.fromDegrees(-112.1, 36.1, 12000),
  orientation: {
    heading: CesiumMath.toRadians(20),
    pitch: CesiumMath.toRadians(-35),
    roll: 0,
  },
}

/**
 * Create the Viewer with widgets we actually want.
 *
 * Cesium enables a lot of UI by default (geocoder, home button, base layer
 * picker, credit bar). For a portfolio demo we keep the timeline and animation
 * widgets — the playback scene needs them — and drop the rest.
 */
export async function createViewer(containerId) {
  if (ION_TOKEN) Ion.defaultAccessToken = ION_TOKEN

  const viewer = new Viewer(containerId, {
    baseLayerPicker: false,
    geocoder: false,
    homeButton: false,
    navigationHelpButton: false,
    sceneModePicker: false,
    selectionIndicator: false,
    infoBox: false, // we render our own panel; the default iframe is hard to style
    timeline: true,
    animation: true,
    baseLayer: false,
    terrainProvider: new EllipsoidTerrainProvider(),
  })

  // Imagery: with a token we load Bing aerial (satellite) via Cesium ion;
  // without one we fall back to OSM raster tiles (ODbL attribution required).
  if (ION_TOKEN) {
    try {
      const aerial = await createWorldImageryAsync({
        style: IonWorldImageryStyle.AERIAL_WITH_LABELS,
      })
      viewer.imageryLayers.addImageryProvider(aerial)
    } catch (err) {
      console.warn('ion imagery unavailable, falling back to OSM:', err)
      viewer.imageryLayers.addImageryProvider(
        new OpenStreetMapImageryProvider({ url: 'https://tile.openstreetmap.org/' })
      )
    }
  } else {
    viewer.imageryLayers.addImageryProvider(
      new OpenStreetMapImageryProvider({ url: 'https://tile.openstreetmap.org/' })
    )
  }

  // Depth testing against terrain keeps measurement points from floating
  // above ridges or bleeding through mountains when the camera is low.
  viewer.scene.globe.depthTestAgainstTerrain = true

  // Left-double-click zooms in by default and fights with drawing tools.
  viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(
    ScreenSpaceEventType.LEFT_DOUBLE_CLICK
  )

  viewer.camera.setView(HOME_VIEW)

  return viewer
}

/**
 * Upgrade to Cesium World Terrain when a token is present.
 * Kept separate from createViewer so a network failure degrades gracefully
 * instead of leaving the app with no globe at all.
 */
export async function tryUpgradeTerrain(viewer) {
  if (!ION_TOKEN) return { upgraded: false, reason: 'no-token' }
  try {
    viewer.terrainProvider = await createWorldTerrainAsync()
    return { upgraded: true }
  } catch (err) {
    console.warn('World terrain unavailable, staying on ellipsoid:', err)
    return { upgraded: false, reason: 'request-failed' }
  }
}
