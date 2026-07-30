import { Cartesian3, defined } from 'cesium'

/**
 * Resolve a screen pixel to a position on the globe.
 *
 * Three strategies, tried in order, because no single one is correct everywhere:
 *
 * 1. `scene.pickPosition` reads the depth buffer, so it hits whatever is
 *    actually rendered — terrain, 3D Tiles, glTF models. It needs
 *    `depthTestAgainstTerrain = true` for terrain to be in that buffer at all
 *    (set in viewer.js). It returns garbage when nothing is under the cursor,
 *    so we only trust it when `scene.pick` confirms a hit.
 *
 * 2. `globe.pick(ray)` intersects a camera ray with the *loaded terrain tiles*.
 *    Accurate on terrain, blind to models sitting on top of it. Returns
 *    undefined while tiles are still streaming in.
 *
 * 3. `camera.pickEllipsoid` intersects the smooth ellipsoid. Always answers as
 *    long as the pixel is on the globe, never accounts for elevation. This is
 *    the honest fallback: better a point at height 0 than no point at all.
 *
 * Returns undefined when the pixel is sky.
 *
 * @param {import('cesium').Scene} scene
 * @param {import('cesium').Cartesian2} windowPosition
 * @returns {Cartesian3|undefined}
 */
export function pickGlobePosition(scene, windowPosition) {
  if (scene.pickPositionSupported) {
    const feature = scene.pick(windowPosition)
    if (defined(feature)) {
      const fromDepth = scene.pickPosition(windowPosition)
      // A zero vector means the depth buffer had nothing usable there.
      if (defined(fromDepth) && Cartesian3.magnitude(fromDepth) > 1) {
        return fromDepth
      }
    }
  }

  const ray = scene.camera.getPickRay(windowPosition)
  if (defined(ray)) {
    const onTerrain = scene.globe.pick(ray, scene)
    if (defined(onTerrain)) return onTerrain
  }

  return scene.camera.pickEllipsoid(windowPosition, scene.globe.ellipsoid)
}
