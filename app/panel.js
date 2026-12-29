'use strict';
// Panel admin Rayliziie: kelola panel/server virtual di mesin ini.
// Tiap panel punya folder sendiri, bisa upload file/zip, ekstrak,
// atur startup command, dan start menjalankan prosesnya dengan
// batas RAM (Node --max-old-space-size / systemd MemoryMax) dan
// CPU (systemd CPUQuota) sebisa mungkin. Admin login username+kata sandi
// (dibuat sekali lewat setup pertama kali); kunci acak lama tetap cadangan.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');

const ROOT = __dirname;
const MEDIA = path.join(ROOT, 'media');
const PANELS_DIR = path.join(MEDIA, 'panels');
const DATA_FILE = path.join(MEDIA, 'panels.json');
const KEY_FILE = path.join(MEDIA, 'admin-key.txt');
const ADMIN_FILE = path.join(MEDIA, 'admin.json');
const VERSION = '9.4.2';
const HOST = { cpu: 8, ramMB: 32768, diskMB: 102400 }; // spek boxd asli

function adminKey() {
  if (process.env.ADMIN_KEY) return process.env.ADMIN_KEY;
  try {
    const k = fs.readFileSync(KEY_FILE, 'utf8').trim();
    if (k) return k;
  } catch {}
  const k = 'rlz-' + crypto.randomBytes(18).toString('hex');
  fs.mkdirSync(MEDIA, { recursive: true });
  fs.writeFileSync(KEY_FILE, k + '\n', { mode: 0o600 });
  console.log('[panel] kunci admin dibuat di media/admin-key.txt');
  return k;
}
const KEY = adminKey();

function authorized(req) {
  const given = String(req.headers['x-admin-key'] ||
    (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || '');
  const a = Buffer.from(given), b = Buffer.from(KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// Login pemilik panel: username + kata sandi per panel, token bertanda tangan.
function hashPw(pw, salt) {
  return crypto.scryptSync(String(pw), salt, 32).toString('hex');
}
function setPw(p, pw) {
  p.pwSalt = crypto.randomBytes(12).toString('hex');
  p.pwHash = hashPw(pw, p.pwSalt);
}
function cekPw(p, pw) {
  if (!p.pwHash || !p.pwSalt) return false;
  const a = Buffer.from(hashPw(pw, p.pwSalt)), b = Buffer.from(p.pwHash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// Akun admin dibuat sekali lewat setup pertama kali (media/admin.json).
let adminAkun = null;
try {
  const a = JSON.parse(fs.readFileSync(ADMIN_FILE, 'utf8'));
  if (a && a.username && a.pwHash && a.pwSalt) adminAkun = a;
} catch {}
function perluSetupAdmin() {
  return !adminAkun && !fs.existsSync(ADMIN_FILE);
}
function buatToken(username, peran = 'pengguna') {
  const isi = Buffer.from(JSON.stringify(
    { u: username, peran, exp: Date.now() + 7 * 864e5 })).toString('base64url');
  const sig = crypto.createHmac('sha256', KEY).update(isi).digest('base64url');
  return isi + '.' + sig;
}
function tokenUser(req) {
  const t = String(req.headers['x-panel-token'] || '');
  const [isi, sig] = t.split('.');
  if (!isi || !sig) return null;
  const harus = crypto.createHmac('sha256', KEY).update(isi).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(harus);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const d = JSON.parse(Buffer.from(isi, 'base64url').toString());
    if (!d.u || d.exp < Date.now()) return null;
    return { u: String(d.u), peran: d.peran === 'admin' ? 'admin' : 'pengguna' };
  } catch { return null; }
}

let panels = [];
try { panels = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')).panels || []; } catch {}
const running = new Map(); // id -> child process

function save() {
  fs.mkdirSync(MEDIA, { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify({ panels }, null, 2));
}
function panelDir(p) { return path.join(PANELS_DIR, p.id); }
function logFile(p) { return path.join(panelDir(p), '.panel.log'); }
function appendLog(p, line) {
  try {
    fs.mkdirSync(panelDir(p), { recursive: true });
    fs.appendFileSync(logFile(p),
      `[${new Date().toISOString()}] ${line}\n`);
  } catch {}
}
function alive(p) {
  if (running.has(p.id)) return true;
  if (p.pid) { try { process.kill(p.pid, 0); return true; } catch {} }
  return false;
}
function pub(p) {
  const on = p.utama ? true : alive(p);
  const { pwHash, pwSalt, ...aman } = p;
  return { ...aman, status: on ? 'running' : 'stopped', pid: on ? (p.pid || null) : null, usage: usagePanel(p) };
}
function mainPanel() {
  return { id: 'rayliziie', nama: 'rayliziie (utama)', utama: true,
    cpu: HOST.cpu, ramMB: HOST.ramMB, diskMB: HOST.diskMB, port: 3000,
    startup: 'node index.js', status: 'running',
    dibuat: null, alamat: 'https://rayliziie.boxd.sh', usage: usagePanel({ utama: true }) };
}
function find(id) { return panels.find((p) => p.id === id); }

function validSpecs(b, base = {}) {
  const nama = String(b.nama ?? base.nama ?? '').trim().slice(0, 48);
  if (!/^[A-Za-z0-9][A-Za-z0-9 _.-]*$/.test(nama)) return { error: 'nama panel tidak valid' };
  const ramMB = Math.round(Number(b.ramMB ?? base.ramMB));
  const cpu = Number(b.cpu ?? base.cpu);
  const diskMB = Math.round(Number(b.diskMB ?? base.diskMB));
  const port = Math.round(Number(b.port ?? base.port));
  if (!(ramMB >= 128 && ramMB <= HOST.ramMB)) return { error: 'RAM harus 128 MB - 32 GB' };
  if (!(cpu >= 0.1 && cpu <= HOST.cpu)) return { error: 'CPU harus 0.1 - 8 vCPU' };
  if (!(diskMB >= 256 && diskMB <= HOST.diskMB)) return { error: 'disk harus 256 MB - 100 GB' };
  if (!(port >= 1024 && port <= 65535)) return { error: 'port harus 1024 - 65535' };
  if (port === 3000) return { error: 'port 3000 dipakai panel utama' };
  const startup = String(b.startup ?? base.startup ?? 'node index.js').slice(0, 300);
  return { nama, ramMB, cpu, diskMB, port, startup };
}

function safeJoin(dir, name) {
  const clean = String(name || '').replace(/\\/g, '/');
  if (!clean || clean.includes('\0')) return null;
  const dest = path.resolve(dir, '.' + path.posix.sep + clean.replace(/^\/+/, ''));
  if (dest !== dir && !dest.startsWith(dir + path.sep)) return null;
  return dest;
}

// Path aman: di dalam folder panel, termasuk menolak symlink yang
// menunjuk keluar folder panel (path traversal lewat symlink).
function amanNyata(p, name) {
  const dir = panelDir(p);
  const dest = safeJoin(dir, name);
  if (!dest || dest === dir) return null;
  if (path.basename(dest) === '.panel.log' && path.dirname(dest) === dir) return null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const dirNyata = fs.realpathSync(dir);
    let cek = dest;
    while (!fs.existsSync(cek) && cek !== dir) cek = path.dirname(cek);
    const nyata = fs.realpathSync(cek);
    if (nyata !== dirNyata && !nyata.startsWith(dirNyata + path.sep)) return null;
  } catch { return null; }
  return dest;
}

function startPanel(p, cobaLangsung = false) {
  if (alive(p)) return { error: 'panel sudah jalan' };
  fs.mkdirSync(panelDir(p), { recursive: true });
  let cmd = p.startup || 'node index.js';
  // Batas RAM untuk proses Node.
  if (/^node(\s|$)/.test(cmd) && !cmd.includes('--max-old-space-size')) {
    cmd = cmd.replace(/^node/, `node --max-old-space-size=${p.ramMB}`);
  }
  const env = { ...process.env, PORT: String(p.port),
    SERVER_PORT: String(p.port), MEMORY_LIMIT_MB: String(p.ramMB),
    CPU_LIMIT: String(p.cpu), PANEL_NAME: p.nama };
  // Batas RAM+CPU keras lewat systemd bila tersedia.
  const useSystemd = !cobaLangsung && (fs.existsSync('/run/systemd/system') ||
    !!process.env.XDG_RUNTIME_DIR);
  let child;
  const opts = { cwd: panelDir(p), env, detached: true,
    stdio: ['ignore', 'pipe', 'pipe'] };
  if (useSystemd) {
    child = spawn('systemd-run',
      ['--user', '--scope', '--quiet',
       '-p', `MemoryMax=${p.ramMB}M`,
       '-p', `CPUQuota=${Math.round(p.cpu * 100)}%`,
       '--', 'sh', '-c', cmd], opts);
  } else {
    child = spawn('sh', ['-c', cmd], opts);
  }
  running.set(p.id, child);
  p.pid = child.pid; p.mulai = new Date().toISOString(); save();
  appendLog(p, `start: ${cmd} (RAM maks ${p.ramMB} MB, CPU maks ${p.cpu} vCPU, port ${p.port})`);
  const sink = (d) => { try { fs.appendFileSync(logFile(p), d); } catch {} };
  child.stdout.on('data', sink);
  child.stderr.on('data', sink);
  child.on('error', (e) => {
    appendLog(p, 'gagal start: ' + e.message);
    // systemd-run tidak jalan: coba langsung tanpa systemd.
    if (useSystemd && running.get(p.id) === child) {
      running.delete(p.id);
      const c2 = spawn('sh', ['-c', cmd], opts);
      running.set(p.id, c2); p.pid = c2.pid; save();
      c2.stdout.on('data', sink); c2.stderr.on('data', sink);
      c2.on('exit', (code) => { appendLog(p, `proses berhenti (kode ${code})`);
        running.delete(p.id); p.pid = null; save(); });
    }
  });
  const t0 = Date.now();
  child.on('exit', (code) => {
    if (running.get(p.id) !== child) return;
    running.delete(p.id); p.pid = null; save();
    // systemd-run gagal (bus tidak ada dsb): coba langsung sekali.
    if (useSystemd && code !== 0 && Date.now() - t0 < 3000) {
      appendLog(p, 'systemd tidak tersedia, start langsung tanpa systemd');
      startPanel(p, true);
      return;
    }
    appendLog(p, `proses berhenti (kode ${code})`);
  });
  child.unref();
  return { ok: true };
}
function stopPanel(p) {
  const child = running.get(p.id);
  const pid = child ? child.pid : p.pid;
  if (!pid || !alive(p)) return { error: 'panel tidak jalan' };
  try { process.kill(-pid, 'SIGTERM'); }
  catch { try { process.kill(pid, 'SIGTERM'); } catch {} }
  setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch {} }, 4000).unref();
  running.delete(p.id); p.pid = null; save();
  appendLog(p, 'stop diminta dari panel admin');
  return { ok: true };
}

function listFiles(p) {
  const dir = panelDir(p);
  const out = [];
  const walk = (d, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name === '.panel.log') continue;
      const r = rel ? rel + '/' + e.name : e.name;
      let mode = '';
      try { mode = (fs.statSync(path.join(d, e.name)).mode & 0o7777)
        .toString(8).padStart(3, '0'); } catch {}
      if (e.isDirectory()) { out.push({ nama: r, folder: true, ukuran: 0, mode }); walk(path.join(d, e.name), r); }
      else { let s = 0; try { s = fs.statSync(path.join(d, e.name)).size; } catch {}
        out.push({ nama: r, folder: false, ukuran: s, mode }); }
      if (out.length > 500) return;
    }
  };
  walk(dir, '');
  return out;
}
function dirSize(dir) {
  let total = 0;
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else { try { total += fs.statSync(f).size; } catch {} }
    }
  };
  walk(dir);
  return total;
}

