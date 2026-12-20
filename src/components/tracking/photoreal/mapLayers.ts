import { VehicleMotion, resolveHeading } from '../../../tracking/motion';
import type { LiveTrack } from '../../../tracking/liveTrack';
import {
  fitCamera, FOLLOW_RANGE, isDrawn, isFrozen, modelOrientation, modelScaleForRange, RESTAURANT_RANGE, routeColor, VAN_MODEL_URL, vehicleLabel,
  type CameraTarget, type MapPlace,
} from './photorealModel';

/** The subset of the maps3d library the layers use (lets tests and the browser stub provide the same shape). */
export type LayerLibrary = Pick<google.maps.Maps3DLibrary, 'Marker3DElement' | 'Marker3DInteractiveElement' | 'Model3DInteractiveElement' | 'Polyline3DElement'>;
interface VehicleLayer {
  motion: VehicleMotion;
  model: google.maps.maps3d.Model3DInteractiveElement;
  label: google.maps.maps3d.Marker3DInteractiveElement;
  route: google.maps.maps3d.Polyline3DElement | null;
  lastReportAt: string | null;
  lastReported: { lat: number; lon: number } | null;
  heading: number | null;
}
export type FocusMode = { kind: 'restaurant' } | { kind: 'all' } | { kind: 'vehicle'; pickupId: number };
const LABEL_ALTITUDE_M = 18;
/**
 * Draws restaurant and recipient markers, one 3D van per tracked pickup, and each pickup's remaining route on a
 * Map3DElement. Vehicles glide only to reported positions (see VehicleMotion) and freeze when tracking is stale.
 * The camera can stay on the restaurant, frame all pickups, or follow one vehicle as new positions arrive.
 */
export class PhotorealLayers {
  private places = new Map<string, google.maps.maps3d.Marker3DElement>();
  private vehicles = new Map<number, VehicleLayer>();
  private tracks: LiveTrack[] = [];
  private frame = 0;
  private focus: FocusMode = { kind: 'restaurant' };
  private home: { lat: number; lon: number } | null = null;
  private onRange = () => this.rescale();
  constructor(
    private lib: LayerLibrary,
    private map: google.maps.maps3d.Map3DElement,
    private opts: { onSelectVehicle: (pickupId: number) => void; fmtTime: (iso: string) => string; intervalMs: number; now?: () => number; raf?: (cb: () => void) => number; caf?: (id: number) => void },
  ) {
    map.addEventListener('gmp-rangechange', this.onRange);
  }
  private now() { return this.opts.now ? this.opts.now() : performance.now(); }

  setPlaces(places: MapPlace[]): void {
    const keep = new Set(places.map((p) => p.id));
    for (const [id, el] of this.places) if (!keep.has(id)) { el.remove(); this.places.delete(id); }
    for (const p of places) {
      let el = this.places.get(p.id);
      if (!el) {
        el = new this.lib.Marker3DElement({ altitudeMode: 'RELATIVE_TO_GROUND', extruded: true, drawsWhenOccluded: true, sizePreserved: true });
        el.dataset.layer = p.kind; el.dataset.placeId = p.id;
        this.map.append(el); this.places.set(p.id, el);
      }
      el.position = { lat: p.lat, lng: p.lon, altitude: p.kind === 'restaurant' ? 30 : 22 };
      el.label = p.label;
      el.zIndex = p.kind === 'restaurant' ? 10 : 5;
      if (p.kind === 'restaurant') this.home = { lat: p.lat, lon: p.lon };
    }
  }

  setTracks(tracks: LiveTrack[]): void {
    this.tracks = tracks;
    const drawn = tracks.filter(isDrawn), keep = new Set(drawn.map((t) => t.pickupId));
    for (const [id, v] of this.vehicles) if (!keep.has(id)) { this.removeVehicle(v); this.vehicles.delete(id); }
    const t0 = this.now();
    for (const t of drawn) {
      const v = this.vehicles.get(t.pickupId) ?? this.addVehicle(t.pickupId);
      const pos = t.position!;
      if (pos.receivedAt !== v.lastReportAt) {
        // A new reported position: glide to it (never beyond it).
        v.heading = resolveHeading(pos.heading, v.lastReported, pos, v.heading);
        v.motion.report({ lat: pos.lat, lon: pos.lon, heading: v.heading }, t0, this.opts.intervalMs);
        v.lastReportAt = pos.receivedAt; v.lastReported = { lat: pos.lat, lon: pos.lon };
        if (this.focus.kind === 'vehicle' && this.focus.pickupId === t.pickupId && !isFrozen(t.state)) this.flyTo({ ...this.currentCamera(), center: { lat: pos.lat, lng: pos.lon, altitude: 0 } }, 900);
      }
      if (isFrozen(t.state)) v.motion.freeze();
      v.model.dataset.state = t.state; v.label.dataset.state = t.state;
      v.label.label = vehicleLabel(t, this.opts.fmtTime);
      v.label.zIndex = t.state === 'live' ? 20 : 15;
      this.updateRoute(v, t);
    }
    this.draw(t0);
    this.loop();
  }

