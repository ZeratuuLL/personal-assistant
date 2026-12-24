/** Authenticated sessions for browser-primitives (g0-contract.md section 3).
 *
 * The extension accepts a lane's policy and mints grants only on an `AuthenticatedSession`.
 * Such a session exists only after the peer proved knowledge of the device token:
 * - flights: the challenge-response below (the server proves itself first; the token never
 *   enters a frame). F1 wires these functions into the flight transport;
 * - connector: the existing mutual HMAC transcript (transport/worker.ts), after which H1 calls
 *   `connectorSession`.
 * A session is bound to the installation, the service-worker epoch, the connection and one
 * source lane. */
import {validSourceId, type SourceId} from './source-origins.js';

export interface AuthenticatedSession {readonly installation: string; readonly epoch: string; readonly session: string; readonly lane: SourceId}
const authenticated = new WeakSet<AuthenticatedSession>();
export const isAuthenticated = (value: unknown): value is AuthenticatedSession => typeof value === 'object' && value !== null && authenticated.has(value as AuthenticatedSession);
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const isHex = (value: unknown, length: number): value is string => typeof value === 'string' && value.length === length && /^[a-f0-9]+$/.test(value);
export const randomNonce = (): string => hex(crypto.getRandomValues(new Uint8Array(32)));

function mint(installation: string, epoch: string, session: string, lane: SourceId): AuthenticatedSession {
    const value = Object.freeze({installation, epoch, session, lane});
    authenticated.add(value);
    return value;
}
/** The connector path: H1 calls this only after `transport/worker.ts` verified the client proof
 * and sent its own connector proof on that socket. */
export function connectorSession(options: {installation: string; epoch: string; session: string; lane: string}): AuthenticatedSession {
    if (!validSourceId(options.lane) || !isHex(options.session, 32) || !options.installation || !options.epoch) throw new Error('invalid session');
    return mint(options.installation, options.epoch, options.session, options.lane);
}

// ---------- flight challenge-response ----------
export interface FlightHello {type: 'hello'; version: number; capabilities: readonly string[]; lane: string; nonce: string}
export interface FlightReady {type: 'ready'; session: string; nonce: string; proof: string}
export interface FlightProof {type: 'proof'; proof: string}
const transcript = (hello: FlightHello, ready: Pick<FlightReady, 'session' | 'nonce'>) =>
    JSON.stringify(['pa-flight-primitives-v1', hello.version, hello.capabilities, hello.lane, hello.nonce, ready.session, ready.nonce]);
async function hmac(token: string, role: 'server' | 'extension', text: string): Promise<string> {
    if (!isHex(token, 64)) throw new Error('invalid token');
    const key = await crypto.subtle.importKey('raw', Uint8Array.from(token.match(/../g)!, n => parseInt(n, 16)), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
    return hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(role + '\n' + text))));
}
function equal(a: string, b: string): boolean {
    let diff = a.length ^ b.length;
    for (let i = 0; i < a.length && i < b.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}
/** Extension: the first frame. It carries a fresh nonce, never the token. */
export function flightHello(version: number, capabilities: readonly string[], lane: SourceId): FlightHello {
    return {type: 'hello', version, capabilities: [...capabilities], lane, nonce: randomNonce()};
}
/** Server (local): proves knowledge of the token over both nonces before anything else. */
export async function flightReady(token: string, hello: FlightHello, session: string): Promise<FlightReady> {
    const ready = {session, nonce: randomNonce()};
    return {type: 'ready', ...ready, proof: await hmac(token, 'server', transcript(hello, ready))};
}
/** Extension: verifies the server's proof. Only a verified server yields a session and the
 * extension's own proof; anything else yields nothing and the socket must close. */
export async function verifyFlightServer(options: {token: string; hello: FlightHello; ready: unknown; installation: string; epoch: string}):
        Promise<{session: AuthenticatedSession; proof: FlightProof} | undefined> {
    const {token, hello, ready} = options;
    const value = ready as Partial<FlightReady> | null;
    if (!value || typeof value !== 'object' || value.type !== 'ready' || !isHex(value.session, 32) || !isHex(value.nonce, 64) || !isHex(value.proof, 64)) return undefined;
    if (Object.keys(value).length !== 4 || !validSourceId(hello.lane)) return undefined;
    const text = transcript(hello, {session: value.session, nonce: value.nonce});
    if (!equal(await hmac(token, 'server', text), value.proof)) return undefined;
    return {session: mint(options.installation, options.epoch, value.session, hello.lane), proof: {type: 'proof', proof: await hmac(token, 'extension', text)}};
}
/** Server (local): verifies the extension's proof for the same transcript. */
export async function verifyFlightExtension(token: string, hello: FlightHello, ready: FlightReady, proof: unknown): Promise<boolean> {
    const value = proof as Partial<FlightProof> | null;
    if (!value || typeof value !== 'object' || value.type !== 'proof' || !isHex(value.proof, 64)) return false;
    return equal(await hmac(token, 'extension', transcript(hello, ready)), value.proof);
}
