/** Transport framing only. Method schemas and bounds belong to the wire core (core-contract.ts). */
import * as s from '../schema.js';
import {bounds, clientHelloSchema, connectorHelloSchema, errorCodes, refusalDiagnostic, type ErrorCode, type RefusalDiagnostic} from '../core-contract.js';
import {hotelConnectorSources} from '../../../primitives/source-origins.js';

/** `diagnostic` (2.7.1) is kept only when it is a valid closed diagnostic of this code. */
export class ConnectorError extends Error {
    readonly diagnostic?: RefusalDiagnostic;
    constructor(readonly code: ErrorCode, diagnostic?: unknown) {
        super(code);
        const valid = refusalDiagnostic(code, diagnostic);
        if (valid) this.diagnostic = valid;
    }
}
export const fixedError = (error: unknown): ErrorCode => error instanceof ConnectorError && errorCodes.includes(error.code) ? error.code : 'internal-error';
/** The wire error of a failure: its fixed code and, revalidated, any closed diagnostic. */
export function fixedFailure(error: unknown): {code: ErrorCode; diagnostic?: RefusalDiagnostic} {
    const code = fixedError(error), diagnostic = error instanceof ConnectorError ? refusalDiagnostic(code, error.diagnostic) : undefined;
    return diagnostic ? {code, diagnostic} : {code};
}
export const laneSchema = s.enumeration(['ordinary', 'credential']);
export type Lane = s.Infer<typeof laneSchema>;
export type ClientHello = s.Infer<typeof clientHelloSchema>;
export type ConnectorHello = s.Infer<typeof connectorHelloSchema>;
/** The hotel sources (connector sites), in slot order: the permission data's hotelConnectorSources. */
export const connectorSites = hotelConnectorSources;
export type ConnectorSite = typeof connectorSites[number];
/** A client required this to receive its operations' extension-tier admission spans (T1) as
 * pushed `connector-admission` frames on its ordinary listener. The same frame carries the
 * listener's `connector-dial` evidence (`DialEvent`) once, before the client's first command. */
export const admissionEventsCapability = 'hotels.admission-events.v1' as const;
/** How the extension reached this listener's slot since the slot's previous report: sockets it
 * created, sockets that opened, sockets that ended before opening (`closed-connecting`, of which
 * `connecting-deadline` the transport abandoned at its CONNECTING deadline), sockets the handshake
 * timer closed after opening, the CONNECTING time of the socket that opened, and the longest
 * CONNECTING time of one that did not. Value-free: integer counts and milliseconds only.
 * The counts cover every connection of the slot since the last report that was actually sent: a
 * peer without `hotels.admission-events.v1` (an older client, the installer's verification), or a
 * report dropped under backlog, leaves them to accumulate into the next capable peer's report, so
 * one report's `attempts` can span many earlier connections and retries. Credential slots never
 * report. */
export type DialCounts = {attempts: number; opens: number; 'closed-connecting': number; 'connecting-deadline': number; 'timer-open': number; 'connecting-ms': number; 'connecting-max-ms': number};
export type DialEvent = {type: 'connector-dial'; counts: DialCounts};
export const dialCountKeys: readonly (keyof DialCounts)[] = ['attempts', 'opens', 'closed-connecting', 'connecting-deadline', 'timer-open', 'connecting-ms', 'connecting-max-ms'];
const port = s.integer(1024, 65535);
export const discoverySchema = s.object({
    version: s.literal(1), generation: s.id, installationId: s.installationId,
    extensionId: s.text(32, 32, /^[a-p]{32}$/), legacyPort: port,
    ordinaryPorts: s.array(port, bounds.ordinarySlots, bounds.ordinarySlots), credentialPort: port,
    /** One reserved credential listener per source, beside the shared legacy one. Absent in an
     * older discovery, which then has only the shared credential slot. */
    sourceCredentialPorts: s.optional(s.object(Object.fromEntries(connectorSites.map(site => [site, port])) as Record<ConnectorSite, typeof port>)),
    connector: connectorHelloSchema,
});
export type Discovery = s.Infer<typeof discoverySchema>;
const sourceCredentialSlot = bounds.ordinarySlots + bounds.reservedCredentialSlots;
/** Every listener of this discovery: the ordinary slots, the shared credential slot (the legacy
 * port), then one credential slot per source when the discovery has them. */
