import {acceptsPresentationObservation, acceptsRefusalDiagnostic, bounds, cleanupObservationCapability, cleanupTabsObservationCapability, humanPresentationEventSchema, negotiate, presentationEventsCapability} from '../core-contract.js';
import {readInstallationId, type InstallationStorage} from '../../installation.js';
import {ConnectorSessions, type Peer} from './session.js';
import type {AdmissionEvent} from './scheduler.js';
import {PrimitivePeer, isPrimitiveFrame, observerFinalizeCapability, primitiveCapability, primitiveV12Capability, type PrimitiveService} from './primitive.js';
import {ConnectorError, admissionEventsCapability, clientProofSchema, heartbeatSchema, handshakeMs, parseFrame, prove, randomHex, slotCount, slotLane,
    slotPort, slotSource, socketPath, transcript, validDiscovery, verify, type Challenge, type DialCounts, type Discovery} from './wire.js';

export interface ConnectorTransportConfig {enabled: true; discovery: Discovery; token: string}
/** How long a slot's socket may stay CONNECTING before the transport abandons it and redials: above
 * Chrome's longest per-process WebSocket throttle wait (5 s), so only a socket that never opens or
 * closes (a listener that accepts and never answers) is replaced. */
export const connectingDeadlineMs = 10_000;
/** Explicit feature boundary: the 0.3 worker never imports or starts this class.
 * N9 supplies deliberate-install configuration; N10 wires the entry point.
 * Wake/alarm calls reuse this instance; an MV3 restart creates a fresh session
 * epoch and first loads the durable scheduler journal.
 *
 * Ruling 6: before each wake() and each automatic reconnect, the authoritative
 * `hotelInstallationIdV1` is read through the read-only `ordinary` mode and must
 * equal `config.discovery.installationId`. Unreadable, absent, malformed or
 * unequal storage refuses with `invalid-input`, stops admission, every socket and
 * retry timer, and opens no socket. Storage is read-only here: nothing is generated.
 *
 * Listeners: the ordinary slots, the shared credential slot and, when the discovery has them,
 * one credential slot per source. A source credential peer is authorized only for its own
 * source's operations, so one source's credential delivery never occupies another's listener.
 * With `primitives`, each ordinary listener also carries the `primitive` method as its own lane
 * (primitive.ts), and the advertised capabilities include `browser-primitives.v1`. */
