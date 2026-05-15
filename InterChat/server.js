// ─── InterChat server.js ──────────────────────────────────────────────────────
// Built with: Node.js + ws + https (no external deps beyond ws)

const https = require('https');
const fs    = require('fs');
const path  = require('path');
const { WebSocketServer } = require('ws');
const HTML = fs.readFileSync(path.join(__dirname, 'template.html'), 'utf8');
// ─── Config ───────────────────────────────────────────────────────────────────
const PORT   = 4444;
const SECRET = process.env.IC_SECRET || generateSecret();
const ADMIN_PREFIX = '31112';

function generateSecret() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

// ─── Fake timestamp logic ──────────────────────────────────────────────────────
// Always after 4:37, ranges: 04:37–07:59 (madrugada) and 15:00–23:59 (tarde/noche)
function fakeTimestamp() {
  const ranges = [
    [4*60+37, 7*60+59],   // 04:37 – 07:59
    [15*60,   23*60+59],  // 15:00 – 23:59
  ];
  const range = ranges[Math.floor(Math.random() * ranges.length)];
  const mins  = range[0] + Math.floor(Math.random() * (range[1] - range[0] + 1));
  const h     = String(Math.floor(mins / 60)).padStart(2, '0');
  const m     = String(mins % 60).padStart(2, '0');
  return h + ':' + m;
}

function realTimestamp() {
  const now = new Date();
  return String(now.getHours()).padStart(2,'0') + ':' + String(now.getMinutes()).padStart(2,'0');
}

// ─── Persistent pinned messages ───────────────────────────────────────────────
const PINNED_FILE = path.join(__dirname, 'pinned.json');
let pinned = [];
try { pinned = JSON.parse(fs.readFileSync(PINNED_FILE, 'utf8')); } catch {}
function savePinned() { fs.writeFileSync(PINNED_FILE, JSON.stringify(pinned, null, 2)); }

// ─── Uploads dir ──────────────────────────────────────────────────────────────
const UPLOADS_DIR = path.join(__dirname, 'uploads');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// ─── In-memory state ──────────────────────────────────────────────────────────
const messages = [];
const clients  = new Set();        // Set of ws connections
const userMap  = new Map();        // ws → { user, isAdmin }
const nameToWs = new Map();        // username → ws (for kick/DM)

function broadcast(data, excludeWs) {
  const raw = JSON.stringify(data);
  for (const c of clients) {
    if (c !== excludeWs && c.readyState === 1) c.send(raw);
  }
}
function sendTo(ws, data) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(data));
}

// ─── HTTPS Server ─────────────────────────────────────────────────────────────
const creds = {
  key:  fs.readFileSync(path.join(__dirname, 'key.pem')),
  cert: fs.readFileSync(path.join(__dirname, 'cert.pem')),
};

const server = https.createServer(creds, (req, res) => {
  const url = new URL(req.url, 'https://localhost');
  const s   = url.searchParams.get('s');

  // POST /upload
  if (req.method === 'POST' && url.pathname === '/upload') {
    if (s !== SECRET) { res.writeHead(403); return res.end('403'); }
    let body = [];
    req.on('data', chunk => body.push(chunk));
    req.on('end', () => {
      try {
        const buf      = Buffer.concat(body);
        const ct       = req.headers['content-type'] || '';
        const bm       = ct.match(/boundary=([^;]+)/);
        if (!bm) { res.writeHead(400); return res.end('no boundary'); }
        const boundary = '--' + bm[1].trim();
        const parts    = buf.toString('binary').split(boundary).slice(1, -1);
        const results  = [];
        parts.forEach(part => {
          const sep     = part.indexOf('\r\n\r\n');
          if (sep === -1) return;
          const rawHdr  = part.slice(0, sep);
          const bodyBin = part.slice(sep + 4).replace(/\r\n$/, '');
          const fnMatch = rawHdr.match(/filename="([^"]+)"/);
          const ctMatch = rawHdr.match(/Content-Type:\s*([^\r\n]+)/i);
          if (!fnMatch) return;
          const origName = fnMatch[1];
          const safe     = Date.now() + '_' + origName.replace(/[^a-zA-Z0-9._-]/g, '_');
          const filepath = path.join(UPLOADS_DIR, safe);
          const mime     = ctMatch ? ctMatch[1].trim() : 'application/octet-stream';
          fs.writeFileSync(filepath, Buffer.from(bodyBin, 'binary'));
          results.push({ filename: safe, original: origName, mime });
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(results));
      } catch(e) { res.writeHead(500); res.end('error'); }
    });
    return;
  }

  // GET /file/:name
  if (req.method === 'GET' && url.pathname.startsWith('/file/')) {
    if (s !== SECRET) { res.writeHead(403); return res.end('403'); }
    const name = path.basename(url.pathname.slice(6));
    const fp   = path.join(UPLOADS_DIR, name);
    if (!fs.existsSync(fp)) { res.writeHead(404); return res.end('404'); }
    const ext  = path.extname(name).toLowerCase();
    const mime = { '.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png',
                   '.gif':'image/gif','.webp':'image/webp','.pdf':'application/pdf',
                   '.txt':'text/plain','.mp4':'video/mp4','.mp3':'audio/mpeg' }[ext]
                 || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'private, max-age=3600' });
    fs.createReadStream(fp).pipe(res);
    return;
  }

  // Secret check
  if (s !== SECRET) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('403 — link incorrecto');
  }

  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(HTML.replace(/\{\{SECRET\}\}/g, SECRET));
  }

  res.writeHead(404); res.end();
});

