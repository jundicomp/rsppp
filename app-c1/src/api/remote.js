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

  function upload(action, payload, token, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.setRequestHeader('Content-Type', 'text/plain;charset=utf-8');
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) onProgress(Math.min(95, Math.round((e.loaded / e.total) * 95)));
      };
      // error jaringan / halaman error Google ditandai `retry` supaya bisa diulang otomatis
      const netErr = (msg) => Object.assign(new Error(msg), { retry: true });
      xhr.timeout = 5 * 60 * 1000;
      xhr.onload = () => {
        let json;
        try { json = JSON.parse(xhr.responseText); } catch (e) {
          return reject(netErr('Server Google sedang sibuk atau koneksi terganggu'));
        }
        if (!json.ok) return reject(new Error(json.error || 'Upload gagal'));
        onProgress && onProgress(100);
        resolve(json.data);
      };
      xhr.onerror = () => reject(netErr('Koneksi terputus'));
      xhr.ontimeout = () => reject(netErr('Koneksi terlalu lambat (waktu habis)'));
      xhr.send(JSON.stringify({ action, token, ...payload }));
    });
  }

  return { call, upload, mode: 'remote' };
}
