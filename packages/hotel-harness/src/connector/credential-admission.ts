import dgram from 'node:dgram';
import {HotelError} from '../errors.js';
import {ConnectorError} from './client.js';

/** Harness-only, cross-process admission to the native credential-delivery conflict domain.
 *
 * Occupancy is an exclusively bound UDP socket at `127.0.0.1:<credentialPort>`, the same
 * number as the worker's reserved TCP listener (UDP and TCP are separate namespaces, so the
 * worker is unaffected). The OS bind is the only cross-process exclusion: no datagram is sent,
 * received datagrams are discarded, and possession is scheduling admission only, never
 * credential, browser or replay authority. Profile file locks stay fail-fast; a waiter here
 * holds none of them. */
export const admissionRetryMs = 50;
export const admissionHost = '127.0.0.1';

/** A scoped permit: one live holder (a local operation or one short Hilton transaction),
 * one endpoint, at most one native delivery. Never exposed by the operation's public API. */
export class CredentialPermit {
    readonly endpoint: string;
    #socket: dgram.Socket | undefined;
    #native: Promise<unknown> | undefined;
    #delivered = false;
    #releasing = false;
    #closed: Promise<void>;
    #close!: () => void;
    constructor(readonly port: number, private readonly owner: object, socket: dgram.Socket) {
        this.endpoint = `${admissionHost}:${port}`;
        this.#socket = socket;
        this.#closed = new Promise(resolve => {this.#close = resolve;});
    }
    /** Admitted and not released. A native-running permit is live but not usable. */
    get live(): boolean { return !this.#releasing && !!this.#socket; }
    /** Resolves once the UDP endpoint is actually released. */
    get released(): Promise<void> { return this.#closed; }
    /** Reuse check for a state transaction: same owner, not released, and no native accessor
     * running (it holds its own native locks until its process closes). Checked before any
     * profile-lock attempt; the endpoint (`port`) is compared again after the state read. */
    use(owner: object, port?: number): void {
        if (!this.live || owner !== this.owner || this.#native) throw new ConnectorError('effect-unknown');
        if (port !== undefined && port !== this.port) throw new HotelError('PROFILE_MISMATCH');
    }
    /** The one native delivery under this permit. Release waits for `start()`'s promise (the
     * credential client's accessor promise, which settles only on the child's `close`), never
     * for an operation race, deadline or abort signal. */
    native<T>(owner: object, start: () => Promise<T>): Promise<T> {
        if (!this.live || owner !== this.owner || this.#native || this.#delivered) throw new ConnectorError('effect-unknown');
        this.#delivered = true;
        let run: Promise<T>;
        try {run = start();} catch (error) {run = Promise.reject(error);}
        const native = this.#native = run.then(() => undefined, () => undefined).then(() => {
            this.#native = undefined;
            if (this.#releasing) this.#unbind();
        });
        void native;
        return run;
    }
    /** The holder is done. While a native delivery is still running the endpoint stays held
     * until that delivery settles. Idempotent for the owner. */
    release(owner: object): void {
        if (owner !== this.owner) throw new ConnectorError('effect-unknown');
        this.#releasing = true;
        if (!this.#native) this.#unbind();
    }
    #unbind(): void {
        const socket = this.#socket;
        if (!socket) return;
        this.#socket = undefined;
        try {socket.close(() => this.#close());} catch {this.#close();}
    }
}

function bindOnce(port: number): Promise<dgram.Socket> {
    return new Promise((resolve, reject) => {
        const socket = dgram.createSocket({type: 'udp4', reuseAddr: false});
        const failed = (error: Error) => {try {socket.close();} catch { /* never bound */ } reject(error);};
        socket.once('error', failed);
        socket.bind({address: admissionHost, port, exclusive: true}, () => {
            socket.removeListener('error', failed);
            socket.on('error', () => undefined);
            socket.on('message', () => undefined); // discarded; possession is the whole protocol
            // The holder's own pending work keeps its process alive; the permit alone does not.
            socket.unref();
            resolve(socket);
        });
    });
}

function stop(signal: AbortSignal | undefined, deadline: number): void {
    if (signal?.aborted) throw new ConnectorError('cancelled');
    if (Date.now() >= deadline) throw new ConnectorError('timeout');
}
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise(resolve => {
        const done = () => {clearTimeout(timer); signal?.removeEventListener('abort', done); resolve();};
        const timer = setTimeout(done, Math.max(0, ms));
        signal?.addEventListener('abort', done, {once: true});
    });
}
/** Wait for an in-process predecessor without delaying cancellation or expiry. */
function settledOrStopped(previous: Promise<void>, signal: AbortSignal | undefined, deadline: number): Promise<void> {
    return new Promise((resolve, reject) => {
        const finish = (error?: unknown) => {clearTimeout(timer); signal?.removeEventListener('abort', aborted); error ? reject(error) : resolve();};
        const aborted = () => finish(new ConnectorError('cancelled'));
        const timer = setTimeout(() => finish(new ConnectorError('timeout')), Math.max(0, deadline - Date.now()));
        signal?.addEventListener('abort', aborted, {once: true});
        void previous.then(() => finish());
    });
}

/** In-process arrival order per endpoint. Cross-process exclusion is the OS bind only; no
 * cross-process FIFO is promised. */
const arrivals = new Map<number, Promise<void>>();

/** Waits asynchronously for the endpoint, retrying only this bind on `EADDRINUSE` with a
 * cancellable delay of at most 50 ms, until the caller's original absolute deadline. Never
 * extends that deadline. Any other bind failure is terminal. A bind that completes after
 * cancellation or expiry is closed without admitting work. */
export async function admitCredentialDelivery(port: number, options: {owner: object; deadline: number; signal?: AbortSignal; retryMs?: number}): Promise<CredentialPermit> {
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535 || !Number.isFinite(options.deadline)) throw new ConnectorError('invalid-input');
    const {signal, deadline} = options, retry = Math.min(admissionRetryMs, Math.max(1, options.retryMs ?? admissionRetryMs));
    stop(signal, deadline);
    const previous = arrivals.get(port) ?? Promise.resolve();
    let leave!: () => void;
    const mine = new Promise<void>(resolve => {leave = resolve;});
    const tail = previous.then(() => mine);
    arrivals.set(port, tail);
    try {
        await settledOrStopped(previous, signal, deadline);
        for (;;) {
            stop(signal, deadline);
            let socket: dgram.Socket;
            try {socket = await bindOnce(port);} catch (error) {
                if ((error as NodeJS.ErrnoException)?.code !== 'EADDRINUSE') throw new HotelError('BROWSER_ERROR');
                await pause(Math.min(retry, deadline - Date.now()), signal);
                continue;
            }
            if (signal?.aborted || Date.now() >= deadline) {
                await new Promise<void>(resolve => {try {socket.close(() => resolve());} catch {resolve();}});
                stop(signal, deadline);
            }
            return new CredentialPermit(port, options.owner, socket);
        }
    } finally {
        leave();
        // The chain is dropped only once every predecessor has also left: a cancelled or expired
        // newest waiter never lets a later arrival overtake an older one still waiting.
        void tail.then(() => {if (arrivals.get(port) === tail) arrivals.delete(port);});
    }
}
