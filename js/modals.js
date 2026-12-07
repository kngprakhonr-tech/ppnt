/**
 * Pin Detail Modal + Official Forwarding (Traffy / 1650 / ECAP)
 * + Printable Evidence Pack & Complaint Letter PDF Generator
 * Zero emojis, crisp monochrome hardware aesthetic.
 */

import { STATUS_STEPS } from '../data/seedData.js?v=5';
import { MONO_TILE_URL } from './map.js?v=5';
import {
  escapeHtml,
  highlightImportantText,
  getPinPreviewImage,
  getSeverityMeta,
  getConfidenceMeta,
  getStatusMeta,
  isPinStale,
  stripExifAndHash,
  showToast
} from './utils.js?v=8';

let detailMiniMapInstance = null;
let watchMapInstance = null;

function getMiniHealthTips(severity) {
  if (severity === 'red_suspected') {
    return [
      'งดรับดินหรือปุ๋ยแจกฟรีที่ไม่รู้ที่มา',
      'ห้ามเผาซากหรือสายไฟ และไม่ใช้น้ำบ่อใกล้จุดแดงจนกว่าจะตรวจ',
      'กันเด็กเล็กและหญิงตั้งครรภ์ออกห่างจากบริเวณกองดินและหลุมฝัง'
    ];
  }
  if (severity === 'yellow' || severity === 'other_industrial') {
    return [
      'ห้ามเผาสายไฟหรือแผงวงจรกลางแจ้ง (WHO ระบุว่าอันตรายที่สุด)',
      'สวมถุงมือและล้างมือรวมถึงผักผลไม้ให้สะอาดก่อนรับประทาน',
      'แยกพื้นที่ซากเครื่องใช้ไฟฟ้าออกจากบ้านและแหล่งน้ำ'
    ];
  }
  if (severity === 'water_watch') {
    return [
      'หลีกเลี่ยงการใช้น้ำผิวดินหรือน้ำคลองบริเวณเฝ้าระวังดื่มกินจนกว่า คพ. จะประกาศปลอดภัย',
      'ติดตามประกาศคุณภาพน้ำจาก อบต. และกรมควบคุมมลพิษ'
    ];
  }
  return ['ติดตามว่าพื้นที่เก็บกวาดแล้วไม่มีการนำกองขยะใหม่มาทิ้งซ้ำ'];
}

