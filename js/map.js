/**
 * Interactive Leaflet Map Engine — Clean Monochrome Instrument Style
 * Uses CartoDB Positron light monochrome tiles, crisp precision circular markers,
 * monochrome clusters, and dashed approximate buffer rings.
 */

import { REGION_PRESETS } from '../data/seedData.js?v=5';
import { getSeverityMeta, isPinStale, escapeHtml, getPinPreviewImage } from './utils.js?v=5';

export const MONO_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const MONO_TILE_ATTR = '&copy; OpenStreetMap contributors';

export class EWasteMap {
  constructor(containerId, onPinClick) {
    this.containerId = containerId;
    this.onPinClick = onPinClick;
    this.mode = 'marker';
    this.showBuffers = true;
    this.showFloatingPhotos = true;
    this.currentPins = [];

    this.map = L.map(containerId, {
      center: [13.78, 101.65],
      zoom: 8,
      zoomControl: false
    });

    L.tileLayer(MONO_TILE_URL, {
      maxZoom: 18,
      attribution: MONO_TILE_ATTR
    }).addTo(this.map);

    L.control.zoom({ position: 'bottomright' }).addTo(this.map);

    this.markerLayer = L.layerGroup().addTo(this.map);
    this.clusterLayer = L.markerClusterGroup({
      maxClusterRadius: 42,
      showCoverageOnHover: false,
      iconCreateFunction: (cluster) => {
        const count = cluster.getChildCount();
        const size = count >= 15 ? 36 : count >= 6 ? 32 : 28;
        return L.divIcon({
          html: `<span>${count}</span>`,
          className: 'ew-cluster-icon',
          iconSize: [size, size]
        });
      }
    });
    this.bufferLayer = L.layerGroup().addTo(this.map);
    this.heatLayer = null;
    this.userMarker = null;

    // Re-evaluate non-overlapping floating photo pins smoothly on zoom
    this.map.on('zoomend', () => {
      if (this.mode === 'marker' && this.showFloatingPhotos && this.currentPins.length) {
        this.renderPins(this.currentPins);
      }
    });
  }

  createPhotoPinIcon(pin, delayIdx = 0) {
    const sev = getSeverityMeta(pin.severity);
    const stale = isPinStale(pin);
    const imgSrc = getPinPreviewImage(pin);
    const delay = ((delayIdx % 6) * 0.35).toFixed(2);

    const html = `
      <div class="ew-photo-pin" style="animation-delay:${delay}s;">
        <div class="ew-photo-frame">
          <img src="${imgSrc}" alt="${escapeHtml(pin.subdistrict)}" />
          <span class="ew-photo-sev-bar" style="background:${sev.color};"></span>
          ${stale ? '<span class="ew-dot-stale" style="top:2px;right:2px;" title="ไม่อัปเดตเกิน 3 เดือน">?</span>' : ''}
        </div>
        <div class="ew-photo-stem"></div>
        <div class="ew-photo-anchor-dot" style="background:${sev.color};"></div>
      </div>
    `;
    return L.divIcon({
      className: 'ew-photo-marker',
      html,
      iconSize: [52, 56],
      iconAnchor: [26, 51],
      tooltipAnchor: [0, -48]
    });
  }

  createRichTooltipHtml(pin) {
    const sev = getSeverityMeta(pin.severity);
    const imgSrc = getPinPreviewImage(pin);
    return `
      <div class="ew-tip-img-wrap">
        <img src="${imgSrc}" alt="${escapeHtml(pin.subdistrict)}" />
        <span class="ew-tip-badge" style="background:${sev.color};">${escapeHtml(sev.shortLabel)}</span>
      </div>
      <div class="ew-tip-body">
        <div class="ew-tip-title">${escapeHtml(pin.subdistrict)} · จ.${escapeHtml(pin.province)}</div>
        <div class="ew-tip-desc">${escapeHtml(pin.findings)}</div>
      </div>
    `;
  }

  createPinIcon(pin) {
    const sev = getSeverityMeta(pin.severity);
    const stale = isPinStale(pin);
    const isRed = pin.severity === 'red_suspected';
    const size = isRed ? 19 : 16;

    const html = `
      <div class="ew-dot ${isRed ? 'is-red' : ''}" style="background:${sev.color};">
        ${stale ? '<span class="ew-dot-stale" title="ไม่มีอัปเดตเกิน 3 เดือน">?</span>' : ''}
      </div>
    `;
    return L.divIcon({
      className: 'ew-dot-marker',
      html,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      tooltipAnchor: [0, -10]
    });
  }

