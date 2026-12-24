/** The airline worker's hop to the extension: a one-entry loopback relay the harness opens for the
 * duration of one `enter`. The harness forwards each frame over its own lane connection (F1's
 * lane `credential` frame) and returns the extension's answer. Every frame is signed or sealed
 * between the pinned worker and connector, so the relay can only drop or delay one; the token keeps
 * other local processes off it. Newline-delimited JSON, at most two exchanges (hello, envelope).
 * Both mentors accepted this transport given end-to-end sealing (k-r6 review, K6). */
import net from 'node:net';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import type {PreparedPeer} from './recovery.js';

const maxLine = 65_536, maxExchanges = 2;
export type RelayForward = (frame: unknown, signal: AbortSignal) => Promise<unknown>;
export interface PreparedRelay {port: number; token: string; close(): Promise<void>}

function lines(socket: net.Socket, onLine: (line: string) => void): void {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
        buffer += chunk;
        if (buffer.length > maxLine * 2) { socket.destroy(); return; }
        for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
            const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
            if (line.length > maxLine) { socket.destroy(); return; }
            onLine(line);
        }
    });
}

/** The harness's side: a loopback TCP port with a one-use token. Cleanup is bounded: a connection
 * must present the token within `authMs` or is destroyed; at most `maxPending` connections wait
 * for it; the first one with the token is the only one served (the token is then spent); `close`
 * destroys every accepted connection before the listener closes, so it never waits on a peer. */
const authMs = 2_000, maxPending = 4;
export async function openPreparedRelay(forward: RelayForward, signal: AbortSignal): Promise<PreparedRelay> {
    const token = randomBytes(32).toString('hex'), controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, {once: true});
    const accepted = new Set<net.Socket>();
    let served = false;
    const server = net.createServer(socket => {
        if (served || accepted.size >= maxPending) { socket.destroy(); return; }
        accepted.add(socket);
        socket.on('close', () => accepted.delete(socket));
        const auth = setTimeout(() => socket.destroy(), authMs);
        let authenticated = false, exchanges = 0, busy = false;
        socket.on('error', () => {});
        lines(socket, async line => {
            try {
                const value: unknown = JSON.parse(line);
                if (!authenticated) {
                    clearTimeout(auth);
                    const offered = typeof (value as {token?: unknown})?.token === 'string' ? Buffer.from((value as {token: string}).token) : Buffer.alloc(0);
                    if (served || offered.length !== token.length || !timingSafeEqual(offered, Buffer.from(token))) { socket.destroy(); return; }
                    served = true; authenticated = true;
                    for (const other of accepted) if (other !== socket) other.destroy();
                    socket.write(JSON.stringify({ready: true}) + '\n'); return;
                }
                if (busy || ++exchanges > maxExchanges) { socket.destroy(); return; }
                busy = true;
                const reply = await forward((value as {frame?: unknown})?.frame, controller.signal);
                busy = false;
                socket.write(JSON.stringify({ok: true, reply}) + '\n');
            } catch { busy = false; socket.write(JSON.stringify({ok: false}) + '\n'); }
        });
    });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
    const port = (server.address() as net.AddressInfo).port;
    return {port, token, close: async () => {
        signal.removeEventListener('abort', abort); controller.abort();
        for (const socket of accepted) socket.destroy();
        await new Promise<void>(resolve => server.close(() => resolve()));
    }};
}

/** The worker's side: connects, proves the token, then exchanges one frame at a time. */
export async function relayPreparedPeer(relay: {port: number; token: string}, deadline: number): Promise<PreparedPeer> {
    const socket = net.connect({host: '127.0.0.1', port: relay.port});
    socket.on('error', () => {});
    const waiting: ((line: string | undefined) => void)[] = [];
    lines(socket, line => waiting.shift()?.(line));
    socket.on('close', () => { for (const w of waiting.splice(0)) w(undefined); });
    const next = (signal?: AbortSignal) => new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => { socket.destroy(); reject(new Error('timeout')); }, Math.max(1, deadline - Date.now()));
        const abort = () => { socket.destroy(); };
        signal?.addEventListener('abort', abort, {once: true});
        waiting.push(line => {
            clearTimeout(timer); signal?.removeEventListener('abort', abort);
            if (line === undefined) { reject(new Error('closed')); return; }
            try { resolve(JSON.parse(line)); } catch { reject(new Error('invalid')); }
        });
    });
    await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
    socket.write(JSON.stringify({token: relay.token}) + '\n');
    const ready = await next() as {ready?: unknown};
    if (ready?.ready !== true) { socket.destroy(); throw new Error('relay-refused'); }
    return {
        exchange: async (frame, signal) => {
            socket.write(JSON.stringify({frame}) + '\n');
            const answer = await next(signal) as {ok?: unknown; reply?: unknown};
            if (answer?.ok !== true) throw new Error('relay-refused');
            return answer.reply;
        },
        close: async () => { socket.end(); socket.destroy(); },
    };
}
