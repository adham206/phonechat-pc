'use strict';
/*
 * PhoneChat - chat + file transfer between phone and PC over the local network.
 * Nothing goes through the internet.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { exec } = require('child_process');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const remote = require('./remote');
const clipboard = require('./clipboard');

const PORT = parseInt(process.env.PORT || '8765', 10);

// ----------------------------------------------------- crash visibility
// Any fatal error is shown on screen, saved to a log file, and the window
// stays open so the message can be read (instead of closing instantly).
function waitAndExit(code) {
  console.log('\nPress Enter to close...');
  process.stdin.resume();
  process.stdin.once('data', () => process.exit(code));
}
function fatal(err) {
  const text = `PhoneChat error (${new Date().toISOString()})\n${err && err.stack ? err.stack : err}\n`
    + `node ${process.version} ${process.platform} ${process.arch}\n`;
  console.error('\n' + text);
  const dirs = [process.pkg ? path.dirname(process.execPath) : __dirname, os.tmpdir()];
  for (const dir of dirs) {
    try {
      const f = path.join(dir, 'PhoneChat-error.log');
      fs.writeFileSync(f, text);
      console.error('Error details saved to: ' + f);
      break;
    } catch { /* try the next folder */ }
  }
  waitAndExit(1);
}
process.on('uncaughtException', fatal);
process.on('unhandledRejection', fatal);
console.log('Starting PhoneChat...');

// When packaged the data lives next to the .exe (not inside the bundle).
// If that folder is not writable we fall back to the user's home folder.
function pickAppDir() {
  const preferred = process.pkg ? path.dirname(process.execPath) : __dirname;
  for (const dir of [preferred, path.join(os.homedir(), 'PhoneChat')]) {
    try {
      fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'received'), { recursive: true });
      const probe = path.join(dir, 'data', '.write-test');
      fs.writeFileSync(probe, 'x');
      fs.unlinkSync(probe);
      return dir;
    } catch { /* try the next folder */ }
  }
  throw new Error('Cannot create the data folders. Move PhoneChat.exe to a normal folder such as the Desktop.');
}
const APP_DIR = pickAppDir();
const DATA = path.join(APP_DIR, 'data');
const FILES = path.join(APP_DIR, 'received');
const HISTORY = path.join(DATA, 'history.jsonl');
const CONFIG = path.join(DATA, 'config.json');
let INDEX_HTML;
try {
  INDEX_HTML = fs.readFileSync(path.join(__dirname, 'static', 'index.html'));
} catch (e) {
  throw new Error('Cannot load the chat page: ' + e.message);
}

// ------------------------------------------------------------------ token
function loadToken() {
  try { return JSON.parse(fs.readFileSync(CONFIG, 'utf8')).token; } catch { /* first run */ }
  const token = crypto.randomBytes(9).toString('base64url');
  fs.writeFileSync(CONFIG, JSON.stringify({ token }));
  return token;
}
const TOKEN = loadToken();

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
const isAuthed = (req) => {
  const c = parseCookies(req.headers.cookie).pc_token;
  return !!c && safeEqual(c, TOKEN);
};

// --------------------------------------------------------------- network
function localIPs() {
  const found = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const virtual = /vEthernet|VirtualBox|VMware|Hyper-V|Docker|WSL|Loopback|vboxnet|utun|tailscale|zerotier/i.test(name);
      const rank = a.address.startsWith('192.168.') ? 0 : a.address.startsWith('10.') ? 1
        : /^172\.(1[6-9]|2\d|3[01])\./.test(a.address) ? 2 : 3;
      found.push({ ip: a.address, score: rank + (virtual ? 10 : 0) });
    }
  }
  found.sort((a, b) => a.score - b.score);
  return found.map((f) => f.ip);
}
const mainIP = () => localIPs()[0] || '127.0.0.1';
const joinUrl = () => `http://${mainIP()}:${PORT}/?t=${TOKEN}`;

// --------------------------------------------------------------- history
function readHistory(limit = 1500) {
  let raw = '';
  try { raw = fs.readFileSync(HISTORY, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* skip bad line */ }
  }
  return out.slice(-limit);
}
function writeHistory(list) {
  const tmp = HISTORY + '.tmp';
  fs.writeFileSync(tmp, list.map((m) => JSON.stringify(m)).join('\n') + (list.length ? '\n' : ''));
  fs.renameSync(tmp, HISTORY);
}

let wss; // WebSocketServer
function broadcast(payload) {
  const text = JSON.stringify(payload);
  for (const c of wss.clients) if (c.readyState === 1) c.send(text);
}
remote.onStateChange(() => broadcast({ type: 'remote_state', state: remote.state() }));
clipboard.init((text) => broadcast({ type: 'clipboard', text }));
clipboard.onStateChange(() => broadcast({ type: 'clipboard_state', state: clipboard.state() }));
function addMessage(msg) {
  msg.id = crypto.randomBytes(16).toString('hex');
  msg.ts = Date.now();
  fs.appendFileSync(HISTORY, JSON.stringify(msg) + '\n');
  broadcast({ type: 'msg', msg });
  return msg;
}
function deleteMessage(id, cid) {
  const all = readHistory(1e9);
  const target = all.find((m) => m.id === id && m.cid === cid);
  if (!target) return;
  writeHistory(all.filter((m) => m !== target));
  if (target.file) fs.unlink(path.join(FILES, target.file.stored), () => {});
  broadcast({ type: 'deleted', id });
}

