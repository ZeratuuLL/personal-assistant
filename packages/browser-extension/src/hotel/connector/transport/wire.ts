/** Transport framing only. Primitive schemas and authority remain owned by N0. */
import * as s from '../schema.js';
import {bounds, clientHelloSchema, connectorHelloSchema, errorCodes, refusalDiagnostic, type ErrorCode, type RefusalDiagnostic} from '../contract.js';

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
const port = s.integer(1024, 65535);
export const discoverySchema = s.object({
    version: s.literal(1), generation: s.id, installationId: s.installationId,
    extensionId: s.text(32, 32, /^[a-p]{32}$/), legacyPort: port,
    ordinaryPorts: s.array(port, bounds.ordinarySlots, bounds.ordinarySlots), credentialPort: port,
    connector: connectorHelloSchema,
});
export type Discovery = s.Infer<typeof discoverySchema>;
export function validDiscovery(value: unknown): value is Discovery {
    return discoverySchema.check(value) && value.credentialPort === value.legacyPort &&
        new Set([...value.ordinaryPorts, value.credentialPort]).size === bounds.ordinarySlots + bounds.reservedCredentialSlots;
}
export function slotPort(discovery: Discovery, slot: number): number {
    if (!Number.isInteger(slot) || slot < 0 || slot > bounds.ordinarySlots) throw new ConnectorError('invalid-input');
    return slot === bounds.ordinarySlots ? discovery.credentialPort : discovery.ordinaryPorts[slot]!;
}
export const slotLane = (slot: number): Lane => slot === bounds.ordinarySlots ? 'credential' : 'ordinary';
export const challengeSchema = s.object({type: s.literal('connector-challenge'), nonce: s.digest, epoch: s.id, generation: s.id, slot: s.integer(0, bounds.ordinarySlots), hello: connectorHelloSchema});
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
        discovery.legacyPort, discovery.ordinaryPorts, discovery.credentialPort, challenge.slot, slotLane(challenge.slot),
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