// ─── WebSocket ────────────────────────────────────────────────────────────────
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'https://localhost');
  if (url.searchParams.get('s') !== SECRET) { ws.close(); return; }

  clients.add(ws);
  sendTo(ws, { type: 'history',     messages });
  sendTo(ws, { type: 'pinned_list', pinned  });

  ws.on('message', raw => {
    let data;
    try { data = JSON.parse(raw); } catch { return; }
    const info = userMap.get(ws) || {};

    // ── join ────────────────────────────────────────────────────────────────
    if (data.type === 'join') {
      let name    = (data.user || 'anon').trim();
      let isAdmin = false;

      if (name.startsWith(ADMIN_PREFIX)) {
        name    = name.slice(ADMIN_PREFIX.length).trim() || 'Admin';
        isAdmin = true;
      }

      // deduplicate name
      let finalName = name;
      let n = 2;
      while (nameToWs.has(finalName) && nameToWs.get(finalName) !== ws) {
        finalName = name + n++;
      }

      userMap.set(ws, { user: finalName, isAdmin });
      nameToWs.set(finalName, ws);

      sendTo(ws, { type: 'joined', user: finalName, isAdmin });

      const sys = { type: 'system', text: finalName + ' entró al chat' + (isAdmin ? ' [admin]' : '') };
      messages.push(sys);
      broadcast(sys);
      broadcastUserList();
      return;
    }

    // ── typing indicator ─────────────────────────────────────────────────────
    if (data.type === 'typing') {
      broadcast({ type: 'typing', user: info.user, active: data.active }, ws);
      return;
    }

    // ── chat message / commands ──────────────────────────────────────────────
    if (data.type === 'msg' && data.text != null && info.user) {
      const text = data.text.trim();

      // /filesave
      if (text === '/filesave') {
        const ts  = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const fn  = 'interchat-' + ts + '.txt';
        const fp  = path.join(__dirname, 'logs', fn);
        fs.mkdirSync(path.join(__dirname, 'logs'), { recursive: true });
        const lines = messages.map(m =>
          m.type === 'system' ? '[sistema] ' + m.text : (m.user||'') + ': ' + (m.text||'')
        );
        const hdr = [
          '═══════════════════════════════════════',
          ' InterChat — historial exportado',
          ' Fecha: ' + new Date().toLocaleString('es-CR'),
          ' Guardado por: ' + info.user,
          '═══════════════════════════════════════', '',
        ];
        fs.writeFileSync(fp, [...hdr, ...lines, ''].join('\n'), 'utf8');
        const sys = { type: 'system', text: info.user + ' guardó el historial → logs/' + fn };
        messages.push(sys); broadcast(sys);
        sendTo(ws, { type: 'filesave_ok', filename: fn, filepath: fp });
        return;
      }

      // /nick <nuevo>
      const nickMatch = text.match(/^\/nick\s+(.+)$/i);
      if (nickMatch) {
        const newName = nickMatch[1].trim();
        if (!newName) return;
        const old = info.user;
        // check collision
        if (nameToWs.has(newName) && nameToWs.get(newName) !== ws) {
          sendTo(ws, { type: 'system', text: 'Nombre "' + newName + '" ya está en uso' });
          return;
        }
        nameToWs.delete(old);
        nameToWs.set(newName, ws);
        info.user = newName;
        userMap.set(ws, info);
        sendTo(ws, { type: 'nick_changed', newName });
        const sys = { type: 'system', text: old + ' ahora se llama ' + newName };
        messages.push(sys); broadcast(sys);
        broadcastUserList();
        return;
      }

      // /msg <usuario> <texto>
      const dmMatch = text.match(/^\/msg\s+(\S+)\s+(.+)$/i);
      if (dmMatch) {
        const target  = dmMatch[1];
        const dmText  = dmMatch[2];
        const targetWs = nameToWs.get(target);
        if (!targetWs) {
          sendTo(ws, { type: 'system', text: 'Usuario "' + target + '" no encontrado' });
          return;
        }
        const dm = { type: 'dm', from: info.user, to: target, text: dmText };
        sendTo(targetWs, dm);
        sendTo(ws, dm);
        return;
      }

      // /kick <usuario>  (admin only)
      const kickMatch = text.match(/^\/kick\s+(.+)$/i);
      if (kickMatch) {
        if (!info.isAdmin) {
          sendTo(ws, { type: 'system', text: 'Solo admins pueden usar /kick' });
          return;
        }
        const target   = kickMatch[1].trim();
        const targetWs = nameToWs.get(target);
        if (!targetWs) {
          sendTo(ws, { type: 'system', text: 'Usuario "' + target + '" no encontrado' });
          return;
        }
        sendTo(targetWs, { type: 'kicked', by: info.user });
        const sys = { type: 'system', text: '[admin] ' + info.user + ' expulsó a ' + target };
        messages.push(sys); broadcast(sys);
        return;
      }

      // Normal message — decide timestamp
      const forceReal = text.startsWith('!');
      const cleanText = forceReal ? text.slice(1) : text;
      const ts_str    = forceReal ? realTimestamp() : fakeTimestamp();
      const msg = { type: 'msg', user: info.user, text: cleanText, ts_str, ts: Date.now() };
      messages.push(msg);
      broadcast(msg);
      return;
    }

    // ── file message (after upload) ──────────────────────────────────────────
    if (data.type === 'file_msg' && info.user && data.filename) {
      const ts_str = data.realTs ? realTimestamp() : fakeTimestamp();
      const msg = { type: 'file_msg', user: info.user,
                    filename: data.filename, original: data.original,
                    mime: data.mime, ts_str, ts: Date.now() };
      messages.push(msg); broadcast(msg);
      return;
    }

    // ── pin ──────────────────────────────────────────────────────────────────
    if (data.type === 'pin' && data.msg && info.user) {
      const entry = Object.assign({}, data.msg, { pinnedBy: info.user, pinnedAt: Date.now() });
      pinned.unshift(entry);
      if (pinned.length > 50) pinned = pinned.slice(0, 50);
      savePinned();
      const sys = { type: 'system', text: info.user + ' fijó un mensaje' };
      messages.push(sys); broadcast(sys);
      broadcast({ type: 'pinned_list', pinned });
      return;
    }

    // ── unpin ────────────────────────────────────────────────────────────────
    if (data.type === 'unpin' && info.user != null) {
      const idx = pinned.findIndex(p => p.ts === data.ts);
      if (idx !== -1) { pinned.splice(idx, 1); savePinned(); }
      broadcast({ type: 'pinned_list', pinned });
      return;
    }
  });

  ws.on('close', () => {
    clients.delete(ws);
    const info = userMap.get(ws);
    if (info) {
      nameToWs.delete(info.user);
      userMap.delete(ws);
      const sys = { type: 'system', text: info.user + ' se desconectó' };
      messages.push(sys); broadcast(sys);
      broadcastUserList();
      // clear their typing indicator
      broadcast({ type: 'typing', user: info.user, active: false });
    }
  });
});

