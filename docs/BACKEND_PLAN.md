# PPNT (ฟังหน่อย) — แผนงาน Backend

สรุปงาน backend ทั้งหมดที่ตกลงกันในแชต: สิ่งที่ทำเสร็จแล้ว สิ่งที่ต้องทำต่อ และสิ่งที่เจ้าของโปรเจกต์ต้องตั้งค่าเอง

อัปเดตล่าสุด: 8 ธ.ค. 2026

## 1. เป้าหมายของโปรเจกต์

เว็บให้ชาวบ้านแจ้งปัญหาในพื้นที่ (เริ่มจากจุดทิ้งขยะอิเล็กทรอนิกส์) แล้วติดตามการแก้ไขร่วมกันบนแผนที่

แบ่งงานดังนี้

| ส่วน | ผู้รับผิดชอบ |
| --- | --- |
| Frontend (หน้าเว็บ, แผนที่, ฟอร์ม) | เจ้าของโปรเจกต์ |
| Backend (ล็อกอิน, ฐานข้อมูล, API, LINE bot) | Claude |

ข้อมูลที่ต้องเก็บต่อหนึ่งรายงาน: **รูป, วันที่, ผู้แจ้ง, รายละเอียดปัญหา, พิกัดบนแผนที่**

ลำดับงาน

1. ระบบล็อกอิน (เสร็จแล้ว)
2. ฐานข้อมูลเก็บรายงาน (เสร็จแล้ว ยกเว้นย้ายรูปออกจากฐานข้อมูล)
3. LINE bot ให้แจ้งปัญหาผ่าน LINE ได้ โดยกรอกข้อมูลทีละขั้นในแชต (โค้ดเสร็จแล้ว รอต่อกับ LINE จริง)
4. ในอนาคต อาจใช้ AI ช่วย (ยังไม่เริ่ม)

## 2. ภาพรวมระบบ

- **Repository:** https://github.com/kngprakhonr-tech/ppnt
- **ภาษาและเฟรมเวิร์ก:** Python 3.9+ และ Flask ไฟล์หลักคือ `app.py`
- **ฐานข้อมูล:** SQLite (`data/ppnt.sqlite3` หรือตาม `PPNT_DATABASE`)
- **ระบบล็อกอิน:** Supabase Auth, project `ppnt` (id `lvvewxadejdwfowzjpsx`, เซิร์ฟเวอร์สิงคโปร์, แพ็กเกจฟรี)
- **เซิร์ฟเวอร์ตอน deploy:** waitress ผ่าน `wsgi.py`

ความคืบหน้าของโค้ด

