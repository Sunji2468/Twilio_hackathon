import { describe, expect, it } from 'vitest';
import { MAX_GLIDE_METERS, resolveHeading, SMOOTH_MS, VehicleMotion } from '../src/tracking/motion';
import { segmentMeters } from '../shared/routeGeometry';

describe('VehicleMotion', () => {
  it('places the first report directly and glides to later reports without overshooting', () => {
    const m = new VehicleMotion();
    m.report({ lat: 35.2, lon: -80.85, heading: 0 }, 0);
    expect(m.sample(0)).toEqual({ lat: 35.2, lon: -80.85, heading: 0 });
    m.report({ lat: 35.201, lon: -80.85, heading: 0 }, 10_000); // ~111 m north
    const mid = m.sample(10_000 + SMOOTH_MS / 2)!;
    expect(mid.lat).toBeGreaterThan(35.2); expect(mid.lat).toBeLessThan(35.201);
    expect(m.isAnimating(10_000 + SMOOTH_MS / 2)).toBe(true);
    // After the glide it rests exactly on the reported point and stays there: no extrapolation.
    for (const t of [10_000 + SMOOTH_MS, 20_000, 60_000]) expect(m.sample(t)).toEqual({ lat: 35.201, lon: -80.85, heading: 0 });
    expect(m.isAnimating(20_000)).toBe(false);
  });
  it('keeps glides shorter than the reporting interval', () => {
    const m = new VehicleMotion();
    m.report({ lat: 35.2, lon: -80.85, heading: null }, 0, 500);
    m.report({ lat: 35.2005, lon: -80.85, heading: null }, 1000, 500);
    expect(m.sample(1000 + 400)).toEqual({ lat: 35.2005, lon: -80.85, heading: null });
  });
  it('jumps instead of inventing a path across large gaps', () => {
    const m = new VehicleMotion();
    m.report({ lat: 35.2, lon: -80.85, heading: 0 }, 0);
    const far = { lat: 35.21, lon: -80.85, heading: 0 };
    expect(segmentMeters([35.2, -80.85], [far.lat, far.lon])).toBeGreaterThan(MAX_GLIDE_METERS);
    m.report(far, 5000);
    expect(m.sample(5001)).toEqual(far);
  });
  it('freezes on the last reported position', () => {
    const m = new VehicleMotion();
    m.report({ lat: 35.2, lon: -80.85, heading: 90 }, 0);
    m.report({ lat: 35.2, lon: -80.849, heading: 90 }, 5000);
    m.freeze();
    expect(m.isFrozen()).toBe(true);
    expect(m.sample(5100)).toEqual({ lat: 35.2, lon: -80.849, heading: 90 });
    expect(m.isAnimating(5100)).toBe(false);
  });
  it('turns the short way round', () => {
    const m = new VehicleMotion();
    m.report({ lat: 35.2, lon: -80.85, heading: 350 }, 0);
    m.report({ lat: 35.2002, lon: -80.85, heading: 10 }, 5000);
    const h = m.sample(5000 + SMOOTH_MS / 2)!.heading!;
    expect(h > 340 || h < 20).toBe(true);
  });
});
describe('resolveHeading', () => {
  it('prefers the device heading, then a real move, then the previous heading', () => {
    expect(resolveHeading(370, null, { lat: 0, lon: 0 }, null)).toBe(10);
    expect(resolveHeading(null, { lat: 35.2, lon: -80.85 }, { lat: 35.2, lon: -80.849 }, null)).toBeCloseTo(90, 0);
    expect(resolveHeading(null, { lat: 35.2, lon: -80.85 }, { lat: 35.20001, lon: -80.85 }, 45)).toBe(45);
    expect(resolveHeading(null, null, { lat: 35.2, lon: -80.85 }, null)).toBeNull();
  });
});
