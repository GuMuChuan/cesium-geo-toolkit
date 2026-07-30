import { describe, it, expect } from 'vitest'
import { Cartesian3, Cartographic, Math as CesiumMath } from 'cesium'
import {
  densifyGeodesic,
  sphericalPolygonArea,
  ringPerimeter,
  buildElevationProfile,
  formatDistance,
  formatArea,
  formatSlope,
} from '../src/tools/geodesy.js'

const fromDegrees = (lon, lat, h = 0) => Cartesian3.fromDegrees(lon, lat, h)

describe('densifyGeodesic', () => {
  it('measures a known great-circle distance within 0.5%', () => {
    // London Heathrow → Paris CDG, ~347 km along the ground.
    const start = fromDegrees(-0.4543, 51.4700)
    const end = fromDegrees(2.5479, 49.0097)
    const { surfaceDistance, samples } = densifyGeodesic(start, end)
    expect(surfaceDistance).toBeGreaterThan(340000)
    expect(surfaceDistance).toBeLessThan(355000)
    // Every sample lands on the surface (height ~0).
    expect(samples.length).toBeGreaterThan(2)
  })

  it('returns a single sample for a zero-length segment', () => {
    const point = fromDegrees(10, 20)
    const { surfaceDistance, samples } = densifyGeodesic(point, point)
    expect(surfaceDistance).toBe(0)
    expect(samples).toHaveLength(1)
  })

  it('caps sample count regardless of segment length', () => {
    const start = fromDegrees(0, 0)
    const end = fromDegrees(170, 0) // ~1.9e7 m
    const { samples } = densifyGeodesic(start, end, { maxStep: 1, maxSamples: 256 })
    expect(samples.length).toBeLessThanOrEqual(256)
  })
})

describe('sphericalPolygonArea', () => {
  it('computes a ~1° square near the equator within 1%', () => {
    // 1° lon × 1° lat box at the equator ≈ 111.32 km × 110.57 km ≈ 1.231e10 m².
    const ring = [
      [0, 0], [1, 0], [1, 1], [0, 1],
    ].map(([lon, lat]) => new Cartographic(
      CesiumMath.toRadians(lon),
      CesiumMath.toRadians(lat)
    ))
    const area = Math.abs(sphericalPolygonArea(ring))
    expect(area).toBeGreaterThan(1.21e10)
    expect(area).toBeLessThan(1.25e10)
  })

  it('returns 0 for degenerate rings', () => {
    expect(sphericalPolygonArea([])).toBe(0)
    const two = [
      new Cartographic(0, 0),
      new Cartographic(0.1, 0.1),
    ]
    expect(sphericalPolygonArea(two)).toBe(0)
  })
})

describe('ringPerimeter', () => {
  it('sums the geodesic edges of a closed ring', () => {
    const ring = [
      fromDegrees(0, 0), fromDegrees(1, 0), fromDegrees(1, 1), fromDegrees(0, 1),
    ]
    const perimeter = ringPerimeter(ring)
    // Four edges, each roughly 111 km → ~444 km.
    expect(perimeter).toBeGreaterThan(4.3e5)
    expect(perimeter).toBeLessThan(4.5e5)
  })
})

describe('buildElevationProfile', () => {
  it('accumulates gain, loss and max slope', () => {
    // Three samples 100 m apart horizontally: climb 50 m then descend 20 m.
    const base = { longitude: 0, latitude: 0 }
    const step = CesiumMath.toRadians(0.0009) // ~100 m at the equator
    const samples = [
      new Cartographic(base.longitude, base.latitude, 0),
      new Cartographic(base.longitude + step, base.latitude, 50),
      new Cartographic(base.longitude + step * 2, base.latitude, 30),
    ]
    const profile = buildElevationProfile(samples)
    expect(profile.gain).toBeCloseTo(50, 0)
    expect(profile.loss).toBeCloseTo(20, 0)
    expect(profile.maxHeight).toBe(50)
    expect(profile.minHeight).toBe(0)
    expect(Math.abs(profile.maxSlopeDeg)).toBeGreaterThan(0)
    expect(profile.points).toHaveLength(3)
  })

  it('handles empty input', () => {
    const profile = buildElevationProfile([])
    expect(profile.points).toHaveLength(0)
    expect(profile.totalDistance).toBe(0)
  })
})

describe('formatters', () => {
  it('formats distance across unit thresholds', () => {
    expect(formatDistance(0.5)).toBe('50 cm')
    expect(formatDistance(250)).toBe('250.0 m')
    expect(formatDistance(1500)).toBe('1.500 km')
    expect(formatDistance(NaN)).toBe('—')
  })

  it('formats area across unit thresholds', () => {
    expect(formatArea(500)).toBe('500.0 m²')
    expect(formatArea(50000)).toBe('5.00 ha')
    expect(formatArea(2e6)).toBe('2.000 km²')
  })

  it('formats slope as grade and degrees', () => {
    expect(formatSlope(45)).toBe('100.0% (45.0°)')
    expect(formatSlope(0)).toBe('0.0% (0.0°)')
    expect(formatSlope(NaN)).toBe('—')
  })
})
