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
} from './utils.js?v=5';
import { EWasteMap, MONO_TILE_URL } from './map.js?v=5';
import { openPinDetailModal } from './modals.js?v=5';
import { renderRankingContent, renderHealthView, renderAdminView } from './views.js?v=5';

let adminToken = '';
let pendingSave = Promise.resolve();

const state = {
  pins: [],
  pendingQueue: [],
  auditLog: [],
  votedIds: [],
  activeView: 'dashboard',
  activeRankTab: 'provinces',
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

function todayISO() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date()).reduce((result, part) => ({ ...result, [part.type]: part.value }), {});
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function todayThai() {
  return new Intl.DateTimeFormat('th-TH', {
    timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: 'numeric'
  }).format(new Date());
}

async function loadState() {
  const response = await fetch('/api/state');
  if (!response.ok) throw new Error('เชื่อมต่อฐานข้อมูลไม่ได้');
  const data = await response.json();
  state.pins = data.pins;
  state.pendingQueue = [];
  state.auditLog = [];
  try { state.votedIds = JSON.parse(localStorage.getItem('ppnt_voted_ids') || '[]'); } catch { state.votedIds = []; }
}

function saveState() {
  const document = JSON.stringify({ pins: state.pins, pendingQueue: state.pendingQueue, auditLog: state.auditLog });
  pendingSave = pendingSave.then(async () => {
    const response = await fetch('/api/state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...(adminToken ? { 'X-Admin-Token': adminToken } : {}) },
      body: document
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'บันทึกข้อมูลไม่สำเร็จ');
    if (!adminToken) {
      const saved = await response.json();
      state.pins = saved.pins;
      state.pendingQueue = [];
      refreshDashboard();
    }
  }).catch((err) => showToast(err.message || 'บันทึกข้อมูลไม่สำเร็จ'));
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

async function enterAdmin() {
  if (!adminToken) {
    adminToken = window.prompt('ใส่รหัสผู้ดูแลระบบที่ตั้งไว้ใน PPNT_ADMIN_TOKEN') || '';
  }
  if (!adminToken) return;
  const response = await fetch('/api/admin/state', { headers: { 'X-Admin-Token': adminToken } });
  if (!response.ok) {
    adminToken = '';
    showToast('เข้าสู่พื้นที่ผู้ดูแลไม่ได้ ตรวจสอบรหัส PPNT_ADMIN_TOKEN');
    return;
  }
  const data = await response.json();
  state.pins = data.pins;
  state.pendingQueue = data.pendingQueue || [];
  state.auditLog = data.auditLog || [];
  renderAdminView(state, adminCallbacks);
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
    countText.textContent = `แสดง ${filteredPins.length} จาก ${state.pins.length} จุด`;
  }

  const promoCardHtml = `
    <article class="promo-line-card">
      <div>
        <span class="promo-badge">LINE OA · เว็บไซต์ · Anti-SLAPP</span>
        <h3>แจ้งจุดต้องสงสัยขยะอิเล็กทรอนิกส์ เพื่อดินและน้ำที่ปลอดภัย</h3>
        <p>ลดช่องว่างระหว่าง 18 จุดของรัฐ กับ 67 จุดของชุมชน ส่งต่อข้อมูลเข้า Traffy Fondue และสายด่วน 1650 ได้โดยตรง</p>
        <ul class="promo-steps">
          <li><span class="step-num">1</span> ถ่ายรูปมุมกว้างและระยะใกล้ (ระบบลบ EXIF อัตโนมัติ)</li>
          <li><span class="step-num">2</span> ตอบคำถามคัดกรอง "ดิน/ปุ๋ยแจกฟรี"</li>
          <li><span class="step-num">3</span> ปัดพิกัดสาธารณะ ~150 ม. เพื่อคุ้มครองผู้แจ้ง</li>
          <li><span class="step-num">4</span> ส่งต่อ Traffy Fondue / 1650 หรือพิมพ์ชุดหลักฐาน PDF</li>
        </ul>
      </div>
      <div class="promo-cta-row">
        <button class="promo-btn-green" id="promoOpenReportBtn">แจ้งจุดต้องสงสัย</button>
        <button class="promo-btn-ghost" id="promoOpenLineGuideBtn">ช่องทางรัฐ / LINE</button>
      </div>
    </article>
  `;

  const pinCardsHtml = filteredPins
    .map((pin) => {
      const sev = getSeverityMeta(pin.severity);
      const conf = getConfidenceMeta(pin.confidence);
      const st = getStatusMeta(pin.status);
      const stale = isPinStale(pin);
      const voted = state.votedIds.includes(pin.id);

      return `
      <article class="pin-card" data-pin-id="${escapeHtml(pin.id)}">
        <div>
          <div class="pin-card-top">
            <div class="pin-id-wrap">
              <span class="pin-sev-dot" style="background:${sev.color};"></span>
              <span class="pin-id">${escapeHtml(pin.id)}</span>
            </div>
            <span class="pin-date">${escapeHtml(pin.dateLabel)}</span>
          </div>

          <div class="pin-location">${escapeHtml(pin.subdistrict)} ${escapeHtml(pin.district)} จ.${escapeHtml(pin.province)}</div>
          <div class="pin-village">${escapeHtml(pin.village)}</div>

          <div class="pin-badges-row">
            <span class="sev-badge ${pin.severity === 'red_suspected' ? 'is-red' : ''}">${escapeHtml(sev.shortLabel)}</span>
            <span class="conf-badge" title="${escapeHtml(conf.tooltip)}">${escapeHtml(conf.label)}</span>
            <span class="status-badge">${escapeHtml(st.label)}</span>
            ${stale ? '<span class="sev-badge is-stale">? &gt;3 เดือน</span>' : ''}
          </div>

          <div class="pin-card-body" style="margin-top:9px;">
            <p class="pin-findings-text">${escapeHtml(pin.findings)}</p>
            <button class="pin-more-link" data-open-detail="${escapeHtml(pin.id)}">รายละเอียดและส่งต่อเรื่อง</button>
            <div class="pin-source-line">แหล่งอ้างอิง: ${escapeHtml(pin.sourceLabel)}</div>
            <div class="pin-chips-row">
              ${pin.hasFreeSoil ? '<span class="mini-chip warn-chip">ดิน/ปุ๋ยต้องสงสัย</span>' : ''}
              ${pin.hasBurning ? '<span class="mini-chip warn-chip">มีการเผา</span>' : ''}
              ${(pin.nearbyFeatures || []).slice(0, 2).map((nf) => `<span class="mini-chip">${escapeHtml(nf)}</span>`).join('')}
            </div>
          </div>
        </div>

        <div class="pin-card-footer">
          <div class="pin-footer-actions">
            <button class="btn-still-there ${voted ? 'voted' : ''}" data-confirm-id="${escapeHtml(pin.id)}">
              ฉันก็เห็น (${pin.confirmations || 0})
            </button>
            <button class="btn-card-map" data-fly-id="${escapeHtml(pin.id)}">แผนที่</button>
          </div>
          <span class="pin-views" title="จำนวนเข้าชม">${pin.views || 0} views</span>
        </div>
      </article>
    `;
    })
    .join('');

  grid.innerHTML =
    promoCardHtml +
    (filteredPins.length
      ? pinCardsHtml
      : `<div style="grid-column:span 2;background:#F5F5F3;border-radius:14px;padding:36px;text-align:center;color:#767A82;border:1px solid #C5C6CB;">
          ไม่พบจุดเฝ้าระวังที่ตรงกับเงื่อนไขการค้นหา ลองกด "ล้างตัวกรอง"
        </div>`);

  document.getElementById('promoOpenReportBtn')?.addEventListener('click', openReportModal);
  document.getElementById('promoOpenLineGuideBtn')?.addEventListener('click', () => {
    document.getElementById('forwardGuideBackdrop').hidden = false;
  });

  grid.querySelectorAll('[data-open-detail]').forEach((btn) =>
    btn.addEventListener('click', () => openPinById(btn.dataset.openDetail))
  );
  grid.querySelectorAll('[data-confirm-id]').forEach((btn) =>
    btn.addEventListener('click', () => confirmPinStillThere(btn.dataset.confirmId))
  );
  grid.querySelectorAll('[data-fly-id]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const pin = state.pins.find((p) => p.id === btn.dataset.flyId);
      if (pin && mainMap) {
        document.getElementById('mapPanelCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        mainMap.flyToPin(pin);
      }
    })
  );
}

