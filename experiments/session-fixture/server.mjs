#!/usr/bin/env node
// Shared, dependency-free session-isolation fixture for E1 (Firefox containers
// AND Electron partitions must run this VERBATIM so results are comparable).
//
// One origin http://127.0.0.1:<port>. It exercises the storage surfaces that a
// real airline session uses, under an opaque per-context "marker" (e.g. "A"/"B"):
//   - HTTP cookies (one persistent, one session), set by the SERVER
//   - localStorage
//   - IndexedDB
//   - Cache Storage (the service-worker-associated store) + SW registration flag
//
// It also exposes a loopback WebSocket echo (/echo) so each runtime can prove the
// existing "extension connects out to ws://127.0.0.1" transport model still works.
//
// No external deps (built-ins only): Node's http + crypto. Safe to reuse in either
// worktree without `npm install`. All output is finite plain text; no secrets.
//
// Usage:
//   node server.mjs [port]        # 0/absent => ephemeral; prints FIXTURE_PORT=<n>
//
// Endpoints:
//   GET  /app?op=set&marker=M     HTML page: writes all state, self-reports JSON
//   GET  /app?op=check            HTML page: reads all state, self-reports JSON
//   POST /report                  page posts its JSON result (server collects)
//   GET  /results                 finite plain-text dump of collected results
//   GET  /reset                   clears collected results (server-side only)
//   WS   /echo                    text-frame echo for the loopback transport test
//
// The page publishes its result THREE ways so any driver can read it uniformly:
//   window.__ISO_RESULT (object), <pre id="result"> textContent (JSON), document.title
import http from 'node:http';
import crypto from 'node:crypto';

const port = Number(process.argv[2] ?? 0) || 0;
const collected = [];

const page = `<!doctype html><meta charset=utf-8><title>iso:pending</title>
<pre id="result">pending</pre>
<script>
const q = new URLSearchParams(location.search);
const op = q.get('op') === 'set' ? 'set' : 'check';
const marker = (q.get('marker') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
const cookieSeen = (name) => {
  const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : 'none';
};
const idbOpen = () => new Promise((res, rej) => {
  const r = indexedDB.open('iso', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv', { keyPath: 'k' });
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const idbPut = async (v) => { const db = await idbOpen(); await new Promise((res, rej) => {
  const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put({ k: 'marker', v });
  t.oncomplete = res; t.onerror = () => rej(t.error); }); db.close(); };
const idbGet = async () => { const db = await idbOpen(); const v = await new Promise((res, rej) => {
  const t = db.transaction('kv', 'readonly'); const g = t.objectStore('kv').get('marker');
  g.onsuccess = () => res(g.result ? g.result.v : 'none'); g.onerror = () => rej(g.error); }); db.close(); return v; };
const cachePut = async (v) => { const c = await caches.open('iso'); await c.put('/iso-cache-marker', new Response(v)); };
const cacheGet = async () => { try { const c = await caches.open('iso'); const r = await c.match('/iso-cache-marker');
  return r ? (await r.text()) : 'none'; } catch { return 'unavailable'; } };
const swRegister = async () => { try { if (!('serviceWorker' in navigator)) return 'no-api';
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' }); return reg ? 'yes' : 'no';
} catch (e) { return 'error:' + (e && e.name || 'unknown'); } };
const swState = async () => { try { if (!('serviceWorker' in navigator)) return 'no-api';
  const reg = await navigator.serviceWorker.getRegistration('/'); return reg ? 'yes' : 'none'; } catch { return 'error'; } };

(async () => {
  const out = { container: '', op, phase: q.get('phase') || (op === 'set' ? 'write' : 'read'),
    cookiePersist: 'none', cookieSession: 'none', localStorage: 'none', indexedDB: 'none',
    cacheStorage: 'none', swRegistered: 'none' };
  try {
    if (op === 'set') {
      localStorage.setItem('marker', marker);
      await idbPut(marker);
      if (self.caches) await cachePut(marker);
      out.swRegistered = await swRegister();
    } else {
      out.swRegistered = await swState();
    }
    out.cookiePersist = cookieSeen('iso_persist');
    out.cookieSession = cookieSeen('iso_session');
    out.localStorage = localStorage.getItem('marker') || 'none';
    out.indexedDB = await idbGet();
    out.cacheStorage = self.caches ? await cacheGet() : 'unavailable';
  } catch (e) { out.error = (e && e.name) || 'unknown'; }
  window.__ISO_RESULT = out;
  const json = JSON.stringify(out);
  document.getElementById('result').textContent = json;
  document.title = 'iso:done';
  try { await fetch('/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: json }); } catch {}
})();
</script>`;

const swjs = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});`;

function acceptKey(k) {
  return crypto.createHash('sha1').update(k + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
}
function wsFrame(text) {
  const p = Buffer.from(text);
  const len = p.length;
  let head;
  if (len < 126) head = Buffer.from([0x81, len]);
  else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([head, p]);
}
function wsReadText(buf) { // minimal single-frame masked client->server text read
  if (buf.length < 2) return null;
  const len0 = buf[1] & 0x7f; let off = 2, len = len0;
  if (len0 === 126) { len = buf.readUInt16BE(2); off = 4; } else if (len0 === 127) { len = Number(buf.readBigUInt64BE(2)); off = 10; }
  const mask = buf.slice(off, off + 4); off += 4;
  const data = buf.slice(off, off + len);
  const out = Buffer.alloc(len);
  for (let i = 0; i < len; i++) out[i] = data[i] ^ mask[i & 3];
  return out.toString();
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const send = (code, type, body, extra = {}) => { res.writeHead(code, { 'content-type': type, ...extra }); res.end(body); };
  if (u.pathname === '/app') {
    const marker = (u.searchParams.get('marker') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
    const extra = {};
    if (u.searchParams.get('op') === 'set' && marker) {
      extra['set-cookie'] = [
        `iso_persist=${marker}; Max-Age=86400; Path=/; SameSite=Lax`,
        `iso_session=${marker}; Path=/; SameSite=Lax`,
      ];
    }
    return send(200, 'text/html; charset=utf-8', page, extra);
  }
  if (u.pathname === '/sw.js') return send(200, 'application/javascript', swjs, { 'service-worker-allowed': '/' });
  if (u.pathname === '/report' && req.method === 'POST') {
    let b = ''; req.on('data', (c) => { b += c; if (b.length > 4096) req.destroy(); });
    req.on('end', () => { try { collected.push(JSON.parse(b)); } catch {} send(204, 'text/plain', ''); });
    return;
  }
  if (u.pathname === '/results') {
    const lines = collected.slice(-64).map((r, i) => `#${i} ` + Object.entries(r).map(([k, v]) => `${k}=${v}`).join(' '));
    return send(200, 'text/plain; charset=utf-8', (lines.join('\n') || 'empty') + '\n');
  }
  if (u.pathname === '/reset') { collected.length = 0; return send(200, 'text/plain', 'reset\n'); }
  send(404, 'text/plain', 'not found\n');
});

server.on('upgrade', (req, socket) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname !== '/echo' || req.headers.upgrade?.toLowerCase() !== 'websocket') { socket.destroy(); return; }
  const key = req.headers['sec-websocket-key'];
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`);
  socket.on('data', (buf) => {
    if (buf[0] === 0x88) { socket.end(); return; } // close frame
    const text = wsReadText(buf);
    if (text !== null) socket.write(wsFrame('echo:' + text.slice(0, 64)));
  });
  socket.on('error', () => {});
});

server.listen(port, '127.0.0.1', () => {
  const p = server.address().port;
  process.stdout.write(`FIXTURE_PORT=${p}\n`);
});
