import { createRemote } from './remote.js';
import { createDemo } from './demo.js';

const URL_API = (import.meta.env.VITE_API_URL || '').trim();
const adapter = URL_API ? createRemote(URL_API) : createDemo();

export const isDemo = adapter.mode === 'demo';
export const resetDemo = () => adapter.reset && adapter.reset();

let token = null;
let onUnauthorized = null;
export const setToken = (t) => { token = t; };
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

async function guard(p) {
  try {
    return await p;
  } catch (e) {
    if (/Sesi habis|Akun tidak aktif/.test(e.message) && onUnauthorized) onUnauthorized();
    throw e;
  }
}

export function call(action, payload) {
  return guard(adapter.call(action, payload, token));
}

function readBase64(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
    fr.onerror = () => reject(new Error('Gagal membaca file'));
    fr.readAsDataURL(file);
  });
}

// ====== UPLOAD FLEKSIBEL ======
// File kecil (<= 3 MB) dikirim sekali jalan. File lebih besar, atau kalau kiriman sekali jalan putus,
// dikirim bertahap per potongan ke Google Drive: tanpa batas ukuran, dan kalau koneksi putus
// upload dilanjutkan dari potongan terakhir (bukan mengulang dari nol).
const SINGLE_MAX = 1024 * 1024;     // <= 1 MB sekali jalan
const KB256 = 256 * 1024;
const CHUNK_START = 8 * KB256;      // 2 MB per potongan
const CHUNK_MIN = 2 * KB256;        // 512 KB (koneksi sangat lambat)
const MAX_RETRY = 8;
const MAX_PARALLEL = 3;             // file yang diupload bersamaan; sisanya antre

