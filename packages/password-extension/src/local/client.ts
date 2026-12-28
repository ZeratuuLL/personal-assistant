/** One site's connection to the password extension. Local code listens on the site's port; the
 * extension notices within a second and dials in (`protocol.ts`).
 *
 * The port belongs to one sign-in at a time. Two sign-ins on one site already wait for each other: an
 * airline's lane is held through its own listening port, and a hotel's operation by the browser
 * extension's lease on the site. So open this inside those and close it before they end. */
import http from 'node:http';
import {WebSocketServer, type WebSocket} from 'ws';
import {trace} from '../../../domain_api/request-trace.js';
import {address, answerHello, hello, messageLimit, provenExtension, reply, type Exchange, type Ready, type Reply, type Source} from '../protocol.js';
import {randomHex} from '../sealed.js';
import type {Unavailable, UnavailableReason} from './types.js';

/** The connection ended, or the answer did not come in time: what was `sent` may have been done. */
export class NoAnswer extends Error { constructor(readonly reason: 'not-connected' | 'cancelled', readonly sent: boolean) { super(reason); } }
/** The extension refused, with its own fixed code. */
export class Refused extends Error { constructor(readonly code: string) { super(code); } }

export interface ClientOptions {source: Source; port: number; token: string; extensionId: string; signal: AbortSignal; waitMs: number}
export interface Client {
    /** The build that is running, from its hello. */
    readonly build: string;
    /** Rejects with `Refused` or `NoAnswer`. */
    request<K extends keyof Exchange>(kind: K, body: Exchange[K]['request'], signal: AbortSignal, timeoutMs?: number): Promise<Exchange[K]['result']>;
    /** Resolves when the connection has ended. */
    readonly ended: Promise<void>;
    close(): Promise<void>;
}
const handshakeMs = 3000, slug = (code: string) => /^[a-z][a-z0-9-]*$/.test(code) ? code : 'other';

/** Waits for the extension at most `waitMs`. */
export async function connect({source, port, token, extensionId, signal, waitMs}: ClientOptions): Promise<Client | Unavailable> {
    const started = Date.now(), {host, pathname} = new URL(address(port)), origin = `chrome-extension://${extensionId}`;
    const note = (step: string, outcome: 'completed' | 'refused' | 'failed', cause?: string) =>
        trace({source, operation: 'password-extension', stage: 'sign-in', step, phase: 'point', outcome, ...cause ? {cause} : {}, counts: {'wait-ms': Date.now() - started}});
    // The extension looks for a listener by a plain request, also while it is connected.
    const server = http.createServer((request, response) => { request.resume(); response.writeHead(404, {'cache-control': 'no-store'}); response.end(); });
    const sockets = new WebSocketServer({noServer: true, maxPayload: messageLimit * 4});
    const stop = async () => {
        for (const socket of sockets.clients) socket.terminate();
        server.closeAllConnections();
        await new Promise<void>(resolve => { if (server.listening) server.close(() => resolve()); else resolve(); });
    };
    const unavailable = async (reason: UnavailableReason): Promise<Unavailable> => { await stop(); note('password-extension-connect', 'failed', reason); return {unavailable: reason}; };
    if (signal.aborted) return unavailable('cancelled');
    try { await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); }); }); }
    catch { return unavailable('port-in-use'); }

    const connected = await new Promise<{socket: WebSocket; build: string} | undefined>(resolve => {
        const done = (value?: {socket: WebSocket; build: string}) => { clearTimeout(timer); signal.removeEventListener('abort', abort); resolve(value); };
        const abort = () => done(), timer = setTimeout(done, waitMs);
        signal.addEventListener('abort', abort, {once: true});
        server.on('upgrade', (request, raw, head) => {
            if (request.url !== pathname || request.headers.host !== host || request.headers.origin !== origin) { raw.destroy(); return; }
            sockets.handleUpgrade(request, raw, head, socket => {
                socket.on('error', () => {});
                void admit(socket, source, token).then(build => { if (build) done({socket, build}); else socket.terminate(); });
            });
        });
    });
    if (!connected) return unavailable(signal.aborted ? 'cancelled' : 'not-connected');
    server.removeAllListeners('upgrade');
    server.on('upgrade', (_request, raw) => raw.destroy());
    note('password-extension-connect', 'completed');

    const {socket, build} = connected, waiting = new Map<string, (answer: Reply | undefined) => void>();
    socket.on('message', data => {
        const value = parse(data);
        if (reply(value)) waiting.get(value.id)?.(value); else socket.terminate();
    });
    const ended = new Promise<void>(resolve => {
        const over = () => { for (const answered of waiting.values()) answered(undefined); resolve(); };
        if (socket.readyState === socket.CLOSED) over(); else socket.once('close', over);
    });
    return {
        build, ended,
        async request(kind, body, signal, timeoutMs = 15_000) {
            if (signal.aborted) throw new NoAnswer('cancelled', false);
            const id = randomHex(16);
            let abort!: () => void, timer: ReturnType<typeof setTimeout> | undefined, sent = false;
            const answered = await new Promise<Reply | undefined>(resolve => {
                abort = () => resolve(undefined);
                if (socket.readyState !== socket.OPEN) { resolve(undefined); return; }
                timer = setTimeout(abort, timeoutMs);
                signal.addEventListener('abort', abort, {once: true});
                waiting.set(id, resolve); sent = true;
                socket.send(JSON.stringify({type: kind, id, ...body}));
            });
            clearTimeout(timer); signal.removeEventListener('abort', abort); waiting.delete(id);
            if (!answered) { note(`password-extension-${kind}`, 'failed', signal.aborted ? 'cancelled' : 'not-connected'); throw new NoAnswer(signal.aborted ? 'cancelled' : 'not-connected', sent); }
            // The signed worker's receipt says only `internal-error` for a refusal, so the code is kept here.
            if (!answered.ok) { note(`password-extension-${kind}`, 'refused', slug(answered.code)); throw new Refused(answered.code); }
            return answered.result as never;
        },
        close: stop,
    };
}

const parse = (data: unknown): unknown => { const text = String(data); try { return text.length <= messageLimit ? JSON.parse(text) : undefined; } catch { return undefined; } };
/** The running build once the extension has proven that it knows the token; undefined otherwise. */
async function admit(socket: WebSocket, source: Source, token: string): Promise<string | undefined> {
    const timer = setTimeout(() => socket.terminate(), handshakeMs);
    try {
        const next = () => new Promise<unknown>(resolve => { socket.once('message', data => resolve(parse(data))); socket.once('close', () => resolve(undefined)); });
        const first = await next();
        if (!hello(first) || first.source !== source) return undefined;
        const ready: Ready = await answerHello(token, first), proof = next();
        socket.send(JSON.stringify(ready));
        return await provenExtension(token, first, ready, await proof) ? first.build : undefined;
    } finally { clearTimeout(timer); }
}