function broadcastUserList() {
  const users = [];
  for (const [, info] of userMap) users.push({ user: info.user, isAdmin: info.isAdmin });
  broadcast({ type: 'user_list', users });
  // also send to everyone including new joiners
  const raw = JSON.stringify({ type: 'user_list', users });
  for (const c of clients) if (c.readyState === 1) c.send(raw);
}

// ─── Start ────────────────────────────────────────────────────────────────────
server.listen(PORT, '0.0.0.0', () => {
  const localIP = getLocalIP();
  const link    = 'https://' + localIP + ':' + PORT + '/?s=' + SECRET;
  console.log('\n  ██╗███╗   ██╗████████╗███████╗██████╗  ██████╗██╗  ██╗ █████╗ ████████╗');
  console.log('  ██║████╗  ██║╚══██╔══╝██╔════╝██╔══██╗██╔════╝██║  ██║██╔══██╗╚══██╔══╝');
  console.log('  ██║██╔██╗ ██║   ██║   █████╗  ██████╔╝██║     ███████║███████║   ██║   ');
  console.log('  ██║██║╚██╗██║   ██║   ██╔══╝  ██╔══██╗██║     ██╔══██║██╔══██║   ██║   ');
  console.log('  ██║██║ ╚████║   ██║   ███████╗██║  ██║╚██████╗██║  ██║██║  ██║   ██║   ');
  console.log('  ╚═╝╚═╝  ╚═══╝   ╚═╝   ╚══════╝╚═╝  ╚═╝ ╚═════╝╚═╝  ╚═╝╚═╝  ╚═╝   ╚═╝\n');
  console.log('  🔒 Servidor HTTPS local corriendo\n');
  console.log('  Link → ' + link);
  console.log('  Admin: escribe 31112 como prefijo de tu nombre al entrar');
  console.log('\n  ⚠️  Certificado auto-firmado — click en Avanzado > Continuar en el navegador\n');
  console.log('  Ctrl+C para apagar\n');
});

function getLocalIP() {
  const { networkInterfaces } = require('os');
  const nets = networkInterfaces();
  for (const name of Object.keys(nets))
    for (const net of nets[name])
      if (net.family === 'IPv4' && !net.internal) return net.address;
  return 'localhost';
}
