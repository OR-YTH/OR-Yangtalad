/**
 * LR Register — ส่วนหลังบ้าน (Google Apps Script)
 * ทะเบียนคลอด งานห้องคลอด โรงพยาบาลยางตลาด
 *
 * หน้าที่: รับ/ส่งข้อมูลให้หน้าเว็บบน GitHub Pages · เก็บข้อมูลใน Google Sheet ใน Drive ของบัญชีที่ติดตั้ง
 *          · ตรวจรหัสผู้ใช้ · บันทึกการใช้งาน · สำรองข้อมูลลงโฟลเดอร์ Drive ทุกคืน
 *
 * ติดตั้ง (ครั้งเดียว)
 *   1. script.google.com → โปรเจกต์ใหม่ → วางไฟล์นี้ทั้งไฟล์ → บันทึก
 *   2. เลือกฟังก์ชัน setup → เรียกใช้ → อนุญาตสิทธิ์
 *      → ดู "บันทึกการดำเนินการ" จะได้ ลิงก์ชีตฐานข้อมูล, โฟลเดอร์สำรอง, ชื่อผู้ใช้ admin และรหัสผ่านชั่วคราว
 *   3. ทำให้ใช้งานได้ → การทำให้ใช้งานได้รายการใหม่ → ประเภท: เว็บแอป
 *      ดำเนินการในฐานะ: ฉัน · ผู้มีสิทธิ์เข้าถึง: ทุกคน → คัดลอก URL (ลงท้าย /exec)
 *   4. เปิดหน้าเว็บ → วาง URL → เข้าสู่ระบบด้วย admin แล้วเปลี่ยนรหัสผ่านทันที
 *
 * "ทุกคน" หมายถึงทุกคนเรียก URL ได้ แต่ทุกคำสั่งยกเว้น login ต้องมี token จากการเข้าสู่ระบบ
 * แก้โค้ดแล้วต้อง "จัดการการทำให้ใช้งานได้ → แก้ไข → เวอร์ชันใหม่" URL เดิมจึงเห็นโค้ดใหม่
 */

var APP_VERSION = '1.0.0';
var DB_NAME = 'LR Register — ฐานข้อมูลทะเบียนคลอด';
var BACKUP_FOLDER = 'LR Register — สำรองข้อมูล';
var BACKUP_KEEP = 30;          // เก็บไฟล์สำรองล่าสุดกี่ชุด
var SESSION_SEC = 6 * 3600;    // อายุการเข้าสู่ระบบ (สูงสุดของ CacheService)
var MAX_FAIL = 5;              // ใส่รหัสผิดได้กี่ครั้งก่อนล็อก 15 นาที

var DELIVERY_FIELDS = [
  'deliver_date', 'mother_hn', 'mother_name', 'husband_name', 'age', 'ga',
  'g', 'p_term', 'p_preterm', 'a', 'l',
  'anc_place', 'anc_first_ga', 'anc_visits_std', 'anc_visits_total', 'anc_quality', 'special_anc',
  'lab1', 'lab2', 'hct1', 'hct2', 'hct_lr', 'mcv', 'dcip', 'hiv', 'hbsag',
  'addr', 'tambon', 'amphoe', 'province', 'right_', 'atk', 'covid_vac',
  'risk', 'labor_mode', 'perineum', 'labor_text', 'partograph', 'note'
];
var INT_FIELDS = ['age', 'g', 'p_term', 'p_preterm', 'a', 'l', 'anc_visits_std', 'anc_visits_total'];
var D_HEAD = ['id'].concat(DELIVERY_FIELDS, ['infants_json', 'source', 'created_by', 'created_at', 'updated_by', 'updated_at', 'deleted']);
var U_HEAD = ['username', 'display', 'role', 'salt', 'hash', 'active', 'created_at'];
var A_HEAD = ['at', 'username', 'action', 'detail'];
var ROLES = ['admin', 'nurse', 'viewer'];

// =============================================================== ติดตั้ง