  renderPins(pins) {
    this.currentPins = pins;
    this.clearLayers();

    if (this.showBuffers && this.mode !== 'heatmap') {
      pins.forEach((pin) => {
        const sev = getSeverityMeta(pin.severity);
        const radiusMeters = pin.hasBurning ? sev.burningBufferMeters : sev.bufferMeters;
        const circle = L.circle([pin.lat, pin.lng], {
          radius: radiusMeters,
          color: sev.color,
          weight: pin.hasBurning ? 1.5 : 1,
          dashArray: '4, 4',
          fillColor: sev.color,
          fillOpacity: pin.severity === 'red_suspected' ? 0.11 : 0.07
        });
        const nearbyText = (pin.nearbyFeatures || []).join(', ') || 'ชุมชน/เกษตรใกล้เคียง';
        circle.bindTooltip(
          `<strong>ระยะเฝ้าระวัง (โดยประมาณ) ~${radiusMeters} ม.</strong><br/>
           <small>ไม่ใช่ขอบเขตการปนเปื้อนที่วัดได้${pin.hasBurning ? ' (ขยายวงเนื่องจากมีการเผา)' : ''}</small><br/>
           <small>ใกล้เคียง: ${escapeHtml(nearbyText)}</small>`,
          { sticky: true }
        );
        circle.addTo(this.bufferLayer);
      });
    }

    if (this.mode === 'heatmap') {
      if (typeof L.heatLayer === 'function') {
        const heatPoints = pins.map((p) => {
          const weight =
            p.severity === 'red_suspected'
              ? 1.0
              : p.severity === 'yellow'
              ? 0.72
              : p.severity === 'water_watch'
              ? 0.65
              : 0.45;
          return [p.lat, p.lng, weight];
        });
        this.heatLayer = L.heatLayer(heatPoints, {
          radius: 34,
          blur: 22,
          minOpacity: 0.55,
          maxZoom: 8,
          max: 1.0,
          gradient: {
            0.2: '#3FA7B7',
            0.45: '#839958',
            0.7: '#C2B08A',
            0.88: '#C67F7A',
            1.0: '#8F3F3A'
          }
        }).addTo(this.map);
      }
      return;
    }

    const targetGroup = this.mode === 'clustering' ? this.clusterLayer : this.markerLayer;

    // Pick non-overlapping pins for floating photo bubbles in marker mode
    const photoPinIds = new Set();
    if (this.mode === 'marker' && this.showFloatingPhotos) {
      const placedPts = [];
      const minSpacingPx = 56;
      const prioritized = [...pins].sort((a, b) => {
        const rank = (p) => (p.photoWide ? 0 : p.severity === 'red_suspected' ? 1 : p.severity === 'water_watch' ? 2 : 3);
        return rank(a) - rank(b);
      });
      prioritized.forEach((p) => {
        const pt = this.map.latLngToContainerPoint([p.lat, p.lng]);
        const collides = placedPts.some((o) => Math.hypot(pt.x - o.x, pt.y - o.y) < minSpacingPx);
        if (!collides) {
          placedPts.push(pt);
          photoPinIds.add(p.id);
        }
      });
    }

    let photoIdx = 0;
    pins.forEach((pin) => {
      const usePhotoPin = photoPinIds.has(pin.id);
      const icon = usePhotoPin ? this.createPhotoPinIcon(pin, photoIdx++) : this.createPinIcon(pin);
      const marker = L.marker([pin.lat, pin.lng], {
        icon,
        zIndexOffset: usePhotoPin ? 300 : 0
      });
      marker.bindTooltip(this.createRichTooltipHtml(pin), {
        direction: 'top',
        className: 'ew-rich-tooltip',
        opacity: 1,
        offset: [0, -6]
      });
      marker.on('click', () => {
        if (this.onPinClick) this.onPinClick(pin);
      });
      targetGroup.addLayer(marker);
    });

    if (this.mode === 'clustering') {
      this.map.addLayer(this.clusterLayer);
    }
  }

  clearLayers() {
    this.markerLayer.clearLayers();
    this.clusterLayer.clearLayers();
    this.bufferLayer.clearLayers();
    if (this.map.hasLayer(this.clusterLayer)) {
      this.map.removeLayer(this.clusterLayer);
    }
    if (this.heatLayer) {
      this.map.removeLayer(this.heatLayer);
      this.heatLayer = null;
    }
  }

  setMode(mode) {
    this.mode = mode;
    this.renderPins(this.currentPins);
  }

  setShowBuffers(show) {
    this.showBuffers = show;
    this.renderPins(this.currentPins);
  }

  setShowFloatingPhotos(show) {
    this.showFloatingPhotos = show;
    this.renderPins(this.currentPins);
  }

  flyToRegion(regionId) {
    const preset = REGION_PRESETS.find((r) => r.id === regionId);
    if (!preset) return;
    this.map.flyTo([preset.lat, preset.lng], preset.zoom, { duration: 0.7 });
  }

  flyToPin(pin) {
    this.map.flyTo([pin.lat, pin.lng], 13, { duration: 0.75 });
  }

  locateUser(onLocated, onError) {
    if (!navigator.geolocation) {
      if (onError) onError('เบราว์เซอร์ไม่รองรับ GPS');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        if (this.userMarker) this.map.removeLayer(this.userMarker);
        this.userMarker = L.circleMarker([latitude, longitude], {
          radius: 7,
          fillColor: '#141517',
          color: '#FFFFFF',
          weight: 2.5,
          fillOpacity: 1
        })
          .bindTooltip('ตำแหน่งของคุณ')
          .addTo(this.map);
        this.map.flyTo([latitude, longitude], 11, { duration: 0.8 });
        if (onLocated) onLocated(latitude, longitude);
      },
      () => {
        if (onError) onError('ไม่สามารถเข้าถึงตำแหน่ง GPS ได้ แสดงพื้นที่ภาคตะวันออกแทน');
      },
      { timeout: 6000 }
    );
  }

  invalidate() {
    setTimeout(() => this.map.invalidateSize(), 150);
  }
}
