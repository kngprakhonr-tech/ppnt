/**
 * Utility helpers: staleness check, XSS escaping, EXIF stripping + SHA-256 hashing,
 * Anti-SLAPP business-name detection, GPS distance check, coordinate fuzzing, and Open Data export.
 */

import { SEVERITY_META, CONFIDENCE_META, STATUS_STEPS } from '../data/seedData.js?v=5';

// Reference date matching the Dec 2026 report context
export const REFERENCE_DATE = new Date('2026-12-07T15:40:00+07:00');

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Safely highlight critical numbers, toxic metals, and red-flag phrases inside already-escaped text.
 */
export function highlightImportantText(rawText) {
  let html = escapeHtml(rawText);
  // Highlight critical toxic measurements & large tonnage figures
  html = html.replace(
    /((?:≥|&gt;|~)?[\d,]+(?:\.\d+)?\s*(?:ppm|mg\/kg|mg\/L|µg\/dL|ตัน|เท่า|ไร่|เมตร|ล้านบาท))/g,
    '<mark class="hl-num">$1</mark>'
  );
  // Highlight key red-flag phrases from the report
  html = html.replace(
    /(ขี้ไก่ผสมกากอุตสาหกรรม|ดินปนเศษสายไฟบดละเอียด|ดินแจกฟรี|ยังไม่ได้เก็บกวาด|หลุมขุดฝังกลบ|บ่อฝังกลบไม่ได้มาตรฐาน|สายไฟฝังดิน|ปิดไม่มีกำหนด|เกินมาตรฐาน)/g,
    '<mark class="hl-key">$1</mark>'
  );
  return html;
}

export function isPinStale(pin) {
  if (!pin || !pin.lastUpdated) return true;
  if (pin.status === 'cleaned') return false;
  const updated = new Date(pin.lastUpdated);
  if (Number.isNaN(updated.getTime())) return true;
  const diffDays = (REFERENCE_DATE.getTime() - updated.getTime()) / (1000 * 60 * 60 * 24);
  return diffDays > 90;
}

export function getStatusMeta(statusId) {
  return STATUS_STEPS.find((s) => s.id === statusId) || STATUS_STEPS[0];
}

export function getSeverityMeta(severityId) {
  return SEVERITY_META[severityId] || SEVERITY_META.yellow;
}

export function getConfidenceMeta(confId) {
  return CONFIDENCE_META[confId] || CONFIDENCE_META.citizen_unverified;
}

/**
 * Return real uploaded photo if available, otherwise a crisp bespoke SVG field illustration
 * matched to the pin's type (free soil/chicken manure, burning, water watch, e-waste pile, cleaned).
 */