export function openPinDetailModal(pin, callbacks) {
  const backdrop = document.getElementById('detailModalBackdrop');
  const body = document.getElementById('detailModalBody');
  if (!backdrop || !body) return;

  const sev = getSeverityMeta(pin.severity);
  const conf = getConfidenceMeta(pin.confidence);
  const statusMeta = getStatusMeta(pin.status);
  const stale = isPinStale(pin);
  const currentStepIdx = STATUS_STEPS.findIndex((s) => s.id === pin.status);
  const radiusMeters = pin.hasBurning ? sev.burningBufferMeters : sev.bufferMeters;
  const tips = getMiniHealthTips(pin.severity);

  const stepperHtml = STATUS_STEPS.map((st, idx) => {
    const cls = idx < currentStepIdx ? 'done' : idx === currentStepIdx ? 'current' : '';
    return `<span class="step-pill ${cls}">${idx + 1}. ${escapeHtml(st.label)}</span>`;
  }).join('<span style="color:#9CA3AF;font-size:10px;">→</span>');

  const beforeImgHtml = pin.photoWide
    ? `<img src="${pin.photoWide}" alt="ภาพหลักฐานก่อนแก้ไข" />`
    : `<div style="font-size:12px;color:#46494F;font-weight:500;">ภาพอ้างอิงจากรายงานข่าว/พื้นที่</div><div style="font-size:11px;margin-top:3px;">สามารถเพิ่มภาพติดตามผลด้านล่าง</div>`;

  const afterImgHtml =
    pin.status === 'cleaned' && pin.photoAfter
      ? `<img src="${pin.photoAfter}" alt="ภาพยืนยันหลังเก็บกวาด" />`
      : pin.status === 'cleaned'
      ? `<div style="font-size:12px;color:#065F46;font-weight:600;">เก็บกวาดแล้ว</div><div style="font-size:11px;margin-top:3px;">ยืนยันโดยผู้ดูแลระบบ</div>`
      : `<div style="font-size:12px;color:#46494F;font-weight:600;">รอการเก็บกวาด</div><div style="font-size:11px;margin-top:3px;">ต้องมีรูปก่อนและหลังจึงจะปิดงานได้</div>`;

  body.innerHTML = `
    <div class="detail-grid">
      <div>
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin-bottom:8px;">
          <span class="sev-badge ${pin.severity === 'red_suspected' ? 'is-red' : ''}">
            <span class="pin-sev-dot" style="background:${sev.color};width:6px;height:6px;"></span>
            ${escapeHtml(sev.label)}
          </span>
          <span class="conf-badge" title="${escapeHtml(conf.tooltip)}">
            ${escapeHtml(conf.label)} · ${escapeHtml(conf.thLabel)}
          </span>
          ${stale ? '<span class="sev-badge is-stale">? ไม่อัปเดตเกิน 3 เดือน</span>' : ''}
        </div>

        <h2 id="detailModalTitle" style="margin:0 0 4px;color:#2E6B4F;font-size:18px;">
          ${escapeHtml(pin.subdistrict)} ${escapeHtml(pin.district)} จ.${escapeHtml(pin.province)}
        </h2>
        <div style="font-size:12.5px;color:#767A82;margin-bottom:10px;">
          จุดสังเกต: <strong style="color:#141517;">${escapeHtml(pin.village)}</strong> · ${escapeHtml(pin.dateLabel)}
        </div>

        ${
          pin.severity === 'red_suspected'
            ? `<div style="background:#FFFFFF;border:1px solid #D4C5A3;border-left:3px solid #A96A66;border-radius:8px;padding:8px 11px;font-size:12px;color:#2D4A3E;margin-bottom:10px;">
                <strong style="color:#6E4A46;">คำชี้แจงหมุดแดง:</strong> แสดงสถานะเป็น "แดง (สงสัย) รอตรวจดิน" เสมอจนกว่าจะมีผลแล็บจาก คพ. หรือ NGO เผยแพร่ และไม่ระบุชื่อบริษัทเอกชนบนหน้าสาธารณะ
              </div>`
            : ''
        }

        <div style="font-size:11.8px;font-weight:600;color:#767A82;">สถานะการติดตาม</div>
        <div class="status-stepper">${stepperHtml}</div>

        <div style="background:#FFFFFF;border:1px solid #D0D1D6;border-radius:10px;padding:12px;margin:10px 0;">
          <div style="font-weight:600;color:#141517;margin-bottom:4px;font-size:13px;">รายละเอียดสิ่งที่พบ</div>
          <p style="margin:0;font-size:15px;color:#2D4A3E;">${highlightImportantText(pin.findings)}</p>
          <div style="margin-top:8px;font-size:11.8px;color:#767A82;">
            แหล่งอ้างอิง: ${escapeHtml(pin.sourceLabel)}
          </div>
          <div class="pin-chips-row">
            ${pin.hasFreeSoil ? '<span class="mini-chip warn-chip">ดิน/ปุ๋ย/ขี้ไก่ต้องสงสัย</span>' : ''}
            ${pin.hasWireScraps ? '<span class="mini-chip">เศษสายไฟ/แผงวงจร</span>' : ''}
            ${pin.hasBurning ? '<span class="mini-chip warn-chip">มีการเผา</span>' : ''}
            ${(pin.nearbyFeatures || []).map((f) => `<span class="mini-chip">${escapeHtml(f)}</span>`).join('')}
          </div>
        </div>

        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:10px 0;">
          <button class="btn-still-there" id="detailConfirmBtn">
            ยังอยู่ไหม / ฉันก็เห็น (${pin.confirmations || 0})
          </button>
          <label class="btn-card-map" style="cursor:pointer;">
            + เพิ่มรูปติดตามผล (ลบ EXIF)
            <input type="file" id="detailFollowupPhoto" accept="image/*" style="display:none;" />
          </label>
        </div>

        <div class="evidence-integrity-box">
          <strong>บันทึกความน่าเชื่อถือหลักฐาน</strong><br/>
          รหัส: <code>${escapeHtml(pin.id)}</code> · อัปเดต: <code>${escapeHtml(pin.lastUpdated)}</code><br/>
          พิกัดสาธารณะ: <code>${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)}</code> ${pin.isFuzzed ? '(ปัดพิกัดแล้ว)' : '(ระดับพื้นที่)'}<br/>
          EXIF: ลบออกจากภาพสาธารณะแล้ว<br/>
          SHA-256: <code>${escapeHtml(pin.evidenceHash || '-')}</code>
        </div>
      </div>

      <div>
        <div class="evidence-photos-pair">
          <div class="evidence-slot">
            <div class="evidence-slot-label">ก่อนแก้ไข / หลักฐานพื้นที่</div>
            <div class="evidence-slot-body">${beforeImgHtml}</div>
          </div>
          <div class="evidence-slot">
            <div class="evidence-slot-label">หลังเก็บกวาด (ต้องมีรูปยืนยัน)</div>
            <div class="evidence-slot-body">${afterImgHtml}</div>
          </div>
        </div>

        <div id="detailMiniMap" class="detail-mini-map"></div>
        <div style="font-size:11.3px;color:#767A82;margin:-6px 0 10px;">
          วงประแสดงระยะเฝ้าระวังโดยประมาณ ~${radiusMeters} ม. ไม่ใช่ขอบเขตการปนเปื้อนที่วัดได้
        </div>

        <div class="forward-box">
          <div style="font-weight:600;font-size:12.5px;color:#141517;">ส่งต่อเรื่องเข้าช่องทางรัฐที่มีอยู่แล้ว</div>
          <div class="forward-btn-grid">
            <button class="fwd-btn fwd-traffy" id="fwdTraffyBtn">ส่งต่อ Traffy Fondue</button>
            <a class="fwd-btn fwd-1650" href="tel:1650">โทรสายด่วน คพ. 1650</a>
            <a class="fwd-btn" href="https://ecap.pcd.go.th" target="_blank" rel="noopener">เปิดระบบ ECAP คพ. ↗</a>
            <button class="fwd-btn" id="fwdPdfBtn">พิมพ์ชุดหลักฐาน PDF</button>
          </div>
        </div>

        <div style="background:#FFFFFF;border:1px solid #D0D1D6;border-left:3px solid ${sev.color};border-radius:10px;padding:10px 12px;font-size:12px;color:#46494F;">
          <strong style="color:#141517;">คำแนะนำสุขภาพสำหรับพื้นที่นี้</strong>
          <ul style="margin:5px 0 0;padding-left:16px;">
            ${tips.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}
          </ul>
        </div>

        <div style="margin-top:10px;text-align:right;font-size:12px;">
          <a href="#" id="detailGoSlappLink" style="color:#105666;font-weight:600;text-decoration:underline;text-underline-offset:3px;">ถูกกดดันหรือถูกฟ้อง? ดูช่องทางช่วยเหลือทางกฎหมาย →</a>
        </div>
      </div>
    </div>

    <div class="detail-footer-strip">
      <div>${escapeHtml(pin.id)} · ${escapeHtml(statusMeta.label)}</div>
      <div>${escapeHtml(pin.subdistrict)} · ${escapeHtml(pin.district)} · จ.${escapeHtml(pin.province)}</div>
    </div>
  `;

  backdrop.hidden = false;

  setTimeout(() => {
    if (detailMiniMapInstance) {
      detailMiniMapInstance.remove();
      detailMiniMapInstance = null;
    }
    const mapEl = document.getElementById('detailMiniMap');
    if (mapEl && window.L) {
      detailMiniMapInstance = L.map(mapEl, {
        center: [pin.lat, pin.lng],
        zoom: 13,
        zoomControl: false,
        attributionControl: false
      });
      L.tileLayer(MONO_TILE_URL, { maxZoom: 18 }).addTo(detailMiniMapInstance);
      L.circle([pin.lat, pin.lng], {
        radius: radiusMeters,
        color: sev.color,
        weight: 1.5,
        dashArray: '4,4',
        fillColor: sev.color,
        fillOpacity: 0.12
      }).addTo(detailMiniMapInstance);
      L.circleMarker([pin.lat, pin.lng], {
        radius: 7,
        fillColor: sev.color,
        color: '#FFFFFF',
        weight: 2,
        fillOpacity: 1
      }).addTo(detailMiniMapInstance);
    }
  }, 60);

  document.getElementById('detailConfirmBtn')?.addEventListener('click', () => {
    callbacks.onConfirmPin(pin.id);
    openPinDetailModal(pin, callbacks);
  });

  document.getElementById('detailFollowupPhoto')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const processed = await stripExifAndHash(file);
      callbacks.onAddFollowupPhoto(pin.id, processed);
      showToast('อัปโหลดภาพติดตามผลแล้ว (ลบ EXIF และสร้าง SHA-256 เรียบร้อย)');
      openPinDetailModal(pin, callbacks);
    } catch {
      showToast('ไม่สามารถประมวลผลไฟล์ภาพได้');
    }
  });

  document.getElementById('fwdTraffyBtn')?.addEventListener('click', () => {
    const msg = [
      `[ส่งต่อจาก ฟังหน่อย] รหัส ${pin.id}`,
      `ระดับ: ${sev.label} (${conf.label})`,
      `พื้นที่: ${pin.village} ${pin.subdistrict} ${pin.district} จ.${pin.province}`,
      `พิกัด: ${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)}`,
      `รายละเอียด: ${pin.findings}`,
      `SHA-256: ${pin.evidenceHash || '-'}`
    ].join('\n');

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(msg).catch(() => {});
    }
    callbacks.onMarkForwarded(pin.id);
    showToast('คัดลอกข้อความและพิกัดสำหรับ Traffy Fondue แล้ว กำลังเปิด LINE');
    window.open('https://page.line.me/traffyfondue', '_blank', 'noopener');
  });

  document.getElementById('fwdPdfBtn')?.addEventListener('click', () => {
    printEvidencePackage(pin);
  });

  document.getElementById('detailGoSlappLink')?.addEventListener('click', (e) => {
    e.preventDefault();
    backdrop.hidden = true;
    callbacks.onSwitchView('health');
  });
}