export const slotCount = (discovery: Pick<Discovery, 'sourceCredentialPorts'>): number => sourceCredentialSlot + (discovery.sourceCredentialPorts ? connectorSites.length : 0);
export function validDiscovery(value: unknown): value is Discovery {
    if (!discoverySchema.check(value) || value.credentialPort !== value.legacyPort) return false;
    const all = [...value.ordinaryPorts, value.credentialPort, ...value.sourceCredentialPorts ? connectorSites.map(site => value.sourceCredentialPorts![site]) : []];
    return new Set(all).size === slotCount(value);
}
export function slotPort(discovery: Discovery, slot: number): number {
    if (!Number.isInteger(slot) || slot < 0 || slot >= slotCount(discovery)) throw new ConnectorError('invalid-input');
    if (slot < bounds.ordinarySlots) return discovery.ordinaryPorts[slot]!;
    return slot === bounds.ordinarySlots ? discovery.credentialPort : discovery.sourceCredentialPorts![connectorSites[slot - sourceCredentialSlot]!];
}
export const slotLane = (slot: number): Lane => slot >= bounds.ordinarySlots ? 'credential' : 'ordinary';
/** The source a listener is reserved for. Ordinary slots are dealt round-robin (hilton 0, 3, 6;
 * ihg 1, 4, 7; marriott 2, 5), so one source's busy listeners never take another's. The shared
 * credential slot belongs to no source. */
export function slotSource(slot: number): ConnectorSite | undefined {
    if (slot < bounds.ordinarySlots) return connectorSites[slot % connectorSites.length];
    return slot >= sourceCredentialSlot ? connectorSites[slot - sourceCredentialSlot] : undefined;
}
/** The listeners a client of `source` may take on `lane`. A client without a source (the
 * installer's verification) may take any ordinary slot, or the shared credential slot. */
export function sourceSlots(discovery: Discovery, lane: Lane, source?: ConnectorSite): number[] {
    if (lane === 'credential') return source !== undefined && discovery.sourceCredentialPorts ? [sourceCredentialSlot + connectorSites.indexOf(source)] : [bounds.ordinarySlots];
    return Array.from({length: bounds.ordinarySlots}, (_, slot) => slot).filter(slot => source === undefined || slotSource(slot) === source);
}
export const challengeSchema = s.object({type: s.literal('connector-challenge'), nonce: s.digest, epoch: s.id, generation: s.id, slot: s.integer(0, sourceCredentialSlot + connectorSites.length - 1), hello: connectorHelloSchema});
export type Challenge = s.Infer<typeof challengeSchema>;
export const clientProofSchema = s.object({type: s.literal('client-proof'), nonce: s.digest, hello: clientHelloSchema, proof: s.digest});
export type ClientProof = s.Infer<typeof clientProofSchema>;
export const connectorProofSchema = s.object({type: s.literal('connector-proof'), proof: s.digest});
export const transportErrorSchema = s.object({type: s.literal('transport-error'), code: s.enumeration(['invalid-input', 'oversized', 'access-denied', 'update-required', 'buffer-exhausted'])});
export const heartbeatSchema = s.object({type: s.enumeration(['ping', 'pong'])});
export const socketPath = '/hotels-connector-v1';
export const handshakeMs = 3000;
export const randomHex = (bytes = 16): string => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), n => n.toString(16).padStart(2, '0')).join('');

// Explicit fields make the authenticated transcript independent of JSON key order.
export function transcript(discovery: Discovery, challenge: Challenge, client: Pick<ClientProof, 'nonce' | 'hello'>): string {
    const h = challenge.hello, c = client.hello;
    return JSON.stringify(['hotels-bridge-v1', discovery.generation, discovery.installationId, discovery.extensionId,
        discovery.legacyPort, discovery.ordinaryPorts, discovery.credentialPort,
        // Only a discovery with source credential listeners adds them, so an older one's transcript is unchanged.
        ...discovery.sourceCredentialPorts ? [connectorSites.map(site => discovery.sourceCredentialPorts![site])] : [], challenge.slot, slotLane(challenge.slot),
        challenge.nonce, challenge.epoch, h.release, h.build, h.protocol.major, h.protocol.minor, h.capabilities, h.registryVersion,
        client.nonce, c.clientId, c.logicVersion, c.protocols.map(p => [p.major, p.minMinor, p.maxMinor]), c.requiredCapabilities]);
}
async function key(token: string): Promise<CryptoKey> {
    if (!s.digest.check(token)) throw new ConnectorError('access-denied');
    return crypto.subtle.importKey('raw', Uint8Array.from(token.match(/../g)!, n => parseInt(n, 16)), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']);
}
export async function prove(token: string, role: 'client' | 'connector' | 'discovery', text: string): Promise<string> {
    const signature = await crypto.subtle.sign('HMAC', await key(token), new TextEncoder().encode(role + '\n' + text));
    return Array.from(new Uint8Array(signature), n => n.toString(16).padStart(2, '0')).join('');
}
export async function verify(token: string, role: 'client' | 'connector' | 'discovery', text: string, proof: string): Promise<boolean> {
    return s.digest.check(proof) && crypto.subtle.verify('HMAC', await key(token), Uint8Array.from(proof.match(/../g)!, n => parseInt(n, 16)), new TextEncoder().encode(role + '\n' + text));
}
export function parseFrame(text: string, maxBytes: number): unknown {
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new ConnectorError('oversized');
    try { return JSON.parse(text); } catch { throw new ConnectorError('invalid-input'); }
}