let running = 0;
const queue = [];
async function inQueue(fn, onWait) {
  if (running >= MAX_PARALLEL) {
    onWait && onWait();
    await new Promise((r) => queue.push(r));
  }
  running++;
  try { return await fn(); } finally { running--; const next = queue.shift(); if (next) next(); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function waitOnline() {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) return Promise.resolve();
  return new Promise((r) => {
    const done = () => { window.removeEventListener('online', done); clearTimeout(t); r(); };
    const t = setTimeout(done, 60000);
    window.addEventListener('online', done);
  });
}

function sliceBase64(file, start, end) {
  return readBase64(file.slice(start, end));
}

async function withRetry(fn, report) {
  for (let fails = 0; ; ) {
    try { return await fn(); } catch (e) {
      if (!e.retry || ++fails > MAX_RETRY) throw e;
      report && report(null, e.message + ', mencoba lagi (' + fails + '/' + MAX_RETRY + ')…');
      await waitOnline();
      await sleep(Math.min(30000, 1500 * 2 ** (fails - 1)));
    }
  }
}

/** Kirim file bertahap. `startPayload` diteruskan ke startUpload (jenis/dpdId atau editId+password). Mengembalikan uploadId. */
async function chunkedUpload(file, startPayload, report) {
  const size = file.size;
  const st = await withRetry(() => call('startUpload', { ...startPayload, fileName: file.name, mime: file.type || 'application/octet-stream', size }), report);
  const uploadId = st.uploadId;
  let off = st.next || 0;
  let chunk = CHUNK_START;
  let fails = 0;
  report(Math.max(2, Math.round((off / size) * 97)));
  while (off < size) {
    const end = Math.min(off + chunk, size);
    try {
      const base64 = await sliceBase64(file, off, end);
      const res = await guard(adapter.upload('uploadChunk', { uploadId, offset: off, base64 }, token,
        (p) => report(Math.min(97, Math.round(((off + ((end - off) * p) / 95) / size) * 97)))));
      off = res.next;
      fails = 0;
      if (res.done) break;
    } catch (e) {
      if (!e.retry || ++fails > MAX_RETRY) throw new Error(e.retry ? e.message + '. Sudah dicoba ' + MAX_RETRY + ' kali' : e.message);
      chunk = Math.max(CHUNK_MIN, chunk / 2); // potongan diperkecil supaya lebih mudah lolos di koneksi lambat
      report(null, e.message + ', mencoba lagi (' + fails + '/' + MAX_RETRY + ')…');
      await waitOnline();
      await sleep(Math.min(30000, 1500 * 2 ** (fails - 1)));
      try {
        const stt = await call('uploadStatus', { uploadId });
        off = stt.next;
        if (stt.done) break;
      } catch (e2) {
        if (!e2.retry) throw e2;
      }
      report(Math.round((off / size) * 97), '');
    }
  }
  return uploadId;
}

function reporter(onProgress) {
  let last = 1;
  return (p, note) => { if (p != null) last = p; onProgress && onProgress(last, note); };
}

/** Upload satu file Rekap Kecamatan (D Hasil). onProgress(persen, catatan) */
export function uploadC1(file, meta, onProgress) {
  const report = reporter(onProgress);
  return inQueue(async () => {
    report(2, '');
    const info = { fileName: file.name, mime: file.type || 'application/octet-stream', size: file.size };
    if (isDemo) return guard(adapter.upload('uploadC1', { ...meta, ...info, base64: '' }, token, report));
    if (file.size <= SINGLE_MAX) {
      try {
        const base64 = await readBase64(file);
        return await guard(adapter.upload('uploadC1', { ...meta, ...info, base64 }, token, (p) => report(p, '')));
      } catch (e) {
        if (!e.retry) throw e;
        report(2, 'Koneksi putus, beralih ke upload bertahap…');
      }
    }
    const uploadId = await chunkedUpload(file, { dpdId: meta.dpdId, jenis: meta.jenis }, report);
    report(98, 'Menyimpan…');
    const row = await withRetry(() => call('uploadC1', { ...meta, ...info, uploadId }), report);
    report(100, '');
    return row;
  }, () => report(0, 'Menunggu giliran (upload lain sedang berjalan)…'));
}

/** Edit Rekap Kecamatan (D Hasil) dari tabel (butuh password). Kalau `file` diisi, file lama diganti dan dihapus dari Drive. */
export async function editC1(meta, file, onProgress) {
  if (!file) return call('editC1', meta);
  const report = reporter(onProgress);
  const info = { fileName: file.name, mime: file.type || 'application/octet-stream', size: file.size };
  if (isDemo || file.size <= SINGLE_MAX) {
    try {
      const base64 = isDemo ? '' : await readBase64(file);
      return await guard(adapter.upload('editC1', { ...meta, ...info, base64 }, token, (p) => report(p, '')));
    } catch (e) {
      if (isDemo || !e.retry) throw e;
    }
  }
  const uploadId = await chunkedUpload(file, { editId: meta.id, jenis: meta.jenis, password: meta.password }, report);
  report(98, 'Menyimpan…');
  return withRetry(() => call('editC1', { ...meta, ...info, uploadId }), report);
}

/** Ambil isi file Rekap Kecamatan (D Hasil) lewat server (tidak perlu akses Drive langsung). */
function b64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** Ambil file per potongan 4 MB (file besar tetap bisa dibuka), dengan ulang otomatis kalau koneksi putus. */
export async function fetchFile(id, onProgress) {
  if (isDemo) {
    const d = await call('getFile', { id });
    return { name: d.name, blob: new Blob([b64ToBytes(d.base64)], { type: d.mime || 'application/octet-stream' }) };
  }
  const parts = [];
  let off = 0, size = 1, name = '', mime = '', fails = 0;
  while (off < size) {
    try {
      const d = await call('getFileChunk', { id, offset: off, length: CHUNK_START });
      const bytes = b64ToBytes(d.base64);
      parts.push(bytes);
      ({ size, name, mime } = d);
      off += bytes.length;
      fails = 0;
      onProgress && onProgress(Math.round((off / size) * 100));
      if (!bytes.length) break;
    } catch (e) {
      if (!e.retry || ++fails > MAX_RETRY) throw e;
      await waitOnline();
      await sleep(1500 * 2 ** (fails - 1));
    }
  }
  return { name, blob: new Blob(parts, { type: mime || 'application/octet-stream' }) };
}
