import { describe, expect, it } from 'vitest';
import { PhotorealLayers, type LayerLibrary } from '../src/components/tracking/photoreal/mapLayers';
import { fitCamera, mapPlaces, modelOrientation, modelScaleForRange, MODEL_TILT, routeColor, ROUTE_COLORS, vehicleLabel } from '../src/components/tracking/photoreal/photorealModel';
import { SMOOTH_MS } from '../src/tracking/motion';
import type { LiveTrack } from '../src/tracking/liveTrack';
import type { RouteInfo } from '../shared/tracking';
import type { RescueScene, SceneNode } from '../src/components/tracking/scene';

/** Minimal stand-ins for Google's custom elements: they record the properties the layers set. */
class FakeEl {
  dataset: Record<string, string> = {};
  parent: FakeMap | null = null;
  listeners = new Map<string, () => void>();
  [k: string]: unknown;
  constructor(o: Record<string, unknown> = {}) { Object.assign(this, o); }
  addEventListener(type: string, fn: () => void) { this.listeners.set(type, fn); }
  remove() { this.parent?.children.delete(this); this.parent = null; }
}
class FakeMap {
  children = new Set<FakeEl>();
  center: { lat: number; lng: number } | null = { lat: 35.2, lng: -80.85 };
  range = 1500; tilt = 60; heading = 20;
  flights: { endCamera: { center: { lat: number; lng: number }; range: number }; durationMillis: number }[] = [];
  listeners = new Map<string, () => void>();
  append(...els: FakeEl[]) { for (const e of els) { e.parent = this; this.children.add(e); } }
  flyCameraTo(o: FakeMap['flights'][number]) { this.flights.push(o); }
  addEventListener(t: string, fn: () => void) { this.listeners.set(t, fn); }
  removeEventListener(t: string) { this.listeners.delete(t); }
  layer(kind: string) { return [...this.children].filter((c) => c.dataset.layer === kind); }
}
const lib = { Marker3DElement: FakeEl, Marker3DInteractiveElement: FakeEl, Model3DInteractiveElement: FakeEl, Polyline3DElement: FakeEl } as unknown as LayerLibrary;
const route = (over: Partial<RouteInfo> = {}): RouteInfo => ({ provider: 'google', simulated: false, geometry: [[35.21, -80.85], [35.2, -80.85]], distanceMeters: 1200, durationSeconds: 240, computedAt: '2025-01-15T04:05:00.000Z',
  remainingMeters: 1100, remainingSeconds: 220, etaAt: '2025-01-15T04:09:00.000Z', deviationMeters: 4, offRoute: false, recalculations: 0, ...over });
function track(pickupId: number, over: Partial<LiveTrack> = {}, pos: Partial<NonNullable<LiveTrack['position']>> = {}): LiveTrack {
  return {
    pickupId, sessionId: pickupId, donationId: 1, organizationId: pickupId, organizationName: `Org ${pickupId} Collective`, pickupStatus: 'en_route', sessionStatus: 'active', gpsState: 'ok', simulated: false, consentAt: 'x',
    position: { lat: 35.21, lon: -80.85, accuracyM: 8, heading: 180, speedMps: 5, recordedAt: '2025-01-15T04:05:00.000Z', receivedAt: '2025-01-15T04:05:00.000Z', source: 'gps', ...pos },
    trail: [], statedEta: null, route: route(), routeStatus: { state: 'ok', provider: 'google', simulated: false, message: null }, straightLineMeters: 1100, destination: { lat: 35.2, lon: -80.85 }, serverNow: 'x',
    state: 'live', reason: '', ageMs: 0, ...over,
  };
}
function setup() {
  let now = 0;
  const frames: (() => void)[] = [];
  const m = new FakeMap(), selected: number[] = [];
  const layers = new PhotorealLayers(lib, m as unknown as google.maps.maps3d.Map3DElement, {
    onSelectVehicle: (id) => selected.push(id), fmtTime: () => '11:05 PM', intervalMs: 5000,
    now: () => now, raf: (cb) => { frames.push(cb); return frames.length; }, caf: () => undefined,
  });
  const runFrames = () => { while (frames.length) frames.shift()!(); };
  return { m, layers, selected, frames, runFrames, setNow: (t: number) => { now = t; } };
}