function setup() {
  var props = PropertiesService.getScriptProperties();
  var ss;
  var id = props.getProperty('DB_ID');
  if (id) {
    ss = SpreadsheetApp.openById(id);
  } else {
    ss = SpreadsheetApp.create(DB_NAME);
    props.setProperty('DB_ID', ss.getId());
  }
  ensureSheet_(ss, 'deliveries', D_HEAD);
  ensureSheet_(ss, 'users', U_HEAD);
  ensureSheet_(ss, 'audit', A_HEAD);
  var first = ss.getSheetByName('Sheet1') || ss.getSheetByName('ชีต1');
  if (first && ss.getSheets().length > 1) ss.deleteSheet(first);

  var folderId = props.getProperty('BACKUP_ID');
  var folder;
  try { folder = folderId ? DriveApp.getFolderById(folderId) : null; } catch (e) { folder = null; }
  if (!folder) {
    folder = DriveApp.createFolder(BACKUP_FOLDER);
    props.setProperty('BACKUP_ID', folder.getId());
  }

  // ตั้งเวลาสำรองทุกคืน 23:00–24:00
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyBackup') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyBackup').timeBased().everyDays(1).atHour(23).inTimezone('Asia/Bangkok').create();

  var users = readAll_(sheet_('users'));
  Logger.log('ชีตฐานข้อมูล: ' + ss.getUrl());
  Logger.log('โฟลเดอร์สำรอง: ' + folder.getUrl());
  if (!users.length) {
    var pw = Utilities.getUuid().replace(/-/g, '').slice(0, 10);
    addUser_('admin', 'ผู้ดูแลระบบ', 'admin', pw);
    Logger.log('สร้างผู้ใช้ admin แล้ว  รหัสผ่านชั่วคราว: ' + pw + '  (เข้าระบบแล้วเปลี่ยนรหัสทันที)');
  } else {
    Logger.log('มีผู้ใช้อยู่แล้ว ' + users.length + ' คน (ไม่ได้สร้างใหม่)');
  }
  Logger.log('ตั้งสำรองข้อมูลอัตโนมัติทุกคืนแล้ว · ขั้นต่อไป: ทำให้ใช้งานได้เป็นเว็บแอป (ดูหัวไฟล์)');
}

/** ลืมรหัส admin: เรียกฟังก์ชันนี้จากหน้าแก้โค้ด จะได้รหัสใหม่ใน log */
function resetAdminPassword() {
  var pw = Utilities.getUuid().replace(/-/g, '').slice(0, 10);
  var sh = sheet_('users');
  var row = findRow_(sh, 'admin');
  if (!row) { addUser_('admin', 'ผู้ดูแลระบบ', 'admin', pw); }
  else { setPassword_('admin', pw); sh.getRange(row, U_HEAD.indexOf('active') + 1).setValue('1'); }
  Logger.log('รหัสผ่านใหม่ของ admin: ' + pw);
}

function ensureSheet_(ss, name, head) {
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#0d3b78').setFontColor('#ffffff');
    sh.setFrozenRows(1);
  } else {
    // เพิ่มหัวคอลัมน์ที่ขาด (เวอร์ชันใหม่มีฟิลด์เพิ่ม)
    var cur = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    head.forEach(function (h) {
      if (cur.indexOf(h) < 0) { sh.getRange(1, sh.getLastColumn() + 1).setValue(h); }
    });
  }
  sh.getRange(1, 1, sh.getMaxRows(), Math.max(head.length, sh.getLastColumn())).setNumberFormat('@'); // เก็บเป็นข้อความ: 8/9 ไม่กลายเป็นวันที่, HN ไม่หาย 0
  return sh;
}

// =============================================================== เว็บแอป

