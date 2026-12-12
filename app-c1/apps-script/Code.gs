/**
 * Upload Dokumen Hasil Suara Pemilu 2024 — Backend Google Apps Script
 * Dibuat oleh RSPP DPW PKS Sumsel, 2026.
 *
 * Database : Google Sheet tempat script ini ditempel (Extensions > Apps Script)
 * File     : Folder Google Drive, ID-nya disimpan di Script Properties "FOLDER_ID"
 *
 * Langkah setup ada di README.md (bagian "Setup Backend").
 */

// ====== KONFIGURASI ======
var SESSION_DAYS = 7;            // lama login berlaku
var MAX_FILE_MB = 35;            // batas kiriman SEKALI JALAN; file lebih besar otomatis dikirim bertahap (tanpa batas)
var CHUNK_TTL = 21600;           // sesi upload bertahap disimpan 6 jam
var FRESH_MINUTES = 60;          // keterangan boleh dikoreksi tanpa password selama 60 menit setelah upload oleh orang yang sama
var JENIS = ['dprri', 'prov', 'kab', 'dpd', 'pilpres'];
var JENIS_LABEL = { dprri: 'DPR RI', prov: 'DPRD Provinsi', kab: 'DPRD Kab/Kota', dpd: 'DPD RI', pilpres: 'Pilpres' };
var TINGKAT = ['DPR RI', 'DPRD Provinsi', 'DPRD Kab/Kota', 'DPD RI'];
var ROLES = ['superadmin', 'admin', 'dpd'];
var SH_DH = 'D Hasil';           // nama tab sheet data Rekap Kecamatan (dulu 'C1')
var RESET_MINUTES = 15;          // kode lupa password berlaku 15 menit
var APP_NAME = 'Upload Dokumen Hasil Suara Pemilu 2024';

var SHEETS = {
  Users: ['id', 'username', 'nama', 'role', 'dpdId', 'passHash', 'salt', 'aktif', 'createdAt', 'lastLogin', 'email', 'resetHash', 'resetExp', 'resetTries'],
  Sessions: ['token', 'userId', 'expires'],
  DPD: ['id', 'nama', 'jumlahKecamatan', 'updatedAt'],
  'D Hasil': ['id', 'dpdId', 'jenis', 'keterangan', 'fileName', 'fileId', 'fileUrl', 'mime', 'size', 'uploader', 'uploadedAt', 'userId', 'updatedAt', 'updatedBy', 'namaAsli'],
  Bacaleg: ['id', 'dpdId', 'nama', 'tingkat', 'profil', 'pengusul', 'pencatat', 'createdAt', 'userId', 'updatedAt', 'updatedBy'],
  Log: ['id', 'waktu', 'userId', 'username', 'dpdId', 'aksi', 'objek', 'objekId', 'detail', 'alasan'],
  Submissions: ['id', 'dpdId', 'userId', 'uploader', 'submittedAt', 'totalC1', 'totalBacaleg'],
  Settings: ['key', 'value']
};

var DPD_SUMSEL = [
  'Kota Palembang', 'Kota Prabumulih', 'Kota Pagar Alam', 'Kota Lubuklinggau',
  'Kab. Banyuasin', 'Kab. Empat Lawang', 'Kab. Lahat', 'Kab. Muara Enim',
  'Kab. Musi Banyuasin', 'Kab. Musi Rawas', 'Kab. Musi Rawas Utara', 'Kab. Ogan Ilir',
  'Kab. Ogan Komering Ilir', 'Kab. Ogan Komering Ulu', 'Kab. OKU Selatan', 'Kab. OKU Timur',
  'Kab. Penukal Abab Lematang Ilir'
];

// ====== SETUP (jalankan sekali dari editor) ======
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  // migrasi: tab lama 'C1' diganti nama menjadi 'D Hasil' (data tetap)
  var old = ss.getSheetByName('C1');
  if (old && !ss.getSheetByName(SH_DH)) old.setName(SH_DH);
  Object.keys(SHEETS).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    if (sh.getLastRow() === 0) {
      sh.appendRow(SHEETS[name]);
      sh.setFrozenRows(1);
      sh.getRange(1, 1, 1, SHEETS[name].length).setFontWeight('bold');
    } else {
      // migrasi: tambahkan kolom baru di ujung kanan kalau belum ada (data lama aman)
      var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
      SHEETS[name].forEach(function (col) {
        if (head.indexOf(col) < 0) {
          var c = sh.getLastColumn() + 1;
          sh.getRange(1, c).setValue(col).setFontWeight('bold');
          head.push(col);
        }
      });
    }
  });
  if (rows_('DPD').length === 0) {
    DPD_SUMSEL.forEach(function (n, i) {
      append_('DPD', { id: 'dpd' + pad_(i + 1), nama: 'DPD PKS ' + n, jumlahKecamatan: '', updatedAt: now_() });
    });
  }
  if (rows_('Settings').length === 0) {
    append_('Settings', { key: 'waAdmin', value: '' });
    append_('Settings', { key: 'namaAdmin', value: 'Admin RSPP DPW PKS Sumsel' });
    append_('Settings', { key: 'appUrl', value: '' });
  }
  var msg = 'Setup selesai.';
  if (!rows_('Users').some(function (u) { return u.role === 'superadmin'; })) {
    var pass = Utilities.getUuid().slice(0, 10);
    createUser_({ username: 'superadmin', nama: 'Super Admin', role: 'superadmin', dpdId: '', password: pass });
    msg += '\nAkun superadmin dibuat.\nUsername: superadmin\nPassword: ' + pass + '\n(SEGERA ganti setelah login)';
  }
  var akun = buatAkunDpd_();
  if (akun.length) {
    msg += '\n\nAkun operator DPD dibuat (' + akun.length + '). Catat dan bagikan ke masing-masing DPD:\n' +
      akun.map(function (a) { return '- ' + a.dpd + ' → username: ' + a.username + ' | password: ' + a.password; }).join('\n') +
      '\nOperator bisa mengisi email di menu Akun Saya supaya bisa reset password sendiri.';
  }
  if (!PropertiesService.getScriptProperties().getProperty('FOLDER_ID')) {
    msg += '\n\nPERHATIAN: Script Property FOLDER_ID belum diisi.';
  }
  msg += '\n\nNotifikasi WA: ' + aturTriggerRingkasan_();
  try { bersihkanUploadGagal(); } catch (e) { /* abaikan */ }
  Logger.log(msg);
  return msg;
}