export function getPinPreviewImage(pin) {
  if (pin && pin.photoWide) return pin.photoWide;

  let svg = '';
  if (pin.severity === 'water_watch') {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120">
      <rect width="200" height="120" fill="#D6F3F6"/>
      <rect y="58" width="200" height="62" fill="#1F7A8C"/>
      <path d="M0 68 Q25 60 50 68 T100 68 T150 68 T200 68" fill="none" stroke="#A8DEE3" stroke-width="3" opacity="0.8"/>
      <path d="M0 86 Q30 78 60 86 T120 86 T180 86 T220 86" fill="none" stroke="#6EC2CD" stroke-width="2.5" opacity="0.7"/>
      <rect x="26" y="42" width="44" height="20" rx="3" fill="#839958" stroke="#2E6B4F" stroke-width="2"/>
      <rect x="78" y="42" width="44" height="20" rx="3" fill="#839958" stroke="#2E6B4F" stroke-width="2"/>
      <circle cx="158" cy="34" r="14" fill="#105666" opacity="0.18"/>
      <path d="M158 22 C158 22 149 34 149 39 a9 9 0 0 0 18 0 C167 34 158 22 158 22Z" fill="#105666"/>
    </svg>`;
  } else if (pin.hasBurning) {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120">
      <rect width="200" height="120" fill="#E9E4D8"/>
      <path d="M95 58 C88 40 112 36 105 18 C120 26 124 44 114 58 Z" fill="#6E4A46" opacity="0.45"/>
      <path d="M72 62 C64 46 84 40 78 24 C92 32 94 48 86 62 Z" fill="#8F5B56" opacity="0.35"/>
      <path d="M20 120 Q65 62 110 72 Q155 62 188 120 Z" fill="#4E3A36"/>
      <path d="M88 76 C84 62 98 54 100 44 C108 54 114 64 106 76 Z" fill="#C67F7A"/>
      <path d="M46 104 Q70 92 94 102 T146 98" fill="none" stroke="#D3968C" stroke-width="2.5"/>
    </svg>`;
  } else if (pin.severity === 'red_suspected' || pin.hasFreeSoil) {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120">
      <rect width="200" height="120" fill="#E5EED5"/>
      <rect y="74" width="200" height="46" fill="#C8D9A6"/>
      <path d="M18 96 Q68 38 118 54 Q156 46 186 96 Z" fill="#6E4A46"/>
      <path d="M36 96 Q84 54 134 68 Q162 66 176 96 Z" fill="#8F5B56"/>
      <rect x="64" y="72" width="14" height="9" rx="1.5" fill="#2E6B4F" transform="rotate(-14 64 72)"/>
      <rect x="116" y="76" width="16" height="8" rx="1.5" fill="#1F7A8C" transform="rotate(12 116 76)"/>
      <path d="M84 84 Q96 76 108 86" fill="none" stroke="#F2F6E9" stroke-width="2.2"/>
      <circle cx="96" cy="66" r="3" fill="#D3968C"/>
      <circle cx="138" cy="84" r="2.8" fill="#D3968C"/>
    </svg>`;
  } else if (pin.severity === 'green' || pin.status === 'cleaned') {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120">
      <rect width="200" height="120" fill="#E5EED5"/>
      <path d="M0 84 Q55 72 110 82 T200 78 L200 120 L0 120 Z" fill="#839958"/>
      <circle cx="62" cy="54" r="22" fill="#2E6B4F"/>
      <rect x="59" y="68" width="6" height="20" fill="#6E4A46"/>
      <circle cx="136" cy="58" r="17" fill="#6B8A45"/>
      <rect x="133" y="70" width="5" height="16" fill="#6E4A46"/>
    </svg>`;
  } else {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120">
      <rect width="200" height="120" fill="#EAE6D7"/>
      <rect y="80" width="200" height="40" fill="#D4C5A3"/>
      <rect x="28" y="48" width="52" height="36" rx="4" fill="#2E6B4F" stroke="#1F4A36" stroke-width="2"/>
      <rect x="35" y="55" width="38" height="22" rx="2" fill="#DAE6C1"/>
      <rect x="86" y="38" width="46" height="46" rx="4" fill="#839958" stroke="#2E6B4F" stroke-width="2"/>
      <circle cx="109" cy="56" r="9" fill="#F2F6E9" opacity="0.85"/>
      <rect x="138" y="54" width="38" height="30" rx="3" fill="#A96A66" stroke="#6E4A46" stroke-width="2"/>
      <path d="M40 94 Q75 84 108 94 T172 90" fill="none" stroke="#4D6243" stroke-width="2.5"/>
    </svg>`;
  }
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

/**
 * Detect potential business / company identifiers to trigger Anti-SLAPP moderation hold.
 */
export function detectBusinessName(text) {
  if (!text) return false;
  const patterns = [
    /บริษัท/i,
    /บจก\.?/i,
    /หจก\.?/i,
    /จำกัด/i,
    /มหาชน/i,
    /\bco\.?,?\s*ltd/i,
    /\bcorp\b/i,
    /\binc\.?\b/i,
    /\bmetal\b/i,
    /\bsteel\b/i,
    /\brecycle\b/i,
    /โรงงาน\s*[A-Za-zก-๙]{2,}/i
  ];
  return patterns.some((rx) => rx.test(text));
}

/**
 * Fuzz coordinates ~150 meters to protect reporter home privacy.
 */
export function fuzzCoordinates(lat, lng, meters = 150) {
  const angle = Math.random() * Math.PI * 2;
  const dLat = (meters * Math.cos(angle)) / 111320;
  const dLng = (meters * Math.sin(angle)) / (111320 * Math.cos((lat * Math.PI) / 180));
  return {
    lat: Number((lat + dLat).toFixed(5)),
    lng: Number((lng + dLng).toFixed(5))
  };
}

/**
 * Haversine distance in km between two WGS84 coordinates.
 */
export function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Strip EXIF metadata client-side via <canvas> redraw and calculate SHA-256 hash of clean JPEG bytes.
 */
export async function stripExifAndHash(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์ภาพได้'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('ไฟล์ไม่ใช่รูปภาพที่รองรับ'));
      img.onload = async () => {
        try {
          const maxDim = 960;
          let w = img.width;
          let h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w >= h) {
              h = Math.round((h * maxDim) / w);
              w = maxDim;
            } else {
              w = Math.round((w * maxDim) / h);
              h = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);

          // Redrawing on canvas strips all EXIF / GPS / camera serial tags
          const dataUrl = canvas.toDataURL('image/jpeg', 0.82);

          // Compute SHA-256 hash of the stripped output
          let hashHex = 'sha256-fallback-' + Date.now().toString(16);
          if (window.crypto && window.crypto.subtle) {
            const bytes = new TextEncoder().encode(dataUrl);
            const digest = await window.crypto.subtle.digest('SHA-256', bytes);
            hashHex = Array.from(new Uint8Array(digest))
              .map((b) => b.toString(16).padStart(2, '0'))
              .join('');
          }

          resolve({
            dataUrl,
            hash: hashHex,
            width: w,
            height: h,
            exifStripped: true
          });
        } catch (err) {
          reject(err);
        }
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

export function showToast(message) {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className = 'toast-item';
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, 3400);
}

/**
 * Sanitize pins strictly for public Open Data export (removes adminCompanyRef & private data).
 */
function sanitizeForPublicExport(pins) {
  return pins.map((p) => ({
    id: p.id,
    province: p.province,
    district: p.district,
    subdistrict: p.subdistrict,
    location_label: p.village,
    lat: p.lat,
    lng: p.lng,
    severity_public_label: getSeverityMeta(p.severity).label,
    confidence: p.confidence,
    status: getStatusMeta(p.status).label,
    date_label: p.dateLabel,
    last_updated: p.lastUpdated,
    is_stale_over_3_months: isPinStale(p),
    findings: p.findings,
    source: p.sourceLabel,
    has_burning: Boolean(p.hasBurning),
    has_free_soil_flag: Boolean(p.hasFreeSoil),
    confirmations: p.confirmations || 0,
    evidence_sha256: p.evidenceHash || ''
  }));
}

export function exportOpenDataCsv(pins) {
  const rows = sanitizeForPublicExport(pins);
  if (!rows.length) return;
  const headers = Object.keys(rows[0]);
  const csvLines = [
    headers.join(','),
    ...rows.map((r) =>
      headers
        .map((h) => `"${String(r[h] ?? '').replace(/"/g, '""')}"`)
        .join(',')
    )
  ];
  const blob = new Blob(['\uFEFF' + csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(blob, 'ewaste-watch-thailand-opendata.csv');
}

export function exportOpenDataJson(pins) {
  const payload = {
    generated_at: new Date().toISOString(),
    disclaimer:
      'ทุกหมุดสีแดงเป็นสถานะ "แดง (สงสัย) รอตรวจดิน" จนกว่าจะมีผลแล็บทางการ ห้ามระบุชื่อบริษัทบนข้อมูลสาธารณะ ข้อมูลมีความเอนเอียงไปทาง 5 จังหวัดภาคตะวันออกตามขอบเขตการปราบปรามปี 2026',
    total: pins.length,
    records: sanitizeForPublicExport(pins)
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8;' });
  triggerDownload(blob, 'ewaste-watch-thailand-opendata.json');
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