function doGet() {
  return json_({ ok: true, app: 'LR Register', version: APP_VERSION });
}

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'คำขอไม่ถูกต้อง' }); }
  try {
    var act = String(req.action || '');
    if (act === 'login') return json_(login_(req));
    var u = session_(req.token);
    if (!u) return json_({ ok: false, error: 'กรุณาเข้าสู่ระบบใหม่', auth: true });
    var fn = ACTIONS[act];
    if (!fn) return json_({ ok: false, error: 'ไม่รู้จักคำสั่ง ' + act });
    if (fn.role && ROLE_RANK[u.role] < ROLE_RANK[fn.role]) return json_({ ok: false, error: 'บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้' });
    var out = fn.run(req, u);
    out.ok = out.ok !== false;
    return json_(out);
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

var ROLE_RANK = { viewer: 1, nurse: 2, admin: 3 };

var ACTIONS = {
  me: { run: function (r, u) { return { user: publicUser_(u), version: APP_VERSION }; } },
  logout: { run: function (r, u) { CacheService.getScriptCache().remove('s_' + r.token); log_(u.username, 'logout'); return {}; } },
  list: { run: function (r, u) {
    var rows = readAll_(sheet_('deliveries')).filter(function (x) { return x.id && (r.deleted ? x.deleted === '1' : x.deleted !== '1'); }).map(rowToDoc_);
    log_(u.username, r.deleted ? 'list_deleted' : 'list', rows.length + ' ราย');
    return { rows: rows };
  } },
  save: { role: 'nurse', run: function (r, u) {
    var d = r.doc || {};
    var err = validate_(d);
    if (err) return { ok: false, error: err };
    var saved = withLock_(function () { return upsert_(d, u, 'form'); });
    log_(u.username, saved.created ? 'create' : 'update', 'id=' + saved.doc.id + ' HN=' + (d.mother_hn || ''));
    return { doc: saved.doc };
  } },
  import: { role: 'admin', run: function (r, u) {
    var docs = r.docs || [];
    if (docs.length > 200) return { ok: false, error: 'ส่งครั้งละไม่เกิน 200 ราย' };
    var n = withLock_(function () {
      var c = 0;
      docs.forEach(function (d) { if (!validate_(d)) { upsert_(d, u, d.source || 'import'); c++; } });
      return c;
    });
    log_(u.username, 'import', n + ' ราย');
    return { added: n };
  } },
  remove: { role: 'admin', run: function (r, u) {
    var ok = withLock_(function () { return setDeleted_(r.id, r.restore ? '' : '1', u); });
    log_(u.username, r.restore ? 'restore' : 'delete', 'id=' + r.id);
    return { ok: ok, error: ok ? '' : 'ไม่พบรายการ' };
  } },
  passwd: { run: function (r, u) {
    if (!checkPassword_(u.username, r.old || '')) return { ok: false, error: 'รหัสผ่านเดิมไม่ถูกต้อง' };
    if (String(r.password || '').length < 8) return { ok: false, error: 'รหัสผ่านใหม่ต้องยาวอย่างน้อย 8 ตัว' };
    setPassword_(u.username, r.password);
    log_(u.username, 'passwd_self');
    return {};
  } },
  users: { role: 'admin', run: function () {
    return { users: readAll_(sheet_('users')).map(publicUser_) };
  } },
  user_add: { role: 'admin', run: function (r, u) {
    var name = String(r.username || '').trim();
    if (!/^[A-Za-z0-9._-]{3,32}$/.test(name)) return { ok: false, error: 'ชื่อผู้ใช้ 3–32 ตัว ใช้ a-z 0-9 . _ - เท่านั้น' };
    if (String(r.password || '').length < 8) return { ok: false, error: 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัว' };
    if (ROLES.indexOf(r.role) < 0 || !String(r.display || '').trim()) return { ok: false, error: 'ข้อมูลไม่ครบ' };
    if (findRow_(sheet_('users'), name)) return { ok: false, error: 'ชื่อผู้ใช้นี้มีอยู่แล้ว' };
    addUser_(name, String(r.display).trim(), r.role, r.password);
    log_(u.username, 'user_add', name + ' (' + r.role + ')');
    return {};
  } },
  user_set: { role: 'admin', run: function (r, u) {
    var sh = sheet_('users'), row = findRow_(sh, r.username);
    if (!row) return { ok: false, error: 'ไม่พบผู้ใช้' };
    if (r.username === u.username && (r.active === '0' || r.role)) return { ok: false, error: 'เปลี่ยนสิทธิ์หรือปิดบัญชีตัวเองไม่ได้' };
    if (r.password) {
      if (String(r.password).length < 8) return { ok: false, error: 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัว' };
      setPassword_(r.username, r.password);
    }
    if (r.role && ROLES.indexOf(r.role) >= 0) sh.getRange(row, U_HEAD.indexOf('role') + 1).setValue(r.role);
    if (r.active === '0' || r.active === '1') sh.getRange(row, U_HEAD.indexOf('active') + 1).setValue(r.active);
    log_(u.username, 'user_set', r.username + (r.password ? ' รหัสใหม่' : '') + (r.role ? ' ' + r.role : '') + (r.active ? ' active=' + r.active : ''));
    return {};
  } },
  audit: { role: 'admin', run: function () {
    var sh = sheet_('audit'), n = sh.getLastRow() - 1;
    if (n <= 0) return { log: [] };
    var k = Math.min(n, 200);
    var v = sh.getRange(sh.getLastRow() - k + 1, 1, k, A_HEAD.length).getValues().reverse();
    return { log: v.map(function (x) { return { at: String(x[0]), username: x[1], action: x[2], detail: x[3] }; }) };
  } },
  backup_now: { role: 'admin', run: function (r, u) {
    var f = backup_('manual');
    log_(u.username, 'backup', f.getName());
    return { name: f.getName(), url: f.getUrl() };
  } },
  backups: { role: 'admin', run: function () {
    var props = PropertiesService.getScriptProperties();
    return { files: listBackups_().slice(0, 40).map(function (f) {
      return { name: f.getName(), url: f.getUrl(), at: Utilities.formatDate(f.getDateCreated(), 'Asia/Bangkok', 'yyyy-MM-dd HH:mm') };
    }), folder: DriveApp.getFolderById(props.getProperty('BACKUP_ID')).getUrl(),
      db: SpreadsheetApp.openById(props.getProperty('DB_ID')).getUrl() };
  } }
};

// =============================================================== ข้อมูล

function sheet_(name) {
  var id = PropertiesService.getScriptProperties().getProperty('DB_ID');
  if (!id) throw new Error('ยังไม่ได้รัน setup');
  return SpreadsheetApp.openById(id).getSheetByName(name);
}

function readAll_(sh) {
  var lr = sh.getLastRow(), lc = sh.getLastColumn();
  if (lr < 2) return [];
  var v = sh.getRange(1, 1, lr, lc).getDisplayValues();
  var head = v[0];
  return v.slice(1).map(function (row) {
    var o = {};
    head.forEach(function (h, i) { o[h] = row[i]; });
    return o;
  });
}

function findRow_(sh, key) {
  if (!key || sh.getLastRow() < 2) return 0;
  var hit = sh.getRange(2, 1, sh.getLastRow() - 1, 1).createTextFinder(String(key)).matchEntireCell(true).findNext();
  return hit ? hit.getRow() : 0;
}

function rowToDoc_(x) {
  var d = { id: x.id };
  DELIVERY_FIELDS.forEach(function (k) {
    var v = x[k];
    if (v === '' || v == null) { d[k] = null; return; }
    d[k] = INT_FIELDS.indexOf(k) >= 0 && /^-?\d+$/.test(v) ? Number(v) : v;
  });
  try { d.infants = JSON.parse(x.infants_json || '[]'); } catch (e) { d.infants = []; }
  ['source', 'created_by', 'created_at', 'updated_by', 'updated_at'].forEach(function (k) { d[k] = x[k] || null; });
  d.deleted = x.deleted === '1';
  return d;
}

function validate_(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.deliver_date || '')) return 'วันที่คลอดไม่ถูกต้อง';
  if (!d.mother_hn && !d.mother_name) return 'ต้องมี HN หรือชื่อมารดา';
  if (d.infants && !Array.isArray(d.infants)) return 'ข้อมูลทารกไม่ถูกต้อง';
  return '';
}

function upsert_(d, u, source) {
  var sh = sheet_('deliveries');
  var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var id = d.id && /^[A-Za-z0-9_-]{4,40}$/.test(d.id) ? d.id : 'd' + Utilities.getUuid().replace(/-/g, '').slice(0, 14);
  var row = findRow_(sh, id);
  var now = Utilities.formatDate(new Date(), 'Asia/Bangkok', "yyyy-MM-dd'T'HH:mm:ss");
  var old = row ? sh.getRange(row, 1, 1, head.length).getDisplayValues()[0] : null;
  var get = function (k) { return old ? old[head.indexOf(k)] : ''; };
  var infants = (d.infants || []).slice(0, 6).map(function (i) {
    var o = {};
    ['hn', 'name', 'birth_time', 'sex', 'outcome', 'apgar1', 'apgar5', 'apgar10', 'bw', 'attendant'].forEach(function (k) {
      o[k] = i[k] === undefined || i[k] === '' ? null : i[k];
    });
    return o;
  });
  var rec = { id: id, infants_json: JSON.stringify(infants), source: old ? get('source') : String(source || 'form').slice(0, 80),
    created_by: old ? get('created_by') : u.username, created_at: old ? get('created_at') : now,
    updated_by: u.username, updated_at: now, deleted: old ? get('deleted') : '' };
  DELIVERY_FIELDS.forEach(function (k) {
    var v = d[k];
    rec[k] = v === null || v === undefined ? '' : String(v).slice(0, 5000);
  });
  var values = head.map(function (h) { return rec[h] !== undefined ? rec[h] : (old ? get(h) : ''); });
  if (!row) row = sh.getLastRow() + 1;
  sh.getRange(row, 1, 1, head.length).setNumberFormat('@').setValues([values]);
  var out = rowToDoc_(rec);
  return { doc: out, created: !old };
}

function setDeleted_(id, flag, u) {
  var sh = sheet_('deliveries'), row = findRow_(sh, id);
  if (!row) return false;
  var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  sh.getRange(row, head.indexOf('deleted') + 1).setValue(flag);
  sh.getRange(row, head.indexOf('updated_by') + 1).setValue(u.username);
  sh.getRange(row, head.indexOf('updated_at') + 1).setValue(Utilities.formatDate(new Date(), 'Asia/Bangkok', "yyyy-MM-dd'T'HH:mm:ss"));
  return true;
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

// =============================================================== ผู้ใช้ / เข้าสู่ระบบ

function hash_(salt, pw) {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + pw, Utilities.Charset.UTF_8);
  for (var i = 0; i < 500; i++) b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, b.concat(Utilities.newBlob(salt).getBytes()));
  return Utilities.base64Encode(b);
}

