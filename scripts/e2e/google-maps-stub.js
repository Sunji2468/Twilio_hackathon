/*
 * TEST DOUBLE for the Google Maps JavaScript API (maps3d library). Served by scripts/verify-map-routing.mjs in place of
 * https://maps.googleapis.com/maps/api/js so RescueRelay's map integration can be exercised without a key.
 * It renders NO imagery. It only records what the app asks the map to draw (markers, 3D models, polylines, camera
 * moves) so the test can compare it with the reported GPS data. Passing tests here say nothing about how Google
 * renders the scene.
 */
(() => {
  const ns = window.google.maps;
  const stub = (window.__mapsStub = { flights: [] });
  class StubElement extends HTMLElement {
    constructor(options = {}) { super(); Object.assign(this, options); }
  }
  class Map3DElement extends StubElement {
    connectedCallback() {
      if (this.__banner) return;
      this.__banner = document.createElement('div');
      this.__banner.textContent = 'TEST STUB · Google Maps 3D is not loaded · no imagery';
      this.__banner.style.cssText = 'position:absolute;left:50%;top:46%;transform:translate(-50%,-50%);color:#d6e4dc;font:600 13px system-ui;letter-spacing:.04em;pointer-events:none';
      this.style.cssText = 'position:absolute;inset:0;display:block;background:repeating-linear-gradient(45deg,#26352d 0 22px,#2b3b32 22px 44px)';
      this.prepend(this.__banner);
      setTimeout(() => { const e = new Event('gmp-steadychange'); e.isSteady = true; this.dispatchEvent(e); }, 50);
    }
    flyCameraTo(options) {
      stub.flights.push(JSON.parse(JSON.stringify(options)));
      const c = options.endCamera;
      Object.assign(this, { center: c.center, range: c.range, tilt: c.tilt, heading: c.heading });
      this.dispatchEvent(new Event('gmp-rangechange'));
    }
    stopCameraAnimation() {}
  }
  const define = (name, cls) => { if (!customElements.get(name)) customElements.define(name, cls); return cls; };
  const lib = {
    Map3DElement: define('gmp-map-3d', Map3DElement),
    Marker3DElement: define('gmp-marker-3d', class extends StubElement {}),
    Marker3DInteractiveElement: define('gmp-marker-3d-interactive', class extends StubElement {}),
    Model3DInteractiveElement: define('gmp-model-3d-interactive', class extends StubElement {}),
    Polyline3DElement: define('gmp-polyline-3d', class extends StubElement {}),
    MapMode: { SATELLITE: 'SATELLITE', HYBRID: 'HYBRID' },
    AltitudeMode: { ABSOLUTE: 'ABSOLUTE', CLAMP_TO_GROUND: 'CLAMP_TO_GROUND', RELATIVE_TO_GROUND: 'RELATIVE_TO_GROUND' },
  };
  ns.importLibrary = async (name) => (name === 'maps3d' ? lib : {});
  ns.__ib__();
})();