// ------------------------------------------------------------- helpers
const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  bmp: 'image/bmp', heic: 'image/heic', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime',
  webm: 'video/webm', mkv: 'video/x-matroska', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav',
  ogg: 'audio/ogg', aac: 'audio/aac', pdf: 'application/pdf', txt: 'text/plain; charset=utf-8',
};
const extMime = (name) => MIME[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';
const fileType = (mime) => ['image', 'video', 'audio'].find((t) => mime.startsWith(t + '/')) || 'file';
function safeName(n) {
  n = path.basename(String(n).replace(/\\/g, '/'));
  n = n.replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/^[ .]+|[ .]+$/g, '');
  return n.slice(0, 120) || 'file';
}
function json(res, obj, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

// -------------------------------------------------------------- handlers
function handleUpload(req, res, q) {
  const name = safeName(q.get('name') || 'file');
  const stored = `${Math.floor(Date.now() / 1000)}_${crypto.randomBytes(3).toString('hex')}_${name}`;
  const p = path.join(FILES, stored);
  const out = fs.createWriteStream(p);
  let size = 0;
  req.on('data', (c) => { size += c.length; });
  req.on('close', () => {
    if (!req.complete) { out.destroy(); fs.unlink(p, () => {}); } // client cancelled
  });
  out.on('error', () => { fs.unlink(p, () => {}); if (!res.headersSent) json(res, { ok: false }, 500); });
  out.on('finish', () => {
    if (size === 0) { fs.unlink(p, () => {}); return json(res, { ok: false, error: 'empty' }, 400); }
    const mime = q.get('mime') || extMime(name);
    const msg = addMessage({
      kind: 'file',
      cid: (q.get('cid') || '').slice(0, 64),
      sender: (q.get('sender') || '').slice(0, 40),
      file: { name, stored, size, mime, type: fileType(mime) },
    });
    json(res, { ok: true, id: msg.id });
  });
  req.pipe(out);
}

function serveFile(req, res, q, rawName) {
  let name;
  try { name = decodeURIComponent(rawName); } catch { name = ''; }
  const p = path.resolve(FILES, name);
  if (!name || /[\\/]/.test(name) || !p.startsWith(path.resolve(FILES) + path.sep)) {
    res.writeHead(404); return res.end('not found');
  }
  fs.stat(p, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
    const headers = {
      'Content-Type': extMime(name),
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff', // uploaded files can never run as web pages
    };
    if (q.get('dl')) {
      const orig = name.split('_').slice(2).join('_') || name;
      headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(orig)}`;
    }
    let start = 0, end = st.size - 1, status = 200;
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m && (m[1] || m[2])) {
      if (m[1]) { start = parseInt(m[1], 10); if (m[2]) end = Math.min(parseInt(m[2], 10), end); }
      else { start = Math.max(0, st.size - parseInt(m[2], 10)); }
      if (start > end || start >= st.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end();
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    }
    headers['Content-Length'] = end - start + 1;
    res.writeHead(status, headers);
    if (req.method === 'HEAD') return res.end();
    const rs = fs.createReadStream(p, { start, end });
    rs.on('error', () => res.destroy());
    res.on('close', () => rs.destroy());
    rs.pipe(res);
  });
}

const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="22" fill="#2563eb"/><path d="M24 30h52a6 6 0 0 1 6 6v26a6 6 0 0 1-6 6H48L32 82V68h-8a6 6 0 0 1-6-6V36a6 6 0 0 1 6-6z" fill="#fff"/></svg>';

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname, q = url.searchParams;

    // public (needed by the browser without cookies)
    if (p === '/manifest.json') {
      return json(res, {
        name: 'PhoneChat', short_name: 'PhoneChat', start_url: '/', display: 'standalone',
        background_color: '#0b1220', theme_color: '#0b1220',
        icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }],
      });
    }
    if (p === '/icon.svg') { res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); return res.end(ICON); }

    // login through the QR link: ?t=TOKEN -> cookie, then redirect
    // Max-Age is ~10 years: stays signed in until an explicit logout, however
    // long the phone sits unused.
    if (p === '/' && q.get('t') && safeEqual(q.get('t'), TOKEN)) {
      res.writeHead(302, {
        Location: '/',
        'Set-Cookie': `pc_token=${TOKEN}; Max-Age=315360000; Path=/; HttpOnly; SameSite=Lax`,
      });
      return res.end();
    }
    // logout works whether or not the request is currently authenticated
    if (p === '/logout') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': 'pc_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax',
      });
      return res.end(
        '<!DOCTYPE html><html lang="ar" dir="rtl"><meta charset="utf-8">'
        + '<body style="background:#0b1220;color:#e5eaf3;font-family:system-ui;'
        + 'display:flex;height:100vh;align-items:center;justify-content:center;text-align:center">'
        + '<div><h2>تم تسجيل الخروج</h2><p>لو عايز تدخل تاني، اعمل Scan لـ QR جديد من برنامج الكمبيوتر.</p></div>'
        + '</body></html>',
      );
    }
    if (!isAuthed(req)) {
      res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('مش مسموح. افتح الرابط اللي في الـ QR من برنامج الكمبيوتر.');
    }

    if (p === '/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(INDEX_HTML);
    }
    if (p === '/api/history') {
      // ?since=<ms timestamp> returns only newer messages - used by the
      // Android app's background notification check so it isn't re-reading
      // the whole history every poll.
      const since = parseInt(q.get('since') || '', 10);
      const all = readHistory();
      return json(res, Number.isFinite(since) ? all.filter((m) => m.ts > since) : all);
    }
    if (p === '/api/info') return json(res, { url: joinUrl(), ip: mainIP(), port: PORT });
    if (p === '/qr.svg') {
      const svg = await QRCode.toString(joinUrl(), {
        type: 'svg', margin: 2, width: 240, errorCorrectionLevel: 'M',
        color: { dark: '#0b1220', light: '#ffffff' },
      });
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      return res.end(svg);
    }
    if (p === '/upload' && req.method === 'POST') return handleUpload(req, res, q);
    if (p.startsWith('/files/') && (req.method === 'GET' || req.method === 'HEAD')) {
      return serveFile(req, res, q, p.slice('/files/'.length));
    }
    res.writeHead(404); res.end('not found');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

// -------------------------------------------------------------- websocket
wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
const presence = () => broadcast({ type: 'presence', count: wss.clients.size });

server.on('upgrade', (req, socket, head) => {
  const path_ = new URL(req.url, 'http://localhost').pathname;
  if (path_ !== '/ws' || !isAuthed(req)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (raw) => {
      let d; try { d = JSON.parse(raw.toString()); } catch { return; }
      if (d.type === 'text') {
        const text = String(d.text || '').trim().slice(0, 20000);
        if (text) addMessage({ kind: 'text', text, cid: String(d.cid || '').slice(0, 64), sender: String(d.sender || '').slice(0, 40) });
      } else if (d.type === 'delete') {
        deleteMessage(String(d.id || ''), String(d.cid || ''));
      } else if (typeof d.type === 'string' && d.type.startsWith('remote_')) {
        remote.handle(d);
      } else if (d.type === 'clipboard_toggle' || d.type === 'clipboard') {
        clipboard.handle(d);
      }
    });
    ws.on('close', () => setTimeout(presence, 0));
    ws.on('error', () => {});
    wss.emit('connection', ws, req);
    presence();
    ws.send(JSON.stringify({ type: 'remote_state', state: remote.state() }));
    ws.send(JSON.stringify({ type: 'clipboard_state', state: clipboard.state() }));
  });
});
setInterval(() => {
  for (const c of wss.clients) {
    if (!c.isAlive) { c.terminate(); continue; }
    c.isAlive = false; c.ping();
  }
}, 20000).unref();

// ------------------------------------------------------------------ start
function openBrowser(url) {
  const cmd = process.platform === 'win32' ? `start "" "${url}"`
    : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
}
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.log(`\nPort ${PORT} is already in use. PhoneChat may already be running.`);
    console.log('Close the other window, or start with a different port:  set PORT=9000');
  } else console.log('\nError:', e.message);
  waitAndExit(1);
});

server.listen(PORT, '0.0.0.0', async () => {
  const url = joinUrl();
  const others = localIPs().slice(1);
  console.log('\n========================================================');
  console.log('  PhoneChat is running');
  console.log('========================================================');
  console.log('  1) Put the phone and this PC on the SAME Wi-Fi');
  console.log('     (or turn on a hotspot on the phone and join it from the PC)');
  console.log('  2) Scan this QR code with the phone camera:\n');
  try { console.log(await QRCode.toString(url, { type: 'terminal', small: true, errorCorrectionLevel: 'M' })); } catch { /* ignore */ }
  console.log(`  Or open this link on the phone:\n  ${url}\n`);
  if (others.length) console.log(`  (If it does not connect, try another address: ${others.join(', ')})\n`);
  console.log(`  Received files are saved in: ${FILES}`);
  console.log('  Close this window to stop PhoneChat.');
  console.log('========================================================\n');
  if (!process.argv.includes('--no-browser')) setTimeout(() => openBrowser(`http://127.0.0.1:${PORT}/?t=${TOKEN}`), 800);
});

function shutdown() { remote.stopBridge(); clipboard.stopPolling(); process.exit(0); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
