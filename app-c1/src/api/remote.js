// Adapter ke Google Apps Script Web App.
// Content-Type text/plain dipakai supaya browser tidak mengirim preflight CORS (Apps Script tidak melayani OPTIONS).

export function createRemote(url) {
  async function call(action, payload = {}, token) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action, token, ...payload }),
        redirect: 'follow'
      });
    } catch (e) {
      throw Object.assign(new Error('Tidak bisa terhubung ke server. Periksa koneksi internet.'), { retry: true });
    }
    const json = await res.json().catch(() => null);
    if (!json) throw Object.assign(new Error('Server Google sedang sibuk atau koneksi terganggu'), { retry: true });
    if (!json.ok) throw new Error(json.error || 'Terjadi kesalahan');
    return json.data;
  }

  // PENTING: jangan pakai XMLHttpRequest dengan xhr.upload.onprogress. Listener progres upload membuat
  // browser mengirim preflight CORS (OPTIONS) dulu, dan Apps Script tidak melayaninya, sehingga upload
  // selalu "terputus" walaupun internet lancar. fetch + text/plain tetap "simple request" tanpa preflight.
  // Progres per kiriman ditampilkan sebagai perkiraan; file besar dikirim per potongan kecil, jadi
  // progres keseluruhan tetap akurat per potongan.
  async function upload(action, payload, token, onProgress) {
    const netErr = (msg) => Object.assign(new Error(msg), { retry: true });
    const body = JSON.stringify({ action, token, ...payload });
    let pct = 3;
    const timer = onProgress ? setInterval(() => { pct += (90 - pct) * 0.12; onProgress(Math.round(pct)); }, 300) : null;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const limit = setTimeout(() => ctrl && ctrl.abort(), 5 * 60 * 1000);
    let res;
    try {
      res = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body, redirect: 'follow',
        signal: ctrl ? ctrl.signal : undefined
      });
    } catch (e) {
      throw netErr(e && e.name === 'AbortError' ? 'Koneksi terlalu lambat (waktu habis)' : 'Koneksi terputus');
    } finally {
      if (timer) clearInterval(timer);
      clearTimeout(limit);
    }
    const json = await res.json().catch(() => null);
    if (!json) throw netErr('Server Google sedang sibuk atau koneksi terganggu');
    if (!json.ok) throw new Error(json.error || 'Upload gagal');
    onProgress && onProgress(95);
    return json.data;
  }

  return { call, upload, mode: 'remote' };
}
