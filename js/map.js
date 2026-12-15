// Map panel: Leaflet base map with RainViewer radar playback (last ~2 hours).

/* global L */

const RV_INDEX = 'https://api.rainviewer.com/public/weather-maps.json';
const RV_COLOR = 2; // "Universal Blue", the only scheme on the free tier since 2026
const RV_MAX_NATIVE_ZOOM = 7;

export class RadarMap {
  constructor(el, controls, { onPick } = {}) {
    this.el = el;
    this.controls = controls;
    this.onPick = onPick;
    this.frames = [];
    this.layers = new Map();
    this.pos = 0;
    this.playing = false;
    this.opacity = 0.75;
    this.map = L.map(el, { zoomControl: true, attributionControl: true, worldCopyJump: true })
      .setView([51.5, -0.12], 7);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18, className: 'basemap',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(this.map);
    this.map.attributionControl.addAttribution('Radar <a href="https://www.rainviewer.com/">RainViewer</a>');
    this.marker = L.circleMarker([51.5, -0.12], {
      radius: 7, color: '#fff', weight: 2.5, fillColor: '#d22f2c', fillOpacity: 1,
    }).addTo(this.map);
    this.map.on('click', (e) => this.onPick && this.onPick(e.latlng.lat, e.latlng.lng));
    this.buildControls();
    this.refresh();
    setInterval(() => this.refresh(), 5 * 60e3);
    new ResizeObserver(() => this.map.invalidateSize()).observe(el);
  }

  buildControls() {
    const c = this.controls;
    c.replaceChildren();
    this.playBtn = document.createElement('button');
    this.playBtn.className = 'btn small';
    this.playBtn.type = 'button';
    this.playBtn.title = 'Play / pause radar';
    this.playBtn.textContent = '▶';
    this.playBtn.onclick = () => this.toggle();
    this.slider = document.createElement('input');
    this.slider.type = 'range';
    this.slider.min = 0; this.slider.max = 0; this.slider.value = 0;
    this.slider.setAttribute('aria-label', 'Radar time');
    this.slider.oninput = () => { this.stop(); this.show(+this.slider.value); };
    this.label = document.createElement('span');
    this.label.className = 'radar-label';
    this.label.textContent = 'Radar…';
    c.append(this.playBtn, this.slider, this.label);
  }

  async refresh() {
    try {
      const r = await fetch(RV_INDEX);
      const j = await r.json();
      this.host = j.host;
      const frames = (j.radar && j.radar.past) || [];
      const keep = new Set(frames.map((f) => f.path));
      for (const [path, layer] of this.layers) {
        if (!keep.has(path)) { this.map.removeLayer(layer); this.layers.delete(path); }
      }
      const wasLatest = this.pos >= this.frames.length - 1;
      this.frames = frames;
      this.slider.max = Math.max(0, frames.length - 1);
      this.show(wasLatest ? frames.length - 1 : Math.min(this.pos, frames.length - 1));
    } catch (e) {
      console.warn('radar unavailable', e);
      this.label.textContent = 'Radar unavailable';
    }
  }

  layerFor(frame) {
    let layer = this.layers.get(frame.path);
    if (!layer) {
      layer = L.tileLayer(`${this.host}${frame.path}/256/{z}/{x}/{y}/${RV_COLOR}/1_1.png`, {
        tileSize: 256, opacity: 0, zIndex: 10, maxNativeZoom: RV_MAX_NATIVE_ZOOM, maxZoom: 18,
      });
      this.layers.set(frame.path, layer);
    }
    if (!this.map.hasLayer(layer)) layer.addTo(this.map);
    return layer;
  }

  show(i) {
    if (!this.frames.length) return;
    i = Math.max(0, Math.min(this.frames.length - 1, i));
    this.pos = i;
    this.slider.value = i;
    // Preload the next frame so playback doesn't flicker.
    const next = this.frames[(i + 1) % this.frames.length];
    this.layerFor(next);
    const cur = this.layerFor(this.frames[i]);
    for (const [, layer] of this.layers) layer.setOpacity(layer === cur ? this.opacity : 0);
    const mins = Math.round((Date.now() / 1000 - this.frames[i].time) / 60);
    const hh = this.formatTime ? this.formatTime(this.frames[i].time * 1000)
      : new Date(this.frames[i].time * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    this.label.textContent = mins <= 1 ? `Now (${hh})` : `${mins} min ago (${hh})`;
  }

  toggle() { if (this.playing) this.stop(); else this.play(); }

  play() {
    if (!this.frames.length) return;
    this.playing = true;
    this.playBtn.textContent = '❚❚';
    const tick = () => {
      if (!this.playing) return;
      const atEnd = this.pos >= this.frames.length - 1;
      this.show(atEnd ? 0 : this.pos + 1);
      this.timer = setTimeout(tick, atEnd ? 400 : (this.pos === this.frames.length - 1 ? 1500 : 450));
    };
    tick();
  }

  stop() {
    this.playing = false;
    clearTimeout(this.timer);
    this.playBtn.textContent = '▶';
  }

  setLocation(loc, { recenter = true } = {}) {
    this.marker.setLatLng([loc.lat, loc.lon]);
    if (recenter) this.map.setView([loc.lat, loc.lon], Math.max(6, Math.min(this.map.getZoom(), 9)));
  }

  invalidate() { this.map.invalidateSize(); }
}
