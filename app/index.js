'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const panelAdmin = require('./panel.js');

const PORT = process.env.PORT || process.env.SERVER_PORT || 5634;
const queue = [];
const agentsAkun = new Map(); // nama -> {nama, fotoUrl, jabatan}
const berkasAkun = path.join(__dirname, 'media', 'agents.json');
try { for (const a of JSON.parse(fs.readFileSync(berkasAkun, 'utf8'))) agentsAkun.set(a.nama, a); } catch {}
function simpanAkun() { try { fs.mkdirSync(path.dirname(berkasAkun), { recursive: true });
  fs.writeFileSync(berkasAkun, JSON.stringify([...agentsAkun.values()])); } catch {} }

// sinkron otomatis APK -> server -> laptop: tim, grup, pesan, proxy/VPN.
// Cookie login TIDAK diterima di sini; field sensitif dibuang.
const berkasSync = path.join(__dirname, 'media', 'sync.json');
let dataSync = { teams: [], groups: [], dmGroups: [], messages: [],
  proxyBackup: null, vpn: null, ruangan: [], updatedAt: null };
try { dataSync = Object.assign(dataSync,
  JSON.parse(fs.readFileSync(berkasSync, 'utf8'))); } catch {}
function hitungSync() {
  const pesanGrup = [...(dataSync.groups || []), ...(dataSync.dmGroups || []),
    ...(dataSync.teams || [])]
    .reduce((n, g) => n + ((g && g.messages) || []).length, 0);
  return { teams: (dataSync.teams || []).length,
    groups: (dataSync.groups || []).length,
    dmGroups: (dataSync.dmGroups || []).length,
    messages: Math.max((dataSync.messages || []).length, pesanGrup),
    updatedAt: dataSync.updatedAt };
}
function buangSensitif(x) {
  if (Array.isArray(x)) return x.map(buangSensitif);
  if (x && typeof x === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(x)) {
      if (/cookie|password|passwd|token|secret|authorization/i.test(k)) continue;
      o[k] = buangSensitif(v);
    }
    return o;
  }
  return x;
}
function simpanSync() { try {
  fs.mkdirSync(path.dirname(berkasSync), { recursive: true });
  fs.writeFileSync(berkasSync, JSON.stringify(dataSync)); } catch {} }


// domain Rayliziie: nama terdaftar dilayani di /domain/<nama>.
// Subdomain <nama>.rayliziie.boxd.sh tidak disediakan boxd, jadi
// alamat resmi domain buatan adalah rute ini di server utama.
const berkasDomain = path.join(__dirname, 'media', 'domains.json');
let dataDomain = {};
try { dataDomain = JSON.parse(fs.readFileSync(berkasDomain, 'utf8')) || {}; } catch {}
function simpanDomain() { try { fs.mkdirSync(path.dirname(berkasDomain), { recursive: true });
  fs.writeFileSync(berkasDomain, JSON.stringify(dataDomain, null, 2)); } catch {} }