export class ConnectorTransport {
    private readonly sockets = new Map<number, WebSocket>();
    private readonly timers = new Set<ReturnType<typeof setTimeout>>();
    private stopped = false;
    private refused = false;
    /** Per slot: its dials since the slot last reported them (wire.ts `DialCounts`). */
    private readonly dials = new Map<number, DialCounts>();
    private dialCounts(slot: number): DialCounts {
        let counts = this.dials.get(slot);
        if (!counts) { counts = {attempts: 0, opens: 0, 'closed-connecting': 0, 'connecting-deadline': 0, 'timer-open': 0, 'connecting-ms': 0, 'connecting-max-ms': 0}; this.dials.set(slot, counts); }
        return counts;
    }
    constructor(private readonly config: ConnectorTransportConfig, private readonly sessions: ConnectorSessions,
        private readonly installation: Pick<InstallationStorage, 'get'>,
        private readonly socketFactory: (url: string) => WebSocket = url => new WebSocket(url),
        private readonly credentialChannel?: (peer: Peer, value: unknown) => Promise<unknown>,
        private readonly primitives?: PrimitiveService) {
        // Every session capability is advertised; the transport's own (admission frames, and the
        // `primitive` method when a service is supplied) may be, and are offered only when they are.
        const offered = [...sessions.capabilities, admissionEventsCapability, ...primitives ? [primitiveCapability, observerFinalizeCapability, primitiveV12Capability] : []];
        if (config.enabled !== true || !validDiscovery(config.discovery) || !/^[a-f0-9]{64}$/.test(config.token) ||
            config.discovery.connector.capabilities.some(c => !offered.includes(c)) ||
            sessions.capabilities.some(c => !config.discovery.connector.capabilities.includes(c)) ||
            typeof installation?.get !== 'function') throw new ConnectorError('invalid-input');
        this.config = structuredClone(config);
    }
    async wake(): Promise<void> {
        if (this.refused) throw new ConnectorError('invalid-input');
        if (this.stopped) return;
        if (!await this.installationMatches()) { this.refuse(); throw new ConnectorError('invalid-input'); }
        if (this.refused) throw new ConnectorError('invalid-input');
        for (let slot = 0; slot < slotCount(this.config.discovery); slot++) this.connect(slot);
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
        let peer: Peer | undefined, proving = false, pending = 0, primitive: PrimitivePeer | undefined;
        const challenge: Challenge = {type: 'connector-challenge', nonce: randomHex(32), epoch: this.sessions.epoch, generation: discovery.generation, slot, hello: discovery.connector};
        // The handshake timer starts when the socket opens: Chrome may hold a new socket CONNECTING
        // (its per-process WebSocket throttle waits 1-5 s before connecting), and that wait is not
        // a stalled handshake. A socket that cannot connect ends with its close event; one that
        // neither opens nor closes by the CONNECTING deadline is abandoned and the slot redialled.
        let timer: ReturnType<typeof setTimeout> | undefined, heartbeat: ReturnType<typeof setInterval> | undefined;
        const dial = this.dialCounts(slot), created = Date.now();
        let opened = false, reported = false, abandoned = false;
        dial.attempts++;
        /** Frees the slot for its retry, once, if this socket still holds it. */
        const release = () => {
            if (this.sockets.get(slot) !== socket) return;
            this.sockets.delete(slot);
            if (!this.stopped) {
                const retry = setTimeout(() => { this.timers.delete(retry); void this.reconnect(slot); }, 1000);
                this.timers.add(retry);
            }
        };
        const endedConnecting = () => { dial['closed-connecting']++; dial['connecting-max-ms'] = Math.max(dial['connecting-max-ms'], Date.now() - created, 0); };
        const deadline = setTimeout(() => {
            if (opened) return;
            abandoned = true; dial['connecting-deadline']++; endedConnecting();
            release(); socket.close();
        }, connectingDeadlineMs);
        const current = () => !this.stopped && this.sockets.get(slot) === socket && socket.readyState === 1;
        const send = (value: unknown) => {
            if (!current()) return;
            const text = JSON.stringify(value), bytes = new TextEncoder().encode(text).byteLength;
            if (bytes > bounds.outboundBytes || socket.bufferedAmount + bytes > bounds.operationBufferedBytes) { socket.close(); return; }
            socket.send(text);
        };
        /** Best-effort evidence frames: never fail, close or delay the listener; dropped under backlog.
         * True when the frame was queued. */
        const evidence = (value: unknown): boolean => {
            try {
                if (!current()) return false;
                const text = JSON.stringify(value), bytes = new TextEncoder().encode(text).byteLength;
                if (socket.bufferedAmount + bytes > bounds.operationBufferedBytes - bounds.outboundBytes) return false;
                socket.send(text);
                return true;
            } catch { return false; }
        };
        socket.addEventListener('open', () => {
            clearTimeout(deadline);
            if (abandoned) { socket.close(); return; }
            opened = true; dial.opens++; dial['connecting-ms'] = Math.max(0, Date.now() - created);
            timer = setTimeout(() => { if (!peer) dial['timer-open']++; socket.close(); }, handshakeMs);
            send(challenge);
        });
        socket.addEventListener('error', () => socket.close());
        socket.addEventListener('close', () => {
            clearTimeout(timer); clearTimeout(deadline); clearInterval(heartbeat);
            if (!opened && !abandoned) endedConnecting();
            primitive?.dispose();
            if (peer) this.sessions.detach(peer);
            release();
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
                    const lane = slotLane(slot), required = value.hello.requiredCapabilities;
                    peer = {id: randomHex(), clientId: value.hello.clientId, lane, ...lane === 'credential' && slotSource(slot) ? {source: slotSource(slot)} : {},
                        refusalDiagnostic: acceptsRefusalDiagnostic(value.hello), presentationObservation: acceptsPresentationObservation(value.hello, this.sessions.capabilities), presentationEvents: required.includes(presentationEventsCapability)};
                    peer.cleanupObservation = peer.lane === 'ordinary' && required.includes(cleanupObservationCapability);
                    peer.cleanupTabsObservation = peer.cleanupObservation && required.includes(cleanupTabsObservationCapability);
                    peer.admissionEvents = peer.lane === 'ordinary' && required.includes(admissionEventsCapability);
                    // The session exists only now: after the client proof verified and the connector proof is sent.
                    if (peer.lane === 'ordinary' && this.primitives && required.includes(primitiveCapability))
                        primitive = new PrimitivePeer(this.primitives, {installation: discovery.installationId, epoch: this.sessions.epoch, session: peer.id, source: slotSource(slot)!}, evidence);
                    send({type: 'connector-proof', proof}); clearTimeout(timer);
                    heartbeat = setInterval(() => send({type: 'ping'}), 20000);
                    return;
                }
                if (heartbeatSchema.check(value)) { if (value.type === 'ping') send({type: 'pong'}); return; }
                // This listener's dials, once, before its client's first command: the client
                // listens for admission frames from the moment it connected.
                if (!reported) {
                    reported = true;
                    // The counts restart only once the report is queued; a dropped report leaves them for the next.
                    if (peer.admissionEvents && evidence({type: 'connector-admission', event: {type: 'connector-dial', counts: {...dial}}}) && this.dials.get(slot) === dial) this.dials.delete(slot);
                }
                if (pending >= 64) throw new ConnectorError('buffer-exhausted');
                pending++;
                const owner = peer;
                try {
                    if (isPrimitiveFrame(value)) {
                        if (!primitive) throw new ConnectorError('invalid-input');
                        const reply = await primitive.handle(value as {type: 'primitive-policy' | 'primitive-command'} & Record<string, unknown>);
                        if (peer === owner && current()) send(reply);
                        return;
                    }
                    if (owner.lane === 'credential' && this.credentialChannel) {
                        const reply = await this.credentialChannel(owner, value);
                        if (peer === owner && current()) send(reply);
                        return;
                    }
                    const admission = owner.admissionEvents ? (event: AdmissionEvent) => { if (peer === owner) evidence({type: 'connector-admission', event}); } : undefined;
                    const reply = await this.sessions.dispatch(owner, value, (event, headroom) => {
                        try {
                            if (owner.lane !== 'ordinary' || !owner.presentationEvents || peer !== owner || !current() || !humanPresentationEventSchema.check(event)) return;
                            const text = JSON.stringify(event), bytes = new TextEncoder().encode(text).byteLength;
                            // Reserve a full ordinary reply; evidence never takes the overflow/close path.
                            if (socket.bufferedAmount + bytes > headroom) return;
                            socket.send(text);
                        } catch { /* best-effort evidence; never fail or delay the command */ }
                    }, admission);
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
