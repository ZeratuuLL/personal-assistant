// Minimal built-in-only WebSocket client to self-test the fixture /echo frame
// codec. Browsers/Electron implement WS correctly; this only guards the server.
// Usage: node ws-selftest.mjs <port>
import net from 'node:net';
import crypto from 'node:crypto';
const port = Number(process.argv[2]);
const key = crypto.randomBytes(16).toString('base64');
const sock = net.connect(port, '127.0.0.1', () => {
  sock.write(
    `GET /echo HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
    `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
});
let phase = 'handshake';
sock.on('data', (buf) => {
  if (phase === 'handshake') {
    phase = 'frame';
    const payload = Buffer.from('hello');
    const mask = crypto.randomBytes(4);
    const masked = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
    sock.write(Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, masked]));
    return;
  }
  const len = buf[1] & 0x7f;
  const text = buf.slice(2, 2 + len).toString();
  console.log('WS_ROUNDTRIP=' + (text === 'echo:hello' ? 'pass' : 'fail') + ' got=' + text);
  sock.end();
});
sock.on('error', (e) => { console.log('WS_ROUNDTRIP=error ' + e.message); });