const NAMA_DOMAIN_CADANGAN = new Set(['www','api','panel','admin','kantor','health','media','agents','sync','queue','aset','domain','rayliziie','rayliziiebot','owner','root','mail','ftp']);
function namaDomainValid(n) { return /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])?$/.test(n) && !NAMA_DOMAIN_CADANGAN.has(n); }
function escHtml(x) { return String(x).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function halamanDomain(nama, d) {
  const judul = escHtml(nama) + '.rayliziie';
  return `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${judul} — RayliziieGroup</title><style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}.card{background:#1e293b;border:1px solid #334155;border-radius:16px;padding:32px;max-width:480px;width:90%;text-align:center}h1{color:#facc15;word-break:break-all}a{color:#38bdf8}.muted{color:#94a3b8;font-size:14px}</style></head><body><div class="card"><h1>🌐 ${judul}</h1><p>Domain ini terdaftar di <b>RayliziieGroup</b>.</p><p class="muted">Pemilik: ${escHtml(d.ownerNama || d.owner || '-')} · Dibuat: ${escHtml(String(d.createdAt || '').slice(0, 10))}</p>${d.deskripsi ? `<p>${escHtml(d.deskripsi)}</p>` : ''}<p><a href="/panel">Panel Rayliziie</a> · <a href="/aset/kantor.html">Kantor 3D</a></p><p class="muted">© Rayliziiebot • rayliziie</p></div></body></html>`;
}

const vc = new Map();
const startedAt = new Date().toISOString();

function json(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-allow-headers': 'content-type,x-admin-key,authorization' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 31457280) req.destroy(); });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); } });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      'access-control-allow-headers': 'content-type,x-admin-key,authorization',
      'access-control-max-age': '86400' });
    return res.end();
  }
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
    let asetKantor = 0; try { asetKantor = fs.statSync(path.join(__dirname, 'aset', 'kantor.html')).size; } catch {}
    return json(res, 200, { ok: true, service: 'rayliziie-server', version: '9.4.3', startedAt, queue: queue.length, vcRooms: vc.size, agents: agentsAkun.size, domains: Object.keys(dataDomain).length, sync: hitungSync(), asetKantor, media: (()=>{try{return fs.readdirSync(path.join(__dirname,'media')).filter(f=>!f.endsWith('.json')).length;}catch{return 0;}})() });
  }

  // v4.6.87 info sistem SERVER OptikLink sendiri (bukan HP):
  // CPU load/core, RAM, storage disk, cache media+aset, uptime.
  if (req.method === 'GET' && url.pathname === '/sistem') {
    const cpus = os.cpus() || [];
    const core = cpus.length || 1;
    const load1 = (os.loadavg() || [0])[0] || 0;
    const cpuPersen = Math.max(0, Math.min(100,
      Math.round(load1 / core * 100)));
    const ramTotal = os.totalmem();
    const ramBebas = os.freemem();
    const ramPakai = Math.max(0, ramTotal - ramBebas);
    let diskTotal = 0, diskBebas = 0;
    try {
      const st = fs.statfsSync(__dirname);
      diskTotal = st.blocks * st.bsize;
      diskBebas = st.bavail * st.bsize;
    } catch {}
    const diskPakai = Math.max(0, diskTotal - diskBebas);
    const ukuranFolder = (nama) => {
      let total = 0, jumlah = 0;
      try {
        for (const f of fs.readdirSync(path.join(__dirname, nama))) {
          try {
            const st = fs.statSync(path.join(__dirname, nama, f));
            if (st.isFile()) { total += st.size; jumlah++; }
          } catch {}
        }
      } catch {}
      return { bytes: total, jumlah };
    };
    const media = ukuranFolder('media');
    const aset = ukuranFolder('aset');
    return json(res, 200, {
      ok: true, service: 'rayliziie-server', version: '9.4.3',
      sumber: 'server-optiklink',
      waktuServer: new Date().toISOString(),
      uptimeDetik: Math.round(process.uptime()),
      cpu: { persen: cpuPersen, core, load1:
        Math.round(load1 * 100) / 100,
        model: cpus[0] ? String(cpus[0].model).slice(0, 80) : '' },
      ram: { total: ramTotal, bebas: ramBebas, terpakai: ramPakai,
        persen: ramTotal ? Math.round(ramPakai / ramTotal * 100) : 0 },
      storage: { total: diskTotal, bebas: diskBebas,
        terpakai: diskPakai,
        persen: diskTotal ? Math.round(diskPakai / diskTotal * 100) : 0 },
      cache: { mediaBytes: media.bytes, mediaJumlah: media.jumlah,
        asetBytes: aset.bytes,
        totalBytes: media.bytes + aset.bytes },
      queue: queue.length, vcRooms: vc.size
    });
  }
  if (req.method === 'GET' && url.pathname.startsWith('/aset/')) {
    const nama = path.basename(url.pathname);
    const boleh = ['kantor.html','kartu-tema.json','musik.json','skill-katalog.json','manifest.json'];
    if (!boleh.includes(nama)) return json(res, 404, { ok:false, error:'aset tidak dikenal' });
    try { const data = fs.readFileSync(path.join(__dirname, 'aset', nama));
      const tipe = nama.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8';
      res.writeHead(200, {'Content-Type':tipe,'Content-Length':data.length,'Cache-Control': nama.endsWith('.html') ? 'no-cache' : 'public, max-age=300','access-control-allow-origin':'*'}); return res.end(data);
    } catch { return json(res, 404, { ok:false, error:'aset belum diupload: '+nama }); }
  }

  // v4.6.78 media/lampiran Rayliziie di OptikLink (bukan
  // login/cookie/proxy). Simpan per id acak, maks 25 MB/file,
  // total maks 800 MB (tertua dibuang). Nama asli di meta.
  if (req.method === 'POST' && url.pathname === '/media') {
    const dir = path.join(__dirname, 'media');
    fs.mkdirSync(dir, { recursive: true });
    const id = crypto.randomUUID().replace(/-/g, '');
    const nama = String(url.searchParams.get('name') || 'file').slice(0, 120);
    const dest = path.join(dir, id);
    const out = fs.createWriteStream(dest);
    let size = 0; let gagal = false;
    req.on('data', (c) => { size += c.length; if (size > 25*1024*1024) { gagal = true; req.destroy(); } else out.write(c); });
    req.on('end', () => { out.end(() => {
      if (gagal || size <= 0) { try{fs.unlinkSync(dest);}catch{} return json(res, 413, { ok:false, error:'media kosong/terlalu besar' }); }
      fs.writeFileSync(dest + '.json', JSON.stringify({ name: nama, size, at: new Date().toISOString() }));
      // prune total >800MB tertua dulu
      try {
        const files = fs.readdirSync(dir).filter(f=>!f.endsWith('.json'))
          .map(f=>({f, t:fs.statSync(path.join(dir,f)).mtimeMs, s:fs.statSync(path.join(dir,f)).size}))
          .sort((a,b)=>a.t-b.t);
        let total = files.reduce((a,x)=>a+x.s,0);
        for (const x of files) { if (total <= 800*1024*1024) break;
          try{fs.unlinkSync(path.join(dir,x.f)); fs.unlinkSync(path.join(dir,x.f+'.json'));}catch{} total -= x.s; }
      } catch {}
      return json(res, 201, { ok:true, id, size, name: nama });
    }); });
    req.on('error', () => { try{out.destroy(); fs.unlinkSync(dest);}catch{} });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/media') {
    const dir = path.join(__dirname, 'media');
    let daftar = [];
    try { daftar = fs.readdirSync(dir).filter(f => !f.endsWith('.json')).map(id => {
      let nama = ''; try { nama = JSON.parse(fs.readFileSync(path.join(dir, id + '.json'), 'utf8')).name || ''; } catch {}
      return { id, nama, url: '/media/' + id };
    }); } catch {}
    return json(res, 200, { ok: true, media: daftar });
  }
  if (req.method === 'GET' && url.pathname.startsWith('/media/')) {
    const id = path.basename(url.pathname);
    if (!/^[a-f0-9]{32}$/.test(id)) return json(res, 404, { ok:false, error:'media tidak dikenal' });
    const file = path.join(__dirname, 'media', id);
    try {
      const data = fs.readFileSync(file);
      let nama = 'file'; try { nama = JSON.parse(fs.readFileSync(file+'.json','utf8')).name || nama; } catch {}
      res.writeHead(200, {'Content-Type':'application/octet-stream','Content-Length':data.length,
        'Content-Disposition':'attachment; filename="'+nama.replace(/["\r\n]/g,'_')+'"','Cache-Control':'private, max-age=300','access-control-allow-origin':'*'});
      return res.end(data);
    } catch { return json(res, 404, { ok:false, error:'media belum ada' }); }
  }
  // akun agent + foto profilnya, supaya kantor memasang foto otomatis
  if (req.method === 'GET' && (url.pathname === '/agents' || url.pathname === '/akun' || url.pathname === '/karyawan')) {
    return json(res, 200, { ok: true, agents: [...agentsAkun.values()] });
  }
  if (req.method === 'POST' && (url.pathname === '/agents' || url.pathname === '/akun')) {
    const b = await readBody(req);
    const arr = Array.isArray(b) ? b : (b.agents || b.akun || [b]);
    let n = 0;
    for (const it of arr) {
      const nama = String((it && (it.nama || it.name || it.agent)) || '').slice(0, 64);
      if (!nama) continue;
      const akun = (it.akun && typeof it.akun === 'object') ? it.akun : {};
      const fotoUrl = it.fotoUrl || it.foto || it.photo || it.avatarUrl || it.avatar ||
        akun.fotoUrl || akun.foto || akun.avatar || akun.photo || '';
      agentsAkun.set(nama, { nama, fotoUrl: String(fotoUrl).slice(0, 2000000),
        jabatan: String(it.jabatan || it.role || '').slice(0, 80),
        divisiNama: String(it.divisiNama || '').slice(0, 80),
        grupNama: String(it.grupNama || '').slice(0, 80),
        grupId: String(it.grupId || '').slice(0, 80),
        tugasTeks: String(it.tugasTeks || '').slice(0, 300),
        kuota: String(it.kuota || '').slice(0, 40),
        kode: String(it.kode || '').slice(0, 40) });
      n++;
    }
    simpanAkun(); return json(res, 200, { ok: true, tersimpan: n, agents: [...agentsAkun.values()] });
  }

  if (req.method === 'GET' && url.pathname === '/sync') {
    return json(res, 200, Object.assign({ ok: true }, dataSync, { hitung: hitungSync() }));
  }
  if (req.method === 'POST' && url.pathname === '/sync') {
    const b = buangSensitif(await readBody(req));
    let berubah = false;
    for (const k of ['teams', 'groups', 'dmGroups', 'messages', 'ruangan']) {
      if (Array.isArray(b[k]) && b[k].length) { dataSync[k] = b[k]; berubah = true; }
    }
    // tim bisa datang sebagai grup bertanda isTeam dari APK
    if ((!dataSync.teams || !dataSync.teams.length) && Array.isArray(dataSync.groups)) {
      const tim = dataSync.groups.filter((g) => g && (g.isTeam || g.team));
      if (tim.length) { dataSync.teams = tim; berubah = true; }
    }
    if (b.proxyBackup) { dataSync.proxyBackup = b.proxyBackup; berubah = true; }
    if (b.vpn) { dataSync.vpn = b.vpn; berubah = true; }
    if (berubah) { dataSync.updatedAt = new Date().toISOString(); simpanSync(); }
    return json(res, 200, Object.assign({ ok: true, tersimpan: berubah }, hitungSync()));
  }
  if (req.method === 'GET' && url.pathname === '/queue') return json(res, 200, { ok: true, tasks: queue });
  if (req.method === 'POST' && url.pathname === '/queue') {
    const b = await readBody(req);
    const task = { id: crypto.randomUUID(), agent: String(b.agent || 'agent').slice(0, 64), task: String(b.task || '').slice(0, 2000), status: 'queued', createdAt: new Date().toISOString() };
    queue.push(task);
    if (b.fotoUrl || b.avatar || b.foto) agentsAkun.set(task.agent,
      { nama: task.agent, fotoUrl: b.fotoUrl || b.avatar || b.foto, jabatan: b.jabatan || '' });
    return json(res, 201, { ok: true, task });
  }
  if (req.method === 'POST' && url.pathname === '/queue/next') {
    const b = await readBody(req);
    const t = queue.find((x) => x.status === 'queued' && (!b.agent || x.agent === b.agent));
    if (!t) return json(res, 200, { ok: true, task: null });
    t.status = 'running'; t.startedAt = new Date().toISOString();
    return json(res, 200, { ok: true, task: t });
  }
  if (req.method === 'POST' && url.pathname === '/queue/done') {
    const b = await readBody(req);
    const t = queue.find((x) => x.id === b.id);
    if (!t) return json(res, 404, { ok: false, error: 'task not found' });
    t.status = 'done'; t.result = String(b.result || '').slice(0, 4000); t.finishedAt = new Date().toISOString();
    return json(res, 200, { ok: true, task: t });
  }
  if (req.method === 'POST' && url.pathname === '/vc/signal') {
    const b = await readBody(req);
    const room = String(b.room || 'rayliziie').slice(0, 64);
    const msg = { from: String(b.from || 'agent').slice(0, 64), type: String(b.type || 'signal').slice(0, 32), data: b.data ?? null, at: new Date().toISOString() };
    if (!vc.has(room)) vc.set(room, []);
    const list = vc.get(room); list.push(msg); if (list.length > 100) list.shift();
    return json(res, 201, { ok: true, room, messages: list.length });
  }
  if (req.method === 'GET' && url.pathname === '/vc/signal') {
    const room = url.searchParams.get('room') || 'rayliziie';
    return json(res, 200, { ok: true, room, messages: vc.get(room) || [] });
  }

  if (req.method === 'GET' && url.pathname === '/api/domain') {
    const daftar = Object.entries(dataDomain).map(([nama, d]) => ({ nama, owner: d.owner, ownerNama: d.ownerNama || '', deskripsi: d.deskripsi || '', createdAt: d.createdAt, url: '/domain/' + nama }));
    return json(res, 200, { ok: true, total: daftar.length, domain: daftar });
  }
  if (req.method === 'POST' && url.pathname === '/api/domain') {
    const b = await readBody(req);
    const nama = String(b.nama || b.name || '').toLowerCase().trim();
    const owner = String(b.owner || '').slice(0, 64);
    if (!namaDomainValid(nama)) return json(res, 400, { ok: false, error: 'nama domain tidak valid/cadangan: 3-32 huruf kecil, angka, tanda hubung' });
    if (!owner) return json(res, 400, { ok: false, error: 'owner wajib' });
    if (dataDomain[nama]) return json(res, 409, { ok: false, error: 'domain sudah dipakai', owner: dataDomain[nama].ownerNama || dataDomain[nama].owner });
    dataDomain[nama] = { owner, ownerNama: String(b.ownerNama || '').slice(0, 64), deskripsi: String(b.deskripsi || '').slice(0, 200), createdAt: new Date().toISOString() };
    simpanDomain();
    return json(res, 201, { ok: true, nama, url: '/domain/' + nama, domain: dataDomain[nama] });
  }
  if (req.method === 'DELETE' && url.pathname.startsWith('/api/domain/')) {
    const nama = decodeURIComponent(url.pathname.slice('/api/domain/'.length)).toLowerCase();
    const b = await readBody(req);
    const d = dataDomain[nama];
    if (!d) return json(res, 404, { ok: false, error: 'domain tidak ditemukan' });
    if (String(b.owner || '') !== d.owner) return json(res, 403, { ok: false, error: 'hanya pemilik domain yang bisa menghapus' });
    delete dataDomain[nama]; simpanDomain();
    return json(res, 200, { ok: true, terhapus: nama });
  }
  if (req.method === 'GET' && url.pathname.startsWith('/domain/')) {
    const nama = decodeURIComponent(url.pathname.slice('/domain/'.length)).toLowerCase().replace(/\/+$/, '');
    const d = dataDomain[nama];
    if (!d) { const body = `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><title>Domain belum terdaftar</title></head><body style="font-family:system-ui;text-align:center;padding:40px"><h1>🌐 ${escHtml(nama)}.rayliziie</h1><p>Domain ini belum terdaftar. Buat lewat Rayliziiebot: <b>.buatdomain ${escHtml(nama)}</b></p></body></html>`;
      res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }); return res.end(body); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
    return res.end(halamanDomain(nama, d));
  }
  if (await panelAdmin.handle(req, res, url, json, readBody)) return;
  return json(res, 404, { ok: false, error: 'not found' });
});

server.listen(PORT, () => console.log(`Rayliziie server jalan di port ${PORT}`));