// Buat akun operator untuk setiap DPD yang belum punya. Username: dpd.<nama kab/kota>, contoh dpd.palembang
function buatAkunDpd_() {
  var users = rows_('Users');
  var out = [];
  rows_('DPD').forEach(function (d) {
    if (users.some(function (u) { return u.role === 'dpd' && u.dpdId === d.id; })) return;
    var nm = String(d.nama).replace(/^DPD PKS\s+/i, '');
    var uname = 'dpd.' + nm.replace(/^(Kota|Kab\.?|Kabupaten)\s+/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (users.some(function (u) { return String(u.username).toLowerCase() === uname; })) uname += '.' + d.id;
    var pass = randPass_();
    users.push(createUser_({ username: uname, nama: 'Operator ' + nm, role: 'dpd', dpdId: d.id, password: pass }));
    out.push({ dpd: nm, username: uname, password: pass });
  });
  return out;
}

function randPass_() {
  var c = 'abcdefghjkmnpqrstuvwxyz23456789', s = '';
  for (var i = 0; i < 8; i++) s += c.charAt(Math.floor(Math.random() * c.length));
  return s;
}

// ====== HTTP ENTRY ======
function doGet() {
  return json_({ ok: true, app: 'Upload Dokumen Hasil Suara Pemilu 2024', time: now_() });
}

function doPost(e) {
  try {
    var req = JSON.parse(e.postData.contents || '{}');
    var action = req.action;
    if (action === 'login') return json_(login_(req));
    if (action === 'forgotPassword') return json_({ ok: true, data: forgotPassword_(req) });
    if (action === 'resetWithCode') return json_({ ok: true, data: resetWithCode_(req) });
    var user = auth_(req.token);
    var h = HANDLERS[action];
    if (!h) throw new Error('Aksi tidak dikenal: ' + action);
    if (h.roles && h.roles.indexOf(user.role) < 0) throw new Error('Akses ditolak');
    return json_({ ok: true, data: h.fn(req, user) });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

var ALL = ['superadmin', 'admin', 'dpd'];
var ADM = ['superadmin', 'admin'];
var SUP = ['superadmin'];

var HANDLERS = {
  me: { roles: ALL, fn: function (r, u) { return publicUser_(u); } },
  logout: { roles: ALL, fn: function (r) { deleteWhere_('Sessions', 'token', r.token); return true; } },
  changePassword: { roles: ALL, fn: changePassword_ },
  saveMyEmail: { roles: ALL, fn: saveMyEmail_ },

  listDpd: { roles: ALL, fn: function (r, u) {
    var all = rows_('DPD');
    return u.role === 'dpd' ? all.filter(function (d) { return d.id === u.dpdId; }) : all;
  } },
  setKecamatan: { roles: ALL, fn: setKecamatan_ },

  listC1: { roles: ALL, fn: function (r, u) { return rows_(SH_DH).filter(scopeFilter_(r, u)); } },
  uploadC1: { roles: ['dpd', 'superadmin'], fn: uploadC1_ },
  updateC1: { roles: ['dpd', 'superadmin'], fn: updateC1_ },
  editC1: { roles: ['dpd', 'superadmin'], fn: editC1_ },
  deleteC1: { roles: ['dpd', 'superadmin'], fn: deleteC1_ },
  startUpload: { roles: ['superadmin', 'dpd'], fn: startUpload_ },
  uploadChunk: { roles: ['superadmin', 'dpd'], fn: uploadChunk_ },
  uploadStatus: { roles: ['superadmin', 'dpd'], fn: uploadStatus_ },
  getFileChunk: { roles: ALL, fn: getFileChunk_ },
  getFile: { roles: ALL, fn: getFile_ },
  listLog: { roles: ALL, fn: function (r, u) {
    return rows_('Log').filter(scopeFilter_(r, u)).sort(function (a, b) { return String(b.waktu).localeCompare(String(a.waktu)); });
  } },

  listBacaleg: { roles: ALL, fn: function (r, u) { return rows_('Bacaleg').filter(scopeFilter_(r, u)); } },
  saveBacaleg: { roles: ['dpd', 'superadmin'], fn: saveBacaleg_ },
  deleteBacaleg: { roles: ['dpd', 'superadmin'], fn: deleteBacaleg_ },

  submit: { roles: ['dpd', 'superadmin'], fn: submit_ },
  dashboard: { roles: ALL, fn: dashboard_ },

  getSettings: { roles: ALL, fn: function (r, u) { return publicSettings_(u); } },
  saveSettings: { roles: SUP, fn: saveSettings_ },
  testWa: { roles: SUP, fn: testWa_ },
  listUsers: { roles: SUP, fn: function () { return rows_('Users').map(publicUser_); } },
  saveUser: { roles: SUP, fn: saveUser_ },
  resetPassword: { roles: SUP, fn: resetPassword_ },
  saveDpd: { roles: SUP, fn: saveDpd_ }
};

// ====== AUTH ======
function login_(req) {
  var uname = String(req.username || '').trim().toLowerCase();
  var u = rows_('Users').filter(function (x) { return String(x.username).toLowerCase() === uname; })[0];
  if (!u || hash_(String(req.password || ''), u.salt) !== u.passHash) return { ok: false, error: 'Username atau password salah' };
  if (!truthy_(u.aktif)) return { ok: false, error: 'Akun dinonaktifkan. Hubungi admin.' };
  var token = Utilities.getUuid() + Utilities.getUuid().slice(0, 8);
  var exp = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  withLock_(function () {
    append_('Sessions', { token: token, userId: u.id, expires: exp });
    update_('Users', u.id, { lastLogin: now_() });
    // bersihkan sesi kedaluwarsa
    var nowIso = new Date().toISOString();
    rows_('Sessions').filter(function (s) { return s.expires < nowIso; })
      .forEach(function (s) { deleteWhere_('Sessions', 'token', s.token); });
  });
  return { ok: true, data: { token: token, user: publicUser_(u) } };
}

function auth_(token) {
  if (!token) throw new Error('Sesi habis, silakan login lagi');
  var cache = CacheService.getScriptCache();
  var cached = cache.get('s_' + token);
  var userId = cached;
  if (!userId) {
    var s = rows_('Sessions').filter(function (x) { return x.token === token; })[0];
    if (!s || s.expires < new Date().toISOString()) throw new Error('Sesi habis, silakan login lagi');
    userId = s.userId;
    cache.put('s_' + token, userId, 1800);
  }
  var u = rows_('Users').filter(function (x) { return x.id === userId; })[0];
  if (!u || !truthy_(u.aktif)) throw new Error('Akun tidak aktif');
  return u;
}

function publicUser_(u) {
  var dpd = u.dpdId ? rows_('DPD').filter(function (d) { return d.id === u.dpdId; })[0] : null;
  return { id: u.id, username: u.username, nama: u.nama, role: u.role, dpdId: u.dpdId || '',
    dpdNama: dpd ? dpd.nama : '', aktif: truthy_(u.aktif), lastLogin: u.lastLogin || '', createdAt: u.createdAt || '', email: u.email || '' };
}

function changePassword_(r, u) {
  if (hash_(String(r.oldPassword || ''), u.salt) !== u.passHash) throw new Error('Password lama salah');
  if (String(r.newPassword || '').length < 6) throw new Error('Password baru minimal 6 karakter');
  var salt = Utilities.getUuid();
  update_('Users', u.id, { salt: salt, passHash: hash_(r.newPassword, salt) });
  return true;
}

// ====== EMAIL & LUPA PASSWORD ======
function normEmail_(e) {
  var v = String(e || '').trim().toLowerCase();
  if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new Error('Format email tidak valid');
  return v;
}

function checkEmailFree_(email, userId) {
  if (!email) return;
  var dup = rows_('Users').filter(function (x) { return String(x.email).toLowerCase() === email && x.id !== userId; })[0];
  if (dup) throw new Error('Email sudah dipakai akun lain');
}

// User mengisi / mengganti email sendiri (perlu password supaya aman)
function saveMyEmail_(r, u) {
  verifyPass_(u, r.password);
  var email = normEmail_(r.email);
  return withLock_(function () {
    checkEmailFree_(email, u.id);
    update_('Users', u.id, { email: email });
    return { email: email };
  });
}

function maskEmail_(e) {
  var p = String(e).split('@');
  var n = p[0];
  return (n.length <= 2 ? n.charAt(0) + '*' : n.slice(0, 2) + new Array(Math.max(2, n.length - 2) + 1).join('*')) + '@' + p[1];
}

// Langkah 1: kirim kode 6 angka ke email akun. Input: username atau email.
function forgotPassword_(req) {
  var key = String(req.username || '').trim().toLowerCase();
  if (!key) throw new Error('Isi username atau email');
  var u = rows_('Users').filter(function (x) {
    return String(x.username).toLowerCase() === key || (x.email && String(x.email).toLowerCase() === key);
  })[0];
  if (!u || !truthy_(u.aktif)) throw new Error('Akun tidak ditemukan atau tidak aktif');
  if (!u.email) throw new Error('Akun ini belum punya email. Hubungi admin untuk reset password.');
  // cegah kirim berulang: tunggu 60 detik
  if (u.resetExp && new Date(u.resetExp).getTime() - Date.now() > (RESET_MINUTES - 1) * 60000) {
    throw new Error('Kode baru saja dikirim. Tunggu 1 menit sebelum minta lagi.');
  }
  var code = String(Math.floor(100000 + Math.random() * 900000));
  var exp = new Date(Date.now() + RESET_MINUTES * 60000).toISOString();
  withLock_(function () { update_('Users', u.id, { resetHash: hash_(code, u.salt), resetExp: exp, resetTries: 0 }); });
  MailApp.sendEmail({
    to: u.email,
    subject: 'Kode reset password - ' + APP_NAME,
    body: 'Halo ' + (u.nama || u.username) + ',\n\n' +
      'Kode untuk reset password akun "' + u.username + '":\n\n    ' + code + '\n\n' +
      'Kode berlaku ' + RESET_MINUTES + ' menit. Kalau Anda tidak meminta reset password, abaikan email ini.\n\n' +
      APP_NAME + '\nRSPP DPW PKS Sumsel'
  });
  return { username: u.username, email: maskEmail_(u.email), minutes: RESET_MINUTES };
}

// Langkah 2: cek kode lalu ganti password.
function resetWithCode_(req) {
  var key = String(req.username || '').trim().toLowerCase();
  var u = rows_('Users').filter(function (x) {
    return String(x.username).toLowerCase() === key || (x.email && String(x.email).toLowerCase() === key);
  })[0];
  if (!u || !u.resetHash) throw new Error('Minta kode reset dulu');
  if (!u.resetExp || new Date(u.resetExp).getTime() < Date.now()) throw new Error('Kode sudah kedaluwarsa. Minta kode baru.');
  var tries = parseInt(u.resetTries, 10) || 0;
  if (tries >= 5) throw new Error('Terlalu banyak percobaan. Minta kode baru.');
  if (hash_(String(req.code || '').trim(), u.salt) !== u.resetHash) {
    update_('Users', u.id, { resetTries: tries + 1 });
    throw new Error('Kode salah. Sisa percobaan: ' + (4 - tries));
  }
  if (String(req.newPassword || '').length < 6) throw new Error('Password baru minimal 6 karakter');
  var salt = Utilities.getUuid();
  withLock_(function () {
    update_('Users', u.id, { salt: salt, passHash: hash_(String(req.newPassword), salt), resetHash: '', resetExp: '', resetTries: 0 });
    clearSessions_(u.id);
  });
  return true;
}

// ====== USERS (superadmin) ======
function createUser_(d) {
  var salt = Utilities.getUuid();
  var row = { id: 'u' + Date.now().toString(36) + Math.floor(Math.random() * 1e4), username: String(d.username).trim().toLowerCase(),
    nama: d.nama || '', role: d.role, dpdId: d.role === 'dpd' ? d.dpdId : '', passHash: hash_(String(d.password), salt),
    salt: salt, aktif: true, createdAt: now_(), lastLogin: '', email: d.email ? normEmail_(d.email) : '' };
  append_('Users', row);
  return row;
}

function saveUser_(r) {
  var d = r.user || {};
  if (ROLES.indexOf(d.role) < 0) throw new Error('Role tidak valid');
  if (d.role === 'dpd' && !d.dpdId) throw new Error('Pilih DPD untuk user dengan role DPD');
  if (!/^[a-z0-9._-]{3,}$/i.test(String(d.username || ''))) throw new Error('Username minimal 3 karakter (huruf, angka, titik, minus)');
  var email = normEmail_(d.email);
  return withLock_(function () {
    checkEmailFree_(email, d.id);
    var users = rows_('Users');
    var dup = users.filter(function (x) { return String(x.username).toLowerCase() === String(d.username).toLowerCase() && x.id !== d.id; })[0];
    if (dup) throw new Error('Username sudah dipakai');
    if (d.id) {
      update_('Users', d.id, { username: String(d.username).toLowerCase(), nama: d.nama, role: d.role,
        dpdId: d.role === 'dpd' ? d.dpdId : '', aktif: d.aktif !== false, email: email });
      if (d.aktif === false) clearSessions_(d.id);
      return publicUser_(rows_('Users').filter(function (x) { return x.id === d.id; })[0]);
    }
    if (String(d.password || '').length < 6) throw new Error('Password minimal 6 karakter');
    return publicUser_(createUser_(d));
  });
}

function resetPassword_(r) {
  if (String(r.password || '').length < 6) throw new Error('Password minimal 6 karakter');
  var salt = Utilities.getUuid();
  update_('Users', r.userId, { salt: salt, passHash: hash_(r.password, salt) });
  clearSessions_(r.userId);
  return true;
}

function clearSessions_(userId) {
  rows_('Sessions').filter(function (s) { return s.userId === userId; })
    .forEach(function (s) { deleteWhere_('Sessions', 'token', s.token); CacheService.getScriptCache().remove('s_' + s.token); });
}

// ====== DPD ======
function setKecamatan_(r, u) {
  var dpdId = u.role === 'dpd' ? u.dpdId : r.dpdId;
  if (u.role === 'admin') throw new Error('Akses ditolak');
  var n = parseInt(r.jumlahKecamatan, 10);
  if (!(n > 0 && n < 200)) throw new Error('Jumlah kecamatan tidak valid');
  update_('DPD', dpdId, { jumlahKecamatan: n, updatedAt: now_() });
  return true;
}

function saveDpd_(r) {
  var d = r.dpd || {};
  return withLock_(function () {
    if (d.id) { update_('DPD', d.id, { nama: d.nama, jumlahKecamatan: d.jumlahKecamatan || '', updatedAt: now_() }); return d; }
    var row = { id: 'dpd' + Date.now().toString(36), nama: d.nama, jumlahKecamatan: d.jumlahKecamatan || '', updatedAt: now_() };
    append_('DPD', row);
    return row;
  });
}

// ====== REKAP KECAMATAN (D HASIL) — sheet 'D Hasil' ======
function scopeFilter_(r, u) {
  return function (row) {
    if (u.role === 'dpd') return row.dpdId === u.dpdId;
    return !r.dpdId || row.dpdId === r.dpdId;
  };
}

function targetDpd_(r, u) {
  if (u.role === 'dpd') return u.dpdId;
  if (!r.dpdId) throw new Error('dpdId wajib');
  return r.dpdId;
}

function uploadC1_(r, u) {
  var dpdId = targetDpd_(r, u);
  if (JENIS.indexOf(r.jenis) < 0) throw new Error('Tingkatan tidak valid');
  if (!String(r.uploader || '').trim()) throw new Error('Nama pengupload wajib diisi');
  var safe = safeName_(r.fileName);
  var file, size;
  if (r.uploadId) {
    // file besar: sudah dikirim bertahap lewat startUpload/uploadChunk
    var prev = doneUpload_(r.uploadId);
    if (prev) return prev; // permintaan diulang setelah koneksi putus: jangan catat dobel
    file = takeUploaded_(r.uploadId, u, dpdId, r.jenis);
    size = file.getSize();
  } else {
    if (!r.base64) throw new Error('File kosong');
    var bytes = Utilities.base64Decode(r.base64);
    file = jenisFolder_(dpdId, r.jenis).createFile(Utilities.newBlob(bytes, r.mime || 'application/octet-stream', safe));
    size = bytes.length;
  }
  var row = { id: 'c' + Date.now().toString(36) + Math.floor(Math.random() * 1e4), dpdId: dpdId, jenis: r.jenis,
    keterangan: String(r.keterangan || '').trim(), fileName: safe, fileId: file.getId(), fileUrl: file.getUrl(),
    mime: r.mime || '', size: size, uploader: String(r.uploader).trim(), uploadedAt: now_(), userId: u.id, namaAsli: safe };
  withLock_(function () {
    row.fileName = applyName_(row, extOf_(safe), rows_(SH_DH));
    append_(SH_DH, row);
    log_(u, dpdId, 'UPLOAD', 'D Hasil', row.id, 'D Hasil ' + JENIS_LABEL[r.jenis] + ' · ' + row.fileName + ' (asli: ' + safe + ')' + (row.keterangan ? ' · "' + row.keterangan + '"' : ''), '');
  });
  if (r.uploadId) CacheService.getScriptCache().put('upDone_' + r.uploadId, row.id, CHUNK_TTL);
  try { notifyUpload_(row); } catch (e) { /* notifikasi gagal tidak membatalkan upload */ }
  return row;
}

function c1Row_(id, u) {
  var row = rows_(SH_DH).filter(function (x) { return x.id === id; })[0];
  if (!row || (u.role === 'dpd' && row.dpdId !== u.dpdId)) throw new Error('Data tidak ditemukan');
  return row;
}

function isFresh_(createdIso, ownerId, u) {
  return ownerId === u.id && createdIso && (Date.now() - new Date(createdIso).getTime()) < FRESH_MINUTES * 60000;
}

function verifyPass_(u, password) {
  if (!password || hash_(String(password), u.salt) !== u.passHash) throw new Error('Password salah. Perubahan dibatalkan.');
}

// Koreksi cepat keterangan dari halaman Input. Tanpa password hanya untuk upload sendiri < 60 menit.
function updateC1_(r, u) {
  var row = c1Row_(r.id, u);
  if (!isFresh_(row.uploadedAt, row.userId, u)) verifyPass_(u, r.password);
  var ket = String(r.keterangan || '').trim();
  if (ket === String(row.keterangan)) return { fileName: row.fileName };
  var patch = { keterangan: ket, updatedAt: now_(), updatedBy: u.username };
  withLock_(function () {
    patch.fileName = applyName_(Object.assign({}, row, { keterangan: ket }), extOf_(row.fileName), rows_(SH_DH));
    update_(SH_DH, r.id, patch);
    log_(u, row.dpdId, 'EDIT', 'D Hasil', row.id, 'Keterangan: "' + row.keterangan + '" → "' + ket + '" (' + JENIS_LABEL[row.jenis] + ', ' + patch.fileName + ')', r.alasan);
  });
  return { fileName: patch.fileName };
}

// Edit dari tabel: keterangan, jenis, dan/atau ganti file. Selalu butuh password.
function editC1_(r, u) {
  verifyPass_(u, r.password);
  var row = c1Row_(r.id, u);
  var jenis = r.jenis || row.jenis;
  if (JENIS.indexOf(jenis) < 0) throw new Error('Tingkatan tidak valid');
  var ket = r.keterangan !== undefined ? String(r.keterangan).trim() : String(row.keterangan);
  if (!ket) throw new Error('Keterangan wajib diisi');
  var patch = { keterangan: ket, jenis: jenis, updatedAt: now_(), updatedBy: u.username };
  var notes = [];
  if (ket !== String(row.keterangan)) notes.push('Keterangan: "' + row.keterangan + '" → "' + ket + '"');
  if (jenis !== row.jenis) notes.push('Jenis: ' + JENIS_LABEL[row.jenis] + ' → ' + JENIS_LABEL[jenis]);
  var aksi = 'EDIT';
  if (r.base64 || r.uploadId) {
    var safe = safeName_(r.fileName), file, size;
    if (r.uploadId) {
      if (doneUpload_(r.uploadId)) return c1Row_(r.id, u); // diulang setelah koneksi putus
      file = takeUploaded_(r.uploadId, u, row.dpdId, jenis);
      size = file.getSize();
    } else {
      var bytes = Utilities.base64Decode(r.base64);
      file = jenisFolder_(row.dpdId, jenis).createFile(Utilities.newBlob(bytes, r.mime || 'application/octet-stream', safe));
      size = bytes.length;
    }
    trashFile_(row.fileId);
    patch.fileName = safe; patch.namaAsli = safe; patch.fileId = file.getId(); patch.fileUrl = file.getUrl();
    patch.mime = r.mime || ''; patch.size = size;
    notes.push('File diganti dengan ' + safe + ' (file lama dihapus dari Drive)');
    aksi = 'GANTI_FILE';
  } else if (jenis !== row.jenis && row.fileId) {
    try { DriveApp.getFileById(row.fileId).moveTo(jenisFolder_(row.dpdId, jenis)); } catch (e) {}
  }
  if (!notes.length) return row;
  withLock_(function () {
    var next = Object.assign({}, row, patch);
    patch.fileName = applyName_(next, extOf_(patch.namaAsli || row.fileName), rows_(SH_DH));
    update_(SH_DH, row.id, patch);
    log_(u, row.dpdId, aksi, 'D Hasil', row.id, notes.join('; '), r.alasan);
  });
  if (r.uploadId) CacheService.getScriptCache().put('upDone_' + r.uploadId, row.id, CHUNK_TTL);
  return Object.assign(row, patch);
}

function deleteC1_(r, u) {
  verifyPass_(u, r.password);
  var row = c1Row_(r.id, u);
  trashFile_(row.fileId);
  withLock_(function () {
    deleteWhere_(SH_DH, 'id', r.id);
    log_(u, row.dpdId, 'HAPUS', 'D Hasil', row.id, 'D Hasil ' + JENIS_LABEL[row.jenis] + ' "' + row.keterangan + '" · ' + row.fileName + ' (diupload ' + row.uploader + ') dihapus, file dihapus dari Drive', r.alasan);
  });
  return true;
}

// ====== PENAMAAN FILE OTOMATIS ======
// Format: "<Kab/Kota> - <Tingkatan> - <Keterangan>.<ext>"
// contoh : "Kota Palembang - DPR RI - Kec. Ilir Barat I.pdf"
// Nama asli dari operator tetap disimpan di kolom namaAsli.
function extOf_(name) {
  var m = /\.([A-Za-z0-9]{1,6})$/.exec(String(name || ''));
  return m ? '.' + m[1].toLowerCase() : '';
}

function cleanName_(s) {
  return String(s || '').replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function autoName_(row, ext, all) {
  var dpd = rows_('DPD').filter(function (d) { return d.id === row.dpdId; })[0];
  var dpdName = String(dpd ? dpd.nama : row.dpdId).replace(/^DPD PKS\s+/i, '');
  var ket = cleanName_(row.keterangan).slice(0, 80) || 'Belum ada keterangan';
  var base = cleanName_(dpdName + ' - ' + JENIS_LABEL[row.jenis] + ' - ' + ket);
  var taken = {};
  (all || []).forEach(function (x) {
    // dibandingkan tanpa ekstensi, supaya "X.pdf" dan "X.jpg" tetap dibedakan dengan nomor
    if (x.id !== row.id && x.dpdId === row.dpdId && x.jenis === row.jenis) taken[String(x.fileName).replace(/\.[A-Za-z0-9]{1,6}$/, '').toLowerCase()] = true;
  });
  var name = base, n = 2;
  while (taken[name.toLowerCase()]) name = base + ' (' + (n++) + ')';
  return name + ext;
}

// Hitung nama baru dan ganti nama file di Drive. Mengembalikan nama baru (belum ditulis ke sheet).
function applyName_(row, ext, all) {
  var name = autoName_(row, ext, all);
  if (name !== row.fileName && row.fileId) {
    try { DriveApp.getFileById(row.fileId).setName(name); } catch (e) { /* file tidak ada */ }
  }
  return name;
}

// Samakan nama semua file satu DPD (dipakai saat submit, juga merapikan file lama).
function renameAll_(dpdId) {
  var all = rows_(SH_DH);
  all.filter(function (x) { return x.dpdId === dpdId; }).forEach(function (x) {
    var name = applyName_(x, extOf_(x.fileName), all);
    if (name !== x.fileName) {
      var patch = { fileName: name };
      if (!x.namaAsli) patch.namaAsli = x.fileName;
      update_(SH_DH, x.id, patch);
      x.fileName = name;
    }
  });
}

// Jalankan manual dari editor Apps Script untuk merapikan nama file SEMUA DPD sekaligus.
function rapikanNamaFile() {
  rows_('DPD').forEach(function (d) { renameAll_(d.id); });
  Logger.log('Nama file semua DPD sudah dirapikan.');
}

function trashFile_(fileId) {
  if (!fileId) return;
  try { DriveApp.getFileById(fileId).setTrashed(true); } catch (e) { /* file sudah tidak ada */ }
}

// ====== UPLOAD BERTAHAP (file besar, tanpa batas ukuran) ======
// 1. startUpload  -> server membuka sesi "resumable upload" Google Drive di folder tujuan
// 2. uploadChunk  -> browser mengirim potongan file (beberapa MB), server meneruskannya ke Drive
// 3. uploadC1 / editC1 dengan uploadId -> file dicatat di sheet seperti biasa
// Kalau koneksi putus, browser menanyakan uploadStatus lalu melanjutkan dari potongan terakhir.
function safeName_(n) { return String(n || 'file').replace(/[\\/:*?"<>|]/g, '_'); }

function upKey_(id) { return 'up_' + id; }

function getUpload_(id, u) {
  var raw = CacheService.getScriptCache().get(upKey_(id));
  if (!raw) throw new Error('Sesi upload sudah kedaluwarsa. Pilih file lagi untuk mengulang.');
  var s = JSON.parse(raw);
  if (s.userId !== u.id) throw new Error('Sesi upload bukan milik akun ini');
  return s;
}

function putUpload_(s) { CacheService.getScriptCache().put(upKey_(s.id), JSON.stringify(s), CHUNK_TTL); }

function startUpload_(r, u) {
  var size = Number(r.size) || 0;
  if (size <= 0) throw new Error('File kosong');
  var dpdId, jenis = r.jenis;
  if (r.editId) {
    // ganti file lewat Edit: cek password di awal supaya file besar tidak terlanjur terkirim
    verifyPass_(u, r.password);
    var row = c1Row_(r.editId, u);
    dpdId = row.dpdId; jenis = jenis || row.jenis;
  } else {
    dpdId = targetDpd_(r, u);
  }
  if (JENIS.indexOf(jenis) < 0) throw new Error('Tingkatan tidak valid');
  var folder = jenisFolder_(dpdId, jenis);
  var mime = r.mime || 'application/octet-stream';
  var res = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true', {
    method: 'post', contentType: 'application/json; charset=UTF-8', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(size) },
    payload: JSON.stringify({ name: '(sedang diupload) ' + safeName_(r.fileName), parents: [folder.getId()], mimeType: mime })
  });
  var loc = resHeader_(res, 'Location');
  if (res.getResponseCode() !== 200 || !loc) throw new Error('Google Drive menolak membuka sesi upload (' + res.getResponseCode() + ')');
  var s = { id: Utilities.getUuid(), url: loc, userId: u.id, dpdId: dpdId, jenis: jenis, size: size, mime: mime, fileId: '' };
  putUpload_(s);
  return { uploadId: s.id, next: 0 };
}

function resHeader_(res, name) {
  var h = res.getAllHeaders();
  var k = Object.keys(h).filter(function (x) { return x.toLowerCase() === name.toLowerCase(); })[0];
  return k ? String(h[k]) : '';
}

// Tafsirkan jawaban Drive: 308 = belum selesai (Range: bytes=0-N), 200/201 = selesai.
function chunkResult_(res, s) {
  var code = res.getResponseCode();
  if (code === 200 || code === 201) {
    var body = JSON.parse(res.getContentText() || '{}');
    s.fileId = body.id;
    putUpload_(s);
    return { done: true, next: s.size };
  }
  if (code === 308) {
    var m = /bytes=0-(\d+)/.exec(resHeader_(res, 'Range'));
    return { done: false, next: m ? Number(m[1]) + 1 : 0 };
  }
  if (code === 404 || code === 410) throw new Error('Sesi upload sudah kedaluwarsa. Pilih file lagi untuk mengulang.');
  throw new Error('Google Drive gagal menerima potongan file (' + code + ')');
}

function uploadChunk_(r, u) {
  var s = getUpload_(r.uploadId, u);
  if (s.fileId) return { done: true, next: s.size };
  var bytes = Utilities.base64Decode(r.base64 || '');
  var start = Number(r.offset) || 0;
  if (!bytes.length) throw new Error('Potongan file kosong');
  var end = start + bytes.length - 1;
  var res = UrlFetchApp.fetch(s.url, {
    method: 'put', muteHttpExceptions: true, followRedirects: false, contentType: s.mime,
    headers: { 'Content-Range': 'bytes ' + start + '-' + end + '/' + s.size }, payload: bytes
  });
  return chunkResult_(res, s);
}

// Tanya Drive sudah menerima sampai byte ke berapa (dipakai setelah koneksi putus).
function uploadStatus_(r, u) {
  var s = getUpload_(r.uploadId, u);
  if (s.fileId) return { done: true, next: s.size };
  var res = UrlFetchApp.fetch(s.url, {
    method: 'put', muteHttpExceptions: true, followRedirects: false,
    headers: { 'Content-Range': 'bytes */' + s.size }, payload: ''
  });
  return chunkResult_(res, s);
}

function doneUpload_(uploadId) {
  var id = CacheService.getScriptCache().get('upDone_' + uploadId);
  if (!id) return null;
  return rows_(SH_DH).filter(function (x) { return x.id === id; })[0] || null;
}

// Hapus file "(sedang diupload) …" yang tidak pernah selesai (lebih dari 1 hari). Ikut jalan saat setup.
function bersihkanUploadGagal() {
  var n = 0, batas = Date.now() - 86400000;
  var it = DriveApp.searchFiles('title contains "(sedang diupload)" and trashed = false');
  while (it.hasNext()) {
    var f = it.next();
    if (f.getName().indexOf('(sedang diupload)') === 0 && f.getDateCreated().getTime() < batas) { f.setTrashed(true); n++; }
  }
  Logger.log(n + ' file upload yang tidak selesai dibuang ke sampah.');
  return n;
}

// Ambil file hasil upload bertahap (sekali pakai) untuk dicatat di sheet.
function takeUploaded_(uploadId, u, dpdId, jenis) {
  var s = getUpload_(uploadId, u);
  if (!s.fileId) throw new Error('Upload file belum selesai');
  if (s.dpdId !== dpdId) throw new Error('File diupload untuk DPD lain');
  CacheService.getScriptCache().remove(upKey_(uploadId));
  var file = DriveApp.getFileById(s.fileId);
  if (s.jenis !== jenis) { try { file.moveTo(jenisFolder_(dpdId, jenis)); } catch (e) { /* abaikan */ } }
  return file;
}

// Unduh file per potongan (supaya file besar tetap bisa dibuka tanpa akses Drive).
function getFileChunk_(r, u) {
  var row = c1Row_(r.id, u);
  if (!row.fileId) throw new Error('File tidak tersedia');
  var size = Number(row.size) || DriveApp.getFileById(row.fileId).getSize();
  var start = Number(r.offset) || 0;
  var len = Math.min(Number(r.length) || 4194304, 8388608);
  var end = Math.min(start + len, size) - 1;
  var res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + row.fileId + '?alt=media&supportsAllDrives=true', {
    muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), Range: 'bytes=' + start + '-' + end }
  });
  if (res.getResponseCode() !== 206 && res.getResponseCode() !== 200) throw new Error('Gagal mengambil file dari Drive (' + res.getResponseCode() + ')');
  return { name: row.fileName, mime: row.mime || 'application/octet-stream', size: size, offset: start,
    base64: Utilities.base64Encode(res.getBlob().getBytes()) };
}

function getFile_(r, u) {
  var row = c1Row_(r.id, u);
  if (!row.fileId) throw new Error('File tidak tersedia');
  var blob = DriveApp.getFileById(row.fileId).getBlob();
  return { name: row.fileName, mime: blob.getContentType() || row.mime, base64: Utilities.base64Encode(blob.getBytes()) };
}

function log_(u, dpdId, aksi, objek, objekId, detail, alasan) {
  append_('Log', { id: 'l' + Date.now().toString(36) + Math.floor(Math.random() * 1e4), waktu: now_(), userId: u.id,
    username: u.username + (u.nama ? ' (' + u.nama + ')' : ''), dpdId: dpdId || '', aksi: aksi, objek: objek,
    objekId: objekId || '', detail: detail || '', alasan: String(alasan || '').trim() });
}

function rootFolder_() {
  var id = String(PropertiesService.getScriptProperties().getProperty('FOLDER_ID') || '').trim();
  if (!id) throw new Error('FOLDER_ID belum diatur di Script Properties');
  // boleh diisi link folder lengkap: ambil ID-nya saja
  var m = /folders\/([A-Za-z0-9_-]+)/.exec(id) || /[?&]id=([A-Za-z0-9_-]+)/.exec(id);
  if (m) id = m[1];
  return DriveApp.getFolderById(id);
}

function subFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function jenisFolder_(dpdId, jenis) {
  var dpd = rows_('DPD').filter(function (d) { return d.id === dpdId; })[0];
  var dpdFolder = subFolder_(rootFolder_(), dpd ? dpd.nama : dpdId);
  return subFolder_(dpdFolder, 'D Hasil ' + JENIS_LABEL[jenis]);
}

// ====== BACALEG ======
function saveBacaleg_(r, u) {
  var b = r.bacaleg || {};
  var dpdId = targetDpd_(r, u);
  ['nama', 'tingkat', 'profil', 'pengusul'].forEach(function (f) {
    if (!String(b[f] || '').trim()) throw new Error('Field ' + f + ' wajib diisi');
  });
  if (TINGKAT.indexOf(b.tingkat) < 0) throw new Error('Tingkat caleg tidak valid');
  if (b.id) {
    var old = rows_('Bacaleg').filter(function (x) { return x.id === b.id; })[0];
    if (!old || (u.role === 'dpd' && old.dpdId !== u.dpdId)) throw new Error('Data tidak ditemukan');
    if (!isFresh_(old.createdAt, old.userId, u)) verifyPass_(u, r.password);
    var labels = { nama: 'Nama', tingkat: 'Tingkat', profil: 'Profil', pengusul: 'Pengusul' };
    var notes = [];
    Object.keys(labels).forEach(function (k) {
      if (String(old[k]).trim() !== String(b[k]).trim()) notes.push(labels[k] + ': "' + old[k] + '" → "' + String(b[k]).trim() + '"');
    });
    return withLock_(function () {
      var patch = { nama: b.nama.trim(), tingkat: b.tingkat, profil: b.profil.trim(), pengusul: b.pengusul.trim(), updatedAt: now_(), updatedBy: u.username };
      update_('Bacaleg', b.id, patch);
      if (notes.length) log_(u, old.dpdId, 'EDIT', 'Bacaleg', b.id, notes.join('; '), r.alasan);
      return Object.assign(old, patch);
    });
  }
  return withLock_(function () {
    var row = { id: 'b' + Date.now().toString(36) + Math.floor(Math.random() * 1e4), dpdId: dpdId, nama: b.nama.trim(),
      tingkat: b.tingkat, profil: b.profil.trim(), pengusul: b.pengusul.trim(), pencatat: String(r.uploader || u.nama),
      createdAt: now_(), userId: u.id };
    append_('Bacaleg', row);
    log_(u, dpdId, 'TAMBAH', 'Bacaleg', row.id, row.nama + ' · ' + row.tingkat + ' · usul: ' + row.pengusul, '');
    return row;
  });
}

function deleteBacaleg_(r, u) {
  verifyPass_(u, r.password);
  var row = rows_('Bacaleg').filter(function (x) { return x.id === r.id; })[0];
  if (!row || (u.role === 'dpd' && row.dpdId !== u.dpdId)) throw new Error('Data tidak ditemukan');
  withLock_(function () {
    deleteWhere_('Bacaleg', 'id', r.id);
    log_(u, row.dpdId, 'HAPUS', 'Bacaleg', row.id, row.nama + ' · ' + row.tingkat + ' · usul: ' + row.pengusul, r.alasan);
  });
  return true;
}

// ====== SUBMIT & DASHBOARD ======
function submit_(r, u) {
  var dpdId = targetDpd_(r, u);
  var c1 = rows_(SH_DH).filter(function (x) { return x.dpdId === dpdId; });
  var missing = c1.filter(function (x) { return !String(x.keterangan).trim(); }).length;
  if (missing) throw new Error(missing + ' Rekap Kecamatan (D Hasil) belum ada keterangannya');
  var bc = rows_('Bacaleg').filter(function (x) { return x.dpdId === dpdId; });
  // Rapikan nama file: semua file DPD ini diberi nama otomatis sesuai keterangan terakhir
  withLock_(function () { renameAll_(dpdId); });
  var row = { id: 's' + Date.now().toString(36), dpdId: dpdId, userId: u.id, uploader: r.uploader || u.nama,
    submittedAt: now_(), totalC1: c1.length, totalBacaleg: bc.length };
  withLock_(function () {
    append_('Submissions', row);
    log_(u, dpdId, 'SUBMIT', 'Laporan', row.id, c1.length + ' file D Hasil, ' + bc.length + ' usulan bacaleg dilaporkan ke admin', '');
  });
  try { notifySubmit_(dpdId, row); } catch (e) { /* abaikan */ }
  return row;
}

function dashboard_(r, u) {
  // Semua role melihat ringkasan semua DPD (hanya angka agregat, bukan isi dokumen),
  // supaya operator DPD bisa membandingkan progresnya dengan DPD lain.
  var dpds = rows_('DPD');
  var c1 = rows_(SH_DH), bc = rows_('Bacaleg'), subs = rows_('Submissions');
  return dpds.map(function (d) {
    var counts = {};
    JENIS.forEach(function (j) { counts[j] = 0; });
    var last = '';
    c1.forEach(function (x) {
      if (x.dpdId !== d.id) return;
      counts[x.jenis] = (counts[x.jenis] || 0) + 1;
      if (String(x.uploadedAt) > last) last = String(x.uploadedAt);
    });
    var lastSubmit = '';
    subs.forEach(function (s) { if (s.dpdId === d.id && String(s.submittedAt) > lastSubmit) lastSubmit = String(s.submittedAt); });
    return { id: d.id, nama: d.nama, jumlahKecamatan: parseInt(d.jumlahKecamatan, 10) || 0, counts: counts,
      bacaleg: bc.filter(function (x) { return x.dpdId === d.id; }).length, lastUpload: last, lastSubmit: lastSubmit };
  });
}

// ====== SETTINGS ======
function settings_() {
  var o = {};
  rows_('Settings').forEach(function (s) { o[s.key] = s.value; });
  return o;
}

// Token Fonnte & pengaturan notifikasi hanya untuk superadmin; token tidak pernah dikirim balik ke browser.
var SECRET_KEYS = ['fonnteToken'];
var READONLY_KEYS = ['notifLast', 'notifStatus', 'fonnteTokenSet', 'notifTriggerInfo'];

function publicSettings_(u) {
  var o = settings_();
  var hasToken = !!o.fonnteToken;
  SECRET_KEYS.forEach(function (k) { delete o[k]; });
  if (!u || u.role !== 'superadmin') {
    Object.keys(o).forEach(function (k) { if (k.indexOf('notif') === 0) delete o[k]; });
    return o;
  }
  o.fonnteTokenSet = hasToken;
  return o;
}

function setSetting_(k, v) {
  var ex = rows_('Settings').filter(function (x) { return x.key === k; })[0];
  if (ex) updateBy_('Settings', 'key', k, { value: String(v) });
  else append_('Settings', { key: k, value: String(v) });
}

function saveSettings_(r, u) {
  var s = r.settings || {};
  withLock_(function () {
    Object.keys(s).forEach(function (k) {
      if (READONLY_KEYS.indexOf(k) >= 0) return;
      if (k === 'fonnteToken' && !String(s[k]).trim() && !r.clearToken) return; // kosong = token lama tetap
      setSetting_(k, k === 'fonnteToken' ? String(s[k]).trim() : s[k]);
    });
    if (r.clearToken) setSetting_('fonnteToken', '');
  });
  var info = aturTriggerRingkasan_();
  var out = publicSettings_(u);
  out.notifTriggerInfo = info;
  return out;
}

// ====== NOTIFIKASI WHATSAPP (Fonnte) ======
// Pengaturan (sheet Settings):
//   notifAktif     '1' = notifikasi otomatis aktif
//   fonnteToken    token device dari fonnte.com
//   notifNomor     nomor/ID grup tujuan, pisahkan dengan koma (0812…, 62812…, atau 1203…@g.us)
//   notifUpload    '1' = kirim setiap ada file D Hasil diupload
//   notifSubmit    '1' = kirim saat DPD menekan Submit
//   notifRingkasan '1' = kirim ringkasan berkala (hanya kalau ada input baru)
//   notifInterval  15 / 30 / 60 (menit) untuk ringkasan
function on_(v) { return v === true || v === 1 || String(v) === '1' || String(v).toUpperCase() === 'TRUE'; }

function fmtWib_(iso) {
  return Utilities.formatDate(iso ? new Date(iso) : new Date(), 'Asia/Jakarta', 'dd/MM/yyyy HH:mm') + ' WIB';
}

function shortDpd_(nama) { return String(nama || '').replace(/^DPD PKS\s+/i, ''); }

function normTargets_(raw) {
  return String(raw || '').split(/[,;\n]+/).map(function (x) {
    x = x.trim();
    if (!x) return '';
    if (/@g\.us$/.test(x)) return x; // ID grup WA
    x = x.replace(/[^0-9]/g, '');
    if (x.indexOf('0') === 0) x = '62' + x.slice(1);
    return x;
  }).filter(function (x) { return x; }).join(',');
}

// Kirim pesan lewat Fonnte. Mengembalikan { ok, info }. Tidak pernah melempar error.
function sendWa_(message, opt) {
  opt = opt || {};
  var st = settings_();
  var token = opt.token || st.fonnteToken;
  var target = normTargets_(opt.target || st.notifNomor);
  if (!token) return { ok: false, info: 'Token Fonnte belum diisi' };
  if (!target) return { ok: false, info: 'Nomor tujuan belum diisi' };
  var res;
  try {
    var http = UrlFetchApp.fetch('https://api.fonnte.com/send', {
      method: 'post', headers: { Authorization: token }, muteHttpExceptions: true,
      payload: { target: target, message: message, countryCode: '62' }
    });
    var body = {};
    try { body = JSON.parse(http.getContentText()); } catch (e) { /* bukan JSON */ }
    res = body.status === true
      ? { ok: true, info: 'Terkirim ke ' + target.split(',').length + ' tujuan' }
      : { ok: false, info: 'Fonnte: ' + (body.reason || body.detail || ('HTTP ' + http.getResponseCode())) };
  } catch (e) {
    res = { ok: false, info: 'Gagal menghubungi Fonnte: ' + (e && e.message || e) };
  }
  try { setSetting_('notifStatus', (res.ok ? 'OK' : 'GAGAL') + ' · ' + fmtWib_() + ' · ' + res.info); } catch (e) { /* abaikan */ }
  return res;
}

function testWa_(r) {
  var msg = '✅ *Tes notifikasi berhasil*\n' + APP_NAME + '\n' + fmtWib_() +
    '\n\nNomor ini akan menerima notifikasi input D Hasil.';
  var res = sendWa_(msg, { token: String(r.fonnteToken || '').trim(), target: r.target });
  if (!res.ok) throw new Error(res.info);
  return res;
}

function dpdById_(id) { return rows_('DPD').filter(function (d) { return d.id === id; })[0] || { id: id, nama: id }; }

// Progres satu DPD: { K, per: {jenis: n}, pct }
function progDpd_(dpd, all) {
  var K = parseInt(dpd.jumlahKecamatan, 10) || 0;
  var per = {};
  JENIS.forEach(function (j) { per[j] = 0; });
  all.forEach(function (x) { if (x.dpdId === dpd.id && per[x.jenis] !== undefined) per[x.jenis]++; });
  var done = 0;
  JENIS.forEach(function (j) { done += K ? Math.min(per[j], K) : 0; });
  return { K: K, per: per, done: done, target: K * JENIS.length, pct: K ? Math.round(done / (K * JENIS.length) * 100) : 0 };
}

function notifyUpload_(row) {
  var st = settings_();
  if (!on_(st.notifAktif) || !on_(st.notifUpload)) return;
  var dpd = dpdById_(row.dpdId);
  var p = progDpd_(dpd, rows_(SH_DH));
  var L = ['📥 *D Hasil baru diupload*', '*' + shortDpd_(dpd.nama) + '* · ' + JENIS_LABEL[row.jenis],
    'Keterangan: ' + (row.keterangan || '(belum diisi)'), 'Oleh: ' + row.uploader + ' · ' + fmtWib_(row.uploadedAt)];
  if (p.K) L.push('Progres ' + JENIS_LABEL[row.jenis] + ': ' + Math.min(p.per[row.jenis], p.K) + '/' + p.K + ' kecamatan · total DPD ' + p.pct + '%');
  sendWa_(L.join('\n'));
}

function notifySubmit_(dpdId, sub) {
  var st = settings_();
  if (!on_(st.notifAktif) || !on_(st.notifSubmit)) return;
  var dpd = dpdById_(dpdId);
  var all = rows_(SH_DH);
  var p = progDpd_(dpd, all);
  var L = ['📨 *Laporan DPD masuk*', '*' + shortDpd_(dpd.nama) + '*', 'Oleh: ' + sub.uploader + ' · ' + fmtWib_(sub.submittedAt), '',
    '*Rekap Kecamatan (D Hasil): ' + sub.totalC1 + ' file*' + (p.K ? ' · progres ' + p.pct + '%' : '')];
  JENIS.forEach(function (j) { L.push('▪ ' + JENIS_LABEL[j] + ': ' + p.per[j] + (p.K ? '/' + p.K : '')); });
  L.push('', '*Usulan bacaleg: ' + sub.totalBacaleg + ' nama*');
  if (st.appUrl) L.push('', st.appUrl);
  sendWa_(L.join('\n'));
}

// Dipanggil pemicu waktu (trigger). Hanya mengirim kalau ada input baru sejak ringkasan terakhir.
function kirimRingkasan() {
  var st = settings_();
  if (!on_(st.notifAktif) || !on_(st.notifRingkasan)) return 'nonaktif';
  var since = st.notifLast || new Date(Date.now() - (parseInt(st.notifInterval, 10) || 30) * 60000).toISOString();
  var until = now_();
  var all = rows_(SH_DH);
  var baru = all.filter(function (x) { return String(x.uploadedAt) > since && String(x.uploadedAt) <= until; });
  var bc = rows_('Bacaleg').filter(function (x) { return String(x.createdAt) > since && String(x.createdAt) <= until; });
  var subs = rows_('Submissions').filter(function (x) { return String(x.submittedAt) > since && String(x.submittedAt) <= until; });
  setSetting_('notifLast', until);
  if (!baru.length && !bc.length && !subs.length) return 'tidak ada input baru';
  var dpds = rows_('DPD');
  var L = ['📊 *Ringkasan input D Hasil*', Utilities.formatDate(new Date(since), 'Asia/Jakarta', 'dd/MM HH:mm') + ' – ' + fmtWib_(until), ''];
  dpds.forEach(function (d) {
    var mine = baru.filter(function (x) { return x.dpdId === d.id; });
    var nb = bc.filter(function (x) { return x.dpdId === d.id; }).length;
    var sb = subs.some(function (x) { return x.dpdId === d.id; });
    if (!mine.length && !nb && !sb) return;
    var p = progDpd_(d, all);
    var head = '*' + shortDpd_(d.nama) + '*';
    if (mine.length) head += ' +' + mine.length + ' file';
    if (p.K) head += ' · progres ' + p.pct + '%';
    L.push(head);
    var per = {};
    mine.forEach(function (x) { per[x.jenis] = (per[x.jenis] || 0) + 1; });
    var parts = JENIS.filter(function (j) { return per[j]; }).map(function (j) { return JENIS_LABEL[j] + ' +' + per[j]; });
    if (parts.length) L.push('   ' + parts.join(' · '));
    if (nb) L.push('   Usulan bacaleg +' + nb);
    if (sb) L.push('   ✅ sudah Submit laporan');
  });
  var tot = 0, tgt = 0;
  dpds.forEach(function (d) { var p = progDpd_(d, all); tot += p.done; tgt += p.target; });
  if (tgt) L.push('', 'Total se-provinsi: ' + Math.round(tot / tgt * 100) + '% (' + tot + '/' + tgt + ')');
  if (st.appUrl) L.push(st.appUrl);
  return sendWa_(L.join('\n')).info;
}

// Pasang / lepas pemicu ringkasan berkala sesuai pengaturan.
function aturTriggerRingkasan_() {
  var st = settings_();
  try {
    ScriptApp.getProjectTriggers().forEach(function (t) {
      if (t.getHandlerFunction() === 'kirimRingkasan') ScriptApp.deleteTrigger(t);
    });
    if (!on_(st.notifAktif) || !on_(st.notifRingkasan)) return 'Ringkasan berkala nonaktif';
    var n = parseInt(st.notifInterval, 10) || 30;
    var b = ScriptApp.newTrigger('kirimRingkasan').timeBased();
    if (n >= 60) b.everyHours(Math.round(n / 60)); else b.everyMinutes(n === 15 ? 15 : (n === 10 ? 10 : 30));
    b.create();
    if (!st.notifLast) setSetting_('notifLast', now_());
    return 'Ringkasan dikirim tiap ' + (n >= 60 ? Math.round(n / 60) + ' jam' : n + ' menit') + ' (kalau ada input baru)';
  } catch (e) {
    return 'Pemicu ringkasan gagal dipasang: ' + (e && e.message || e) + '. Jalankan fungsi setup sekali dari editor Apps Script.';
  }
}

// ====== SHEET HELPERS ======
function sheet_(name) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error('Sheet ' + name + ' belum ada. Jalankan setup().');
  return sh;
}