describe('photoreal presentation rules', () => {
  it('scales and orients the van model', () => {
    expect(modelScaleForRange(100)).toBe(1.5); expect(modelScaleForRange(1200)).toBe(10); expect(modelScaleForRange(1e6)).toBe(30);
    expect(modelOrientation(90)).toEqual({ heading: 270, tilt: MODEL_TILT, roll: 0 });
  });
  it('labels stale vehicles as last known and colors routes by source and state', () => {
    expect(vehicleLabel(track(1), () => '11:05 PM')).toBe('Org 1 · Live GPS');
    expect(vehicleLabel(track(1, { state: 'stale' }), () => '11:05 PM')).toBe('Org 1 · last known 11:05 PM');
    expect(routeColor(track(1))).toBe(ROUTE_COLORS.google);
    expect(routeColor(track(1, { route: route({ provider: 'mock', simulated: true }) }))).toBe(ROUTE_COLORS.simulated);
    expect(routeColor(track(1, { route: route({ offRoute: true }) }))).toBe(ROUTE_COLORS.offRoute);
    expect(routeColor(track(1, { state: 'stale' }))).toBe(ROUTE_COLORS.inactive);
  });
  it('places the restaurant and allocated recipients only', () => {
    const node = (id: string, state: SceneNode['state'], lat?: number): SceneNode => ({ id, kind: 'organization', label: id, name: id, eastMiles: 0, northMiles: 0, distanceMiles: 0, state, stateLabel: '', quantity: null, detail: null, movementReported: false, lat, lon: lat ? -80.8 : undefined });
    const scene = { restaurant: { ...node('restaurant', 'source', 35.2), kind: 'restaurant', name: 'Maple' }, organizations: [node('a', 'en_route', 35.3), node('b', 'declined', 35.4), node('c', 'confirmed')] } as unknown as RescueScene;
    expect(mapPlaces(scene).map((p) => [p.id, p.kind])).toEqual([['restaurant', 'restaurant'], ['a', 'recipient']]);
  });
  it('frames all points', () => {
    const cam = fitCamera([{ lat: 35.2, lon: -80.85 }, { lat: 35.24, lon: -80.85 }])!;
    expect(cam.center.lat).toBeCloseTo(35.22, 6); expect(cam.range).toBeGreaterThan(5000);
    expect(fitCamera([])).toBeNull();
  });
});