| งาน | สถานะ |
| --- | --- |
| Pull request [kngprakhonr-tech/ppnt#2](https://github.com/kngprakhonr-tech/ppnt/pull/2) | ล็อกอินด้วยอีเมลและรหัสผ่าน (รวมอยู่ใน #3 แล้ว ปิดได้) |
| Pull request [kngprakhonr-tech/ppnt#3](https://github.com/kngprakhonr-tech/ppnt/pull/3) | งาน backend ทั้งหมด รอ merge |
| Branch `feature/pins-api-and-hardening` | branch ของ #3 |

## 3. สิ่งที่ทำเสร็จแล้ว

### 3.1 ระบบล็อกอิน

- **Google:** มีอยู่เดิม แต่ Google provider ใน Supabase ยังไม่ได้เปิด
- **อีเมลและรหัสผ่าน:**
  - สมัครสมาชิก (`POST /auth/signup`) รหัสผ่านต้องยาว 8–72 ไบต์ ต้องกดยืนยันอีเมลก่อนใช้งาน
  - เข้าสู่ระบบ (`POST /auth/login`)
  - ลืมรหัสผ่าน (`POST /auth/forgot`) ระบบส่งลิงก์ทางอีเมล แล้วตั้งรหัสใหม่ที่ `/reset-password`
- **ออกจากระบบ:** `POST /auth/logout` และดูผู้ใช้ปัจจุบันที่ `GET /auth/me`
- **ความปลอดภัย:**
  - รหัสผ่านเก็บและ hash ที่ Supabase
  - Flask เก็บแค่ session ไว้ฝั่งเซิร์ฟเวอร์
  - ฟอร์มทุกอันมี CSRF token
  - จำกัดจำนวนครั้งต่อ IP
  - หน้าลืมรหัสผ่านตอบเหมือนกันทุกกรณี จึงใช้เดาไม่ได้ว่าอีเมลไหนมีบัญชี
- **สิทธิ์แอดมิน:** ใส่อีเมลใน `PPNT_ADMIN_EMAILS` หรือใช้ `PPNT_ADMIN_TOKEN` สำหรับสคริปต์
- **บังคับล็อกอินก่อนแจ้ง:** ตั้ง `PPNT_REQUIRE_LOGIN=1` (ค่าเริ่มต้นคือปิด)
- **ทดสอบกับ Supabase จริง:**
  - ล็อกอินด้วยรหัสผิดได้ 401 ตามที่ควร
  - ระบบอีเมลเปิดอยู่ และบังคับยืนยันอีเมล

### 3.2 ฐานข้อมูล

ตารางใน SQLite

| ตาราง | เก็บอะไร |
| --- | --- |
| `pins` | รายงานที่เผยแพร่บนแผนที่ เก็บเป็น JSON ทีละแถว |
| `pending_pins` | รายงานที่รอแอดมินตรวจ (ข้อความระบุชื่อบริษัทหรือธุรกิจ) |
| `audit_log` | ประวัติว่าใครทำอะไรเมื่อไหร่ |
| `votes` | การกด "ฉันก็เห็น" ครั้งเดียวต่อบัญชีหรือต่อเบราว์เซอร์ |
| `users` | บัญชีผู้ใช้: id, อีเมล, ชื่อที่แสดง, วิธีล็อกอิน, วันสมัคร, ล็อกอินล่าสุด |
| `web_sessions` | session ที่ล็อกอินอยู่ |
| `meta` | เวอร์ชันของโครงสร้างฐานข้อมูล |

ข้อมูลที่ผู้ใช้ต้องการ เทียบกับ field ที่มีอยู่ตอนนี้

| ข้อมูลที่ต้องการ | field ตอนนี้ | หมายเหตุ |
| --- | --- | --- |
| รูป | `photoWide`, `photoClose` | ตอนนี้เก็บเป็น base64 ในฐานข้อมูล **ควรย้ายไปเก็บที่ Supabase Storage** (ดูข้อ 4.2) |
| วันที่ | `created_at`, `updated_at` (ในตาราง) และ `lastUpdated` | |
| ผู้แจ้ง | `reporterId`, `reporterEmail` | เห็นได้เฉพาะแอดมิน |
| ปัญหาที่แจ้ง | `findings`, `severity`, `status` | |
| พิกัด | `lat`, `lng`, `province`, `district`, `subdistrict`, `village` | |

ฐานข้อมูลแบบเก่า (เก็บทุกอย่างเป็น JSON ก้อนเดียว) จะถูกย้ายมาเองตอนเปิดเซิร์ฟเวอร์

### 3.3 API

รายละเอียดเต็มอยู่ใน `README.md` หัวข้อ API

- **จุดที่แจ้ง:**
  - `GET/POST /api/pins` (ค้นหา กรอง แบ่งหน้าได้)
  - `GET/PATCH/DELETE /api/pins/<id>`
  - `POST /api/pins/<id>/confirm` (ปุ่ม "ฉันก็เห็น")
  - `POST /api/pins/<id>/view` (นับยอดดู)
- **แอดมิน:**
  - คิวรอตรวจ: `GET /api/admin/pending`
  - อนุมัติหรือปฏิเสธ: `POST /api/admin/pending/<id>/approve` และ `DELETE /api/admin/pending/<id>`
  - ประวัติ: `GET /api/admin/audit`
- **โปรไฟล์:** `GET/PATCH /api/me` และ `GET /api/me/reports`
- **API เดิม:** `/api/state` และ `/api/admin/state` ยังใช้ได้

### 3.4 ความปลอดภัยและการ deploy

- **แก้ช่องโหว่ร้ายแรง:** เวอร์ชันเก่าให้คนนอกดาวน์โหลด `/.env`, `/.git` และไฟล์ฐานข้อมูลได้ ตอนนี้เว็บส่งให้เฉพาะไฟล์หน้าเว็บ
- **Security headers:** ใส่ไว้ทุก response
- **รองรับ reverse proxy:** ตั้งด้วย `PPNT_TRUST_PROXY`
- **วิธีรันจริง:** `waitress-serve --listen=0.0.0.0:5000 --threads=8 wsgi:app`
- **เทสต์:** ผ่าน 46 ตัว รันด้วย `python -m unittest discover -s tests`

## 4. งานที่ต้องทำต่อ (Backend)

### 4.1 LINE bot แจ้งปัญหา (งานหลักถัดไป)

เป้าหมายคือชาวบ้านแจ้งปัญหาผ่าน LINE ได้เลย โดยบอทถามข้อมูลทีละขั้นเหมือนกรอกฟอร์ม

**ต้องเตรียม (เจ้าของโปรเจกต์)**

- สร้าง LINE Official Account และเปิด Messaging API ที่ LINE Developers Console
- ส่ง **Channel secret** และ **Channel access token** ให้ backend ผ่าน environment variable หรือ network secret **ห้ามแปะในแชต**
- ตั้ง Webhook URL เป็น `https://<โดเมน>/line/webhook` เว็บต้อง deploy เป็น HTTPS ก่อน

**ขั้นตอนการคุยกับบอท**

| ขั้น | ผู้ใช้ทำอะไร | บอทตอบ |
| --- | --- | --- |
| 1 | พิมพ์ "แจ้งปัญหา" หรือกดเมนู | "ส่งรูปปัญหามาได้เลย (1–2 รูป)" |
| 2 | ส่งรูป | "แชร์ตำแหน่งของปัญหา" พร้อมปุ่ม Quick Reply "ส่งตำแหน่ง" |
| 3 | ส่งตำแหน่ง (LINE location message มี lat/lng และที่อยู่) | "อธิบายปัญหาสั้น ๆ" |
| 4 | พิมพ์รายละเอียด | "ความรุนแรงแค่ไหน" พร้อมปุ่ม เขียว / เหลือง / แดง |
| 5 | เลือกความรุนแรง | สรุปข้อมูลทั้งหมด พร้อมปุ่ม "ยืนยัน" / "แก้ไข" / "ยกเลิก" |
| 6 | กดยืนยัน | บันทึกรายงาน แล้วตอบเลขรายงาน (EW-2026-XXXXXXXX) กับลิงก์ดูบนแผนที่ |

**งาน backend**

- [x] `POST /line/webhook` ตรวจลายเซ็น `X-Line-Signature` ทุกครั้ง ข้าม event ที่ LINE ส่งซ้ำ และไม่ตอบในกลุ่ม (โค้ดอยู่ใน `line_bot.py`)
- [x] ตาราง `line_conversations` จำว่าแต่ละคนกรอกถึงขั้นไหน ถ้าค้างไว้เกิน 30 นาทีจะหมดอายุ และตาราง `line_events` กันการประมวลผล event ซ้ำ
- [x] ดาวน์โหลดรูปจาก LINE รับเฉพาะ JPEG ตอนนี้เก็บในฐานข้อมูลเหมือนรูปจากเว็บ จะย้ายไป Supabase Storage พร้อมข้อ 4.2
- [x] สร้างรายงานด้วยกฎตรวจข้อมูลชุดเดียวกับเว็บ ถ้าระบุชื่อธุรกิจจะเข้าคิวรอตรวจ จำกัด 5 เรื่องต่อชั่วโมงต่อบัญชี LINE
- [x] แยกจังหวัด อำเภอ และตำบลจากที่อยู่ที่ LINE ส่งมา
- [x] คำสั่งในแชต: "รายงานของฉัน", "ยกเลิก", "ช่วยเหลือ" และส่งข้อความต้อนรับเมื่อมีคนเพิ่มเพื่อน
- [x] แจ้งกลับผ่าน LINE เมื่อแอดมินเปลี่ยนสถานะรายงาน (เปิดด้วย `LINE_NOTIFY_STATUS=1`)
- [x] มีเทสต์ 11 ตัวที่จำลอง event และลายเซ็นของ LINE
- [ ] ผูก LINE userId กับบัญชีเว็บ (LINE Login) ตอนนี้บันทึกผู้แจ้งเป็น `line:<userId>`
- [ ] ทำ Rich menu (ทำได้ใน LINE Official Account Manager โดยไม่ต้องเขียนโค้ด)
- [ ] ทดสอบกับ LINE จริง ต้องรอมี Official Account และโดเมน HTTPS ก่อน

### 4.2 ย้ายรูปออกจากฐานข้อมูล

- [ ] เก็บรูปที่ Supabase Storage (bucket `report-photos`) แล้วเก็บแค่ URL หรือ path ใน pin
- [ ] ย่อรูปและลบข้อมูล EXIF (พิกัด GPS ในไฟล์ภาพ) ก่อนเผยแพร่
- [ ] ย้ายรูป base64 ที่มีอยู่แล้วออกไปเก็บที่ Storage

### 4.3 งานเสริม

- [ ] ล้าง `web_sessions` ที่หมดอายุ
- [ ] สำรองฐานข้อมูลอัตโนมัติ
- [ ] แจ้งเตือนแอดมินเมื่อมีรายงานเข้าคิวรอตรวจ (ทางอีเมลหรือ LINE)
- [ ] แปลหน้าล็อกอินและข้อความ error เป็นภาษาไทย
- [ ] พิจารณาย้ายจาก SQLite ไปใช้ Postgres ของ Supabase เมื่อมีผู้ใช้มากขึ้น

### 4.4 AI (อนาคต)

ไอเดียที่เข้ากับระบบ

- ดูรูปแล้วจัดประเภทปัญหาและประเมินความรุนแรงให้อัตโนมัติ
- สรุปข้อความที่ชาวบ้านพิมพ์ใน LINE ให้เป็นรายงานที่อ่านง่าย
- ตรวจรายงานซ้ำ (จุดเดียวกันหรือรูปคล้ายกัน)
- ช่วยแอดมินคัดกรองคิวรอตรวจ

ควรทำหลัง LINE bot และระบบเก็บรูปเสร็จ

## 5. สิ่งที่เจ้าของโปรเจกต์ต้องทำเอง

- [ ] Merge [kngprakhonr-tech/ppnt#3](https://github.com/kngprakhonr-tech/ppnt/pull/3) แล้วปิด [kngprakhonr-tech/ppnt#2](https://github.com/kngprakhonr-tech/ppnt/pull/2)
- [ ] **ลบ Supabase access token ที่เคยแปะในแชต** ได้ที่ https://supabase.com/dashboard/account/tokens
- [ ] ตั้ง URL ใน Supabase ที่ https://supabase.com/dashboard/project/lvvewxadejdwfowzjpsx/auth/url-configuration
  - Site URL: `http://127.0.0.1:5000`
  - Redirect URL: `http://127.0.0.1:5000/auth/callback` และ `https://<โดเมนจริง>/auth/callback` เมื่อ deploy
- [ ] ถ้าจะใช้ Google login
  - สร้าง OAuth Client ใน Google Cloud โดยตั้ง redirect URI เป็น `https://lvvewxadejdwfowzjpsx.supabase.co/auth/v1/callback`
  - เปิด Google provider ใน Supabase
- [ ] คัดลอก `.env.example` ไปเป็น `.env` แล้วตั้งค่า `FLASK_SECRET_KEY` (สุ่มยาว ๆ), `PPNT_ADMIN_EMAILS` และ `PPNT_ADMIN_TOKEN`
- [ ] ก่อนเปิดให้คนทั่วไปใช้ ตั้ง SMTP ของตัวเองใน Supabase เพราะอีเมลฟรีส่งได้ประมาณ 2 ฉบับต่อชั่วโมง
- [ ] เลือกที่ deploy ที่มีที่เก็บไฟล์ถาวรและ HTTPS เช่น Render, Railway หรือ VPS ต้องมีก่อนทำ LINE webhook
- [ ] ถ้า Supabase project เดิม `ccxnoqzwgriaqaljtqir` ไม่ใช้แล้ว ไม่ต้องทำอะไร ถ้าจะใช้ ต้องให้เจ้าของเชิญบัญชีเข้า organization

## 6. Frontend ต้องต่อกับ API

ตอนนี้หน้าเว็บยังเก็บข้อมูลในเบราว์เซอร์อย่างเดียว ยังไม่ได้เรียก backend

- [ ] โหลดจุดจาก `GET /api/pins` แทน `data/seedData.js`
- [ ] ฟอร์มแจ้งปัญหาส่งไป `POST /api/pins` ถ้าได้ 201 แสดงบนแผนที่ทันที ถ้าได้ 202 แจ้งว่ารอตรวจ
- [ ] ปุ่ม "ฉันก็เห็น" เรียก `POST /api/pins/<id>/confirm`
- [ ] แสดงปุ่มล็อกอินหรือชื่อผู้ใช้ตามผลของ `GET /auth/me` ลิงก์ไปที่ `/login`
- [ ] หน้าแอดมินใช้ `/api/admin/pending`, `PATCH /api/pins/<id>` และ `DELETE /api/pins/<id>`
- [ ] หน้า "รายงานของฉัน" ใช้ `GET /api/me/reports`
