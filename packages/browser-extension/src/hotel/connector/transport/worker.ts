import {acceptsRefusalDiagnostic, bounds, negotiate} from '../contract.js';
import {readInstallationId, type InstallationStorage} from '../../installation.js';
import {ConnectorSessions, type Peer} from './session.js';
import {ConnectorError, clientProofSchema, heartbeatSchema, handshakeMs, parseFrame, prove, randomHex, slotLane,
    slotPort, socketPath, transcript, validDiscovery, verify, type Challenge, type Discovery} from './wire.js';

export interface ConnectorTransportConfig {enabled: true; discovery: Discovery; token: string}
/** Explicit feature boundary: the 0.3 worker never imports or starts this class.
 * N9 supplies deliberate-install configuration; N10 wires the entry point.
 * Wake/alarm calls reuse this instance; an MV3 restart creates a fresh session
 * epoch and first loads the durable scheduler journal.
 *
 * Ruling 6: before each wake() and each automatic reconnect, the authoritative
 * `hotelInstallationIdV1` is read through the read-only `ordinary` mode and must
 * equal `config.discovery.installationId`. Unreadable, absent, malformed or
 * unequal storage refuses with `invalid-input`, stops admission, every socket and
 * retry timer, and opens no socket. Storage is read-only here: nothing is generated. */
export class ConnectorTransport {
    private readonly sockets = new Map<number, WebSocket>();
    private readonly timers = new Set<ReturnType<typeof setTimeout>>();
    private stopped = false;
    private refused = false;
    constructor(private readonly config: ConnectorTransportConfig, private readonly sessions: ConnectorSessions,
        private readonly installation: Pick<InstallationStorage, 'get'>,
        private readonly socketFactory: (url: string) => WebSocket = url => new WebSocket(url),
        private readonly credentialChannel?: (peer: Peer, value: unknown) => Promise<unknown>) {
        if (config.enabled !== true || !validDiscovery(config.discovery) || !/^[a-f0-9]{64}$/.test(config.token) ||
            config.discovery.connector.capabilities.some(c => !sessions.capabilities.includes(c)) ||
            sessions.capabilities.some(c => !config.discovery.connector.capabilities.includes(c)) ||
            typeof installation?.get !== 'function') throw new ConnectorError('invalid-input');
        this.config = structuredClone(config);
    }
    async wake(): Promise<void> {
        if (this.refused) throw new ConnectorError('invalid-input');
        if (this.stopped) return;
        if (!await this.installationMatches()) { this.refuse(); throw new ConnectorError('invalid-input'); }
        if (this.refused) throw new ConnectorError('invalid-input');
        for (let slot = 0; slot < bounds.ordinarySlots + bounds.reservedCredentialSlots; slot++) this.connect(slot);
    }
    private async installationMatches(): Promise<boolean> {
        try { return await readInstallationId(this.installation, 'ordinary') === this.config.discovery.installationId; }
        catch { return false; }
    }
    private refuse(): void {
        if (this.refused) return;
        this.refused = true;
        this.stop();
    }
    private async reconnect(slot: number): Promise<void> {
        if (this.stopped || this.sockets.has(slot)) return;
        if (!await this.installationMatches()) { this.refuse(); return; }
        this.connect(slot);
    }
    private connect(slot: number): void {
        if (this.stopped || this.sockets.has(slot)) return;
        const {discovery, token} = this.config;
        const socket = this.socketFactory(`ws://127.0.0.1:${slotPort(discovery, slot)}${socketPath}`);
        this.sockets.set(slot, socket);
        let peer: Peer | undefined, proving = false, pending = 0;
        const challenge: Challenge = {type: 'connector-challenge', nonce: randomHex(32), epoch: this.sessions.epoch, generation: discovery.generation, slot, hello: discovery.connector};
        const timer = setTimeout(() => socket.close(), handshakeMs);
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        const current = () => !this.stopped && this.sockets.get(slot) === socket && socket.readyState === 1;
        const send = (value: unknown) => {
            if (!current()) return;
            const text = JSON.stringify(value), bytes = new TextEncoder().encode(text).byteLength;
            if (bytes > bounds.outboundBytes || socket.bufferedAmount + bytes > bounds.operationBufferedBytes) { socket.close(); return; }
            socket.send(text);
        };
        socket.addEventListener('open', () => send(challenge));
        socket.addEventListener('error', () => socket.close());
        socket.addEventListener('close', () => {
            clearTimeout(timer); clearInterval(heartbeat);
            if (peer) this.sessions.detach(peer);
            if (this.sockets.get(slot) !== socket) return;
            this.sockets.delete(slot);
            if (!this.stopped) {
                const retry = setTimeout(() => { this.timers.delete(retry); void this.reconnect(slot); }, 1000);
                this.timers.add(retry);
            }
        });
        socket.addEventListener('message', event => {
            void (async () => {
                if (!current() || typeof event.data !== 'string') throw new ConnectorError('invalid-input');
                const value = parseFrame(event.data, bounds.commandBytes);
                if (!peer) {
                    if (proving || !clientProofSchema.check(value)) throw new ConnectorError('access-denied');
                    proving = true;
                    const text = transcript(discovery, challenge, value);
                    if (!await verify(token, 'client', text, value.proof)) throw new ConnectorError('access-denied');
                    const compatibility = negotiate(value.hello, discovery.connector);
                    if (!compatibility.ok) { send({type: 'transport-error', code: compatibility.code}); socket.close(); return; }
                    const proof = await prove(token, 'connector', text);
                    if (!current()) return;
                    peer = {id: randomHex(), clientId: value.hello.clientId, lane: slotLane(slot), refusalDiagnostic: acceptsRefusalDiagnostic(value.hello)};
                    send({type: 'connector-proof', proof}); clearTimeout(timer);
                    heartbeat = setInterval(() => send({type: 'ping'}), 20000);
                    return;
                }
                if (heartbeatSchema.check(value)) { if (value.type === 'ping') send({type: 'pong'}); return; }
                if (pending >= 64) throw new ConnectorError('buffer-exhausted');
                pending++;
                const owner = peer;
                try {
                    if (owner.lane === 'credential' && this.credentialChannel) {
                        const reply = await this.credentialChannel(owner, value);
                        if (peer === owner && current()) send(reply);
                        return;
                    }
                    const reply = await this.sessions.dispatch(owner, value);
                    if (peer === owner && current()) send(this.sessions.outbound(reply, socket.bufferedAmount, owner));
                } finally { pending--; }
            })().catch(error => {
                // Do not serialize exceptions, rejected inputs, URLs or stack traces.
                const code = error instanceof ConnectorError && ['invalid-input', 'oversized', 'access-denied', 'buffer-exhausted'].includes(error.code) ? error.code : 'invalid-input';
                send({type: 'transport-error', code}); socket.close();
            });
        });
    }
    stop(): void {
        this.stopped = true;
        for (const timer of this.timers) clearTimeout(timer);
        this.timers.clear();
        for (const socket of this.sockets.values()) socket.close();
        this.sockets.clear(); this.sessions.stop();
    }
}