function addUser_(name, display, role, pw) {
  var salt = Utilities.getUuid();
  var sh = sheet_('users');
  var row = sh.getLastRow() + 1;
  sh.getRange(row, 1, 1, U_HEAD.length).setNumberFormat('@').setValues([[name, display, role, salt, hash_(salt, pw), '1',
    Utilities.formatDate(new Date(), 'Asia/Bangkok', "yyyy-MM-dd'T'HH:mm:ss")]]);
}

function setPassword_(name, pw) {
  var sh = sheet_('users'), row = findRow_(sh, name);
  var salt = Utilities.getUuid();
  sh.getRange(row, U_HEAD.indexOf('salt') + 1, 1, 2).setValues([[salt, hash_(salt, pw)]]);
}

function checkPassword_(name, pw) {
  var u = readAll_(sheet_('users')).filter(function (x) { return x.username === name && x.active === '1'; })[0];
  return u && hash_(u.salt, pw) === u.hash ? u : null;
}

function login_(r) {
  var name = String(r.username || '').trim().slice(0, 32);
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('f_' + name) || 0);
  if (fails >= MAX_FAIL) return { ok: false, error: 'ใส่รหัสผิดหลายครั้ง ลองใหม่อีก 15 นาที' };
  var u = checkPassword_(name, String(r.password || ''));
  if (!u) {
    cache.put('f_' + name, String(fails + 1), 900);
    log_(name, 'login_fail');
    return { ok: false, error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' };
  }
  cache.remove('f_' + name);
  var token = Utilities.getUuid() + Utilities.getUuid();
  cache.put('s_' + token, JSON.stringify(publicUser_(u)), SESSION_SEC);
  log_(name, 'login');
  return { ok: true, token: token, user: publicUser_(u), version: APP_VERSION };
}