function refreshDashboard() {
  renderKpis();
  const filtered = getFilteredPins();
  if (mainMap) mainMap.renderPins(filtered);
  renderCardsGrid(filtered);
}

function openPinById(pinId) {
  const pin = state.pins.find((p) => p.id === pinId);
  if (!pin) return;
  pin.views = (pin.views || 0) + 1;
  saveState();
  openPinDetailModal(pin, {
    onConfirmPin: confirmPinStillThere,
    onAddFollowupPhoto: (id, processed) => {
      const target = state.pins.find((p) => p.id === id);
      if (!target) return;
      target.photoWide = processed.dataUrl;
      target.evidenceHash = processed.hash;
      target.lastUpdated = todayISO();
      addAudit('ประชาชน', 'เพิ่มภาพติดตามผล (ลบ EXIF)', id, `SHA-256: ${processed.hash.slice(0, 12)}...`);
      refreshDashboard();
    },
    onMarkForwarded: (id) => {
      const target = state.pins.find((p) => p.id === id);
      if (target && target.status === 'reported') {
        target.status = 'forwarded';
        target.lastUpdated = todayISO();
        addAudit('ประชาชน', 'ส่งต่อ Traffy Fondue', id, 'เปลี่ยนสถานะเป็นส่งต่อแล้ว');
        refreshDashboard();
      }
    },
    onSwitchView: switchView
  });
}