export function printEvidencePackage(pin) {
  const sev = getSeverityMeta(pin.severity);
  const conf = getConfidenceMeta(pin.confidence);
  const statusMeta = getStatusMeta(pin.status);
  const printEl = document.getElementById('printEvidenceContainer');
  if (!printEl) return;

  const nowTh = new Date().toLocaleString('th-TH', { dateStyle: 'long', timeStyle: 'short' });

  printEl.innerHTML = `
    <div style="font-family:'IBM Plex Sans Thai',sans-serif;max-width:760px;margin:0 auto;line-height:1.65;">
      <div style="text-align:center;border-bottom:2px solid #111;padding-bottom:10px;margin-bottom:16px;">
        <h2 style="margin:0;">ชุดหลักฐานและร่างหนังสือร้องเรียนเพื่อตรวจสอบพื้นที่ต้องสงสัยขยะอิเล็กทรอนิกส์</h2>
        <div style="font-size:13px;">ออกเอกสารโดยระบบ ฟังหน่อย (แจ้งปัญหาทั่วไทย) · วันที่พิมพ์เอกสาร: ${escapeHtml(nowTh)}</div>
      </div>

      <p><strong>เรื่อง:</strong> ขอให้เข้าตรวจสอบและเก็บตัวอย่างดิน/น้ำ บริเวณพื้นที่ต้องสงสัยกากขยะอิเล็กทรอนิกส์ (${escapeHtml(pin.subdistrict)} ${escapeHtml(pin.district)} จ.${escapeHtml(pin.province)})</p>
      <p><strong>เรียน:</strong> อุตสาหกรรมจังหวัด${escapeHtml(pin.province)} / นายอำเภอ${escapeHtml(pin.district.replace(/^อ\./, ''))} / ผู้อำนวยการสำนักงานสิ่งแวดล้อมและควบคุมมลพิษ</p>

      <table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:13px;">
        <tr><td style="border:1px solid #333;padding:7px;width:30%;"><strong>รหัสเรื่องอ้างอิง</strong></td><td style="border:1px solid #333;padding:7px;">${escapeHtml(pin.id)}</td></tr>
        <tr><td style="border:1px solid #333;padding:7px;"><strong>พื้นที่และพิกัด</strong></td><td style="border:1px solid #333;padding:7px;">${escapeHtml(pin.village)} ${escapeHtml(pin.subdistrict)} ${escapeHtml(pin.district)} จ.${escapeHtml(pin.province)} (พิกัด ${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)})</td></tr>
        <tr><td style="border:1px solid #333;padding:7px;"><strong>ระดับและป้ายความเชื่อมั่น</strong></td><td style="border:1px solid #333;padding:7px;">${escapeHtml(sev.label)} | ป้ายความเชื่อมั่น: ${escapeHtml(conf.label)}</td></tr>
        <tr><td style="border:1px solid #333;padding:7px;"><strong>สถานะปัจจุบัน</strong></td><td style="border:1px solid #333;padding:7px;">${escapeHtml(statusMeta.label)} (อัปเดตข้อมูลล่าสุด: ${escapeHtml(pin.lastUpdated)})</td></tr>
        <tr><td style="border:1px solid #333;padding:7px;"><strong>รายละเอียดและข้อสังเกต</strong></td><td style="border:1px solid #333;padding:7px;">${escapeHtml(pin.findings)}</td></tr>
        <tr><td style="border:1px solid #333;padding:7px;"><strong>แหล่งอ้างอิง</strong></td><td style="border:1px solid #333;padding:7px;">${escapeHtml(pin.sourceLabel)}</td></tr>
        <tr><td style="border:1px solid #333;padding:7px;"><strong>รหัสแฮชหลักฐาน (SHA-256)</strong></td><td style="border:1px solid #333;padding:7px;word-break:break-all;font-family:monospace;">${escapeHtml(pin.evidenceHash || '-')}</td></tr>
      </table>

      <p style="font-size:12.5px;background:#f5f5f5;padding:10px;border:1px solid #ccc;">
        <strong>หมายเหตุความถูกต้องและการคุ้มครองผู้แจ้ง:</strong> เอกสารฉบับนี้ไม่ระบุชื่อบุคคลหรือชื่อบริษัทเอกชน และระดับความเสี่ยงสีแดงระบุเป็น "แดง (สงสัย) รอตรวจดิน" จนกว่าหน่วยงานรัฐหรือห้องปฏิบัติการตามคู่มือกรมควบคุมมลพิษ (คพ.) จะเข้าเก็บตัวอย่างและยืนยันผลตรวจอย่างเป็นทางการ
      </p>

      <div style="margin-top:30px;text-align:right;">
        <div>ลงชื่อ ............................................................ ผู้ยื่นเรื่อง / ตัวแทนชุมชน</div>
        <div style="margin-top:8px;">(ไม่ระบุตัวตนผ่านแพลตฟอร์ม / หรือระบุชื่อเมื่อยื่นทางการผ่าน ECAP หรือ สนง.อุตสาหกรรมจังหวัด)</div>
      </div>
    </div>
  `;
  window.print();
}