function session_(token) {
  if (!token || String(token).length < 40) return null;
  var s = CacheService.getScriptCache().get('s_' + token);
  if (!s) return null;
  var u = JSON.parse(s);
  // บัญชีถูกปิด/เปลี่ยนสิทธิ์ระหว่างใช้งาน → ใช้ค่าล่าสุดจากชีต
  var now = readAll_(sheet_('users')).filter(function (x) { return x.username === u.username; })[0];
  if (!now || now.active !== '1') return null;
  u.role = now.role;
  u.display = now.display;
  return u;
}

function publicUser_(u) {
  return { username: u.username, display: u.display, role: u.role, active: u.active === undefined ? '1' : u.active, created_at: u.created_at || '' };
}

function log_(user, action, detail) {
  try {
    var sh = sheet_('audit');
    sh.appendRow([Utilities.formatDate(new Date(), 'Asia/Bangkok', "yyyy-MM-dd'T'HH:mm:ss"), user || '', action, detail || '']);
  } catch (e) { /* บันทึก log ไม่ได้ ไม่ให้งานหลักล้ม */ }
}

// =============================================================== สำรองข้อมูล

function dailyBackup() {
  backup_('auto');
}

function backup_(kind) {
  var props = PropertiesService.getScriptProperties();
  var folder = DriveApp.getFolderById(props.getProperty('BACKUP_ID'));
  var src = DriveApp.getFileById(props.getProperty('DB_ID'));
  var name = 'LR_Register_สำรอง_' + Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd_HHmm') + (kind === 'manual' ? '_manual' : '');
  var copy = src.makeCopy(name, folder);
  var files = listBackups_();
  files.slice(BACKUP_KEEP).forEach(function (f) { f.setTrashed(true); });
  return copy;
}

function listBackups_() {
  var folder = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('BACKUP_ID'));
  var it = folder.getFiles(), out = [];
  while (it.hasNext()) { var f = it.next(); if (f.getName().indexOf('LR_Register_สำรอง_') === 0) out.push(f); }
  return out.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