  setFocus(focus: FocusMode, animate = true): void {
    this.focus = focus;
    for (const [id, v] of this.vehicles) { const on = focus.kind === 'vehicle' && focus.pickupId === id; v.model.dataset.selected = String(on); v.label.dataset.selected = String(on); }
    const cam = this.cameraFor(focus);
    if (cam) this.flyTo(cam, animate ? 1400 : 0);
  }
  cameraFor(focus: FocusMode): CameraTarget | null {
    const heading = this.map.heading ?? 20, tilt = 58;
    if (focus.kind === 'vehicle') {
      const s = this.vehicles.get(focus.pickupId)?.motion.target;
      return s ? { center: { lat: s.lat, lng: s.lon, altitude: 0 }, range: FOLLOW_RANGE, tilt, heading } : null;
    }
    if (focus.kind === 'all') {
      const pts = [...(this.home ? [this.home] : []), ...[...this.vehicles.values()].flatMap((v) => (v.motion.target ? [v.motion.target] : []))];
      return fitCamera(pts, heading, tilt);
    }
    return this.home ? { center: { lat: this.home.lat, lng: this.home.lon, altitude: 0 }, range: RESTAURANT_RANGE, tilt: 60, heading } : null;
  }
  destroy(): void {
    if (this.frame) (this.opts.caf ?? cancelAnimationFrame)(this.frame);
    this.frame = 0;
    this.map.removeEventListener('gmp-rangechange', this.onRange);
    for (const el of this.places.values()) el.remove();
    for (const v of this.vehicles.values()) this.removeVehicle(v);
    this.places.clear(); this.vehicles.clear();
  }

  private currentCamera(): CameraTarget {
    const c = this.map.center;
    return { center: { lat: c?.lat ?? 0, lng: c?.lng ?? 0, altitude: 0 }, range: this.map.range ?? FOLLOW_RANGE, tilt: this.map.tilt ?? 58, heading: this.map.heading ?? 0 };
  }
  private flyTo(cam: CameraTarget, durationMillis: number) {
    if (durationMillis <= 0) { this.map.center = cam.center; this.map.range = cam.range; this.map.tilt = cam.tilt; this.map.heading = cam.heading; return; }
    this.map.flyCameraTo({ endCamera: cam, durationMillis });
  }
  private addVehicle(pickupId: number): VehicleLayer {
    const select = () => this.opts.onSelectVehicle(pickupId);
    const model = new this.lib.Model3DInteractiveElement({ src: VAN_MODEL_URL, altitudeMode: 'CLAMP_TO_GROUND', scale: modelScaleForRange(this.map.range), orientation: modelOrientation(null) });
    const label = new this.lib.Marker3DInteractiveElement({ altitudeMode: 'RELATIVE_TO_GROUND', extruded: true, drawsWhenOccluded: true, sizePreserved: true });
    model.dataset.layer = 'vehicle-model'; label.dataset.layer = 'vehicle-label';
    model.dataset.pickupId = label.dataset.pickupId = String(pickupId);
    model.addEventListener('gmp-click', select); label.addEventListener('gmp-click', select);
    this.map.append(model, label);
    const v: VehicleLayer = { motion: new VehicleMotion(), model, label, route: null, lastReportAt: null, lastReported: null, heading: null };
    this.vehicles.set(pickupId, v);
    return v;
  }
  private removeVehicle(v: VehicleLayer) { v.model.remove(); v.label.remove(); v.route?.remove(); }
  private updateRoute(v: VehicleLayer, t: LiveTrack) {
    if (!t.route || t.route.geometry.length < 2) { v.route?.remove(); v.route = null; return; }
    if (!v.route) {
      v.route = new this.lib.Polyline3DElement({ altitudeMode: 'CLAMP_TO_GROUND', drawsOccludedSegments: true, strokeWidth: 9, outerColor: '#ffffff', outerWidth: 0.35 });
      v.route.dataset.layer = 'route'; v.route.dataset.pickupId = String(t.pickupId);
      this.map.append(v.route);
    }
    v.route.path = t.route.geometry.map(([lat, lng]) => ({ lat, lng }));
    v.route.strokeColor = routeColor(t);
    v.route.dataset.provider = t.route.provider; v.route.dataset.simulated = String(t.route.simulated); v.route.dataset.offRoute = String(t.route.offRoute);
  }
  private rescale() { const s = modelScaleForRange(this.map.range); for (const v of this.vehicles.values()) v.model.scale = s; }
  /** Writes the smoothed position of every vehicle. Returns true while any vehicle is still gliding. */
  private draw(t: number): boolean {
    let moving = false;
    for (const v of this.vehicles.values()) {
      const s = v.motion.sample(t);
      if (!s) continue;
      v.model.position = { lat: s.lat, lng: s.lon, altitude: 0 };
      v.model.orientation = modelOrientation(s.heading);
      v.label.position = { lat: s.lat, lng: s.lon, altitude: LABEL_ALTITUDE_M };
      v.model.dataset.lat = s.lat.toFixed(6); v.model.dataset.lon = s.lon.toFixed(6);
      v.model.dataset.heading = s.heading == null ? '' : s.heading.toFixed(1);
      moving ||= v.motion.isAnimating(t);
    }
    return moving;
  }
  /** Animates only while a glide is in progress; otherwise no frames are requested. */
  private loop() {
    if (this.frame) return;
    const raf = this.opts.raf ?? requestAnimationFrame;
    const step = () => { this.frame = 0; if (this.draw(this.now())) this.frame = raf(step); };
    this.frame = raf(step);
  }
}
