import http from 'node:http';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {WebSocket, WebSocketServer} from 'ws';
import {BridgeError, messages, type BridgeCode} from './errors.js';
import {exactKeys, requestContext, type RequestContext, type Binding} from './protocol.js';
export interface HostOptions<T> {
  token: string; port?: number; origin?: string; binding?: Binding;
  operation(value: unknown): string; result(value: unknown): T;
  timeoutMs?: number; staleMs?: number;
  legacyTakeover?: boolean;
}
export interface Host<T> {
  port: number; connected(): boolean;
  waitForConnection(timeoutMs: number, signal?: AbortSignal): Promise<void>;
  command(operation: string, context?: RequestContext): Promise<T>; close(): Promise<void>;
}
function safeError(error: unknown): BridgeError {
  const code = (error as {code?: unknown})?.code;
  return new BridgeError(typeof code === 'string' && code in messages ? code as BridgeCode : 'INVALID_INPUT');
}
export async function createHost<T>(options: HostOptions<T>): Promise<Host<T>> {
  if (!/^[a-f0-9]{64}$/.test(options.token)) throw new BridgeError('INVALID_INPUT');
  const equal = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v) &&
    timingSafeEqual(Buffer.from(v), Buffer.from(options.token));
  const waiters = new Set<{resolve(): void; reject(e: BridgeError): void}>();
  let browser: WebSocket | undefined, lastSeen = 0, closed = false;
  let pending: {id: string; context?: RequestContext; resolve(v: T): void; reject(e: BridgeError): void; timer: NodeJS.Timeout} | undefined;
  const connected = () => !!browser && browser.readyState === WebSocket.OPEN;
  const failPending = (error = new BridgeError('BROWSER_CONNECTION_REQUIRED')) => {
    if (pending) { const current = pending; pending = undefined; clearTimeout(current.timer); current.reject(error); }
  };
  const drop = () => { const old = browser; browser = undefined; old?.terminate(); failPending(); };
  const staleMs = options.staleMs ?? 45000;
  const sweep = setInterval(() => { if (browser && Date.now() - lastSeen > staleMs) drop(); }, Math.min(5000, staleMs / 2));
  sweep.unref();
  const generic = options.binding?.version === 3;
  const command = (operation: string, context?: RequestContext): Promise<T> => {
    options.operation(operation);
    const scope = generic ? requestContext(context?.source ?? '',context?.profile ?? '') : undefined;
    if (!connected()) return Promise.reject(new BridgeError('BROWSER_CONNECTION_REQUIRED'));
    if (pending) return Promise.reject(new BridgeError('PROFILE_BUSY'));
    return new Promise((resolve, reject) => {
      const id = randomBytes(16).toString('hex');
      const timer = setTimeout(() => { pending = undefined; reject(new BridgeError('EXTENSION_OPERATION_TIMEOUT')); }, options.timeoutMs ?? 55000);
      pending = {id, context:scope, resolve, reject, timer};
      browser!.send(JSON.stringify({type:'command', id, operation, ...scope}), error => { if (error) failPending(); });
    });
  };
  let actualPort = options.port ?? 0;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store');
    const reply = (status: number, data: unknown) => { res.writeHead(status); res.end(JSON.stringify(data)); };
    if (req.headers.host !== `127.0.0.1:${actualPort}` || req.headers.origin ||
        !equal(req.headers.authorization?.replace(/^Bearer /, ''))) { req.resume(); return reply(403, {error:'forbidden'}); }
    if (req.method === 'GET' && req.url === '/status') return reply(200, {connected:connected()});
    if (req.method !== 'POST' || req.url !== '/command') { req.resume(); return reply(404, {error:'not-found'}); }
    try {
      const body = await new Promise<string | undefined>(resolve => {
        let size = 0, done = false; const chunks: Buffer[] = [];
        const finish = (value?: string) => { if (!done) { done = true; resolve(value); } };
        req.on('data', (chunk: Buffer) => {
          if (done) return;
          size += chunk.length;
          if (size > 4096) { chunks.length = 0; reply(413, {error:'INVALID_INPUT'}); finish(); return; }
          chunks.push(chunk);
        });
        req.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
        req.on('error', () => finish()); req.on('aborted', () => finish());
      });
      if (body === undefined) return;
      const parsed: unknown = JSON.parse(body);
      if (!exactKeys(parsed, generic ? ['operation','source','profile'] : ['operation'])) throw new BridgeError('INVALID_INPUT');
      reply(200, await command(options.operation(parsed.operation), generic ? requestContext(parsed.source,parsed.profile) : undefined));
    } catch (error) { reply(400, {error:safeError(error).code}); }
  });
  server.requestTimeout = 10000; server.headersTimeout = 10000;
  const sockets = new WebSocketServer({noServer:true, maxPayload:8192});
  server.on('upgrade', (req, socket, head) => {
    const origin = req.headers.origin ?? '';
    if (req.url !== '/browser' || req.headers.host !== `127.0.0.1:${actualPort}` ||
        (options.origin ? origin !== options.origin : !/^chrome-extension:\/\/[a-p]{32}$/.test(origin))) { socket.destroy(); return; }
    sockets.handleUpgrade(req, socket, head, ws => sockets.emit('connection', ws));
  });
  sockets.on('connection', (ws: WebSocket) => {
    let authenticated = false;
    const deadline = setTimeout(() => ws.close(1008), 3000); deadline.unref();
    ws.on('message', raw => {
      let message: Record<string, unknown>;
      try { const value = JSON.parse(raw.toString()); if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(); message = value; }
      catch { ws.close(1008); return; }
      if (!authenticated) {
        if (message.type !== 'hello' || !equal(message.token)) { ws.close(1008); return; }
        const reject = (code: BridgeCode) => {
          ws.send(JSON.stringify({type:'error', code})); ws.close(1008);
          for (const waiter of waiters) waiter.reject(new BridgeError(code));
        };
        if (options.binding) {
          const b = options.binding;
          if (!generic && (message.source !== b.source || message.profile !== b.profile)) { reject('BRIDGE_BINDING_MISMATCH'); return; }
          if (!exactKeys(message, generic ? ['type','token','version','capabilities'] : ['type','token','version','source','profile','capabilities']) || message.version !== b.version ||
              JSON.stringify(message.capabilities) !== JSON.stringify(b.capabilities)) { reject('EXTENSION_RELOAD_REQUIRED'); return; }
        }
        if (browser && browser !== ws) {
          if (!options.legacyTakeover && Date.now() - lastSeen <= staleMs && connected()) { ws.send(JSON.stringify({type:'error', code:'PROFILE_BUSY'})); ws.close(1008); return; }
          drop();
        }
        clearTimeout(deadline); authenticated = true; browser = ws; lastSeen = Date.now();
        ws.send(JSON.stringify({type:'ready'}));
        for (const waiter of waiters) waiter.resolve();
        return;
      }
      if (browser !== ws) return;
      if (exactKeys(message, ['type']) && message.type === 'ping') { lastSeen = Date.now(); ws.send(JSON.stringify({type:'pong'})); return; }
      if (message.type !== 'result' || !pending || message.id !== pending.id) return;
      const current = pending; pending = undefined; clearTimeout(current.timer);
      try {
        if (generic && (message.source !== current.context?.source || message.profile !== current.context?.profile)) throw new BridgeError('UNEXPECTED_RESPONSE');
        const resultKeys = ['type','id','ok',...(generic ? ['source','profile'] : []),...(message.ok === true ? ['result'] : [])];
        if (options.binding && (!exactKeys(message,resultKeys) || typeof message.ok !== 'boolean')) throw new BridgeError('UNEXPECTED_RESPONSE');
        if (message.ok !== true) { current.reject(new BridgeError('SITE_CHANGED')); return; }
        current.resolve(options.result(message.result));
      } catch { current.reject(new BridgeError('UNEXPECTED_RESPONSE')); }
    });
    ws.on('error', () => { /* Never log raw transport data. */ });
    ws.on('close', () => { clearTimeout(deadline); if (browser === ws) { browser = undefined; failPending(); } });
  });
  const close = async () => {
    if (closed) return; closed = true; clearInterval(sweep);
    failPending(); for (const waiter of waiters) waiter.reject(new BridgeError('BROWSER_CONNECTION_REQUIRED'));
    for (const ws of sockets.clients) ws.terminate();
    await new Promise<void>(resolve => sockets.close(() => resolve()));
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  };
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(actualPort, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
  } catch { await close(); throw new BridgeError('BRIDGE_PORT_BUSY'); }
  actualPort = (server.address() as {port:number}).port;
  return {port:actualPort, connected, command, close,
    waitForConnection: (timeoutMs, signal) => {
      if (signal?.aborted) return Promise.reject(new BridgeError('CANCELLED'));
      if (connected()) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const cleanup = () => { clearTimeout(timer); waiters.delete(waiter); signal?.removeEventListener('abort', cancel); };
        const waiter = {resolve:() => { cleanup(); resolve(); }, reject:(e:BridgeError) => { cleanup(); reject(e); }};
        const cancel = () => waiter.reject(new BridgeError('CANCELLED'));
        const timer = setTimeout(() => waiter.reject(new BridgeError('BROWSER_CONNECTION_REQUIRED')), timeoutMs);
        waiters.add(waiter); signal?.addEventListener('abort', cancel, {once:true});
      });
    },
  };
}