function confirmPinStillThere(pinId) {
  const pin = state.pins.find((p) => p.id === pinId);
  if (!pin) return;
  if (state.votedIds.includes(pinId)) {
    showToast('คุณได้กดยืนยันจุดนี้แล้ว');
    return;
  }
  let clientId = localStorage.getItem('ppnt_client_id');
  if (!clientId) {
    clientId = crypto.randomUUID();
    localStorage.setItem('ppnt_client_id', clientId);
  }
  fetch(`/api/pins/${encodeURIComponent(pinId)}/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId })
  }).then(async (response) => {
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'บันทึกการยืนยันไม่ได้');
    if (data.alreadyVoted) {
      state.votedIds.push(pinId);
      showToast('คุณได้กดยืนยันจุดนี้แล้ว');
    } else {
      Object.assign(pin, data.pin);
      state.votedIds.push(pinId);
      showToast(`บันทึกการยืนยันจุด ${pinId} แล้ว`);
    }
    localStorage.setItem('ppnt_voted_ids', JSON.stringify(state.votedIds));
    refreshDashboard();
  }).catch((err) => showToast(err.message || 'เชื่อมต่อ Flask ไม่ได้'));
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
    enterAdmin().catch((err) => showToast(err.message || 'โหลดข้อมูลผู้ดูแลไม่สำเร็จ'));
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
    pin.lastUpdated = todayISO();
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
    dst.lastUpdated = todayISO();
    addAudit('ผู้ดูแล', 'รวมรายงานซ้ำ', dst.id, `รวม ${src.id} เข้ากับ ${dst.id}`);
    showToast(`รวม ${src.id} เข้ากับ ${dst.id} เรียบร้อยแล้ว`);
    renderAdminView(state, adminCallbacks);
    renderKpis();
  },
  onResetDemo: async () => {
    if (!window.confirm('รีเซ็ตข้อมูลทั้งหมดกลับเป็น 36 จุดตั้งต้นจากรายงาน?')) return;
    const response = await fetch('/api/admin/reset', { method: 'POST', headers: { 'X-Admin-Token': adminToken } });
    if (!response.ok) {
      showToast('รีเซ็ตข้อมูลไม่สำเร็จ');
      return;
    }
    const data = await response.json();
    state.pins = data.pins;
    state.pendingQueue = data.pendingQueue;
    state.auditLog = data.auditLog;
    state.votedIds = [];
    localStorage.removeItem('ppnt_voted_ids');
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

    const newId = `EW-${todayISO().slice(0, 4)}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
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
      dateLabel: todayThai(),
      lastUpdated: todayISO(),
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

    state.pins.unshift(newPin);
    addAudit('ประชาชน', 'แจ้งจุดใหม่', newId, `${province} ${subdistrict} · ${SEVERITY_META[severity]?.shortLabel}`);
    showToast(hasBusinessName
      ? `ส่งรายงาน ${newId} เข้าคิวตรวจโดยอัตโนมัติ`
      : `บันทึกหมุดใหม่ ${newId} แล้ว (ชาวบ้านแจ้ง ยังไม่ตรวจสอบ)`);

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

async function initApp() {
  try {
    await loadState();
  } catch {
    state.pins = SEED_PINS.map((p) => ({ ...p }));
    showToast('เชื่อมต่อ Flask ไม่ได้ กำลังแสดงข้อมูลตัวอย่างแบบอ่านอย่างเดียว');
  }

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

  document.getElementById('openDataModalBtn')?.addEventListener('click', () => {
    document.getElementById('openDataModalBackdrop').hidden = false;
  });
  document.getElementById('quickConflictBtn')?.addEventListener('click', () => {
    state.activeRankTab = 'conflicts';
    document.querySelectorAll('.ranking-tab').forEach((b) => b.classList.toggle('active', b.dataset.rankTab === 'conflicts'));
    switchView('ranking');
  });
  document.getElementById('quickForwardGuideBtn')?.addEventListener('click', () => {
    document.getElementById('forwardGuideBackdrop').hidden = false;
  });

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

  document.querySelectorAll('.kpi-pill').forEach((el) => el.classList.toggle('active-kpi', el.dataset.kpi === 'all'));
  document.querySelectorAll('#advSeverityPills .adv-pill').forEach((el) => el.classList.toggle('active', el.dataset.severity === 'all'));
  document.querySelectorAll('#advConfidencePills .adv-pill').forEach((el) => el.classList.toggle('active', el.dataset.confidence === 'all'));
  document.getElementById('quickRedFreeSoilBtn')?.classList.remove('active');
  document.getElementById('quickAllTypesBtn')?.classList.add('active');
  refreshDashboard();
}

document.addEventListener('DOMContentLoaded', initApp);
