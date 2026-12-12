import { useEffect, useState } from 'react';
import { call, isDemo } from '../api/index.js';
import { Loading, useToast } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';

const on = (v) => v === true || String(v) === '1';

function NotifCard({ s, setS, busy, onSave }) {
  const toast = useToast();
  const [token, setToken] = useState('');
  const [testing, setTesting] = useState(false);
  const set = (k, v) => setS({ ...s, [k]: v });
  const chk = (k) => ({ checked: on(s[k]), onChange: (e) => set(k, e.target.checked ? '1' : '') });
  const aktif = on(s.notifAktif);
  const ok = String(s.notifStatus || '').startsWith('OK');

  const test = async () => {
    setTesting(true);
    try { const r = await call('testWa', { fonnteToken: token.trim(), target: s.notifNomor }); toast('Tes terkirim. ' + r.info); }
    catch (e) { toast(e.message, 'err'); }
    setTesting(false);
  };

  return (
    <section className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div>
          <h2 className="card-title">Notifikasi WhatsApp otomatis</h2>
          <div className="card-sub hint-text">Pesan dikirim otomatis lewat Fonnte setiap ada input, tanpa perlu operator membuka WA.</div>
        </div>
        <label className="switch">
          <input type="checkbox" {...chk('notifAktif')} />
          <span>{aktif ? 'Aktif' : 'Nonaktif'}</span>
        </label>
      </div>

      <div className="grid-2">
        <div className="field">
          <label className="label" htmlFor="ft">Token Fonnte</label>
          <input id="ft" className="input" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)}
            placeholder={s.fonnteTokenSet ? '•••••••• (sudah tersimpan)' : 'Tempel token dari fonnte.com'} />
          <div className="help">{s.fonnteTokenSet ? 'Kosongkan kalau tidak ingin mengganti token.' : 'Daftar di fonnte.com, hubungkan nomor WA pengirim (scan QR), lalu salin token di menu Device.'}</div>
        </div>
        <div className="field">
          <label className="label" htmlFor="fn">Nomor / grup tujuan</label>
          <textarea id="fn" className="textarea" rows={2} value={s.notifNomor || ''} onChange={(e) => set('notifNomor', e.target.value)} placeholder="0812xxxxxxx, 0813xxxxxxx" />
          <div className="help">Pisahkan dengan koma. Bisa juga ID grup WA dari Fonnte (contoh 1203…@g.us).</div>
        </div>
      </div>

      <div className="field">
        <span className="label">Kirim notifikasi saat</span>
        <div className="opt-list">
          <label className="opt"><input type="checkbox" {...chk('notifRingkasan')} />
            <span><b>Ringkasan berkala</b> <span className="help">— satu pesan berisi semua input baru per DPD, hanya kalau ada yang baru.</span></span>
            <select className="select" style={{ width: 150, height: 38, marginLeft: 'auto' }} value={s.notifInterval || '30'} onChange={(e) => set('notifInterval', e.target.value)} disabled={!on(s.notifRingkasan)} aria-label="Interval ringkasan">
              <option value="15">tiap 15 menit</option><option value="30">tiap 30 menit</option><option value="60">tiap 1 jam</option>
            </select>
          </label>
          <label className="opt"><input type="checkbox" {...chk('notifSubmit')} />
            <span><b>DPD menekan Submit</b> <span className="help">— satu pesan per laporan DPD.</span></span></label>
          <label className="opt"><input type="checkbox" {...chk('notifUpload')} />
            <span><b>Setiap file diupload</b> <span className="help">— paling cepat, tapi bisa sangat banyak pesan.</span></span></label>
        </div>
      </div>

      {s.notifStatus && <div className={'notice ' + (ok ? 'ok' : 'err')}><div><b>Kiriman terakhir:</b> {s.notifStatus}</div></div>}
      {s.notifTriggerInfo && <div className="notice"><div>{s.notifTriggerInfo}</div></div>}

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <button className="btn btn-primary" disabled={busy} onClick={() => onSave({ fonnteToken: token.trim() }).then(() => setToken(''))}>Simpan notifikasi</button>
        <button className="btn btn-ghost" disabled={testing || (!token.trim() && !s.fonnteTokenSet) || !String(s.notifNomor || '').trim()} onClick={test}>
          <Icon name="wa" size={16} /> {testing ? 'Mengirim…' : 'Kirim pesan tes'}</button>
      </div>
    </section>
  );
}