describe('PhotorealLayers', () => {
  it('draws places, one van, label and route per tracked pickup', () => {
    const { m, layers } = setup();
    layers.setPlaces([{ id: 'restaurant', kind: 'restaurant', lat: 35.2, lon: -80.85, label: 'Maple · pickup' }, { id: 'org-1', kind: 'recipient', lat: 35.3, lon: -80.8, label: 'Org 1 · recipient' }]);
    layers.setTracks([track(1), track(2, {}, { lat: 35.19, lon: -80.86 }), track(3, { state: 'not_started', position: null })]);
    expect(m.layer('restaurant')).toHaveLength(1); expect(m.layer('recipient')).toHaveLength(1);
    expect(m.layer('vehicle-model').map((e) => e.dataset.pickupId)).toEqual(['1', '2']);
    expect(m.layer('vehicle-label')).toHaveLength(2);
    const routes = m.layer('route');
    expect(routes).toHaveLength(2); expect(routes[0].path).toEqual([{ lat: 35.21, lng: -80.85 }, { lat: 35.2, lng: -80.85 }]);
    const van = m.layer('vehicle-model')[0];
    expect(van.position).toEqual({ lat: 35.21, lng: -80.85, altitude: 0 }); expect(van.src).toBe('/models/rescue/van.glb');
    expect(van.orientation).toEqual(modelOrientation(180));
  });
  it('glides to a new report, stops on it, and does not move again without a report', () => {
    const { m, layers, setNow, runFrames, frames } = setup();
    layers.setTracks([track(1)]);
    runFrames();
    setNow(5000);
    layers.setTracks([track(1, {}, { lat: 35.2105, receivedAt: '2025-01-15T04:05:05.000Z' })]);
    const van = () => m.layer('vehicle-model')[0].position as { lat: number };
    setNow(5000 + SMOOTH_MS / 2); frames.shift()!();
    expect(van().lat).toBeGreaterThan(35.21); expect(van().lat).toBeLessThan(35.2105);
    setNow(5000 + SMOOTH_MS + 1); runFrames();
    expect(van().lat).toBe(35.2105);
    expect(frames).toHaveLength(0); // no animation once at rest
    setNow(20_000); layers.setTracks([track(1, {}, { lat: 35.2105, receivedAt: '2025-01-15T04:05:05.000Z' })]); runFrames();
    expect(van().lat).toBe(35.2105);
  });
  it('freezes a stale vehicle at its last reported position and greys its route', () => {
    const { m, layers, setNow, runFrames } = setup();
    layers.setTracks([track(1)]); runFrames();
    setNow(1000);
    layers.setTracks([track(1, {}, { lat: 35.2104, receivedAt: '2025-01-15T04:05:05.000Z' })]);
    layers.setTracks([track(1, { state: 'stale' }, { lat: 35.2104, receivedAt: '2025-01-15T04:05:05.000Z' })]);
    expect((m.layer('vehicle-model')[0].position as { lat: number }).lat).toBe(35.2104);
    expect(m.layer('vehicle-label')[0].label).toBe('Org 1 · last known 11:05 PM');
    expect(m.layer('route')[0].strokeColor).toBe(ROUTE_COLORS.inactive);
    setNow(60_000); runFrames();
    expect((m.layer('vehicle-model')[0].position as { lat: number }).lat).toBe(35.2104);
  });
  it('removes vehicles whose tracking ended and routes that disappear', () => {
    const { m, layers } = setup();
    layers.setTracks([track(1), track(2, {}, { lat: 35.19 })]);
    layers.setTracks([track(1, { route: null }), track(2, { state: 'ended', position: null })]);
    expect(m.layer('vehicle-model').map((e) => e.dataset.pickupId)).toEqual(['1']);
    expect(m.layer('route')).toHaveLength(0);
  });
  it('follows a selected vehicle on new reports and returns to the restaurant', () => {
    const { m, layers, selected, setNow } = setup();
    layers.setPlaces([{ id: 'restaurant', kind: 'restaurant', lat: 35.2, lon: -80.85, label: 'Maple' }]);
    layers.setTracks([track(1), track(2, {}, { lat: 35.19 })]);
    m.layer('vehicle-label')[1].listeners.get('gmp-click')!();
    expect(selected).toEqual([2]);
    layers.setFocus({ kind: 'vehicle', pickupId: 2 });
    expect(m.flights.at(-1)!.endCamera).toMatchObject({ center: { lat: 35.19, lng: -80.85 }, range: 450 });
    expect(m.layer('vehicle-model')[1].dataset.selected).toBe('true');
    setNow(5000);
    layers.setTracks([track(1), track(2, {}, { lat: 35.1905, receivedAt: '2025-01-15T04:05:05.000Z' })]);
    expect(m.flights.at(-1)!.endCamera.center).toMatchObject({ lat: 35.1905 });
    const before = m.flights.length;
    layers.setTracks([track(1, {}, { lat: 35.2101, receivedAt: '2025-01-15T04:05:06.000Z' }), track(2, {}, { lat: 35.1905, receivedAt: '2025-01-15T04:05:05.000Z' })]);
    expect(m.flights.length).toBe(before); // another vehicle's update does not move the camera
    layers.setFocus({ kind: 'all' });
    expect(m.flights.at(-1)!.endCamera.center.lat).toBeCloseTo((35.2101 + 35.1905) / 2, 3);
    layers.setFocus({ kind: 'restaurant' });
    expect(m.flights.at(-1)!.endCamera).toMatchObject({ center: { lat: 35.2, lng: -80.85 }, range: 1400 });
  });
  it('rescales vans with the camera range and cleans up', () => {
    const { m, layers } = setup();
    layers.setTracks([track(1)]);
    m.range = 240; m.listeners.get('gmp-rangechange')!();
    expect(m.layer('vehicle-model')[0].scale).toBe(2);
    layers.destroy();
    expect(m.children.size).toBe(0); expect(m.listeners.has('gmp-rangechange')).toBe(false);
  });
});