function extractZip(p, zipPath) {
  return new Promise((resolve) => {
    const dir = panelDir(p);
    // python3 zipfile dengan cek path traversal per entri.
    const script = [
      'import zipfile,sys,os',
      'z=zipfile.ZipFile(sys.argv[1]); dest=os.path.realpath(sys.argv[2]); n=0',
      'for i in z.infolist():',
      '    t=os.path.realpath(os.path.join(dest,i.filename))',
      '    if t!=dest and not t.startswith(dest+os.sep): raise SystemExit("entri zip berbahaya: "+i.filename)',
      '    z.extract(i,dest); n+=1',
      'print(n)',
    ].join('\n');
    execFile('python3', ['-c', script, zipPath, dir],
      { timeout: 120000 }, (err, stdout, stderr) => {
        if (err) return resolve({ error: String(stderr || err.message).slice(0, 300) });
        resolve({ ok: true, jumlah: Number(String(stdout).trim()) || 0 });
      });
  });
}


// ---- Pemakaian & SISA (RAM/CPU/disk/network) ----
const EXTRAS_FILE = path.join(MEDIA, 'panel-extras.json');
let extras = { panels: {}, themes: {} };
try { extras = Object.assign(extras, JSON.parse(fs.readFileSync(EXTRAS_FILE, 'utf8'))); } catch {}
function saveExtras() {
  fs.mkdirSync(MEDIA, { recursive: true });
  fs.writeFileSync(EXTRAS_FILE, JSON.stringify(extras, null, 2), { mode: 0o600 });
}
function panelExtras(id) {
  if (!extras.panels[id]) extras.panels[id] =
    { databases: [], schedules: [], apiKeys: [], sshKeys: [] };
  return extras.panels[id];
}
const prevCpu = new Map();
const prevNet = { at: 0, rx: 0, tx: 0, rxRate: 0, txRate: 0 };
function bacaProc(f) { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } }
function hostStats() {
  const mi = bacaProc('/proc/meminfo');
  const ambil = (k) => { const m = mi.match(new RegExp('^' + k + ':\\s+(\\d+)', 'm'));
    return m ? Number(m[1]) * 1024 : 0; };
  const ramTotal = ambil('MemTotal') || HOST.ramMB * 1048576;
  const ramSisa = ambil('MemAvailable') || ambil('MemFree');
  let diskTotal = HOST.diskMB * 1048576, diskSisa = 0;
  try { const st = fs.statfsSync(ROOT);
    diskTotal = st.blocks * st.bsize; diskSisa = st.bavail * st.bsize; } catch {}
  let cpuPersen = 0;
  const line = bacaProc('/proc/stat').split('\n')[0] || '';
  const f = line.trim().split(/\s+/).slice(1).map(Number);
  if (f.length >= 4) {
    const idle = f[3] + (f[4] || 0), total = f.reduce((a, x) => a + x, 0);
    const prev = prevCpu.get('host');
    if (prev && total > prev.total)
      cpuPersen = Math.max(0, Math.min(100,
        Math.round((1 - (idle - prev.idle) / (total - prev.total)) * 1000) / 10));
    prevCpu.set('host', { total, idle });
  }
  let rx = 0, tx = 0;
  for (const l of bacaProc('/proc/net/dev').split('\n').slice(2)) {
    const m = l.match(/^\s*([^:]+):\s*(.*)$/);
    if (!m || m[1].trim() === 'lo') continue;
    const n = m[2].trim().split(/\s+/).map(Number);
    rx += n[0] || 0; tx += n[8] || 0;
  }
  const now = Date.now();
  if (prevNet.at && now > prevNet.at) {
    const dt = (now - prevNet.at) / 1000;
    prevNet.rxRate = Math.max(0, Math.round((rx - prevNet.rx) / dt));
    prevNet.txRate = Math.max(0, Math.round((tx - prevNet.tx) / dt));
  }
  prevNet.at = now; prevNet.rx = rx; prevNet.tx = tx;
  const up = parseFloat(bacaProc('/proc/uptime')) || process.uptime();
  return { ramTotal, ramSisa, diskTotal, diskSisa, cpuPersen,
    netRx: rx, netTx: tx, netRxRate: prevNet.rxRate,
    netTxRate: prevNet.txRate, uptimeDetik: Math.round(up) };
}
function prosesStats(pid) {
  let rss = 0, ticks = 0;
  let dirs = [];
  try { dirs = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)); } catch {}
  for (const d of dirs) {
    const stat = bacaProc('/proc/' + d + '/stat');
    if (!stat) continue;
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (Number(d) !== pid && Number(f[2]) !== pid) continue;
    ticks += (Number(f[11]) || 0) + (Number(f[12]) || 0);
    const m = bacaProc('/proc/' + d + '/status').match(/^VmRSS:\s+(\d+)/m);
    if (m) rss += Number(m[1]) * 1024;
  }
  return { rss, ticks };
}
function persen(pakai, batas) {
  return batas > 0 ? Math.round(Math.min(100, pakai / batas * 100) * 10) / 10 : 0;
}
function usagePanel(p) {
  const MB = 1048576;
  if (p.utama) {
    const h = hostStats();
    const ramBatas = HOST.ramMB * MB, diskBatas = HOST.diskMB * MB;
    const ramSisa = Math.max(0, Math.min(h.ramSisa, ramBatas));
    const diskSisa = Math.max(0, Math.min(h.diskSisa, diskBatas));
    return { alamat: 'https://rayliziie.boxd.sh', uptimeDetik: h.uptimeDetik,
      cpuPersen: h.cpuPersen, cpuBatas: HOST.cpu,
      cpuSisaPersen: Math.round((100 - h.cpuPersen) * 10) / 10,
      ramTerpakaiMB: Math.round((ramBatas - ramSisa) / MB),
      ramBatasMB: HOST.ramMB, ramSisaMB: Math.round(ramSisa / MB),
      ramPersen: persen(ramBatas - ramSisa, ramBatas),
      diskTerpakaiMB: Math.round((diskBatas - diskSisa) / MB),
      diskBatasMB: HOST.diskMB, diskSisaMB: Math.round(diskSisa / MB),
      diskPersen: persen(diskBatas - diskSisa, diskBatas),
      netRx: h.netRx, netTx: h.netTx,
      netRxRate: h.netRxRate, netTxRate: h.netTxRate };
  }
  const on = alive(p);
  const ps = on && p.pid ? prosesStats(p.pid) : { rss: 0, ticks: 0 };
  let cpuPersen = 0;
  const now = Date.now(), prev = prevCpu.get(p.id);
  if (prev && ps.ticks >= prev.ticks && now > prev.at) {
    const vcpu = (ps.ticks - prev.ticks) / 100 / ((now - prev.at) / 1000);
    cpuPersen = Math.round(Math.min(100, vcpu / p.cpu * 100) * 10) / 10;
  }
  prevCpu.set(p.id, { ticks: ps.ticks, at: now });
  const ramPakaiMB = Math.round(ps.rss / MB * 10) / 10;
  const diskPakaiMB = Math.round(dirSize(panelDir(p)) / MB * 10) / 10;
  return { alamat: 'port ' + p.port,
    uptimeDetik: on && p.mulai
      ? Math.max(0, Math.round((now - Date.parse(p.mulai)) / 1000)) : 0,
    cpuPersen, cpuBatas: p.cpu,
    cpuSisaPersen: Math.round((100 - cpuPersen) * 10) / 10,
    ramTerpakaiMB: ramPakaiMB, ramBatasMB: p.ramMB,
    ramSisaMB: Math.max(0, Math.round((p.ramMB - ramPakaiMB) * 10) / 10),
    ramPersen: persen(ramPakaiMB, p.ramMB),
    diskTerpakaiMB: diskPakaiMB, diskBatasMB: p.diskMB,
    diskSisaMB: Math.max(0, Math.round((p.diskMB - diskPakaiMB) * 10) / 10),
    diskPersen: persen(diskPakaiMB, p.diskMB),
    netRx: 0, netTx: 0, netRxRate: 0, netTxRate: 0 };
}
setInterval(() => {
  const d = new Date();
  const jam = String(d.getHours()).padStart(2, '0') + ':' +
    String(d.getMinutes()).padStart(2, '0');
  const hari = d.toISOString().slice(0, 10);
  for (const p of panels) {
    for (const sc of panelExtras(p.id).schedules) {
      if (!sc.aktif || sc.jam !== jam || sc.terakhir === hari) continue;
      sc.terakhir = hari; saveExtras();
      appendLog(p, 'jadwal "' + sc.nama + '" jalan: ' + sc.aksi);
      if (sc.aksi === 'restart') {
        if (alive(p)) stopPanel(p);
        setTimeout(() => startPanel(p), 600).unref();
      } else if (sc.aksi === 'start' && !alive(p)) startPanel(p);
      else if (sc.aksi === 'stop' && alive(p)) stopPanel(p);
    }
  }
}, 30000).unref();


