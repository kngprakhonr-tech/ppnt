/**
 * Secondary Views Renderer — Clean Monochrome Minimalism (Zero Emojis)
 * 1. Province Severity Ranking, 6-Criteria Matrix, Conflicting Data (A vs B), Eastern vs Isan Corridors
 * 2. Health Advice Cards & Anti-SLAPP Protection Hub
 * 3. Admin Moderation Dashboard
 */

import {
  PROVINCE_RANKINGS,
  CONFLICTING_DATA,
  UNVERIFIED_CLAIMS,
  EXCLUDED_PINS_NOTE,
  SEVERITY_META,
  CONFIDENCE_META,
  STATUS_STEPS
} from '../data/seedData.js?v=5';
import { escapeHtml, isPinStale } from './utils.js?v=5';

export function renderRankingContent(activeTab, onFilterProvince) {
  const container = document.getElementById('rankingContent');
  if (!container) return;

  if (activeTab === 'provinces') {
    const cardsHtml = PROVINCE_RANKINGS.map((row) => {
      const rankClass =
        row.rank === 1 ? 'rank-1' : row.rank === 2 ? 'rank-2' : row.rank === 3 ? 'rank-3' : '';
      const canJump = typeof row.rank === 'number' && row.rank <= 8;
      return `
        <div class="rank-card ${rankClass}">
          <div class="rank-medal">${row.rank === '—' ? '—' : String(row.rank).padStart(2, '0')}</div>
          <div class="rank-main">
            <div class="rank-top-row">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="rank-province-name">${escapeHtml(row.province)}</span>
                <span class="sev-badge">ระดับเด่น: ${escapeHtml(row.dominantLevel)}</span>
              </div>
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="conf-badge">ความเชื่อมั่น: ${escapeHtml(row.confidence)}</span>
                ${
                  canJump
                    ? `<button class="btn-card-map jump-prov-btn" data-province="${escapeHtml(row.province)}">ดูบนแผนที่ ↗</button>`
                    : ''
                }
              </div>
            </div>
            <div class="rank-pills">
              <span class="mini-chip">พื้นที่หลัก: ${escapeHtml(row.areas)}</span>
              <span class="mini-chip">ปริมาณตัน: ${escapeHtml(row.tonnage)}</span>
              <span class="mini-chip">จุดทางการ: ${escapeHtml(row.officialPoints)}</span>
            </div>
            <p style="margin:6px 0;font-size:13px;color:#46494F;">${escapeHtml(row.evidence)}</p>
            <div style="font-size:11.8px;color:#767A82;">แหล่งอ้างอิง: ${escapeHtml(row.sources)}</div>
          </div>
        </div>
      `;
    }).join('');

    container.innerHTML = `
      <div style="margin-bottom:14px;">
        <h2 style="margin:0 0 4px;color:#141517;font-size:18px;">อันดับความรุนแรงวิกฤตขยะอิเล็กทรอนิกส์รายจังหวัด (ณ ธ.ค. 2026)</h2>
        <p style="margin:0;font-size:12.8px;color:#767A82;">
          จัดลำดับด้วยน้ำหนักเชิงคุณภาพ 6 เกณฑ์ โดยให้น้ำหนักกรณีแดงที่รัฐยืนยันมากที่สุด · หมายเหตุ: หากให้น้ำหนักเกณฑ์ "แดง" มากกว่าจำนวนจุด สระแก้วจะขยับขึ้นอันดับ 3 แทนชลบุรี
        </p>
      </div>
      ${cardsHtml}
    `;

    container.querySelectorAll('.jump-prov-btn').forEach((btn) => {
      btn.addEventListener('click', () => onFilterProvince(btn.dataset.province));
    });
    return;
  }

  if (activeTab === 'matrix') {
    const top7 = PROVINCE_RANKINGS.slice(0, 7);
    container.innerHTML = `
      <h2 style="margin:0 0 6px;color:#141517;font-size:18px;">ตารางเกณฑ์จัดอันดับความรุนแรง 6 มิติ</h2>
      <p style="margin:0 0 14px;font-size:12.8px;color:#767A82;">
        ● มีหลักฐานชัด · ◐ มีบางส่วนหรือเป็น news snippet · ○ ไม่พบ
      </p>
      <div class="data-table-wrap">
        <table class="clean-table">
          <thead>
            <tr>
              <th>เกณฑ์จัดอันดับ (เรียงตามน้ำหนัก)</th>
              ${top7.map((p) => `<th>${String(p.rank).padStart(2, '0')} ${escapeHtml(p.province)}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>1. แดงยืนยันโดยรัฐ (น้ำหนักสูงสุด)</strong></td>
              ${top7.map((p) => `<td><strong>${p.criteria.redConfirmed.mark}</strong> <small>(${escapeHtml(p.criteria.redConfirmed.note)})</small></td>`).join('')}
            </tr>
            <tr>
              <td><strong>2. ปริมาณตันที่พบหรือฝังกลบ</strong></td>
              ${top7.map((p) => `<td>${escapeHtml(p.tonnage)}</td>`).join('')}
            </tr>
            <tr>
              <td><strong>3. จำนวนจุดทิ้งที่หน่วยงานรัฐนับ</strong></td>
              ${top7.map((p) => `<td>${escapeHtml(p.officialPoints)}</td>`).join('')}
            </tr>
            <tr>
              <td><strong>4. ข้อมูลการปนเปื้อนที่มีค่าตรวจวัด</strong></td>
              ${top7.map((p) => `<td><strong>${p.criteria.contamination.mark}</strong> <small>(${escapeHtml(p.criteria.contamination.note)})</small></td>`).join('')}
            </tr>
            <tr>
              <td><strong>5. ความเป็นปัจจุบัน / ยังดำเนินอยู่ ธ.ค. 2026</strong></td>
              ${top7.map((p) => `<td><strong>${p.criteria.ongoing2026.mark}</strong> <small>(${escapeHtml(p.criteria.ongoing2026.note)})</small></td>`).join('')}
            </tr>
            <tr>
              <td><strong>6. การถูกกำหนดเป็นพื้นที่เป้าหมายทางการ</strong></td>
              ${top7.map((p) => `<td><strong>${p.criteria.officialTarget.mark}</strong> <small>(${escapeHtml(p.criteria.officialTarget.note)})</small></td>`).join('')}
            </tr>
          </tbody>
        </table>
      </div>
    `;
    return;
  }

  if (activeTab === 'conflicts') {
    const rowsHtml = CONFLICTING_DATA.map(
      (c) => `
      <tr>
        <td><strong>${escapeHtml(c.topic)}</strong></td>
        <td>${escapeHtml(c.valueA)}</td>
        <td style="background:#FAFAF8;">${escapeHtml(c.valueB)}</td>
        <td style="color:#46494F;">${escapeHtml(c.note)}</td>
      </tr>
    `
    ).join('');

    const unverifiedHtml = UNVERIFIED_CLAIMS.map(
      (u) => `
      <div style="background:#FFFFFF;border:1px solid #D4C5A3;border-left:3px solid #A96A66;border-radius:9px;padding:12px 14px;margin-bottom:9px;">
        <strong style="color:#2E6B4F;font-size:13.2px;">${escapeHtml(u.title)}</strong>
        <p style="margin:4px 0 0;font-size:12.8px;color:#2D4A3E;">${escapeHtml(u.detail)}</p>
      </div>
    `
    ).join('');

    container.innerHTML = `
      <h2 style="margin:0 0 6px;color:#141517;font-size:18px;">ตารางเปรียบเทียบตัวเลขขัดแย้ง (ค่า A เทียบค่า B)</h2>
      <p style="margin:0 0 14px;font-size:12.8px;color:#767A82;">
        แสดงตัวเลขจากทั้งสองแหล่งควบคู่กันเมื่อมีนิยาม ช่วงเวลา หรือหน่วยวัดต่างกัน เพื่อความโปร่งใสในการตรวจสอบ
      </p>
      <div class="data-table-wrap" style="margin-bottom:22px;">
        <table class="clean-table">
          <thead>
            <tr>
              <th style="width:22%;">ประเด็น</th>
              <th style="width:25%;">ค่า A (ชุดหลัก / ทางการ)</th>
              <th style="width:25%;">ค่า B (อีกแหล่ง / เครือข่าย / snippet)</th>
              <th>หมายเหตุ</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>

      <h3 style="margin:0 0 10px;color:#141517;font-size:15px;">ข้อกล่าวอ้างที่ยังไม่ยืนยัน (ไม่แสดงเป็นข้อเท็จจริงบนแผนที่)</h3>
      ${unverifiedHtml}

      <div style="background:#ECECE9;border:1px solid #D0D1D6;border-radius:10px;padding:14px 16px;margin-top:14px;">
        <strong style="color:#141517;font-size:13px;">หมายเหตุการคัดกรองและการแก้ไขพิกัดตั้งต้น</strong>
        <ul style="margin:8px 0 0;padding-left:18px;font-size:12.8px;color:#46494F;display:flex;flex-direction:column;gap:5px;">
          ${EXCLUDED_PINS_NOTE.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}
        </ul>
      </div>
    `;
    return;
  }

  if (activeTab === 'corridors') {
    container.innerHTML = `
      <h2 style="margin:0 0 12px;color:#141517;font-size:18px;">เปรียบเทียบ 2 รูปแบบวิกฤต: ห่วงโซ่ตะวันออกเทียบชุมชนถอดแยกอีสาน</h2>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:14px;">
        <div style="border:1px solid #D4C5A3;border-top:4px solid #A96A66;border-radius:11px;padding:16px;background:#FFFFFF;">
          <span class="sev-badge">รูปแบบที่ 1 · เครือข่ายโรงงานลักลอบทิ้ง</span>
          <h3 style="margin:10px 0 8px;color:#141517;font-size:15.5px;">ห่วงโซ่ตะวันออก (ฉะเชิงเทรา → ชลบุรี → ปราจีนบุรี / สระแก้ว / สระบุรี)</h3>
          <ul style="margin:0;padding-left:18px;font-size:13px;color:#46494F;display:flex;flex-direction:column;gap:7px;">
            <li><strong>ต้นทางฉะเชิงเทรา:</strong> แหล่งโรงงานประเภท 105/106 และหลุมฝังกลบ ~68,000 ตัน (47,399 ตัน อ.แปลงยาว + 20,974 ตัน อ.พนมสารคาม) GPS รถพ่วงที่ถูกจับในปราจีนบุรีและสระแก้วย้อนรอยกลับถึง ต.เขาหินซ้อน</li>
            <li><strong>ประตูนำเข้าชลบุรี:</strong> จุดทิ้งมากสุด 20 จุดในภาคตะวันออก และพบการสำแดงเท็จแผงวงจร 202.89 ตันที่ท่าเรือแหลมฉบัง</li>
            <li><strong>ปลายทางปราจีนบุรีและสระแก้ว:</strong> รูปแบบ "แดง" ที่ทำซ้ำได้ คือดึงโลหะออก บดเศษที่เหลือ ผสมขี้ไก่หรือดิน แล้วแจกเป็น "ปุ๋ย/ดินฟรี" (พบทองแดง 107,000 ppm ที่ ต.เขาไม้แก้ว อ.กบินทร์บุรี)</li>
            <li><strong>ภาพรวมโรงงาน 105/106:</strong> ทั่วประเทศ 3,049 แห่ง เกิน 1,500 แห่งอยู่ใน 5 จังหวัด (ชลบุรี ระยอง ฉะเชิงเทรา ปราจีนบุรี สมุทรปราการ) ตรวจแล้ว 752 แห่ง พบผิดกฎหมาย 375 แห่ง</li>
          </ul>
        </div>
        <div style="border:1px solid #D4C5A3;border-top:4px solid #2E6B4F;border-radius:11px;padding:16px;background:#FFFFFF;">
          <span class="sev-badge">รูปแบบที่ 2 · ชุมชนรับซื้อถอดแยกระดับครัวเรือน</span>
          <h3 style="margin:10px 0 8px;color:#141517;font-size:15.5px;">ชุมชนถอดแยกอีสาน (กาฬสินธุ์และบุรีรัมย์)</h3>
          <ul style="margin:0;padding-left:18px;font-size:13px;color:#46494F;display:flex;flex-direction:column;gap:7px;">
            <li><strong>ต.โคกสะอาด อ.ฆ้องชัย จ.กาฬสินธุ์:</strong> ผู้ค้า 139 ครัวเรือนทำมากว่า 20 ปี บ่อขยะ อบต. 8 ไร่สะสม ~7,045 ตัน ปิดไม่มีกำหนด 25 พ.ย. 2026 (ดินปี 2009 พบ Pb 79,520 mg/kg, ไข่ไก่ปี 2023 พบไดออกซินเกิน EU ~10 เท่า แต่น้ำลำน้ำปาว-ชี พ.ย. 2026 ไม่พบ Pb/As)</li>
            <li><strong>ต.แดงใหญ่ อ.บ้านใหม่ไชยพจน์ จ.บุรีรัมย์:</strong> ผู้คัดแยกลงทะเบียน 99 ราย (2018) ตะกั่วในเลือดแรงงานเฉลี่ย 6.61 µg/dL เทียบกลุ่มควบคุม 2.73 µg/dL และดินจุดเผาสายไฟมีทองแดงเกินเกณฑ์ intervention เนเธอร์แลนด์</li>
            <li><strong>ข้อจำกัดข้อมูล:</strong> หลักฐานอีสานส่วนใหญ่มาจากปี 2009–2020 (ยกเว้นการปิดบ่อกาฬสินธุ์ พ.ย. 2026) จำเป็นต้องได้สถิติร้องเรียน คพ. รายจังหวัดเพื่อลดความเอนเอียง</li>
          </ul>
        </div>
      </div>
    `;
  }
}

export function renderHealthView() {
  const el = document.getElementById('healthViewContent');
  if (!el) return;
  el.innerHTML = `
    <div class="health-hero">
      <h2 style="margin:0 0 6px;font-size:19px;">คำแนะนำสุขภาพตามระดับความเสี่ยงและการป้องกันการฟ้องปิดปาก (Anti-SLAPP)</h2>
      <p style="margin:0;font-size:13px;color:#CBD5E1;">
        องค์การอนามัยโลก (WHO) ระบุว่าการเผาขยะอิเล็กทรอนิกส์อันตรายที่สุด และเด็กได้รับสารพิษผ่านดิน ฝุ่น น้ำ และอาหารได้ง่ายกว่าผู้ใหญ่ · หมายเหตุ: ถ้อยคำแนะนำควรตรวจสอบเทียบกับเอกสารกรมอนามัยก่อนนำไปใช้ทางการ
      </p>
    </div>

    <div class="health-cards-3">
      <div class="health-color-card">
        <span class="sev-badge is-red">ระดับแดง (สงสัย) · ดินปนเศษบด / ขี้ไก่ / หลุมฝัง</span>
        <h3 style="margin:10px 0 4px;color:#141517;font-size:15.5px;">มาตรการป้องกันสูงสุด</h3>
        <ul class="health-icon-list">
          <li><span class="bullet-num">01</span><div><strong>งดรับดินหรือปุ๋ยแจกฟรีที่ไม่รู้ที่มา</strong> โดยเฉพาะกองขี้ไก่หรือดินดำที่มีเศษพลาสติกหรือสายไฟปน</div></li>
          <li><span class="bullet-num">02</span><div><strong>ห้ามเผาโดยเด็ดขาด</strong> การเผาฉนวนสายไฟและแผงวงจรปล่อยไดออกซินและควันโลหะหนัก</div></li>
          <li><span class="bullet-num">03</span><div><strong>ไม่ใช้น้ำบ่อหรือน้ำผิวดินใกล้จุดแดง</strong> สำหรับดื่มและประกอบอาหารจนกว่าจะมีผลตรวจจาก คพ. หรือ สสจ.</div></li>
          <li><span class="bullet-num">04</span><div><strong>กันเด็กเล็กและหญิงตั้งครรภ์ออกห่าง</strong> ห้ามเด็กเล่นดินบริเวณกองขยะหรือแปลงที่สงสัยการถมดินปนเปื้อน</div></li>
          <li><span class="bullet-num">05</span><div><strong>ล้างมือและล้างผักผลไม้หลายน้ำ</strong> หากมีอาการเวียนหัวหรือแน่นหน้าอก ให้พบแพทย์และบันทึกประวัติ</div></li>
        </ul>
      </div>

      <div class="health-color-card h-yellow">
        <span class="sev-badge">ระดับเหลือง · ซากเครื่องใช้ไฟฟ้า / ถอดแยกครัวเรือน</span>
        <h3 style="margin:10px 0 4px;color:#141517;font-size:15.5px;">ลดการสัมผัสฝุ่นโลหะหนัก</h3>
        <ul class="health-icon-list">
          <li><span class="bullet-num">01</span><div><strong>สวมถุงมือ หน้ากาก และรองเท้าปิดมิดชิด</strong> เมื่ออยู่ใกล้พื้นที่คัดแยกหรือเคลื่อนย้ายซากเครื่องใช้ไฟฟ้า</div></li>
          <li><span class="bullet-num">02</span><div><strong>แยกพื้นที่ถอดแยกออกจากบ้านและครัว</strong> เปลี่ยนเสื้อผ้าและอาบน้ำก่อนสัมผัสเด็กหรือรับประทานอาหาร</div></li>
          <li><span class="bullet-num">03</span><div><strong>งดเผาสายไฟกลางแจ้ง</strong> เพื่อป้องกันเถ้าและเขม่าโลหะหนักสะสมในดินลานบ้าน ไข่ไก่ และพืชผัก</div></li>
          <li><span class="bullet-num">04</span><div><strong>ตรวจสุขภาพและระดับตะกั่วในเลือด</strong> เป็นระยะสำหรับผู้ทำงานคัดแยกและครอบครัว</div></li>
        </ul>
      </div>

      <div class="health-color-card h-green">
        <span class="sev-badge">ระดับเขียว · ขยะทั่วไป / เก็บกวาดแล้ว</span>
        <h3 style="margin:10px 0 4px;color:#141517;font-size:15.5px;">การเฝ้าระวังต่อเนื่อง</h3>
        <ul class="health-icon-list">
          <li><span class="bullet-num">01</span><div><strong>ตรวจสอบรูปก่อนและหลังเก็บกวาด</strong> เพื่อยืนยันว่าไม่ได้ใช้วิธีกลบดินทับแทนการขนย้ายไปบำบัด</div></li>
          <li><span class="bullet-num">02</span><div><strong>ส่งทิ้งขยะอิเล็กทรอนิกส์ในจุดรับคืนที่ถูกต้อง</strong> ของ อบต. เทศบาล หรือโครงการรับคืนของภาครัฐ</div></li>
          <li><span class="bullet-num">03</span><div><strong>อัปเดตสถานะพื้นที่สม่ำเสมอ</strong> ใช้ปุ่ม "ยังอยู่ไหม / ฉันก็เห็น" เพื่อป้องกันข้อมูลค้างเก่าเกิน 3 เดือน</div></li>
        </ul>
      </div>
    </div>

    <div class="slapp-box">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
        <div>
          <h3 style="margin:0;color:#141517;font-size:16px;">ศูนย์คุ้มครองความปลอดภัยผู้แจ้งและการป้องกันการฟ้องปิดปาก (Anti-SLAPP)</h3>
          <p style="margin:4px 0 0;font-size:12.8px;color:#46494F;">
            บทเรียนจริง: ในปราจีนบุรีมีแกนนำชุมชนถูกฟ้องหมิ่นประมาท 50 ล้านบาท และกรณีเหมืองทองเลยมีการฟ้องรวม 320 ล้านบาท ความถูกต้องของข้อมูลและความปลอดภัยของผู้แจ้งจึงเป็นเรื่องเดียวกัน
          </p>
        </div>
        <span class="privacy-shield-badge"><span class="led-green-glow"></span> ไม่ระบุตัวตนเป็นค่าเริ่มต้น</span>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px;">
        <div style="background:#FFFFFF;border:1px solid #D0D1D6;border-radius:10px;padding:12px;">
          <strong style="font-size:13px;">1. ซ่อนตัวตนและลบ EXIF อัตโนมัติ</strong>
          <p style="margin:4px 0 0;font-size:12.2px;color:#46494F;">ซ่อนชื่อและ LINE ID ไม่เปิดเผยสาธารณะ พร้อมลบ EXIF (รุ่นกล้องและพิกัดบ้าน) ออกจากภาพในเครื่องผู้แจ้งทันที</p>
        </div>
        <div style="background:#FFFFFF;border:1px solid #D0D1D6;border-radius:10px;padding:12px;">
          <strong style="font-size:13px;">2. ปัดพิกัดสาธารณะ ~150 ม.</strong>
          <p style="margin:4px 0 0;font-size:12.2px;color:#46494F;">เลื่อนพิกัดแสดงผลเมื่อจุดที่แจ้งอยู่ใกล้บ้านผู้แจ้ง เพื่อไม่ให้ระบุตัวบ้านผู้ถ่ายภาพได้โดยตรง</p>
        </div>
        <div style="background:#FFFFFF;border:1px solid #D0D1D6;border-radius:10px;padding:12px;">
          <strong style="font-size:13px;">3. ไม่ระบุชื่อบริษัทบนหมุดสาธารณะ</strong>
          <p style="margin:4px 0 0;font-size:12.2px;color:#46494F;">พักโพสต์ที่ระบุชื่อธุรกิจไว้ในคิวผู้ดูแลก่อนเผยแพร่ และแสดงหมุดแดงเป็น "แดง (สงสัย) รอตรวจดิน" เสมอ</p>
        </div>
        <div style="background:#2E6B4F;color:#F7F4D5;border-radius:10px;padding:12px;">
          <strong style="font-size:13px;color:#F7F4D5;">ถูกกดดัน ข่มขู่ หรือถูกฟ้อง?</strong>
          <p style="margin:4px 0 8px;font-size:12px;color:#E2EFE4;">ติดต่อเครือข่ายช่วยเหลือทางกฎหมายสิ่งแวดล้อมและสิทธิมนุษยชน:</p>
          <div style="display:flex;flex-wrap:wrap;gap:6px;font-size:11.8px;">
            <a href="tel:1377" style="background:#F7F4D5;padding:4px 10px;border-radius:99px;color:#2E6B4F;font-weight:600;">สายด่วน กสม. 1377</a>
            <a href="https://enlawfoundation.org" target="_blank" rel="noopener" style="background:#105666;border:1px solid #1F7A8C;padding:4px 10px;border-radius:99px;color:#FFFFFF;font-weight:500;">มูลนิธิ EnLAW ↗</a>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function renderAdminView(state, callbacks) {
  const el = document.getElementById('adminViewContent');
  if (!el) return;

  const pendingHtml = state.pendingQueue.length
    ? state.pendingQueue
        .map(
          (item) => `
      <div style="border:1px solid #C6C7CC;border-left:3px solid #FF4F00;background:#FFFFFF;border-radius:10px;padding:12px 14px;margin-bottom:10px;">
        <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <div>
            <strong style="font-family:var(--font-mono);">${escapeHtml(item.id)}</strong> · ${escapeHtml(item.subdistrict)} ${escapeHtml(item.district)} จ.${escapeHtml(item.province)}
            <span class="sev-badge is-red" style="margin-left:6px;">รอตรวจกลั่นกรอง (พบคำระบุธุรกิจ)</span>
          </div>
          <div style="display:flex;gap:6px;">
            <button class="btn-mini-gps admin-approve-btn" data-id="${escapeHtml(item.id)}" style="padding:5px 12px;">ตัดชื่อธุรกิจและเผยแพร่</button>
            <button class="reset-filter-btn admin-reject-btn" data-id="${escapeHtml(item.id)}">ปฏิเสธ</button>
          </div>
        </div>
        <p style="margin:6px 0 4px;font-size:13px;color:#46494F;">${escapeHtml(item.findings)}</p>
        <div style="font-size:11.5px;color:#767A82;font-family:var(--font-mono);">${escapeHtml(item.dateLabel)} · ${item.lat}, ${item.lng} · SHA-256 ${escapeHtml((item.evidenceHash || '').slice(0, 16))}...</div>
      </div>
    `
        )
        .join('')
    : '<p style="color:#767A82;font-size:13px;margin:0;">ไม่มีรายการค้างตรวจในคิวขณะนี้ (ลองส่งรายงานที่มีคำว่า "บริษัท" เพื่อทดสอบระบบดักจับ Anti-SLAPP)</p>';

  const tableRows = state.pins
    .slice(0, 45)
    .map((p) => {
      const stale = isPinStale(p);
      return `
      <tr>
        <td>
          <strong style="font-family:var(--font-mono);">${escapeHtml(p.id)}</strong><br/>
          <small style="color:#767A82;">${escapeHtml(p.province)} · ${escapeHtml(p.subdistrict)}</small>
          ${stale ? '<br/><span style="color:#141517;font-size:11px;font-weight:600;">? ไม่อัปเดตเกิน 3 เดือน</span>' : ''}
        </td>
        <td>
          <select class="admin-sev-select" data-id="${escapeHtml(p.id)}" style="padding:4px 6px;border-radius:6px;border:1px solid #C6C7CC;font-size:12px;min-width:115px;">
            ${Object.values(SEVERITY_META)
              .map(
                (s) =>
                  `<option value="${s.id}" ${p.severity === s.id ? 'selected' : ''}>${escapeHtml(s.shortLabel)}</option>`
              )
              .join('')}
          </select>
        </td>
        <td>
          <select class="admin-conf-select" data-id="${escapeHtml(p.id)}" style="padding:4px 6px;border-radius:6px;border:1px solid #C6C7CC;font-size:12px;min-width:130px;">
            ${Object.values(CONFIDENCE_META)
              .map(
                (c) =>
                  `<option value="${c.id}" ${p.confidence === c.id ? 'selected' : ''}>${escapeHtml(c.label)}</option>`
              )
              .join('')}
          </select>
        </td>
        <td>
          <select class="admin-status-select" data-id="${escapeHtml(p.id)}" style="padding:4px 6px;border-radius:6px;border:1px solid #C6C7CC;font-size:12px;min-width:125px;">
            ${STATUS_STEPS.map(
              (st) =>
                `<option value="${st.id}" ${p.status === st.id ? 'selected' : ''}>${escapeHtml(st.label)}</option>`
            ).join('')}
          </select>
        </td>
        <td style="background:#FAFAF8;font-size:12px;color:#46494F;">
          ${escapeHtml(p.adminCompanyRef || '—')}
        </td>
        <td>
          <button class="btn-card-map admin-merge-btn" data-id="${escapeHtml(p.id)}">รวมจุดซ้ำ</button>
        </td>
      </tr>
    `;
    })
    .join('');

  const auditHtml = state.auditLog.length
    ? state.auditLog
        .slice(0, 20)
        .map(
          (log) => `
      <div style="border-bottom:1px solid #E5E6EA;padding:6px 0;font-size:12.2px;display:flex;justify-content:space-between;gap:12px;">
        <span><strong>${escapeHtml(log.actor)}</strong> · ${escapeHtml(log.action)} — <code>${escapeHtml(log.pinId)}</code> (${escapeHtml(log.detail)})</span>
        <span style="color:#767A82;white-space:nowrap;font-family:var(--font-mono);font-size:11px;">${escapeHtml(log.time)}</span>
      </div>
    `
        )
        .join('')
    : '<p style="color:#767A82;font-size:13px;margin:0;">ยังไม่มีประวัติการเปลี่ยนแปลง</p>';

  el.innerHTML = `
    <div class="admin-banner">
      <strong>พื้นที่ผู้ดูแลระบบ:</strong> คอลัมน์ "อ้างอิงบริษัท (ภายในเท่านั้น)" มีไว้สำหรับเจ้าหน้าที่และผู้ดูแลเท่านั้น ระบบจะไม่นำไปแสดงบนแผนที่สาธารณะหรือไฟล์ Open Data เพื่อป้องกันการฟ้องปิดปาก (SLAPP)
    </div>

    <div class="admin-grid">
      <div class="admin-card">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px;">
          <h3 style="margin:0;color:#141517;font-size:15.5px;">1. คิวตรวจกลั่นกรองรายงานใหม่ (${state.pendingQueue.length})</h3>
          <button class="reset-filter-btn" id="adminResetDemoBtn">รีเซ็ตเป็น 36 จุดตั้งต้น</button>
        </div>
        ${pendingHtml}
      </div>

      <div class="admin-card">
        <h3 style="margin:0 0 12px;color:#141517;font-size:15.5px;">2. จัดการระดับ ป้ายความเชื่อมั่น สถานะ และรวมจุดซ้ำ (${state.pins.length} จุดสาธารณะ)</h3>
        <div class="data-table-wrap">
          <table class="clean-table">
            <thead>
              <tr>
                <th>รหัส / พื้นที่</th>
                <th>ระดับความเสี่ยง</th>
                <th>ป้ายความเชื่อมั่น</th>
                <th>สถานะติดตาม</th>
                <th>อ้างอิงบริษัท (ภายในเท่านั้น)</th>
                <th>รวมจุดซ้ำ</th>
              </tr>
            </thead>
            <tbody>${tableRows}</tbody>
          </table>
        </div>
      </div>

      <div class="admin-card">
        <h3 style="margin:0 0 10px;color:#141517;font-size:15.5px;">3. บันทึกประวัติการเปลี่ยนแปลง (Audit Log)</h3>
        <div>${auditHtml}</div>
      </div>
    </div>
  `;

  el.querySelectorAll('.admin-approve-btn').forEach((btn) =>
    btn.addEventListener('click', () => callbacks.onApprovePending(btn.dataset.id))
  );
  el.querySelectorAll('.admin-reject-btn').forEach((btn) =>
    btn.addEventListener('click', () => callbacks.onRejectPending(btn.dataset.id))
  );
  el.querySelectorAll('.admin-sev-select').forEach((sel) =>
    sel.addEventListener('change', () => callbacks.onUpdatePinField(sel.dataset.id, 'severity', sel.value))
  );
  el.querySelectorAll('.admin-conf-select').forEach((sel) =>
    sel.addEventListener('change', () => callbacks.onUpdatePinField(sel.dataset.id, 'confidence', sel.value))
  );
  el.querySelectorAll('.admin-status-select').forEach((sel) =>
    sel.addEventListener('change', () => callbacks.onUpdatePinField(sel.dataset.id, 'status', sel.value))
  );
  el.querySelectorAll('.admin-merge-btn').forEach((btn) =>
    btn.addEventListener('click', () => callbacks.onMergeDuplicate(btn.dataset.id))
  );
  const resetBtn = document.getElementById('adminResetDemoBtn');
  if (resetBtn) resetBtn.addEventListener('click', callbacks.onResetDemo);
}