export default function Settings() {
  const toast = useToast();
  const [s, setS] = useState(null);
  const [dpds, setDpds] = useState(null);
  const [edits, setEdits] = useState({});
  const [newDpd, setNewDpd] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => Promise.all([call('getSettings'), call('listDpd')]).then(([a, b]) => { setS(a); setDpds(b); setEdits({}); });
  useEffect(() => { load().catch((e) => toast(e.message, 'err')); }, [toast]);

  const saveSettings = async (extra = {}) => {
    setBusy(true);
    try { setS(await call('saveSettings', { settings: { ...s, ...extra } })); toast('Pengaturan disimpan'); } catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };

  const saveDpds = async () => {
    setBusy(true);
    try {
      for (const id of Object.keys(edits)) {
        const d = dpds.find((x) => x.id === id);
        await call('saveDpd', { dpd: { ...d, ...edits[id] } });
      }
      if (newDpd.trim()) await call('saveDpd', { dpd: { nama: newDpd.trim() } });
      setNewDpd('');
      await load();
      toast('Data DPD disimpan');
    } catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };

  if (!s || !dpds) return <Loading rows={4} />;
  const val = (d, k) => (edits[d.id] && edits[d.id][k] !== undefined ? edits[d.id][k] : d[k]);
  const setVal = (d, k, v) => setEdits((e) => ({ ...e, [d.id]: { ...(e[d.id] || {}), [k]: v } }));
  const dirty = Object.keys(edits).length > 0 || newDpd.trim();

  return (
    <>
      <section style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div className="eyebrow">Super Admin</div>
        <h1 className="page-title">Pengaturan</h1>
      </section>

      <section className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div>
          <h2 className="card-title">Laporan WhatsApp dari operator</h2>
          <div className="card-sub hint-text">Setelah DPD menekan Submit, operator diarahkan membuka WA untuk mengirim laporan lengkap ke nomor ini.</div>
        </div>
        <div className="grid-2">
          <div className="field">
            <label className="label" htmlFor="wa">Nomor WA admin</label>
            <input id="wa" className="input" inputMode="tel" value={s.waAdmin || ''} onChange={(e) => setS({ ...s, waAdmin: e.target.value })} placeholder="contoh: 0812xxxxxxx" />
            <div className="help">Format 08… atau 62… keduanya bisa.</div>
          </div>
          <div className="field">
            <label className="label" htmlFor="na">Nama penerima</label>
            <input id="na" className="input" value={s.namaAdmin || ''} onChange={(e) => setS({ ...s, namaAdmin: e.target.value })} />
          </div>
          <div className="field span-all">
            <label className="label" htmlFor="url">Alamat aplikasi (dicantumkan di laporan)</label>
            <input id="url" className="input" value={s.appUrl || ''} onChange={(e) => setS({ ...s, appUrl: e.target.value })} placeholder="https://jundicomp.github.io/rsppp/dhasil/" />
          </div>
        </div>
        <div><button className="btn btn-primary" onClick={() => saveSettings()} disabled={busy}>Simpan pengaturan</button></div>
      </section>

      <NotifCard s={s} setS={setS} busy={busy} onSave={saveSettings} />

      <section className="card" style={{ overflow: 'hidden' }}>
        <div className="card-head">
          <div>
            <h2 className="card-title">Data DPD & jumlah kecamatan</h2>
            <div className="card-sub hint-text">Jumlah kecamatan jadi target progres. Operator DPD juga bisa mengisi sendiri di halaman Input.</div>
          </div>
          <button className="btn btn-primary btn-sm" style={{ height: 40 }} disabled={!dirty || busy} onClick={saveDpds}>Simpan perubahan</button>
        </div>
        <div className="table-wrap">
          <table className="tbl" style={{ minWidth: 560 }}>
            <thead><tr><th>Nama DPD</th><th style={{ width: 180 }}>Jumlah kecamatan</th></tr></thead>
            <tbody>
              {dpds.map((d) => (
                <tr key={d.id}>
                  <td><input className="input" style={{ height: 38 }} value={val(d, 'nama')} onChange={(e) => setVal(d, 'nama', e.target.value)} aria-label="Nama DPD" /></td>
                  <td><input className="input" style={{ height: 38 }} type="number" min="1" value={val(d, 'jumlahKecamatan')} onChange={(e) => setVal(d, 'jumlahKecamatan', e.target.value)} aria-label={'Jumlah kecamatan ' + d.nama} /></td>
                </tr>
              ))}
              <tr>
                <td colSpan={2}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <Icon name="plus" size={16} style={{ color: 'var(--muted)' }} />
                    <input className="input" style={{ height: 38 }} value={newDpd} onChange={(e) => setNewDpd(e.target.value)} placeholder="Tambah DPD baru, contoh: DPD PKS Kab. …" />
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <h2 className="card-title">Penyimpanan file</h2>
        <div className="card-sub hint-text" style={{ lineHeight: 1.6 }}>
          {isDemo
            ? 'Mode demo: file tidak benar-benar disimpan. Isi VITE_API_URL agar file masuk ke folder Google Drive.'
            : 'File Rekap Kecamatan (D Hasil) disimpan di folder Google Drive yang ID-nya diatur di Script Properties (FOLDER_ID), dengan subfolder otomatis per DPD lalu per jenis pemilihan.'}
        </div>
      </section>
    </>
  );
}