function rows_(name) {
  var sh = sheet_(name);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var vals = sh.getRange(1, 1, last, sh.getLastColumn()).getValues();
  var head = vals[0];
  return vals.slice(1).map(function (v) {
    var o = {};
    head.forEach(function (h, i) { o[h] = v[i] instanceof Date ? v[i].toISOString() : v[i]; });
    return o;
  });
}

function header_(name) {
  var sh = sheet_(name);
  var n = sh.getLastColumn();
  return n ? sh.getRange(1, 1, 1, n).getValues()[0].map(String) : SHEETS[name];
}

function append_(name, obj) {
  var head = header_(name);
  sheet_(name).appendRow(head.map(function (h) { return obj[h] === undefined ? '' : obj[h]; }));
}

function update_(name, id, patch) { return updateBy_(name, 'id', id, patch); }

function updateBy_(name, keyCol, keyVal, patch) {
  var sh = sheet_(name);
  var head = header_(name);
  var col = head.indexOf(keyCol) + 1;
  var last = sh.getLastRow();
  if (last < 2 || col < 1) return false;
  var keys = sh.getRange(2, col, last - 1, 1).getValues();
  for (var i = 0; i < keys.length; i++) {
    if (String(keys[i][0]) === String(keyVal)) {
      Object.keys(patch).forEach(function (k) {
        var c = head.indexOf(k);
        if (c >= 0) sh.getRange(i + 2, c + 1).setValue(patch[k]);
      });
      return true;
    }
  }
  return false;
}

function deleteWhere_(name, keyCol, keyVal) {
  var sh = sheet_(name);
  var col = header_(name).indexOf(keyCol) + 1;
  var last = sh.getLastRow();
  if (last < 2 || col < 1) return;
  var keys = sh.getRange(2, col, last - 1, 1).getValues();
  for (var i = keys.length - 1; i >= 0; i--) {
    if (String(keys[i][0]) === String(keyVal)) sh.deleteRow(i + 2);
  }
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function hash_(pass, salt) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + pass, Utilities.Charset.UTF_8);
  return raw.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function truthy_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }
function now_() { return new Date().toISOString(); }
function pad_(n) { return ('0' + n).slice(-2); }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
