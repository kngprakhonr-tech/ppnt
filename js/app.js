/**
 * Main Application Controller — E-Waste Watch Thailand
 * Clean Monochrome Industrial Minimalism · Zero Emojis · Full 36-Pin & Anti-SLAPP Functionality
 */

import {
  SEED_PINS,
  PROVINCES,
  REGION_PRESETS,
  SEVERITY_META
} from '../data/seedData.js?v=5';
import {
  escapeHtml,
  highlightImportantText,
  getPinPreviewImage,
  isPinStale,
  getSeverityMeta,
  getConfidenceMeta,
  getStatusMeta,
  detectBusinessName,
  fuzzCoordinates,
  haversineKm,
  stripExifAndHash,
  showToast,
  exportOpenDataCsv,
  exportOpenDataJson
} from './utils.js?v=8';
import { EWasteMap, MONO_TILE_URL } from './map.js?v=5';
import { openPinDetailModal, renderWatchPage } from './modals.js?v=11';
import { renderRankingContent, renderHealthView, renderAdminView } from './views.js?v=5';

const STORAGE_KEY = 'ewaste_watch_th_state_v1';

const state = {
  pins: [],
  pendingQueue: [],
  auditLog: [],
  votedIds: [],
  activeView: 'dashboard',
  activeRankTab: 'provinces',
  feedFilter: {
    chip: 'all',
    search: '',
    sort: 'severity'
  },
  filters: {
    search: '',
    province: 'all',
    severity: 'all',
    confidence: 'all',
    status: 'all',
    kpiMode: 'all',
    freeSoilOnly: false,
    burningOnly: false,
    staleOnly: false,
    sort: 'severity'
  }
};

let mainMap = null;
let reportPickerMap = null;
let reportPickerMarker = null;
let selectedReportCoords = { lat: 13.9465, lng: 101.6782 };
let deviceGpsCoords = null;
let uploadedWidePhoto = null;
let uploadedClosePhoto = null;

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.pins) && parsed.pins.length > 0) {
        state.pins = parsed.pins;
        state.pendingQueue = Array.isArray(parsed.pendingQueue) ? parsed.pendingQueue : [];
        state.auditLog = Array.isArray(parsed.auditLog) ? parsed.auditLog : [];
        state.votedIds = Array.isArray(parsed.votedIds) ? parsed.votedIds : [];
        return;
      }
    }
  } catch {
    // Fallback
  }
  state.pins = SEED_PINS.map((p) => ({ ...p }));
  state.pendingQueue = [];
  state.auditLog = [
    {
      actor: 'ระบบ',
      action: 'นำเข้าจุดตั้งต้น',
      pinId: 'EW-2026-001..036',
      detail: 'นำเข้า 36 จุดจากรายงานวันที่ 5 ธ.ค. 2026 พร้อมผูกตำบล-อำเภอ-จังหวัด',
      time: '5 ธ.ค. 69'
    }
  ];
  state.votedIds = [];
}

function saveState() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        pins: state.pins,
        pendingQueue: state.pendingQueue,
        auditLog: state.auditLog,
        votedIds: state.votedIds
      })
    );
  } catch {
    // Ignore quota overflow
  }
}

function addAudit(actor, action, pinId, detail) {
  state.auditLog.unshift({
    actor,
    action,
    pinId,
    detail,
    time: new Date().toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' })
  });
  saveState();
}

