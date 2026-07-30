import {
  Cartesian3,
  ClockRange,
  Color,
  JulianDate,
  SampledPositionProperty,
  TimeInterval,
  TimeIntervalCollection,
  VelocityOrientationProperty,
  PathGraphics,
  PolylineGlowMaterialProperty,
} from 'cesium'

/**
 * Time-dynamic track playback.
 *
 * Builds a SampledPositionProperty from timestamped waypoints and hands it to an
 * entity, so Cesium interpolates the position for every clock tick and the
 * built-in timeline/animation widgets scrub, play and loop it for free. The path
 * trails behind the moving marker to make the route legible while it plays.
 *
 * Why SampledPositionProperty and not a CZML string? CZML is the right wire
 * format when the data comes from a server; here the waypoints are generated in
 * code, so building the property directly skips a serialize/parse round-trip.
 * `loadCzml` covers the CZML case for real feeds.
 */
export class TrackPlayback {
  constructor(viewer) {
    this.viewer = viewer
    this.entity = undefined
    // Snapshot of viewer.clock taken the first time a track configures it, so
    // clear() can hand the clock back untouched instead of leaving the app
    // clamped to a track's time window at 60x speed.
    this._savedClock = undefined
  }

  /**
   * @param {{lon:number, lat:number, height?:number, time:JulianDate}[]} waypoints
   *   time must be ascending; at least two are required.
   */
  load(waypoints) {
    this.clear()
    if (!Array.isArray(waypoints) || waypoints.length < 2) {
      throw new Error('Track playback needs at least two waypoints.')
    }

    const property = new SampledPositionProperty()
    for (const wp of waypoints) {
      property.addSample(
        wp.time,
        Cartesian3.fromDegrees(wp.lon, wp.lat, wp.height ?? 0)
      )
    }

    const start = waypoints[0].time
    const stop = waypoints[waypoints.length - 1].time
    // Trail the full elapsed route rather than a fixed window: a hard-coded
    // trailTime shorter than the track only ever draws a fragment of the path,
    // which reads as a stray line segment instead of a route.
    const duration = JulianDate.secondsDifference(stop, start)

    this.entity = this.viewer.entities.add({
      // availability clips the marker to the sampled window instead of leaving a
      // stale dot frozen at the last position before and after the track.
      availability: new TimeIntervalCollection([
        new TimeInterval({ start, stop }),
      ]),
      position: property,
      // Orient the marker along its direction of travel.
      orientation: new VelocityOrientationProperty(property),
      point: {
        pixelSize: 12,
        color: Color.fromCssColorString('#39d98a'),
        outlineColor: Color.WHITE,
        outlineWidth: 2,
      },
      path: new PathGraphics({
        width: 4,
        leadTime: 0,
        trailTime: duration, // keep the whole travelled route visible
        material: new PolylineGlowMaterialProperty({
          glowPower: 0.25,
          color: Color.fromCssColorString('#39d98a'),
        }),
        resolution: 1,
      }),
    })

    this._configureClock(start, stop)
    return this.entity
  }

  /** Load a CZML document (array form) as the playback source. */
  async loadCzml(czml) {
    // Imported lazily: most demo sessions build tracks in code and never touch
    // CZML, so we keep CzmlDataSource out of the initial bundle path.
    const { CzmlDataSource } = await import('cesium')
    this.clear()
    const dataSource = await CzmlDataSource.load(czml)
    await this.viewer.dataSources.add(dataSource)
    this._czmlSource = dataSource

    const clock = dataSource.clock
    if (clock) this._configureClock(clock.startTime, clock.stopTime)
    return dataSource
  }

  _configureClock(start, stop) {
    const clock = this.viewer.clock
    // Save once: a second load() before clear() must not overwrite the snapshot
    // with the first track's settings.
    if (!this._savedClock) {
      this._savedClock = {
        startTime: clock.startTime.clone(),
        stopTime: clock.stopTime.clone(),
        currentTime: clock.currentTime.clone(),
        multiplier: clock.multiplier,
        clockRange: clock.clockRange,
        shouldAnimate: clock.shouldAnimate,
      }
    }
    clock.startTime = start.clone()
    clock.stopTime = stop.clone()
    clock.currentTime = start.clone()
    clock.multiplier = 60
    // Hold at the last sample instead of running past it. The entity's
    // availability ends at `stop`, so an UNBOUNDED clock walks off the end and
    // the marker plus its whole trail vanish from the scene a few seconds after
    // playback finishes.
    clock.clockRange = ClockRange.CLAMPED
    clock.shouldAnimate = true

    if (this.viewer.timeline) this.viewer.timeline.zoomTo(start, stop)
  }

  play() {
    this.viewer.clock.shouldAnimate = true
  }

  pause() {
    this.viewer.clock.shouldAnimate = false
  }

  clear() {
    if (this.entity) {
      this.viewer.entities.remove(this.entity)
      this.entity = undefined
    }
    if (this._czmlSource) {
      this.viewer.dataSources.remove(this._czmlSource, true)
      this._czmlSource = undefined
    }
    this._restoreClock()
  }

  /** Put viewer.clock back the way we found it. No-op if we never touched it. */
  _restoreClock() {
    if (!this._savedClock) return
    const clock = this.viewer.clock
    const saved = this._savedClock
    clock.startTime = saved.startTime
    clock.stopTime = saved.stopTime
    clock.currentTime = saved.currentTime
    clock.multiplier = saved.multiplier
    clock.clockRange = saved.clockRange
    clock.shouldAnimate = saved.shouldAnimate
    if (this.viewer.timeline) {
      this.viewer.timeline.zoomTo(saved.startTime, saved.stopTime)
    }
    this._savedClock = undefined
  }

  destroy() {
    this.clear()
  }
}

/**
 * Build a demo flight track: a smooth arc of waypoints starting at `startTime`.
 *
 * Deterministic — same inputs, same track — so the playback demo is reproducible
 * across reloads. Swap in a real GPS/AIS/ADS-B feed via `load()` in production.
 *
 * @param {JulianDate} startTime
 * @param {{lon:number, lat:number}} origin
 * @param {number} [samples]
 * @param {number} [stepSeconds]
 */
export function generateSampleTrack(startTime, origin, samples = 120, stepSeconds = 30) {
  const waypoints = []
  for (let i = 0; i < samples; i += 1) {
    const t = i / (samples - 1)
    // A gentle sine-weave heading roughly north-east, climbing then cruising.
    const lon = origin.lon + t * 0.9
    const lat = origin.lat + t * 0.6 + Math.sin(t * Math.PI * 2) * 0.08
    const height = 2000 + Math.sin(t * Math.PI) * 8000
    waypoints.push({
      lon,
      lat,
      height,
      time: JulianDate.addSeconds(startTime, i * stepSeconds, new JulianDate()),
    })
  }
  return waypoints
}