const WATCH_PROV_ABBR = {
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

/**
 * Full-Page YouTube Watch-Style Issue View (#view-detail)
 */
export function renderWatchPage(pin, allPins, callbacks, relFilter = 'all') {
  const container = document.getElementById('watchViewContainer');
  if (!container) return;

  const sev = getSeverityMeta(pin.severity);
  const conf = getConfidenceMeta(pin.confidence);
  const statusMeta = getStatusMeta(pin.status);
  const stale = isPinStale(pin);
  const currentStepIdx = STATUS_STEPS.findIndex((s) => s.id === pin.status);
  const radiusMeters = pin.hasBurning ? sev.burningBufferMeters : sev.bufferMeters;
  const tips = getMiniHealthTips(pin.severity);
  const imgSrc = getPinPreviewImage(pin);
  const abbr = WATCH_PROV_ABBR[pin.province] || pin.province.slice(0, 2);

  const stepperHtml = STATUS_STEPS.map((st, idx) => {
    const cls = idx < currentStepIdx ? 'done' : idx === currentStepIdx ? 'current' : '';
    return `<span class="step-pill ${cls}">${idx + 1}. ${escapeHtml(st.label)}</span>`;
  }).join('<span style="color:#8CA66A;font-size:11px;">→</span>');

  // Build related pins list (same province first)
  let related = allPins.filter((p) => p.id !== pin.id);
  if (relFilter === 'same_prov') {
    related = related.filter((p) => p.province === pin.province);
  } else if (relFilter === 'red_suspected') {
    related = related.filter((p) => p.severity === 'red_suspected');
  } else if (relFilter === 'stale') {
    related = related.filter((p) => isPinStale(p));
  } else {
    related.sort((a, b) => (a.province === pin.province ? -1 : 1) - (b.province === pin.province ? -1 : 1));
  }
  const nextPin = related[0] || allPins.find((p) => p.id !== pin.id);

  const relListHtml = related.slice(0, 14).map((rp) => {
    const rSev = getSeverityMeta(rp.severity);
    const rImg = getPinPreviewImage(rp);
    return `
      <div class="yt-rel-item" data-watch-pin="${escapeHtml(rp.id)}">
        <div class="yt-rel-thumb">
          <img src="${rImg}" alt="${escapeHtml(rp.subdistrict)}" loading="lazy" />
          <span class="yt-rel-code">${escapeHtml(rp.id)}</span>
        </div>
        <div class="yt-rel-info">
          <div class="yt-rel-title">${escapeHtml(rp.subdistrict)} ${escapeHtml(rp.district)} จ.${escapeHtml(rp.province)}</div>
          <div class="yt-rel-meta">
            <span style="color:${rSev.color};font-weight:600;">● ${escapeHtml(rSev.shortLabel)}</span> · ${escapeHtml(rp.sourceLabel)}<br/>
            ฉันก็เห็น ${rp.confirmations || 0} · ดู ${rp.views || 0} ครั้ง
          </div>
        </div>
      </div>
    `;
  }).join('');

  container.innerHTML = `
    <div class="yt-watch-grid">
      <!-- LEFT PRIMARY COLUMN (68%) -->
      <div class="yt-watch-primary">
        <div class="yt-watch-backbar">
          <button class="yt-back-btn" id="watchBackBtn">← กลับไปหน้ารวมปัญหา</button>
          <button class="yt-back-btn" id="watchJumpMapBtn">ดูจุดนี้บนแผนที่เต็มจอ ↗</button>
        </div>

        <!-- 16:9 Primary Player Stage (Interactive Map / Evidence Photos Switcher) -->
        <div class="yt-watch-stage">
          <div class="yt-stage-tabs">
            <button class="yt-stage-tab active" data-stage="map">แผนที่พิกัด + วงเฝ้าระวัง (~${radiusMeters} ม.)</button>
            <button class="yt-stage-tab" data-stage="photos">ภาพหลักฐาน (ก่อน / หลัง)</button>
          </div>
          <div id="watchStageMap" class="yt-stage-pane"></div>
          <div id="watchStagePhotos" class="yt-stage-pane" hidden>
            <div class="yt-stage-photo-grid">
              <div class="yt-stage-photo-box">
                <img src="${imgSrc}" alt="ภาพหลักฐานพื้นที่" />
                <span class="yt-stage-photo-cap">ก่อนแก้ไข / หลักฐานพื้นที่ (ลบ EXIF แล้ว)</span>
              </div>
              <div class="yt-stage-photo-box" style="background:#DAE6C1;color:#2E6B4F;flex-direction:column;padding:18px;text-align:center;">
                ${
                  pin.status === 'cleaned' && pin.photoAfter
                    ? `<img src="${pin.photoAfter}" alt="ภาพหลังเก็บกวาด" />`
                    : `<strong style="font-size:17px;">${pin.status === 'cleaned' ? 'เก็บกวาดแล้ว' : 'รอการเก็บกวาด'}</strong>
                       <span style="font-size:13.5px;margin-top:6px;">ต้องมีภาพยืนยันก่อนและหลังจึงจะปิดงานได้</span>`
                }
                <span class="yt-stage-photo-cap">หลังเก็บกวาด</span>
              </div>
            </div>
          </div>
        </div>

        <!-- Bold Title -->
        <h1 class="yt-watch-title">${escapeHtml(pin.subdistrict)} ${escapeHtml(pin.district)} จ.${escapeHtml(pin.province)} — ${escapeHtml(pin.village)}</h1>

        <!-- YouTube Action Row -->
        <div class="yt-watch-action-row">
          <div class="yt-watch-channel">
            <div class="yt-avatar" style="background:${sev.color};width:42px;height:42px;font-size:15px;">${escapeHtml(abbr)}</div>
            <div class="yt-watch-ch-meta">
              <strong>จ.${escapeHtml(pin.province)} · ${escapeHtml(pin.district)}</strong>
              <span>แหล่งอ้างอิง: ${escapeHtml(pin.sourceLabel)}</span>
            </div>
            <button class="yt-watch-primary-cta" id="watchTraffyBtn">ส่งต่อ Traffy</button>
          </div>

          <div class="yt-watch-pills">
            <button class="yt-action-pill" id="watchConfirmBtn">ฉันก็เห็น (${pin.confirmations || 0})</button>
            <a class="yt-action-pill pill-rosy" href="tel:1650">โทร 1650</a>
            <a class="yt-action-pill" href="https://ecap.pcd.go.th" target="_blank" rel="noopener">ECAP ↗</a>
            <button class="yt-action-pill" id="watchPdfBtn">พิมพ์ PDF</button>
            <label class="yt-action-pill">
              + เพิ่มรูป
              <input type="file" id="watchFollowupPhoto" accept="image/*" style="display:none;" />
            </label>
          </div>
        </div>

        <!-- YouTube Description & Evidence Panel -->
        <div class="yt-watch-desc-box">
          <div class="yt-watch-stats-bar">
            <span>ดู ${pin.views || 0} ครั้ง</span>
            <span>·</span>
            <span>${escapeHtml(pin.dateLabel)}</span>
            <span class="sev-badge ${pin.severity === 'red_suspected' ? 'is-red' : ''}">${escapeHtml(sev.label)}</span>
            <span class="conf-badge">${escapeHtml(conf.label)}</span>
            <span class="status-badge">${escapeHtml(statusMeta.label)}</span>
            ${stale ? '<span class="sev-badge is-stale">? ไม่อัปเดตเกิน 3 เดือน</span>' : ''}
          </div>

          <div class="status-stepper">${stepperHtml}</div>

          <p style="margin:0;font-size:16px;color:#1F4A36;line-height:1.65;">${highlightImportantText(pin.findings)}</p>

          <div class="pin-chips-row">
            ${pin.hasFreeSoil ? '<span class="mini-chip warn-chip">ดิน/ปุ๋ย/ขี้ไก่ต้องสงสัย</span>' : ''}
            ${pin.hasWireScraps ? '<span class="mini-chip">เศษสายไฟ/แผงวงจร</span>' : ''}
            ${pin.hasBurning ? '<span class="mini-chip warn-chip">มีการเผา (ขยายวงเฝ้าระวัง)</span>' : ''}
            ${(pin.nearbyFeatures || []).map((f) => `<span class="mini-chip">${escapeHtml(f)}</span>`).join('')}
          </div>

          ${
            pin.severity === 'red_suspected'
              ? `<div style="background:#FFFFFF;border:1px solid #A9C284;border-left:4px solid #A96A66;border-radius:9px;padding:10px 13px;font-size:14px;color:#315946;">
                  <strong style="color:#6E4A46;">คำชี้แจงหมุดแดง (Anti-SLAPP):</strong> แสดงสถานะเป็น "แดง (สงสัย) รอตรวจดิน" เสมอจนกว่าจะมีผลแล็บจาก คพ. หรือ NGO เผยแพร่ และไม่ระบุชื่อบริษัทเอกชนบนหน้าสาธารณะ
                </div>`
              : ''
          }

          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;">
            <div style="background:#FFFFFF;border:1px solid #A9C284;border-left:4px solid ${sev.color};border-radius:10px;padding:12px 14px;font-size:14px;color:#315946;">
              <strong style="color:#1F4A36;">คำแนะนำสุขภาพสำหรับจุดนี้</strong>
              <ul style="margin:6px 0 0;padding-left:18px;">
                ${tips.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}
              </ul>
            </div>

            <div class="evidence-integrity-box" style="margin-top:0;">
              <strong>บันทึกความน่าเชื่อถือหลักฐาน</strong><br/>
              รหัส: <code>${escapeHtml(pin.id)}</code> · อัปเดต: <code>${escapeHtml(pin.lastUpdated)}</code><br/>
              พิกัด: <code>${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)}</code> ${pin.isFuzzed ? '(ปัดพิกัดแล้ว)' : '(ระดับพื้นที่)'}<br/>
              EXIF: ลบออกแล้ว · SHA-256:<br/><code>${escapeHtml(pin.evidenceHash || '-')}</code>
            </div>
          </div>

          <div style="text-align:right;font-size:14px;">
            <a href="#" id="watchGoSlappLink" style="color:#105666;font-weight:600;text-decoration:underline;text-underline-offset:3px;">ถูกกดดันหรือถูกฟ้อง? ดูช่องทางช่วยเหลือทางกฎหมาย (Anti-SLAPP) →</a>
          </div>
        </div>
      </div>

      <!-- RIGHT SECONDARY COLUMN: UP NEXT & RELATED ISSUES -->
      <aside class="yt-watch-secondary">
        ${
          nextPin
            ? `<div class="yt-upnext-box" data-watch-pin="${escapeHtml(nextPin.id)}">
                <div class="yt-upnext-label">ถัดไปในพื้นที่ใกล้เคียง · กดเพื่อดูต่อ</div>
                <div class="yt-upnext-title">${escapeHtml(nextPin.subdistrict)} ${escapeHtml(nextPin.district)} จ.${escapeHtml(nextPin.province)} (${escapeHtml(nextPin.id)})</div>
              </div>`
            : ''
        }

        <div class="yt-rel-chips">
          <button class="yt-chip ${relFilter === 'all' ? 'active' : ''}" data-rel-filter="all">ทั้งหมด</button>
          <button class="yt-chip ${relFilter === 'same_prov' ? 'active' : ''}" data-rel-filter="same_prov">จ.${escapeHtml(pin.province)}</button>
          <button class="yt-chip ${relFilter === 'red_suspected' ? 'active' : ''}" data-rel-filter="red_suspected">แดง (สงสัย)</button>
          <button class="yt-chip ${relFilter === 'stale' ? 'active' : ''}" data-rel-filter="stale">&gt;3 เดือน</button>
        </div>

        <div class="yt-rel-list">${relListHtml || '<div style="padding:16px;color:#4D6243;">ไม่มีจุดอื่นในตัวกรองนี้</div>'}</div>
      </aside>
    </div>
  `;

  // Initialize interactive Leaflet map in the 16:9 stage
  setTimeout(() => {
    if (watchMapInstance) {
      watchMapInstance.remove();
      watchMapInstance = null;
    }
    const mapEl = document.getElementById('watchStageMap');
    if (mapEl && window.L) {
      watchMapInstance = L.map(mapEl, {
        center: [pin.lat, pin.lng],
        zoom: 13,
        zoomControl: false
      });
      L.control.zoom({ position: 'bottomright' }).addTo(watchMapInstance);
      L.tileLayer(MONO_TILE_URL, { maxZoom: 18 }).addTo(watchMapInstance);
      L.circle([pin.lat, pin.lng], {
        radius: radiusMeters,
        color: sev.color,
        weight: 2,
        dashArray: '5,5',
        fillColor: sev.color,
        fillOpacity: 0.14
      }).addTo(watchMapInstance);
      L.circleMarker([pin.lat, pin.lng], {
        radius: 9,
        fillColor: sev.color,
        color: '#FFFFFF',
        weight: 2.5,
        fillOpacity: 1
      })
        .bindTooltip(`${pin.subdistrict} ${pin.district} จ.${pin.province}`)
        .addTo(watchMapInstance);
    }
  }, 60);

  // Stage switcher (Map <-> Evidence Photos)
  container.querySelectorAll('.yt-stage-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      container.querySelectorAll('.yt-stage-tab').forEach((b) => b.classList.remove('active'));
      tab.classList.add('active');
      const isMap = tab.dataset.stage === 'map';
      document.getElementById('watchStageMap').hidden = !isMap;
      document.getElementById('watchStagePhotos').hidden = isMap;
      if (isMap && watchMapInstance) setTimeout(() => watchMapInstance.invalidateSize(), 60);
    });
  });

  // Wire actions
  document.getElementById('watchBackBtn')?.addEventListener('click', () => callbacks.onSwitchView('feed'));
  document.getElementById('watchJumpMapBtn')?.addEventListener('click', () => callbacks.onJumpToMainMap(pin));
  document.getElementById('watchConfirmBtn')?.addEventListener('click', () => {
    callbacks.onConfirmPin(pin.id);
    renderWatchPage(pin, allPins, callbacks, relFilter);
  });
  document.getElementById('watchPdfBtn')?.addEventListener('click', () => printEvidencePackage(pin));
  document.getElementById('watchTraffyBtn')?.addEventListener('click', () => {
    const msg = [
      `[ส่งต่อจาก ฟังหน่อย] รหัส ${pin.id}`,
      `ระดับ: ${sev.label} (${conf.label})`,
      `พื้นที่: ${pin.village} ${pin.subdistrict} ${pin.district} จ.${pin.province}`,
      `พิกัด: ${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)}`,
      `รายละเอียด: ${pin.findings}`,
      `SHA-256: ${pin.evidenceHash || '-'}`
    ].join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(msg).catch(() => {});
    }
    callbacks.onMarkForwarded(pin.id);
    showToast('คัดลอกข้อความและพิกัดสำหรับ Traffy Fondue แล้ว กำลังเปิด LINE');
    window.open('https://page.line.me/traffyfondue', '_blank', 'noopener');
  });
  document.getElementById('watchFollowupPhoto')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const processed = await stripExifAndHash(file);
      callbacks.onAddFollowupPhoto(pin.id, processed);
      showToast('อัปโหลดภาพติดตามผลแล้ว (ลบ EXIF และสร้าง SHA-256 เรียบร้อย)');
      renderWatchPage(pin, allPins, callbacks, relFilter);
    } catch {
      showToast('ไม่สามารถประมวลผลไฟล์ภาพได้');
    }
  });
  document.getElementById('watchGoSlappLink')?.addEventListener('click', (e) => {
    e.preventDefault();
    callbacks.onSwitchView('health');
  });

  // Related filter chips & click to switch watch item
  container.querySelectorAll('[data-rel-filter]').forEach((btn) => {
    btn.addEventListener('click', () => renderWatchPage(pin, allPins, callbacks, btn.dataset.relFilter));
  });
  container.querySelectorAll('[data-watch-pin]').forEach((el) => {
    el.addEventListener('click', () => callbacks.onOpenWatchPin(el.dataset.watchPin));
  });
}
