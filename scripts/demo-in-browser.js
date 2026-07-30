/* ============================================================================
 * Cesium Geo Toolkit — 浏览器内自动演示 (给手动录屏用)
 * ----------------------------------------------------------------------------
 * 用法:
 *   1. 打开 https://cesium-geo-toolkit.pages.dev，等状态栏出现 "world terrain loaded"
 *   2. 开始你的录屏软件 (OBS / Win+G)
 *   3. F12 → Console → 粘贴整段 → 回车
 *   4. 全程自动约 80 秒；结束会在画面中央提示 "DEMO COMPLETE"，停录屏即可
 *
 * 它驱动 window.tools / window.viewer (见 src/main.js) 直接下指令，
 * 比模拟像素点击可靠得多，且不受左上角工具面板遮挡影响。
 * 还会在画面底部叠加中英文字幕，让手动录屏更有讲解感。
 * ========================================================================== */
(async () => {
  const C = window.Cesium
  const viewer = window.viewer
  const tools = window.tools
  if (!C || !viewer || !tools) {
    alert('页面还没加载完 (window.viewer/tools 不存在)。等状态栏出现 "world terrain loaded" 再运行。')
    return
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

  // --- 大峡谷视角 [lon, lat, height, heading, pitch] ---
  const VIEWS = {
    intro: [-112.12, 35.7, 55000, -25, -22],
    canyon: [-112.1, 36.05, 18000, 0, -35],
    wide: [-112.1, 36.1, 90000, 0, -60],
  }

  // --- 屏幕字幕层 ---
  const caption = document.createElement('div')
  Object.assign(caption.style, {
    position: 'fixed', left: '50%', bottom: '48px', transform: 'translateX(-50%)',
    padding: '10px 22px', maxWidth: '70vw', textAlign: 'center',
    font: '600 18px/1.5 system-ui, sans-serif', color: '#fff',
    background: 'rgba(12,16,22,0.82)', borderRadius: '10px',
    boxShadow: '0 4px 24px rgba(0,0,0,0.4)', zIndex: 99999,
    opacity: '0', transition: 'opacity 0.4s ease', pointerEvents: 'none',
  })
  document.body.appendChild(caption)
  const say = async (text, hold = 0) => {
    caption.textContent = text
    caption.style.opacity = '1'
    if (hold) await sleep(hold)
  }
  const hideCaption = () => { caption.style.opacity = '0' }

  // --- 相机飞行，等 Cesium 报告飞行完成 ---
  function flyTo(v, durationSec = 2) {
    const [lon, lat, height, heading = 0, pitch = -35] = v
    return new Promise((resolve) => {
      viewer.camera.flyTo({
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
    }).then(() => sleep(durationSec * 1000 + 300))
  }

  // --- 缓慢转动方位角，展示地形是真 3D ---
  async function orbit(degrees, steps = 30) {
    const step = (degrees * Math.PI) / 180 / steps
    for (let i = 0; i < steps; i++) {
      viewer.camera.rotateRight(step)
      await sleep(70)
    }
  }

  // 把经纬度换算成屏幕坐标后，直接调工具的 _onLeftClick 加顶点。
  // 不用模拟鼠标点击：投影像素若落在左上角工具面板下，会点到按钮而非画布。
  function addVertex(toolName, lon, lat) {
    const scene = viewer.scene
    const tool = tools[toolName]
    if (!tool) return
    const carto = C.Cartographic.fromDegrees(lon, lat)
    let height = 0
    // getHeight throws until terrain tiles for this location are resident; the
    // ellipsoid height we already have is the correct fallback.
    try { const s = scene.globe.getHeight(carto); if (Number.isFinite(s)) height = s } catch { /* keep fallback height */ }
    const world = C.Cartesian3.fromDegrees(lon, lat, height)
    const toWindow = C.SceneTransforms.worldToWindowCoordinates || C.SceneTransforms.wgs84ToWindowCoordinates
    const win = toWindow(scene, world)
    if (!win) return
    tool._onLeftClick({ position: new C.Cartesian2(win.x, win.y) })
  }

  async function finishTool(toolName) {
    const tool = tools[toolName]
    if (tool?.finish) await tool.finish()
    else if (tool?._commitDraft) tool._commitDraft()
    await sleep(900)
  }

  const clickBtn = async (id) => {
    document.getElementById(id)?.click()
    await sleep(700)
  }

  // 手动把某顶点从 from 滑到 to，模拟用户拖拽编辑 (markers 走 CallbackProperty)。
  async function dragVertexLive(index, fromLon, fromLat, toLon, toLat, steps = 30) {
    const scene = viewer.scene
    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      const lon = fromLon + (toLon - fromLon) * t
      const lat = fromLat + (toLat - fromLat) * t
      const shapes = tools.draw.shapes
      const shape = shapes[shapes.length - 1]
      if (shape && shape.positions[index]) {
        const carto = C.Cartographic.fromDegrees(lon, lat)
        let h = 0
        // Same as above: no terrain tile yet means we keep the ellipsoid height.
        try { const s = scene.globe.getHeight(carto); if (Number.isFinite(s)) h = s } catch { /* keep fallback height */ }
        shape.positions[index] = C.Cartesian3.fromDegrees(lon, lat, h)
      }
      await sleep(45)
    }
  }

  // ======================= 分镜 =======================
  await say('Cesium Geo Toolkit — 3D 测量与可视化', 500)
  await flyTo(VIEWS.intro, 2)
  await say('真实世界地形 + 卫星影像', 0)
  await orbit(35)
  await sleep(600)

  await say('距离量测：贴地跟随地形', 0)
  await flyTo(VIEWS.canyon, 2)
  await clickBtn('btnMeasure')
  addVertex('distance', -112.14, 36.05); await sleep(650)
  addVertex('distance', -112.08, 36.09); await sleep(650)
  addVertex('distance', -112.02, 36.06); await sleep(1000)
  await finishTool('distance')
  await sleep(1800)

  await say('面积量测：多边形贴地测面积', 0)
  await clickBtn('btnArea')
  addVertex('area', -112.13, 36.03); await sleep(650)
  addVertex('area', -112.06, 36.04); await sleep(650)
  addVertex('area', -112.06, 36.08); await sleep(650)
  addVertex('area', -112.12, 36.08); await sleep(1000)
  await finishTool('area')
  await sleep(1800)

  await say('高程剖面：横切峡谷采样地形', 0)
  await clickBtn('btnClear')
  await flyTo(VIEWS.canyon, 1.5)
  await clickBtn('btnProfile')
  addVertex('profile', -112.16, 36.02); await sleep(650)
  addVertex('profile', -112.02, 36.12); await sleep(800)
  await finishTool('profile')
  await sleep(3000)

  await say('5 万点云：LOD 渲染保持流畅', 0)
  await clickBtn('btnClear')
  await clickBtn('btnPoints')
  await sleep(2500)
  await flyTo([-112.1, 36.15, 40000, 0, -50], 2)
  await sleep(1200)
  await flyTo(VIEWS.wide, 2)
  await sleep(1200)

  await say('轨迹回放：时间轴驱动移动目标', 0)
  await clickBtn('btnClear')
  await clickBtn('btnTrack')
  await sleep(6000)

  await say('绘制与编辑：画多边形并拖动顶点', 0)
  await clickBtn('btnClear')
  await flyTo(VIEWS.canyon, 1.5)
  await clickBtn('btnDrawPolygon')
  addVertex('draw', -112.14, 36.03); await sleep(650)
  addVertex('draw', -112.05, 36.04); await sleep(650)
  addVertex('draw', -112.07, 36.1); await sleep(800)
  await finishTool('draw')
  await sleep(1200)
  await dragVertexLive(0, -112.14, 36.03, -112.19, 35.99)
  await sleep(2000)

  await clickBtn('btnClear')
  await flyTo(VIEWS.intro, 2)
  await say('DEMO COMPLETE — 可以停止录屏了', 2500)
  hideCaption()
  setTimeout(() => caption.remove(), 1000)
  console.log('[demo] 演示结束，可停录屏。')
})()