function getFilteredPins() {
  const f = state.filters;
  const q = f.search.trim().toLowerCase();

  const list = state.pins.filter((p) => {
    if (f.province !== 'all' && p.province !== f.province) return false;
    if (f.severity !== 'all' && p.severity !== f.severity) return false;
    if (f.confidence !== 'all' && p.confidence !== f.confidence) return false;
    if (f.status !== 'all' && p.status !== f.status) return false;
    if (f.freeSoilOnly && !p.hasFreeSoil) return false;
    if (f.burningOnly && !p.hasBurning) return false;
    if (f.staleOnly && !isPinStale(p)) return false;

    if (f.kpiMode === 'red_suspected' && p.severity !== 'red_suspected') return false;
    if (f.kpiMode === 'yellow' && p.severity !== 'yellow') return false;
    if (f.kpiMode === 'water_other' && !['water_watch', 'other_industrial'].includes(p.severity)) return false;
    if (f.kpiMode === 'cleaned' && p.status !== 'cleaned' && p.severity !== 'green') return false;
    if (f.kpiMode === 'stale' && !isPinStale(p)) return false;
    if (f.kpiMode === 'verified' && !['verified', 'lab_result'].includes(p.confidence)) return false;

    if (q) {
      const hay = `${p.id} ${p.province} ${p.district} ${p.subdistrict} ${p.village} ${p.findings} ${p.sourceLabel}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const sevRank = { red_suspected: 1, yellow: 2, water_watch: 3, other_industrial: 4, green: 5 };
  if (f.sort === 'severity') {
    list.sort((a, b) => (sevRank[a.severity] || 9) - (sevRank[b.severity] || 9) || (a.seedNo || 999) - (b.seedNo || 999));
  } else if (f.sort === 'recent') {
    list.sort((a, b) => String(b.lastUpdated).localeCompare(String(a.lastUpdated)));
  } else if (f.sort === 'confirmations') {
    list.sort((a, b) => (b.confirmations || 0) - (a.confirmations || 0));
  } else {
    list.sort((a, b) => (a.seedNo || 999) - (b.seedNo || 999));
  }
  return list;
}

function renderKpis() {
  const total = state.pins.length || 1;
  const pct = (n) => `${n} (${Math.round((n / total) * 100)}%)`;

  const redCount = state.pins.filter((p) => p.severity === 'red_suspected').length;
  const yellowCount = state.pins.filter((p) => p.severity === 'yellow').length;
  const waterOtherCount = state.pins.filter((p) => ['water_watch', 'other_industrial'].includes(p.severity)).length;
  const cleanedCount = state.pins.filter((p) => p.status === 'cleaned' || p.severity === 'green').length;
  const staleCount = state.pins.filter((p) => isPinStale(p)).length;
  const verifiedCount = state.pins.filter((p) => ['verified', 'lab_result'].includes(p.confidence)).length;

  document.getElementById('summaryTotalPins').textContent = state.pins.length;
  document.getElementById('kpiValRed').textContent = pct(redCount);
  document.getElementById('kpiValYellow').textContent = pct(yellowCount);
  document.getElementById('kpiValWaterOther').textContent = pct(waterOtherCount);
  document.getElementById('kpiValCleaned').textContent = pct(cleanedCount);
  document.getElementById('kpiValStale').textContent = pct(staleCount);
  document.getElementById('kpiValVerified').textContent = pct(verifiedCount);
  document.getElementById('kpiValAll').textContent = `${state.pins.length} (100%)`;

  const qBadge = document.getElementById('adminQueueBadge');
  if (qBadge) {
    qBadge.textContent = state.pendingQueue.length;
    qBadge.hidden = state.pendingQueue.length === 0;
  }
}

function renderCardsGrid(filteredPins) {
  const grid = document.getElementById('pinsGrid');
  const countText = document.getElementById('resultsCountText');
  if (!grid) return;

  if (countText) {
    countText.textContent = `${filteredPins.length} จาก ${state.pins.length} จุด`;
  }

  if (!filteredPins.length) {
    grid.innerHTML = `<div style="padding:28px 20px;text-align:center;color:#4D6243;font-size:15px;">
      ไม่พบจุดเฝ้าระวังที่ตรงกับเงื่อนไขการค้นหา ลองกด "ล้างตัวกรอง"
    </div>`;
    return;
  }

  grid.innerHTML = filteredPins
    .map((pin) => {
      const sev = getSeverityMeta(pin.severity);
      const conf = getConfidenceMeta(pin.confidence);
      const stale = isPinStale(pin);
      const voted = state.votedIds.includes(pin.id);
      const imgSrc = getPinPreviewImage(pin);

      return `
      <div class="yt-rel-item ${pin.severity === 'red_suspected' ? 'is-red-case' : ''}" data-open-detail="${escapeHtml(pin.id)}">
        <div class="yt-rel-thumb">
          <img src="${imgSrc}" alt="${escapeHtml(pin.subdistrict)}" loading="lazy" />
          <span class="yt-rel-code">${escapeHtml(pin.id)}</span>
        </div>
        <div class="yt-rel-info">
          <div class="yt-rel-title">${escapeHtml(pin.subdistrict)} ${escapeHtml(pin.district)} จ.${escapeHtml(pin.province)}</div>
          <div class="yt-rel-meta">
            <span style="color:${sev.color};font-weight:600;">● ${escapeHtml(sev.shortLabel)}</span> · ${escapeHtml(conf.label)}${stale ? ' · ? >3ด.' : ''}<br/>
            ฉันก็เห็น ${pin.confirmations || 0} · ดู ${pin.views || 0} ครั้ง
          </div>
          <div style="margin-top:5px;display:flex;gap:6px;">
            <button class="btn-still-there ${voted ? 'voted' : ''}" data-confirm-id="${escapeHtml(pin.id)}" style="padding:2px 8px;font-size:12px;">ฉันก็เห็น</button>
            <button class="btn-card-map" data-fly-id="${escapeHtml(pin.id)}" style="padding:2px 8px;font-size:12px;">ซูม</button>
          </div>
        </div>
      </div>
    `;
    })
    .join('');

  grid.querySelectorAll('.yt-rel-item').forEach((item) => {
    item.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      openPinById(item.dataset.openDetail);
    });
  });

  grid.querySelectorAll('[data-confirm-id]').forEach((btn) =>
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      confirmPinStillThere(btn.dataset.confirmId);
    })
  );

  grid.querySelectorAll('[data-fly-id]').forEach((btn) =>
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const pin = state.pins.find((p) => p.id === btn.dataset.flyId);
      if (pin && mainMap) mainMap.flyToPin(pin);
    })
  );
}

function refreshDashboard() {
  renderKpis();
  const filtered = getFilteredPins();
  if (mainMap) mainMap.renderPins(filtered);
  renderCardsGrid(filtered);
  if (state.activeView === 'feed') renderFeedView();
}

const PROV_SHORT = {
  ปราจีนบุรี: 'ปจ',
  ฉะเชิงเทรา: 'ฉช',
  ชลบุรี: 'ชบ',
  สระแก้ว: 'สก',
  กาฬสินธุ์: 'กส',
  บุรีรัมย์: 'บร',
  ระยอง: 'รย',
  สระบุรี: 'สบ',
  สมุทรปราการ: 'สป'
};

function renderFeedView() {
  const grid = document.getElementById('feedGrid');
  const countLabel = document.getElementById('feedCountLabel');
  if (!grid) return;

  const { chip, search, sort } = state.feedFilter;
  const q = search.trim().toLowerCase();

  const list = state.pins.filter((p) => {
    if (chip === 'red_suspected' && p.severity !== 'red_suspected') return false;
    if (chip === 'yellow' && p.severity !== 'yellow') return false;
    if (chip === 'water_other' && !['water_watch', 'other_industrial'].includes(p.severity)) return false;
    if (chip === 'free_soil' && !p.hasFreeSoil) return false;
    if (chip === 'burning' && !p.hasBurning) return false;
    if (chip === 'stale' && !isPinStale(p)) return false;
    if (chip.startsWith('prov:') && p.province !== chip.slice(5)) return false;

    if (q) {
      const hay = `${p.id} ${p.province} ${p.district} ${p.subdistrict} ${p.village} ${p.findings} ${p.sourceLabel}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const sevRank = { red_suspected: 1, yellow: 2, water_watch: 3, other_industrial: 4, green: 5 };
  if (sort === 'severity') {
    list.sort((a, b) => (sevRank[a.severity] || 9) - (sevRank[b.severity] || 9) || (a.seedNo || 999) - (b.seedNo || 999));
  } else if (sort === 'recent') {
    list.sort((a, b) => String(b.lastUpdated).localeCompare(String(a.lastUpdated)));
  } else if (sort === 'confirmations') {
    list.sort((a, b) => (b.confirmations || 0) - (a.confirmations || 0));
  } else {
    list.sort((a, b) => (a.seedNo || 999) - (b.seedNo || 999));
  }

  if (countLabel) {
    countLabel.textContent = `แสดง ${list.length} จาก ${state.pins.length} จุดเฝ้าระวัง`;
  }

  if (!list.length) {
    grid.innerHTML = `<div style="grid-column:1/-1;padding:36px;text-align:center;background:#F2F6E9;border-radius:14px;border:1px solid #A9C284;color:#4D6243;">
      ไม่พบรายการที่ตรงกับตัวกรอง ลองเลือกหมวด "ทั้งหมด" หรือล้างคำค้นหา
    </div>`;
    return;
  }

  grid.innerHTML = list
    .map((pin) => {
      const sev = getSeverityMeta(pin.severity);
      const conf = getConfidenceMeta(pin.confidence);
      const stale = isPinStale(pin);
      const imgSrc = getPinPreviewImage(pin);
      const abbr = PROV_SHORT[pin.province] || pin.province.slice(0, 2);

      return `
      <article class="yt-card ${pin.severity === 'red_suspected' ? 'is-red-card' : ''}" data-feed-pin="${escapeHtml(pin.id)}">
        <div class="yt-thumb">
          <img src="${imgSrc}" alt="${escapeHtml(pin.subdistrict)}" loading="lazy" />
          <span class="yt-thumb-sev" style="background:${sev.color};">${escapeHtml(sev.shortLabel)}</span>
          ${stale ? '<span class="yt-thumb-stale">? &gt;3 เดือน</span>' : ''}
          <span class="yt-thumb-id">${escapeHtml(pin.id)}</span>
        </div>
        <div class="yt-card-info">
          <div class="yt-avatar" style="background:${sev.color};" title="จ.${escapeHtml(pin.province)}">${escapeHtml(abbr)}</div>
          <div class="yt-text-col">
            <h3 class="yt-title">${escapeHtml(pin.subdistrict)} ${escapeHtml(pin.district)} จ.${escapeHtml(pin.province)} — ${escapeHtml(pin.village)}</h3>
            <p class="yt-desc">${highlightImportantText(pin.findings)}</p>
            <div class="yt-channel-line">
              <span>${escapeHtml(pin.sourceLabel)}</span>
              <span class="conf-badge">${escapeHtml(conf.label)}</span>
            </div>
            <div class="yt-stats-line">ฉันก็เห็น ${pin.confirmations || 0} · ดู ${pin.views || 0} ครั้ง · ${escapeHtml(pin.dateLabel)}</div>
          </div>
        </div>
      </article>
    `;
    })
    .join('');

  grid.querySelectorAll('.yt-card').forEach((card) => {
    card.addEventListener('click', () => openPinById(card.dataset.feedPin));
  });
}

function openPinById(pinId) {
  const pin = state.pins.find((p) => p.id === pinId);
  if (!pin) return;
  pin.views = (pin.views || 0) + 1;
  saveState();

  switchView('detail');
  renderWatchPage(pin, state.pins, {
    onConfirmPin: confirmPinStillThere,
    onAddFollowupPhoto: (id, processed) => {
      const target = state.pins.find((p) => p.id === id);
      if (!target) return;
      target.photoWide = processed.dataUrl;
      target.evidenceHash = processed.hash;
      target.lastUpdated = '2026-12-07';
      addAudit('ประชาชน', 'เพิ่มภาพติดตามผล (ลบ EXIF)', id, `SHA-256: ${processed.hash.slice(0, 12)}...`);
      refreshDashboard();
    },
    onMarkForwarded: (id) => {
      const target = state.pins.find((p) => p.id === id);
      if (target && target.status === 'reported') {
        target.status = 'forwarded';
        target.lastUpdated = '2026-12-07';
        addAudit('ประชาชน', 'ส่งต่อ Traffy Fondue', id, 'เปลี่ยนสถานะเป็นส่งต่อแล้ว');
        refreshDashboard();
      }
    },
    onSwitchView: switchView,
    onOpenWatchPin: openPinById,
    onJumpToMainMap: (targetPin) => {
      switchView('dashboard');
      setTimeout(() => mainMap?.flyToPin(targetPin), 200);
    }
  });
}

function confirmPinStillThere(pinId) {
  const pin = state.pins.find((p) => p.id === pinId);
  if (!pin) return;
  if (state.votedIds.includes(pinId)) {
    showToast('คุณได้กดยืนยันจุดนี้แล้ว');
    return;
  }
  state.votedIds.push(pinId);
  pin.confirmations = (pin.confirmations || 0) + 1;
  pin.lastUpdated = '2026-12-07';
  addAudit('ประชาชน', 'ยืนยันจุดยังอยู่', pinId, `ยอดยืนยันรวม ${pin.confirmations}`);
  showToast(`บันทึกการยืนยันจุด ${pinId} แล้ว`);
  refreshDashboard();
}

function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll('.view-section').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${viewName}`);
  });
  document.querySelectorAll('.nav-link[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  document.getElementById('mainNavLinks')?.classList.remove('mobile-open');

  if (viewName === 'dashboard') {
    mainMap?.invalidate();
    refreshDashboard();
  } else if (viewName === 'feed') {
    renderFeedView();
  } else if (viewName === 'ranking') {
    renderRankingContent(state.activeRankTab, (prov) => {
      state.filters.province = prov;
      const provSelect = document.getElementById('provinceSelect');
      if (provSelect) provSelect.value = prov;
      switchView('dashboard');
      const presetMap = {
        ปราจีนบุรี: 'prachinburi',
        ฉะเชิงเทรา: 'chachoengsao',
        ชลบุรี: 'chonburi',
        สระแก้ว: 'sakaeo',
        กาฬสินธุ์: 'isan',
        บุรีรัมย์: 'isan'
      };
      if (presetMap[prov]) mainMap?.flyToRegion(presetMap[prov]);
    });
  } else if (viewName === 'health') {
    renderHealthView();
  } else if (viewName === 'admin') {
    renderAdminView(state, adminCallbacks);
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

const adminCallbacks = {
  onApprovePending: (id) => {
    const idx = state.pendingQueue.findIndex((p) => p.id === id);
    if (idx === -1) return;
    const [item] = state.pendingQueue.splice(idx, 1);
    item.adminCompanyRef = `ข้อความต้นฉบับก่อนตัดชื่อธุรกิจ: ${item.findings}`;
    item.findings = item.findings.replace(/(บริษัท|บจก\.?|หจก\.?)[\sก-๙A-Za-z0-9.-]{2,35}/gi, '[ไม่ระบุชื่อธุรกิจตามนโยบาย Anti-SLAPP]');
    state.pins.unshift(item);
    addAudit('ผู้ดูแล', 'อนุมัติและตัดชื่อธุรกิจ', id, 'เผยแพร่ขึ้นแผนที่สาธารณะแล้ว');
    showToast(`อนุมัติและเผยแพร่ ${id} บนแผนที่สาธารณะแล้ว`);
    renderAdminView(state, adminCallbacks);
    renderKpis();
  },
  onRejectPending: (id) => {
    const idx = state.pendingQueue.findIndex((p) => p.id === id);
    if (idx === -1) return;
    state.pendingQueue.splice(idx, 1);
    addAudit('ผู้ดูแล', 'ปฏิเสธรายงานในคิว', id, 'ไม่เผยแพร่บนแผนที่สาธารณะ');
    showToast(`นำ ${id} ออกจากคิวตรวจแล้ว`);
    renderAdminView(state, adminCallbacks);
    renderKpis();
  },
  onUpdatePinField: (id, field, value) => {
    const pin = state.pins.find((p) => p.id === id);
    if (!pin) return;
    const prev = pin[field];
    if (field === 'status' && value === 'cleaned' && !pin.photoAfter) {
      const ok = window.confirm('สถานะ "เก็บกวาดแล้ว" ควรมีรูปก่อนและหลังยืนยัน\nกดตกลงเพื่อยืนยันว่ามีหลักฐานเก็บกวาดแล้ว');
      if (!ok) {
        renderAdminView(state, adminCallbacks);
        return;
      }
    }
    pin[field] = value;
    pin.lastUpdated = '2026-12-07';
    addAudit('ผู้ดูแล', `แก้ไข ${field}`, id, `${prev} → ${value}`);
    showToast(`อัปเดต ${id} เรียบร้อยแล้ว`);
    renderAdminView(state, adminCallbacks);
    renderKpis();
  },
  onMergeDuplicate: (id) => {
    const targetId = window.prompt(`ระบุรหัสจุดหลักที่ต้องการรวม ${id} เข้าไปด้วย (เช่น EW-2026-001):`, 'EW-2026-001');
    if (!targetId || targetId === id) return;
    const srcIdx = state.pins.findIndex((p) => p.id === id);
    const dst = state.pins.find((p) => p.id === targetId.trim());
    if (srcIdx === -1 || !dst) {
      showToast('ไม่พบรหัสจุดหลักที่ระบุ');
      return;
    }
    const [src] = state.pins.splice(srcIdx, 1);
    dst.confirmations = (dst.confirmations || 0) + (src.confirmations || 1);
    dst.findings += ` [รวมข้อมูลซ้ำจาก ${src.id}: ${src.village}]`;
    dst.lastUpdated = '2026-12-07';
    addAudit('ผู้ดูแล', 'รวมรายงานซ้ำ', dst.id, `รวม ${src.id} เข้ากับ ${dst.id}`);
    showToast(`รวม ${src.id} เข้ากับ ${dst.id} เรียบร้อยแล้ว`);
    renderAdminView(state, adminCallbacks);
    renderKpis();
  },
  onResetDemo: () => {
    if (!window.confirm('รีเซ็ตข้อมูลทั้งหมดกลับเป็น 36 จุดตั้งต้นจากรายงาน?')) return;
    localStorage.removeItem(STORAGE_KEY);
    loadState();
    renderAdminView(state, adminCallbacks);
    refreshDashboard();
    showToast('รีเซ็ตข้อมูลกลับเป็น 36 จุดตั้งต้นแล้ว');
  }
};

function openReportModal() {
  const backdrop = document.getElementById('reportModalBackdrop');
  if (!backdrop) return;
  backdrop.hidden = false;

  setTimeout(() => {
    if (!reportPickerMap && window.L) {
      reportPickerMap = L.map('reportPickerMap', {
        center: [selectedReportCoords.lat, selectedReportCoords.lng],
        zoom: 10
      });
      L.tileLayer(MONO_TILE_URL, { maxZoom: 18 }).addTo(reportPickerMap);
      reportPickerMarker = L.marker([selectedReportCoords.lat, selectedReportCoords.lng], { draggable: true }).addTo(
        reportPickerMap
      );

      const updateCoords = (lat, lng) => {
        selectedReportCoords = { lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)) };
        document.getElementById('repCoordsDisplay').value = `${selectedReportCoords.lat}, ${selectedReportCoords.lng}`;
        checkGpsDistanceWarning();
      };

      reportPickerMap.on('click', (e) => {
        reportPickerMarker.setLatLng(e.latlng);
        updateCoords(e.latlng.lat, e.latlng.lng);
      });
      reportPickerMarker.on('dragend', () => {
        const pos = reportPickerMarker.getLatLng();
        updateCoords(pos.lat, pos.lng);
      });
    } else if (reportPickerMap) {
      reportPickerMap.invalidateSize();
    }
  }, 80);
}

function checkGpsDistanceWarning() {
  const warnEl = document.getElementById('gpsMismatchWarn');
  if (!warnEl || !deviceGpsCoords) return;
  const distKm = haversineKm(
    deviceGpsCoords.lat,
    deviceGpsCoords.lng,
    selectedReportCoords.lat,
    selectedReportCoords.lng
  );
  if (distKm > 5) {
    warnEl.hidden = false;
    warnEl.innerHTML = `<strong>ตำแหน่งห่างจาก GPS เครื่อง (~${distKm.toFixed(1)} กม.):</strong> กรุณาตรวจสอบว่าเลือกตำบล อำเภอ และจังหวัดถูกต้อง`;
  } else {
    warnEl.hidden = true;
  }
}

function setupReportFormListeners() {
  const repProv = document.getElementById('repProvince');
  if (repProv) {
    repProv.innerHTML = PROVINCES.map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join('');
  }

  const screeningNames = ['q_free_soil', 'q_wire_scraps', 'q_burning', 'q_night_truck'];
  screeningNames.forEach((name) => {
    document.querySelectorAll(`input[name="${name}"]`).forEach((radio) => {
      radio.addEventListener('change', () => {
        const freeSoil = document.querySelector('input[name="q_free_soil"]:checked')?.value === 'yes';
        const wireScraps = document.querySelector('input[name="q_wire_scraps"]:checked')?.value === 'yes';
        const burning = document.querySelector('input[name="q_burning"]:checked')?.value === 'yes';
        const nightTruck = document.querySelector('input[name="q_night_truck"]:checked')?.value === 'yes';
        const alertBox = document.getElementById('screeningAutoAlert');

        if (freeSoil || (wireScraps && burning) || (freeSoil && nightTruck)) {
          if (alertBox) alertBox.hidden = false;
          const redRadio = document.querySelector('input[name="severity"][value="red_suspected"]');
          if (redRadio) redRadio.checked = true;
        } else if (alertBox) {
          alertBox.hidden = true;
        }
      });
    });
  });

  const findingsEl = document.getElementById('repFindings');
  const villageEl = document.getElementById('repVillage');
  const checkSlapp = () => {
    const warnEl = document.getElementById('slappKeywordWarn');
    const flagged = detectBusinessName(`${findingsEl?.value || ''} ${villageEl?.value || ''}`);
    if (warnEl) warnEl.hidden = !flagged;
  };
  findingsEl?.addEventListener('input', checkSlapp);
  villageEl?.addEventListener('input', checkSlapp);

  document.getElementById('repUseMyGpsBtn')?.addEventListener('click', () => {
    if (!navigator.geolocation) {
      showToast('เบราว์เซอร์ไม่รองรับ GPS');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        deviceGpsCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        selectedReportCoords = {
          lat: Number(pos.coords.latitude.toFixed(5)),
          lng: Number(pos.coords.longitude.toFixed(5))
        };
        document.getElementById('repCoordsDisplay').value = `${selectedReportCoords.lat}, ${selectedReportCoords.lng}`;
        if (reportPickerMap && reportPickerMarker) {
          reportPickerMarker.setLatLng([selectedReportCoords.lat, selectedReportCoords.lng]);
          reportPickerMap.flyTo([selectedReportCoords.lat, selectedReportCoords.lng], 13);
        }
        checkGpsDistanceWarning();
        showToast('ดึงพิกัด GPS ปัจจุบันเรียบร้อยแล้ว');
      },
      () => showToast('ไม่สามารถเข้าถึง GPS ได้ กรุณาคลิกเลือกจุดบนแผนที่')
    );
  });

  document.getElementById('repPhotoWide')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      uploadedWidePhoto = await stripExifAndHash(file);
      document.getElementById('photoWideMeta').innerHTML =
        `ลบ EXIF แล้ว (${uploadedWidePhoto.width}x${uploadedWidePhoto.height}) · SHA-256: <code>${uploadedWidePhoto.hash.slice(0, 14)}...</code>`;
    } catch {
      showToast('ไม่สามารถอ่านไฟล์ภาพมุมกว้างได้');
    }
  });

  document.getElementById('repPhotoClose')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      uploadedClosePhoto = await stripExifAndHash(file);
      document.getElementById('photoCloseMeta').innerHTML =
        `ลบ EXIF แล้ว (${uploadedClosePhoto.width}x${uploadedClosePhoto.height}) · SHA-256: <code>${uploadedClosePhoto.hash.slice(0, 14)}...</code>`;
    } catch {
      showToast('ไม่สามารถอ่านไฟล์ภาพระยะใกล้ได้');
    }
  });

  document.getElementById('reportForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const severity = document.querySelector('input[name="severity"]:checked')?.value || 'yellow';
    const province = document.getElementById('repProvince').value;
    const district = document.getElementById('repDistrict').value.trim();
    const subdistrict = document.getElementById('repSubdistrict').value.trim();
    const village = document.getElementById('repVillage').value.trim();
    const findings = document.getElementById('repFindings').value.trim();
    const shouldFuzz = document.getElementById('repFuzzCoords').checked;

    const hasFreeSoil = document.querySelector('input[name="q_free_soil"]:checked')?.value === 'yes';
    const hasWireScraps = document.querySelector('input[name="q_wire_scraps"]:checked')?.value === 'yes';
    const hasBurning = document.querySelector('input[name="q_burning"]:checked')?.value === 'yes';
    const nearbyFeatures = Array.from(document.querySelectorAll('input[name="nearby"]:checked')).map((el) => el.value);

    const pubCoords = shouldFuzz
      ? fuzzCoordinates(selectedReportCoords.lat, selectedReportCoords.lng, 150)
      : { ...selectedReportCoords };

    const newId = `EW-2026-${String(state.pins.length + state.pendingQueue.length + 1).padStart(3, '0')}`;
    const hasBusinessName = detectBusinessName(`${findings} ${village}`);

    const newPin = {
      id: newId,
      seedNo: null,
      province,
      district: district.startsWith('อ.') ? district : `อ.${district}`,
      subdistrict: subdistrict.startsWith('ต.') ? subdistrict : `ต.${subdistrict}`,
      village,
      lat: pubCoords.lat,
      lng: pubCoords.lng,
      isFuzzed: shouldFuzz,
      severity,
      dateLabel: '7 ธ.ค. 2026',
      lastUpdated: '2026-12-07',
      findings,
      confidence: 'citizen_unverified',
      sourceLabel: 'ชาวบ้านแจ้ง (ไม่ระบุตัวตน)',
      status: 'reported',
      hasBurning,
      hasFreeSoil,
      hasWireScraps,
      nearbyFeatures: nearbyFeatures.length ? nearbyFeatures : ['พื้นที่ชุมชนใกล้เคียง'],
      confirmations: 1,
      views: 1,
      photoWide: uploadedWidePhoto?.dataUrl || null,
      photoClose: uploadedClosePhoto?.dataUrl || null,
      evidenceHash:
        uploadedWidePhoto?.hash ||
        uploadedClosePhoto?.hash ||
        `text-hash-${Date.now().toString(16)}`,
      adminCompanyRef: hasBusinessName ? 'ตรวจพบคำระบุธุรกิจ รอผู้ดูแลกลั่นกรอง' : 'ไม่ระบุชื่อธุรกิจ'
    };

    if (hasBusinessName) {
      state.pendingQueue.unshift(newPin);
      addAudit('Anti-SLAPP', 'พักเรื่องเข้าคิวผู้ดูแล', newId, `${province} ${subdistrict}`);
      showToast(`ส่งรายงาน ${newId} เข้าคิวผู้ดูแลเพื่อตัดชื่อธุรกิจก่อนเผยแพร่`);
    } else {
      state.pins.unshift(newPin);
      addAudit('ประชาชน', 'แจ้งจุดใหม่', newId, `${province} ${subdistrict} · ${SEVERITY_META[severity]?.shortLabel}`);
      showToast(`บันทึกหมุดใหม่ ${newId} แล้ว (ชาวบ้านแจ้ง ยังไม่ตรวจสอบ)`);
    }

    uploadedWidePhoto = null;
    uploadedClosePhoto = null;
    document.getElementById('reportForm').reset();
    document.getElementById('photoWideMeta').textContent = 'ระบบจะลบ EXIF และคำนวณ SHA-256 อัตโนมัติ';
    document.getElementById('photoCloseMeta').textContent = 'ภาพถ่ายช่วยเพิ่มโอกาสการแก้ไขราว 15%';
    document.getElementById('screeningAutoAlert').hidden = true;
    document.getElementById('slappKeywordWarn').hidden = true;
    document.getElementById('reportModalBackdrop').hidden = true;

    refreshDashboard();
    if (!hasBusinessName && mainMap) {
      switchView('dashboard');
      mainMap.flyToPin(newPin);
    }
  });
}

function initApp() {
  loadState();

  const provSelect = document.getElementById('provinceSelect');
  if (provSelect) {
    PROVINCES.forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p;
      opt.textContent = `จ.${p}`;
      provSelect.appendChild(opt);
    });
  }

  const presetsWrap = document.getElementById('regionPresets');
  if (presetsWrap) {
    presetsWrap.innerHTML = REGION_PRESETS.map(
      (r, idx) => `<button class="region-chip ${idx === 1 ? 'active' : ''}" data-region="${r.id}">${escapeHtml(r.label)}</button>`
    ).join('');
    presetsWrap.querySelectorAll('.region-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        presetsWrap.querySelectorAll('.region-chip').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        mainMap?.flyToRegion(btn.dataset.region);
      });
    });
  }

  mainMap = new EWasteMap('mainMap', (pin) => openPinById(pin.id));

  document.querySelectorAll('.nav-link[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.getElementById('brandHomeBtn')?.addEventListener('click', () => switchView('dashboard'));
  document.getElementById('navOpenReportBtn')?.addEventListener('click', openReportModal);
  document.getElementById('mobileMenuBtn')?.addEventListener('click', () => {
    document.getElementById('mainNavLinks')?.classList.toggle('mobile-open');
  });

  document.querySelectorAll('.ranking-tab').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      document.querySelectorAll('.ranking-tab').forEach((b) => b.classList.remove('active'));
      tabBtn.classList.add('active');
      state.activeRankTab = tabBtn.dataset.rankTab;
      renderRankingContent(state.activeRankTab, (prov) => {
        state.filters.province = prov;
        if (provSelect) provSelect.value = prov;
        switchView('dashboard');
      });
    });
  });

  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.mode-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      mainMap?.setMode(btn.dataset.mode);
    });
  });
  document.getElementById('toggleBuffersBtn')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    btn.classList.toggle('active');
    mainMap?.setShowBuffers(btn.classList.contains('active'));
  });
  document.getElementById('togglePhotosBtn')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    btn.classList.toggle('active');
    mainMap?.setShowFloatingPhotos(btn.classList.contains('active'));
  });
  document.getElementById('mapFullscreenBtn')?.addEventListener('click', () => {
    document.getElementById('mapPanelCard')?.classList.toggle('is-fullscreen');
    mainMap?.invalidate();
  });
  document.getElementById('nearMeBtn')?.addEventListener('click', () => {
    mainMap?.locateUser(
      () => showToast('เลื่อนแผนที่ไปยังตำแหน่งใกล้คุณแล้ว'),
      (msg) => {
        showToast(msg);
        mainMap?.flyToRegion('eastern');
      }
    );
  });

  document.querySelectorAll('.kpi-pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('.kpi-pill').forEach((p) => p.classList.remove('active-kpi'));
      pill.classList.add('active-kpi');
      state.filters.kpiMode = pill.dataset.kpi;
      refreshDashboard();
    });
  });

  document.getElementById('homeAllFeedBtn')?.addEventListener('click', () => switchView('feed'));
  document.getElementById('homeRankBtn')?.addEventListener('click', () => switchView('ranking'));
  document.getElementById('homeHealthBtn')?.addEventListener('click', () => switchView('health'));
  document.getElementById('homeFeaturedUpNext')?.addEventListener('click', () => openPinById('EW-2026-001'));

  document.querySelectorAll('#homeRightChips .yt-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('#homeRightChips .yt-chip').forEach((b) => b.classList.remove('active'));
      chip.classList.add('active');
      const val = chip.dataset.homeChip;
      state.filters.kpiMode = 'all';
      state.filters.freeSoilOnly = false;
      state.filters.province = 'all';
      if (val === 'red_suspected' || val === 'stale') {
        state.filters.kpiMode = val;
      } else if (val === 'free_soil') {
        state.filters.freeSoilOnly = true;
      } else if (val.startsWith('prov:')) {
        state.filters.province = val.slice(5);
      }
      if (provSelect) provSelect.value = state.filters.province;
      refreshDashboard();
    });
  });

  document.getElementById('openDataModalBtn')?.addEventListener('click', () => {
    document.getElementById('openDataModalBackdrop').hidden = false;
  });
  document.getElementById('navOpenDataBtn')?.addEventListener('click', () => {
    document.getElementById('openDataModalBackdrop').hidden = false;
  });
  document.getElementById('navQuickConflictBtn')?.addEventListener('click', () => {
    state.activeRankTab = 'conflicts';
    document.querySelectorAll('.ranking-tab').forEach((b) => b.classList.toggle('active', b.dataset.rankTab === 'conflicts'));
    switchView('ranking');
  });
  document.getElementById('quickForwardGuideBtn')?.addEventListener('click', () => {
    document.getElementById('forwardGuideBackdrop').hidden = false;
  });

  // EJAtlas Collapsible Sidebar Toggle (`>>` / `<<`)
  document.getElementById('sidebarToggleBtn')?.addEventListener('click', () => {
    const shell = document.getElementById('atlasShell');
    const icon = document.getElementById('sidebarToggleIcon');
    if (!shell) return;
    const collapsed = shell.classList.toggle('sidebar-collapsed');
    if (icon) icon.textContent = collapsed ? '«' : '»';
    setTimeout(() => mainMap?.invalidate(), 220);
  });

  // EJAtlas Accordions (`Filters`, `Legend`, `Browse`, `Cases`)
  document.querySelectorAll('.acc-trigger').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const acc = trigger.closest('.atlas-accordion');
      const body = document.getElementById(`acc-${trigger.dataset.acc}`);
      if (!acc || !body) return;
      const willOpen = body.hidden;
      body.hidden = !willOpen;
      acc.classList.toggle('acc-open', willOpen);
      trigger.setAttribute('aria-expanded', String(willOpen));
    });
  });

  document.getElementById('filterFreeSoilOnly')?.addEventListener('change', (e) => {
    state.filters.freeSoilOnly = e.target.checked;
    refreshDashboard();
  });

  // YouTube-style All Issues Feed Controls
  document.querySelectorAll('#feedChipsBar .yt-chip').forEach((chipBtn) => {
    chipBtn.addEventListener('click', () => {
      document.querySelectorAll('#feedChipsBar .yt-chip').forEach((b) => b.classList.remove('active'));
      chipBtn.classList.add('active');
      state.feedFilter.chip = chipBtn.dataset.feedChip;
      renderFeedView();
    });
  });
  const feedSearchInput = document.getElementById('feedSearchInput');
  const applyFeedSearch = () => {
    state.feedFilter.search = feedSearchInput?.value || '';
    renderFeedView();
  };
  feedSearchInput?.addEventListener('input', applyFeedSearch);
  document.getElementById('feedSearchBtn')?.addEventListener('click', applyFeedSearch);
  document.getElementById('feedSortSelect')?.addEventListener('change', (e) => {
    state.feedFilter.sort = e.target.value;
    renderFeedView();
  });
  document.getElementById('feedOpenReportBtn')?.addEventListener('click', openReportModal);

  // YouTube Slide-Out Left Drawer (`☰`)
  const drawer = document.getElementById('ytDrawer');
  const drawerBackdrop = document.getElementById('ytDrawerBackdrop');
  const setDrawerOpen = (open) => {
    if (!drawer || !drawerBackdrop) return;
    drawer.classList.toggle('open', open);
    drawerBackdrop.hidden = !open;
  };
  document.getElementById('ytDrawerToggleBtn')?.addEventListener('click', () => {
    setDrawerOpen(!drawer?.classList.contains('open'));
  });
  document.getElementById('ytDrawerCloseBtn')?.addEventListener('click', () => setDrawerOpen(false));
  drawerBackdrop?.addEventListener('click', () => setDrawerOpen(false));
  document.getElementById('navMiniBrandBtn')?.addEventListener('click', () => switchView('dashboard'));

  document.querySelectorAll('[data-drawer-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setDrawerOpen(false);
      switchView(btn.dataset.drawerView);
    });
  });
  document.getElementById('drawerConflictBtn')?.addEventListener('click', () => {
    setDrawerOpen(false);
    state.activeRankTab = 'conflicts';
    document.querySelectorAll('.ranking-tab').forEach((b) => b.classList.toggle('active', b.dataset.rankTab === 'conflicts'));
    switchView('ranking');
  });
  document.getElementById('drawerReportBtn')?.addEventListener('click', () => {
    setDrawerOpen(false);
    openReportModal();
  });
  document.getElementById('drawerChannelsBtn')?.addEventListener('click', () => {
    setDrawerOpen(false);
    document.getElementById('forwardGuideBackdrop').hidden = false;
  });
  document.getElementById('drawerOpenDataBtn')?.addEventListener('click', () => {
    setDrawerOpen(false);
    document.getElementById('openDataModalBackdrop').hidden = false;
  });

  // Populate Drawer Provinces list (like YouTube Subscriptions)
  const drawerProvEl = document.getElementById('ytDrawerProvinces');
  if (drawerProvEl) {
    const counts = {};
    state.pins.forEach((p) => { counts[p.province] = (counts[p.province] || 0) + 1; });
    const topProvs = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    drawerProvEl.innerHTML = topProvs
      .map(([prov, cnt]) => {
        const abbr = PROV_SHORT[prov] || prov.slice(0, 2);
        return `
          <button class="yt-drawer-item" data-drawer-prov="${escapeHtml(prov)}">
            <span class="yt-d-prov-avatar">${escapeHtml(abbr)}</span>
            <span>จ.${escapeHtml(prov)}</span>
            <span class="yt-d-prov-count">${cnt}</span>
          </button>
        `;
      })
      .join('');
    drawerProvEl.querySelectorAll('[data-drawer-prov]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prov = btn.dataset.drawerProv;
        setDrawerOpen(false);
        state.feedFilter.chip = `prov:${prov}`;
        document.querySelectorAll('#feedChipsBar .yt-chip').forEach((c) => {
          c.classList.toggle('active', c.dataset.feedChip === `prov:${prov}`);
        });
        switchView('feed');
      });
    });
  }

  const searchInput = document.getElementById('searchInput');
  const applySearch = () => {
    state.filters.search = searchInput?.value || '';
    refreshDashboard();
  };
  searchInput?.addEventListener('input', applySearch);
  document.getElementById('searchBtn')?.addEventListener('click', applySearch);

  provSelect?.addEventListener('change', () => {
    state.filters.province = provSelect.value;
    refreshDashboard();
  });

  document.getElementById('quickRedFreeSoilBtn')?.addEventListener('click', (e) => {
    state.filters.freeSoilOnly = !state.filters.freeSoilOnly;
    e.currentTarget.classList.toggle('active', state.filters.freeSoilOnly);
    document.getElementById('quickAllTypesBtn')?.classList.toggle('active', !state.filters.freeSoilOnly);
    refreshDashboard();
  });

  document.getElementById('quickAllTypesBtn')?.addEventListener('click', resetAllFilters);

  document.getElementById('advFilterToggleBtn')?.addEventListener('click', (e) => {
    const panel = document.getElementById('advFilterPanel');
    if (!panel) return;
    panel.hidden = !panel.hidden;
    e.currentTarget.classList.toggle('open', !panel.hidden);
  });

  document.querySelectorAll('#advSeverityPills .adv-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#advSeverityPills .adv-pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.filters.severity = btn.dataset.severity;
      refreshDashboard();
    });
  });

  document.querySelectorAll('#advConfidencePills .adv-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#advConfidencePills .adv-pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.filters.confidence = btn.dataset.confidence;
      refreshDashboard();
    });
  });

  document.getElementById('statusSelect')?.addEventListener('change', (e) => {
    state.filters.status = e.target.value;
    refreshDashboard();
  });
  document.getElementById('filterBurningOnly')?.addEventListener('change', (e) => {
    state.filters.burningOnly = e.target.checked;
    refreshDashboard();
  });
  document.getElementById('filterStaleOnly')?.addEventListener('change', (e) => {
    state.filters.staleOnly = e.target.checked;
    refreshDashboard();
  });
  document.getElementById('sortSelect')?.addEventListener('change', (e) => {
    state.filters.sort = e.target.value;
    refreshDashboard();
  });
  document.getElementById('resetFiltersBtn')?.addEventListener('click', resetAllFilters);

  const bindClose = (btnId, backdropId) => {
    document.getElementById(btnId)?.addEventListener('click', () => {
      document.getElementById(backdropId).hidden = true;
    });
    document.getElementById(backdropId)?.addEventListener('click', (e) => {
      if (e.target.id === backdropId) e.currentTarget.hidden = true;
    });
  };
  bindClose('closeDetailModalBtn', 'detailModalBackdrop');
  bindClose('closeReportModalBtn', 'reportModalBackdrop');
  bindClose('cancelReportBtn', 'reportModalBackdrop');
  bindClose('closeOpenDataBtn', 'openDataModalBackdrop');
  bindClose('odBackBtn', 'openDataModalBackdrop');
  bindClose('closeForwardGuideBtn', 'forwardGuideBackdrop');

  document.getElementById('downloadCsvBtn')?.addEventListener('click', () => {
    exportOpenDataCsv(state.pins);
    showToast('ดาวน์โหลดไฟล์ CSV (ตัดชื่อบริษัทและข้อมูลส่วนตัวแล้ว) สำเร็จ');
  });
  document.getElementById('downloadJsonBtn')?.addEventListener('click', () => {
    exportOpenDataJson(state.pins);
    showToast('ดาวน์โหลดไฟล์ JSON (Open Data) สำเร็จ');
  });

  document.getElementById('rmQuickReport')?.addEventListener('click', () => {
    document.getElementById('forwardGuideBackdrop').hidden = true;
    openReportModal();
  });
  document.getElementById('rmQuickNear')?.addEventListener('click', () => {
    document.getElementById('forwardGuideBackdrop').hidden = true;
    switchView('dashboard');
    document.getElementById('nearMeBtn')?.click();
  });
  document.getElementById('rmQuickHealth')?.addEventListener('click', () => {
    document.getElementById('forwardGuideBackdrop').hidden = true;
    switchView('health');
  });

  setupReportFormListeners();

  const updateClock = () => {
    const el = document.getElementById('liveClockReadout');
    if (!el) return;
    const now = new Date();
    el.textContent = now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false });
  };
  updateClock();
  setInterval(updateClock, 30000);

  refreshDashboard();
}

function resetAllFilters() {
  state.filters = {
    search: '',
    province: 'all',
    severity: 'all',
    confidence: 'all',
    status: 'all',
    kpiMode: 'all',
    freeSoilOnly: false,
    burningOnly: false,
    staleOnly: false,
    sort: 'severity'
  };
  const s = document.getElementById('searchInput');
  if (s) s.value = '';
  const p = document.getElementById('provinceSelect');
  if (p) p.value = 'all';
  const st = document.getElementById('statusSelect');
  if (st) st.value = 'all';
  const fb = document.getElementById('filterBurningOnly');
  if (fb) fb.checked = false;
  const fs = document.getElementById('filterStaleOnly');
  if (fs) fs.checked = false;
  const ffree = document.getElementById('filterFreeSoilOnly');
  if (ffree) ffree.checked = false;

  document.querySelectorAll('.kpi-pill').forEach((el) => el.classList.toggle('active-kpi', el.dataset.kpi === 'all'));
  document.querySelectorAll('#advSeverityPills .adv-pill').forEach((el) => el.classList.toggle('active', el.dataset.severity === 'all'));
  document.querySelectorAll('#advConfidencePills .adv-pill').forEach((el) => el.classList.toggle('active', el.dataset.confidence === 'all'));
  document.getElementById('quickRedFreeSoilBtn')?.classList.remove('active');
  document.getElementById('quickAllTypesBtn')?.classList.add('active');
  refreshDashboard();
}

document.addEventListener('DOMContentLoaded', initApp);