function ringkasanAdmin() {
  const alokasi = { ramMB: 0, cpu: 0, diskMB: 0 };
  let jalan = 0;
  for (const x of panels) {
    alokasi.ramMB += x.ramMB; alokasi.cpu += x.cpu; alokasi.diskMB += x.diskMB;
    if (alive(x)) jalan++;
  }
  alokasi.cpu = Math.round(alokasi.cpu * 10) / 10;
  const sisaAlokasi = {
    ramMB: Math.max(0, HOST.ramMB - alokasi.ramMB),
    cpu: Math.max(0, Math.round((HOST.cpu - alokasi.cpu) * 10) / 10),
    diskMB: Math.max(0, HOST.diskMB - alokasi.diskMB) };
  return { totalServer: panels.length + 1, totalPanelBuatan: panels.length,
    jalan: jalan + 1, berhenti: panels.length - jalan,
    alokasi, sisaAlokasi, host: HOST,
    hostUsage: usagePanel({ utama: true }) };
}
function cekAlokasi(v, kecualiId) {
  let ram = 0, cpu = 0, disk = 0;
  for (const x of panels) {
    if (x.id === kecualiId) continue;
    ram += x.ramMB; cpu += x.cpu; disk += x.diskMB;
  }
  if (ram + v.ramMB > HOST.ramMB)
    return 'RAM melebihi sisa spek mesin: sisa ' +
      Math.max(0, HOST.ramMB - ram) + ' MB dari ' + HOST.ramMB + ' MB';
  if (cpu + v.cpu > HOST.cpu + 1e-9)
    return 'CPU melebihi sisa spek mesin: sisa ' +
      Math.max(0, Math.round((HOST.cpu - cpu) * 10) / 10) +
      ' vCPU dari ' + HOST.cpu + ' vCPU';
  if (disk + v.diskMB > HOST.diskMB)
    return 'Disk melebihi sisa spek mesin: sisa ' +
      Math.max(0, HOST.diskMB - disk) + ' MB dari ' + HOST.diskMB + ' MB';
  return null;
}
async function handleExtras(req, res, url, json, readBody, p, aksi) {
  if (aksi === 'status' && req.method === 'GET') {
    json(res, 200, { ok: true, panel: pub(p), usage: usagePanel(p) });
    return true;
  }
  if (aksi === 'mkdir' && req.method === 'POST') {
    const b = await readBody(req);
    const dest = safeJoin(panelDir(p), String(b.nama || ''));
    if (!dest || dest === panelDir(p)) {
      json(res, 400, { ok: false, error: 'nama folder tidak valid' }); return true;
    }
    fs.mkdirSync(dest, { recursive: true });
    appendLog(p, 'buat folder: ' + b.nama);
    json(res, 201, { ok: true, files: listFiles(p) });
    return true;
  }
  if (aksi === 'newfile' && req.method === 'POST') {
    const b = await readBody(req);
    const dest = safeJoin(panelDir(p), String(b.nama || ''));
    if (!dest || dest === panelDir(p)) {
      json(res, 400, { ok: false, error: 'nama file tidak valid' }); return true;
    }
    if (fs.existsSync(dest)) {
      json(res, 409, { ok: false, error: 'file sudah ada' }); return true;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, String(b.isi || '').slice(0, 1048576));
    appendLog(p, 'buat file: ' + b.nama);
    json(res, 201, { ok: true, files: listFiles(p) });
    return true;
  }
  if (aksi === 'rename' && req.method === 'POST') {
    const b = await readBody(req);
    const dari = amanNyata(p, String(b.dari || ''));
    const ke = amanNyata(p, String(b.ke || ''));
    if (!dari || !ke || !fs.existsSync(dari)) {
      json(res, 404, { ok: false, error: 'file asal tidak ditemukan' }); return true;
    }
    if (fs.existsSync(ke)) {
      json(res, 409, { ok: false, error: 'nama tujuan sudah ada' }); return true;
    }
    fs.mkdirSync(path.dirname(ke), { recursive: true });
    fs.renameSync(dari, ke);
    appendLog(p, 'rename: ' + b.dari + ' -> ' + b.ke);
    json(res, 200, { ok: true, files: listFiles(p) });
    return true;
  }
  if (aksi === 'move' && req.method === 'POST') {
    const b = await readBody(req);
    const dari = amanNyata(p, String(b.dari || ''));
    // tujuanFolder '' / '/' = folder utama panel (container).
    const folderTujuan = String(b.tujuanFolder ?? b.ke ?? '').trim();
    const dirTujuan = (!folderTujuan || folderTujuan === '/')
      ? panelDir(p) : amanNyata(p, folderTujuan);
    if (!dari || !fs.existsSync(dari) || !dirTujuan) {
      json(res, 400, { ok: false, error: 'file asal / folder tujuan tidak valid' }); return true;
    }
    if (fs.existsSync(dirTujuan) && !fs.statSync(dirTujuan).isDirectory()) {
      json(res, 400, { ok: false, error: 'tujuan bukan folder' }); return true;
    }
    const ke = path.join(dirTujuan, path.basename(dari));
    if (ke === dari) {
      json(res, 409, { ok: false, error: 'file sudah ada di folder itu' }); return true;
    }
    if (ke.startsWith(dari + path.sep)) {
      json(res, 400, { ok: false, error: 'tidak bisa memindah folder ke dalam dirinya sendiri' }); return true;
    }
    if (fs.existsSync(ke)) {
      json(res, 409, { ok: false, error: 'nama tujuan sudah ada di folder itu' }); return true;
    }
    fs.mkdirSync(dirTujuan, { recursive: true });
    fs.renameSync(dari, ke);
    appendLog(p, 'move: ' + b.dari + ' -> ' + path.relative(panelDir(p), ke));
    json(res, 200, { ok: true, files: listFiles(p) });
    return true;
  }
  if (aksi === 'permissions' && req.method === 'POST') {
    const b = await readBody(req);
    const dest = amanNyata(p, String(b.nama || ''));
    const modeStr = String(b.mode ?? '').trim();
    if (!dest || !fs.existsSync(dest)) {
      json(res, 404, { ok: false, error: 'file tidak ditemukan' }); return true;
    }
    if (!/^[0-7]{3,4}$/.test(modeStr)) {
      json(res, 400, { ok: false, error: 'permissions harus oktal 3-4 digit, mis. 755 atau 644' }); return true;
    }
    fs.chmodSync(dest, parseInt(modeStr, 8));
    const mode = (fs.statSync(dest).mode & 0o7777).toString(8).padStart(3, '0');
    appendLog(p, 'permissions: ' + b.nama + ' -> ' + mode);
    json(res, 200, { ok: true, nama: b.nama, mode, files: listFiles(p) });
    return true;
  }
  if (aksi === 'copy' && req.method === 'POST') {
    const b = await readBody(req);
    const dari = amanNyata(p, String(b.dari || ''));
    const ke = amanNyata(p, String(b.ke || ''));
    if (!dari || !ke || !fs.existsSync(dari)) {
      json(res, 404, { ok: false, error: 'file asal tidak ditemukan' }); return true;
    }
    if (ke === dari || ke.startsWith(dari + path.sep)) {
      json(res, 400, { ok: false, error: 'tidak bisa menyalin ke dirinya sendiri / ke dalam folder asal' }); return true;
    }
    if (fs.existsSync(ke)) {
      json(res, 409, { ok: false, error: 'nama tujuan sudah ada' }); return true;
    }
    fs.mkdirSync(path.dirname(ke), { recursive: true });
    fs.cpSync(dari, ke, { recursive: true, dereference: false });
    appendLog(p, 'copy: ' + b.dari + ' -> ' + b.ke);
    json(res, 200, { ok: true, files: listFiles(p) });
    return true;
  }

  // Aksi massal file: semua nama divalidasi dulu sebelum apa pun diubah,
  // jadi satu nama berbahaya membatalkan seluruh aksi.
  const bulkNames = (b) => {
    const raw = Array.isArray(b.names) ? b.names : (Array.isArray(b.nama) ? b.nama : []);
    const names = [...new Set(raw.map(x => String(x || '').trim()).filter(Boolean))];
    if (!names.length) return { error: 'tidak ada file terpilih' };
    if (names.length > 500) return { error: 'maksimal 500 file sekali aksi' };
    const items = [];
    for (const nama of names) {
      const dest = amanNyata(p, nama);
      if (!dest) return { error: 'nama file tidak valid / di luar folder panel: ' + nama };
      if (!fs.existsSync(dest)) return { error: 'file tidak ditemukan: ' + nama };
      items.push({ nama, dest });
    }
    // Folder terpilih ikut membawa isinya; anaknya tidak diproses dua kali.
    return { items: items.filter(x => !items.some(y => y !== x &&
      x.dest.startsWith(y.dest + path.sep))) };
  };
  if (aksi === 'bulk-delete' && req.method === 'POST') {
    const b = await readBody(req);
    const r = bulkNames(b);
    if (r.error) { json(res, 400, { ok: false, error: r.error }); return true; }
    for (const x of r.items) fs.rmSync(x.dest, { recursive: true, force: true });
    appendLog(p, 'bulk delete ' + r.items.length + ' item: ' +
      r.items.map(x => x.nama).join(', '));
    json(res, 200, { ok: true, terhapus: r.items.map(x => x.nama),
      jumlah: r.items.length, files: listFiles(p) });
    return true;
  }
  if (aksi === 'bulk-download' && req.method === 'POST') {
    const b = await readBody(req);
    const r = bulkNames(b);
    if (r.error) { json(res, 400, { ok: false, error: r.error }); return true; }
    res.writeHead(200, { 'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="rayliziie-files.zip"' });
    const script = [
      'import zipfile,sys,os',
      'base=os.path.realpath(sys.argv[1])',
      'z=zipfile.ZipFile(sys.stdout.buffer,"w",zipfile.ZIP_DEFLATED)',
      'for src in sys.argv[2:]:',
      '    if os.path.isdir(src) and not os.path.islink(src):',
      '        for root,dirs,files in os.walk(src):',
      '            dirs[:]=[d for d in dirs if not os.path.islink(os.path.join(root,d))]',
      '            for f in files:',
      '                full=os.path.join(root,f); nyata=os.path.realpath(full)',
      '                if nyata!=base and not nyata.startswith(base+os.sep): continue',
      '                if os.path.basename(full)==".panel.log" and os.path.dirname(nyata)==base: continue',
      '                z.write(full,os.path.relpath(full,base))',
      '    else:',
      '        z.write(src,os.path.relpath(src,base))',
      'z.close()',
    ].join('\n');
    const anak = spawn('python3',
      ['-c', script, panelDir(p), ...r.items.map(x => x.dest)]);
    anak.stdout.pipe(res);
    anak.on('error', () => { try { res.end(); } catch {} });
    appendLog(p, 'bulk download zip ' + r.items.length + ' item');
    return true;
  }
  if ((aksi === 'bulk-move' || aksi === 'bulk-copy') && req.method === 'POST') {
    const b = await readBody(req);
    const r = bulkNames(b);
    if (r.error) { json(res, 400, { ok: false, error: r.error }); return true; }
    const folderTujuan = String(b.tujuanFolder ?? b.ke ?? '').trim();
    const dirTujuan = (!folderTujuan || folderTujuan === '/')
      ? panelDir(p) : amanNyata(p, folderTujuan);
    if (!dirTujuan) {
      json(res, 400, { ok: false, error: 'folder tujuan tidak valid' }); return true;
    }
    if (fs.existsSync(dirTujuan) && !fs.statSync(dirTujuan).isDirectory()) {
      json(res, 400, { ok: false, error: 'tujuan bukan folder' }); return true;
    }
    const rencana = [];
    for (const x of r.items) {
      if (dirTujuan === x.dest || dirTujuan.startsWith(x.dest + path.sep)) {
        json(res, 400, { ok: false,
          error: 'tidak bisa memindah/menyalin folder ke dalam dirinya sendiri: ' + x.nama });
        return true;
      }
      let ke = path.join(dirTujuan, path.basename(x.dest));
      if (aksi === 'bulk-copy' && ke === x.dest) {
        const ext = path.extname(ke);
        ke = ke.slice(0, ke.length - ext.length) + '-copy' + ext;
        let i = 2;
        while (fs.existsSync(ke)) {
          ke = path.join(dirTujuan, path.basename(x.dest, ext) + '-copy' + i + ext); i++;
        }
      }
      if (ke === x.dest) continue; // sudah di folder itu, lewati
      if (fs.existsSync(ke) || rencana.some(y => y.ke === ke)) {
        json(res, 409, { ok: false,
          error: 'nama tujuan sudah ada: ' + path.relative(panelDir(p), ke) });
        return true;
      }
      rencana.push({ ...x, ke });
    }
    fs.mkdirSync(dirTujuan, { recursive: true });
    for (const x of rencana) {
      if (aksi === 'bulk-move') fs.renameSync(x.dest, x.ke);
      else fs.cpSync(x.dest, x.ke, { recursive: true, dereference: false });
    }
    appendLog(p, aksi + ' ' + rencana.length + ' item ke ' +
      (path.relative(panelDir(p), dirTujuan) || '/'));
    json(res, 200, { ok: true, jumlah: rencana.length,
      dilewati: r.items.length - rencana.length, files: listFiles(p) });
    return true;
  }
  if (aksi === 'download' && req.method === 'GET') {
    const nama = String(url.searchParams.get('name') || '');
    const dest = amanNyata(p, nama);
    if (!dest || !fs.existsSync(dest)) {
      json(res, 404, { ok: false, error: 'file tidak ditemukan' }); return true;
    }
    const st = fs.statSync(dest);
    if (st.isDirectory()) {
      // Folder diunduh sebagai zip yang dibuat saat itu juga.
      const namaZip = path.basename(dest) + '.zip';
      res.writeHead(200, { 'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="' +
          namaZip.replace(/"/g, '') + '"' });
      const script = [
        'import zipfile,sys,os',
        'src=sys.argv[1]; base=os.path.dirname(src)',
        'z=zipfile.ZipFile(sys.stdout.buffer,"w",zipfile.ZIP_DEFLATED)',
        'for root,dirs,files in os.walk(src):',
        '    for f in files:',
        '        full=os.path.join(root,f)',
        '        z.write(full,os.path.relpath(full,base))',
        'z.close()',
      ].join('\n');
      const anak = spawn('python3', ['-c', script, dest]);
      anak.stdout.pipe(res);
      anak.on('error', () => { try { res.end(); } catch {} });
      appendLog(p, 'download folder (zip): ' + nama);
      return true;
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream',
      'Content-Length': st.size,
      'Content-Disposition': 'attachment; filename="' +
        path.basename(dest).replace(/"/g, '') + '"' });
    fs.createReadStream(dest).pipe(res);
    appendLog(p, 'download: ' + nama);
    return true;
  }
  if (['databases', 'schedules', 'api-keys', 'ssh-keys'].includes(aksi)) {
    const ex = panelExtras(p.id);
    const kunci = { databases: 'databases', schedules: 'schedules',
      'api-keys': 'apiKeys', 'ssh-keys': 'sshKeys' }[aksi];
    const daftar = ex[kunci];
    if (req.method === 'GET') {
      json(res, 200, { ok: true, items: daftar.map(
        ({ hash, ...x }) => x) });
      return true;
    }
    if (req.method === 'POST') {
      const b = await readBody(req);
      const item = { id: crypto.randomBytes(4).toString('hex'),
        dibuat: new Date().toISOString() };
      if (aksi === 'databases') {
        item.nama = String(b.nama || '').trim().slice(0, 48);
        if (!/^[A-Za-z0-9_]+$/.test(item.nama)) {
          json(res, 400, { ok: false, error: 'nama database huruf/angka/_ saja' });
          return true;
        }
        item.jenis = ['mysql', 'postgresql', 'sqlite', 'mongodb']
          .includes(b.jenis) ? b.jenis : 'mysql';
        item.host = '127.0.0.1';
        item.port = { mysql: 3306, postgresql: 5432, sqlite: 0,
          mongodb: 27017 }[item.jenis];
        item.username = p.username + '_' + item.nama;
        item.catatan = 'catatan database panel, server database belum dipasang di mesin ini';
      } else if (aksi === 'schedules') {
        item.nama = String(b.nama || 'Jadwal').slice(0, 48);
        item.jam = String(b.jam || '');
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(item.jam)) {
          json(res, 400, { ok: false, error: 'jam harus HH:MM' }); return true;
        }
        item.aksi = ['restart', 'start', 'stop'].includes(b.aksi)
          ? b.aksi : 'restart';
        item.aktif = b.aktif !== false;
        item.terakhir = null;
      } else if (aksi === 'api-keys') {
        item.nama = String(b.nama || 'API Key').slice(0, 48);
        const token = 'rlzapi-' + crypto.randomBytes(24).toString('hex');
        item.hash = crypto.createHash('sha256').update(token).digest('hex');
        item.awalan = token.slice(0, 14) + '...';
        daftar.push(item); saveExtras();
        appendLog(p, 'API credential dibuat: ' + item.nama);
        json(res, 201, { ok: true, item: { id: item.id, nama: item.nama,
          awalan: item.awalan, dibuat: item.dibuat }, token });
        return true;
      } else {
        item.nama = String(b.nama || 'SSH Key').slice(0, 48);
        item.kunci = String(b.kunci || '').trim().slice(0, 2000);
        if (!/^(ssh-rsa|ssh-ed25519|ecdsa-sha2-\S+)\s+\S+/.test(item.kunci)) {
          json(res, 400, { ok: false,
            error: 'kunci publik SSH tidak valid (mulai ssh-ed25519/ssh-rsa)' });
          return true;
        }
      }
      daftar.push(item); saveExtras();
      appendLog(p, aksi + ' ditambah: ' + item.nama);
      json(res, 201, { ok: true, item });
      return true;
    }
    if (req.method === 'DELETE') {
      const itemId = String(url.searchParams.get('id') || '');
      const sebelum = daftar.length;
      ex[kunci] = daftar.filter((x) => x.id !== itemId);
      if (ex[kunci].length === sebelum) {
        json(res, 404, { ok: false, error: 'item tidak ditemukan' }); return true;
      }
      saveExtras();
      json(res, 200, { ok: true, terhapus: itemId });
      return true;
    }
  }
  return false;
}
async function handle(req, res, url, json, readBody) {
  if (req.method === 'GET' && (url.pathname === '/panel' || url.pathname === '/panel/')) {
    try {
      const data = fs.readFileSync(path.join(ROOT, 'aset', 'panel.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': data.length, 'Cache-Control': 'no-cache' });
      res.end(data);
    } catch { json(res, 404, { ok: false, error: 'panel.html belum ada' }); }
    return true;
  }
  if (!url.pathname.startsWith('/api/panels')) return false;
  const parts = url.pathname.split('/').filter(Boolean); // api,panels,[id],[aksi]
  if (parts[2] === 'setup' && req.method === 'GET') {
    json(res, 200, { ok: true, perluSetup: perluSetupAdmin() });
    return true;
  }
  if (parts[2] === 'setup' && req.method === 'POST') {
    if (!perluSetupAdmin()) {
      json(res, 409, { ok: false,
        error: 'akun admin sudah dibuat, setup hanya bisa sekali' });
      return true;
    }
    const b = await readBody(req);
    const username = String(b.username || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(username)) {
      json(res, 400, { ok: false,
        error: 'username admin harus 3-32 huruf kecil/angka' });
      return true;
    }
    if (String(b.password || '').length < 6) {
      json(res, 400, { ok: false, error: 'kata sandi admin minimal 6 karakter' });
      return true;
    }
    const akun = { username, dibuat: new Date().toISOString() };
    setPw(akun, b.password);
    try {
      fs.mkdirSync(MEDIA, { recursive: true });
      // flag wx: hanya satu setup yang menang, tidak bisa menimpa akun admin.
      fs.writeFileSync(ADMIN_FILE, JSON.stringify(akun, null, 2),
        { mode: 0o600, flag: 'wx' });
    } catch (e) {
      if (e.code === 'EEXIST') {
        try { adminAkun = JSON.parse(fs.readFileSync(ADMIN_FILE, 'utf8')); } catch {}
        json(res, 409, { ok: false,
          error: 'akun admin sudah dibuat, setup hanya bisa sekali' });
        return true;
      }
      throw e;
    }
    adminAkun = akun;
    console.log('[panel] akun admin dibuat lewat setup pertama kali:', username);
    json(res, 201, { ok: true, peran: 'admin', username,
      token: buatToken(username, 'admin') });
    return true;
  }
  if (parts[2] === 'login' && req.method === 'POST') {
    const b = await readBody(req);
    const username = String(b.username || '').trim().toLowerCase();
    if (adminAkun && adminAkun.username === username &&
        cekPw(adminAkun, b.password || '')) {
      json(res, 200, { ok: true, peran: 'admin', username,
        token: buatToken(username, 'admin'),
        panels: [mainPanel(), ...panels.map(pub)] });
      return true;
    }
    const milik = panels.filter((p) => p.username === username);
    if (!milik.length || !milik.some((p) => cekPw(p, b.password || ''))) {
      json(res, 401, { ok: false, error: 'username/kata sandi salah' });
      return true;
    }
    json(res, 200, { ok: true, peran: 'pengguna',
      token: buatToken(username), username, panels: milik.map(pub) });
    return true;
  }
  const tok = tokenUser(req);
  const admin = authorized(req) || (tok && tok.peran === 'admin');
  let user = !admin && tok ? tok.u : null;
  const apiKey = String(req.headers['x-panel-api-key'] || '');
  if (!admin && !user && apiKey) {
    const hash = crypto.createHash('sha256').update(apiKey).digest('hex');
    for (const x of panels) {
      if (panelExtras(x.id).apiKeys.some((k) => k.hash === hash)) {
        user = x.username; break;
      }
    }
  }
  if (!admin && !user) {
    json(res, 401, { ok: false, error: 'login dulu (akun admin, kunci cadangan, atau akun panel)' });
    return true;
  }
  const siapa = admin ? (tok && tok.peran === 'admin' ? tok.u : 'admin') : user;
  if (parts[2] === 'theme' && req.method === 'GET') {
    json(res, 200, { ok: true, theme: extras.themes[siapa] || null });
    return true;
  }
  if (parts[2] === 'theme' && req.method === 'PUT') {
    const b = await readBody(req);
    const bg = String(b.bg || '');
    if (bg && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(bg)) {
      json(res, 400, { ok: false, error: 'gambar latar harus JPG/PNG/WEBP/GIF' });
      return true;
    }
    if (bg.length > 7000000) {
      json(res, 413, { ok: false, error: 'gambar latar maks 5 MB' }); return true;
    }
    extras.themes[siapa] = { bg,
      opacity: Math.max(0, Math.min(100, Number(b.opacity ?? 55))),
      blur: Math.max(0, Math.min(20, Number(b.blur ?? 2))),
      size: ['cover', 'contain', 'auto'].includes(b.size) ? b.size : 'cover',
      position: ['center', 'top', 'bottom'].includes(b.position)
        ? b.position : 'center' };
    saveExtras();
    json(res, 200, { ok: true, theme: extras.themes[siapa] });
    return true;
  }
  if (parts[2] === 'theme' && req.method === 'DELETE') {
    delete extras.themes[siapa]; saveExtras();
    json(res, 200, { ok: true });
    return true;
  }
  if (parts[2] === 'account' && parts[3] === 'password' &&
      req.method === 'POST') {
    const b = await readBody(req);
    if (String(b.baru || '').length < 6) {
      json(res, 400, { ok: false, error: 'kata sandi baru minimal 6 karakter' });
      return true;
    }
    if (admin && tok && tok.peran === 'admin' && adminAkun) {
      if (!cekPw(adminAkun, b.lama || '')) {
        json(res, 401, { ok: false, error: 'kata sandi sekarang salah' });
        return true;
      }
      setPw(adminAkun, b.baru);
      fs.writeFileSync(ADMIN_FILE, JSON.stringify(adminAkun, null, 2),
        { mode: 0o600 });
      json(res, 200, { ok: true, pesan: 'kata sandi admin diganti' });
      return true;
    }
    if (user) {
      const milik = panels.filter((x) => x.username === user);
      if (!milik.some((x) => cekPw(x, b.lama || ''))) {
        json(res, 401, { ok: false, error: 'kata sandi sekarang salah' });
        return true;
      }
      for (const x of milik) setPw(x, b.baru);
      save();
      json(res, 200, { ok: true, pesan: 'kata sandi akun panel diganti' });
      return true;
    }
    json(res, 403, { ok: false,
      error: 'login pakai akun admin/pemilik untuk ganti kata sandi' });
    return true;
  }
  const id = parts[2] ? decodeURIComponent(parts[2]) : null;
  const aksi = parts[3] || null;

  if (!id && req.method === 'GET') {
    const daftar = admin ? [mainPanel(), ...panels.map(pub)]
      : panels.filter((p) => p.username === user).map(pub);
    json(res, 200, { ok: true, version: VERSION, host: HOST,
      peran: admin ? 'admin' : 'pengguna', username: user, panels: daftar,
      ringkasan: admin ? ringkasanAdmin() : null });
    return true;
  }
  if (!id && req.method === 'POST') {
    if (!admin) { json(res, 403, { ok: false, error: 'hanya admin yang bisa membuat panel' }); return true; }
    const b = await readBody(req);
    const v = validSpecs(b);
    if (v.error) { json(res, 400, { ok: false, error: v.error }); return true; }
    if (panels.some((p) => p.port === v.port)) {
      json(res, 409, { ok: false, error: 'port sudah dipakai panel lain' }); return true;
    }
    const lebih = cekAlokasi(v, null);
    if (lebih) { json(res, 409, { ok: false, error: lebih }); return true; }
    const username = String(b.username || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(username)) {
      json(res, 400, { ok: false, error: 'username pemilik harus 3-32 huruf kecil/angka' }); return true;
    }
    if (String(b.password || '').length < 6) {
      json(res, 400, { ok: false, error: 'kata sandi pemilik minimal 6 karakter' }); return true;
    }
    const p = { id: 'panel-' + crypto.randomBytes(4).toString('hex'),
      ...v, pemilik: String(b.pemilik || username).slice(0, 64), username,
      pid: null, dibuat: new Date().toISOString() };
    setPw(p, b.password);
    panels.push(p); save();
    fs.mkdirSync(panelDir(p), { recursive: true });
    appendLog(p, `panel dibuat: RAM ${p.ramMB} MB, CPU ${p.cpu} vCPU, disk ${p.diskMB} MB, port ${p.port}`);
    json(res, 201, { ok: true, panel: pub(p) });
    return true;
  }
  const p = id ? find(id) : null;
  if (p && !admin && p.username !== user) {
    json(res, 403, { ok: false, error: 'panel ini bukan milikmu' });
    return true;
  }
  if (id === 'rayliziie' && !admin) {
    json(res, 403, { ok: false, error: 'panel utama hanya untuk admin' });
    return true;
  }
  if (id === 'rayliziie' && req.method === 'GET' && !aksi) {
    json(res, 200, { ok: true, panel: mainPanel() }); return true;
  }
  if (id === 'rayliziie' && aksi === 'status' && req.method === 'GET') {
    const mp = mainPanel();
    json(res, 200, { ok: true, panel: mp, usage: mp.usage }); return true;
  }
  if (!p && id === 'rayliziie' &&
      ['databases', 'schedules', 'api-keys', 'ssh-keys'].includes(aksi)) {
    // extras panel utama memakai id rayliziie; p semu untuk rute extras.
    const pSemu = { id: 'rayliziie', nama: 'rayliziie (utama)',
      username: 'admin', utama: true };
    const ex = panelExtras('rayliziie');
    const kunci = { databases: 'databases', schedules: 'schedules',
      'api-keys': 'apiKeys', 'ssh-keys': 'sshKeys' }[aksi];
    if (req.method === 'GET') {
      json(res, 200, { ok: true, items: ex[kunci].map(({ hash, ...x }) => x) });
      return true;
    }
    // POST/DELETE diteruskan ke rute extras di bawah lewat p semu.
    return await handleExtras(req, res, url, json, readBody, pSemu, aksi);
  }
  if (!p) { json(res, 404, { ok: false, error: 'panel tidak ditemukan' }); return true; }

  if (!aksi && req.method === 'GET') { json(res, 200, { ok: true, panel: pub(p) }); return true; }
  if (!aksi && (req.method === 'PUT' || req.method === 'PATCH' || req.method === 'POST')) {
    const b = await readBody(req);
    if (!admin) {
      if (b.startup != null) {
        p.startup = String(b.startup).slice(0, 300); save();
        appendLog(p, `startup diubah pemilik: "${p.startup}"`);
      }
      json(res, 200, { ok: true, panel: pub(p) });
      return true;
    }
    const v = validSpecs(b, p);
    if (v.error) { json(res, 400, { ok: false, error: v.error }); return true; }
    if (panels.some((x) => x.id !== p.id && x.port === v.port)) {
      json(res, 409, { ok: false, error: 'port sudah dipakai panel lain' }); return true;
    }
    const lebihU = cekAlokasi(v, p.id);
    if (lebihU) { json(res, 409, { ok: false, error: lebihU }); return true; }
    Object.assign(p, v);
    if (b.pemilik != null) p.pemilik = String(b.pemilik).slice(0, 64);
    if (b.username != null) p.username = String(b.username).trim().toLowerCase();
    if (b.password) setPw(p, b.password);
    save();
    appendLog(p, `pengaturan diubah: RAM ${p.ramMB} MB, CPU ${p.cpu} vCPU, disk ${p.diskMB} MB, port ${p.port}, startup "${p.startup}"`);
    json(res, 200, { ok: true, panel: pub(p) });
    return true;
  }
  if (!aksi && req.method === 'DELETE') {
    if (!admin) { json(res, 403, { ok: false, error: 'hanya admin yang bisa menghapus panel' }); return true; }
    if (alive(p)) stopPanel(p);
    panels = panels.filter((x) => x.id !== p.id); save();
    fs.rmSync(panelDir(p), { recursive: true, force: true });
    json(res, 200, { ok: true, terhapus: p.id });
    return true;
  }
  if (aksi === 'start' && req.method === 'POST') {
    const r = startPanel(p);
    json(res, r.error ? 409 : 200, { ok: !r.error, error: r.error, panel: pub(p) });
    return true;
  }
  if (aksi === 'stop' && req.method === 'POST') {
    const r = stopPanel(p);
    json(res, r.error ? 409 : 200, { ok: !r.error, error: r.error, panel: pub(p) });
    return true;
  }
  if (aksi === 'restart' && req.method === 'POST') {
    if (alive(p)) stopPanel(p);
    setTimeout(() => startPanel(p), 600).unref();
    appendLog(p, 'restart diminta dari panel admin');
    json(res, 200, { ok: true, panel: pub(p) });
    return true;
  }
  if (aksi === 'console' && req.method === 'GET') {
    let log = '';
    try {
      const raw = fs.readFileSync(logFile(p), 'utf8');
      log = raw.slice(-20000);
    } catch {}
    json(res, 200, { ok: true, status: pub(p).status, log });
    return true;
  }
  if (aksi === 'files' && req.method === 'GET') {
    json(res, 200, { ok: true, files: listFiles(p),
      terpakaiMB: Math.round(dirSize(panelDir(p)) / 1048576 * 10) / 10,
      diskMB: p.diskMB });
    return true;
  }
  if (aksi === 'upload' && req.method === 'POST') {
    const nama = String(url.searchParams.get('name') || '');
    const dest = safeJoin(panelDir(p), nama);
    if (!dest || dest === panelDir(p)) {
      json(res, 400, { ok: false, error: 'nama file tidak valid' }); return true;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const out = fs.createWriteStream(dest);
    let size = 0, gagal = false;
    const maks = Math.min(p.diskMB, 512) * 1048576;
    req.on('data', (c) => { size += c.length;
      if (size > maks) { gagal = true; req.destroy(); } else out.write(c); });
    req.on('end', () => out.end(() => {
      if (gagal || size <= 0) {
        try { fs.unlinkSync(dest); } catch {}
        return json(res, 413, { ok: false, error: 'file kosong/melebihi batas disk panel' });
      }
      appendLog(p, `upload: ${nama} (${size} byte)`);
      json(res, 201, { ok: true, nama, ukuran: size });
    }));
    req.on('error', () => { try { out.destroy(); fs.unlinkSync(dest); } catch {} });
    return true;
  }
  if ((aksi === 'extract' || aksi === 'unarchive') && req.method === 'POST') {
    const b = await readBody(req);
    const dest = amanNyata(p, String(b.nama || ''));
    if (!dest || !fs.existsSync(dest)) {
      json(res, 404, { ok: false, error: 'zip tidak ditemukan' }); return true;
    }
    if (!/\.zip$/i.test(String(b.nama || ''))) {
      json(res, 400, { ok: false, error: 'Unarchive hanya untuk file .zip' }); return true;
    }
    const r = await extractZip(p, dest);
    if (r.error) { json(res, 400, { ok: false, error: r.error }); return true; }
    appendLog(p, `ekstrak: ${b.nama} (${r.jumlah} entri)`);
    json(res, 200, { ok: true, jumlah: r.jumlah, files: listFiles(p) });
    return true;
  }
  if (aksi === 'file' && req.method === 'DELETE') {
    const nama = String(url.searchParams.get('name') || '');
    const dest = amanNyata(p, nama);
    if (!dest || !fs.existsSync(dest)) {
      json(res, 404, { ok: false, error: 'file tidak ditemukan' }); return true;
    }
    fs.rmSync(dest, { recursive: true, force: true });
    appendLog(p, `hapus file: ${nama}`);
    json(res, 200, { ok: true, terhapus: nama });
    return true;
  }
  if (await handleExtras(req, res, url, json, readBody, p, aksi)) return true;
  json(res, 404, { ok: false, error: 'aksi panel tidak dikenal' });
  return true;
}

module.exports = { handle, VERSION };
