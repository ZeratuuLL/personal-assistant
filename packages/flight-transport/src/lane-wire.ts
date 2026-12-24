import {exactKeys} from '../../browser-extension/src/protocol.js';
import {limits, utf8Bytes} from './frame.js';
import {primitiveCapability, primitiveLimits, type CommandFrame, type ExtensionAdmissionEvent, type PrimitiveEvent} from '../../browser-extension/src/primitives/wire.js';
import type {FlightHello} from '../../browser-extension/src/primitives/handshake.js';
import type {PolicyEnvelope} from '../../browser-extension/src/primitives/policy.js';
import type {FlightLaneSource} from './lane-sources.js';

// Flight lane protocol, version 5: one connection per airline lane, on that lane's
// configured port. It carries browser-primitives (g0-contract.md) and nothing else.
// Version 4 (wire.ts) stays the base-port protocol of installed builds and of the
// installed signed worker's recovery; the two never share a connection.
//
// Handshake (primitives/handshake.ts): the extension sends `hello {version,
// capabilities, lane, nonce}`; the local server answers `ready` with a proof over both
// nonces; only a proven server gets the extension's `proof`, and only then may it
// deliver the lane's policy and send primitive commands. The token never enters a frame.
//
// After the handshake, the server sends `policy` once, then `primitive` commands. The
// extension answers each with `policy-result` or `primitive-reply` and pushes
// `primitive-event` and `primitive-admission` frames. `ping`/`pong` keep it alive.

//
// Prepared credentials (K6, optional capability `prepared-credentials.v1`): when the extension
// advertises it in `hello`, the server may relay a signed or sealed frame of K's prepared
// channel (credentials/prepared.ts) as `credential {id, frame}`; the extension answers
// `credential-reply {id, ok, reply?|code?}`. The payload is opaque to the lane: the lane binds
// it to its own source, session and executor, bounds its size, correlates by `id`, and drops
// every pending entry when the connection ends.

export const flightLaneVersion = 5;
export const flightLaneCapabilities: readonly string[] = [primitiveCapability];
export const laneCredentialCapability = 'prepared-credentials.v1';
/** The bound on one relayed payload's encoded JSON (K's frames are well under it). */
export const laneCredentialBytes = 32 * 1024;
/** The server's wait for one credential reply; K's ticket lives 90 s. */
export const laneCredentialTimeoutMs = 60_000;
export interface LaneCredentialFrame {type: 'credential'; id: string; frame: unknown}
export type LaneCredentialReply = {type: 'credential-reply'; id: string; ok: true; reply: unknown} | {type: 'credential-reply'; id: string; ok: false; code: string};
export const laneCredentialId = (value: unknown): value is string => hex(value, 32);
/** A refusal code is a short value-free slug. */
export const laneCredentialCode = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z-]{0,39}$/.test(value);
export function validLaneCredentialReply(value: unknown): value is LaneCredentialReply {
  if (!value || typeof value !== 'object') return false;
  const ok = (value as {ok?: unknown}).ok;
  return exactKeys(value, ['type', 'id', 'ok', ok === true ? 'reply' : 'code']) && value.type === 'credential-reply' && laneCredentialId(value.id) &&
    (ok === true ? utf8Bytes(JSON.stringify(value.reply ?? null)) <= laneCredentialBytes : ok === false && laneCredentialCode(value.code));
}
// The lane's encoded reply bound: the v4 frame bound less the envelope allowance.
export const laneMaxReplyBytes = limits.frameBytes - primitiveLimits.envelopeBytes;

export interface LanePolicyFrame {type: 'policy'; envelope: PolicyEnvelope}
export interface LanePolicyResult {type: 'policy-result'; accepted: boolean; code?: 'policy-invalid' | 'wrong-lane'}
export interface LanePrimitiveFrame {type: 'primitive'; frame: CommandFrame}
export interface LanePrimitiveReply {type: 'primitive-reply'; reply: unknown}
export interface LaneEventFrame {type: 'primitive-event'; event: PrimitiveEvent}
export interface LaneAdmissionFrame {type: 'primitive-admission'; event: ExtensionAdmissionEvent}

const hex = (value: unknown, length: number) => typeof value === 'string' && value.length === length && /^[a-f0-9]+$/.test(value);

/** The server's check of the first frame on its lane's port: this version, the
 * primitives capability, and exactly the lane the server serves. */
export function validLaneHello(value: unknown, lane: FlightLaneSource): value is FlightHello {
  const capabilities = JSON.stringify((value as {capabilities?: unknown} | null)?.capabilities);
  return exactKeys(value, ['type', 'version', 'capabilities', 'lane', 'nonce']) && value.type === 'hello' && value.version === flightLaneVersion &&
    (capabilities === JSON.stringify(flightLaneCapabilities) || capabilities === JSON.stringify([...flightLaneCapabilities, laneCredentialCapability])) && value.lane === lane && hex(value.nonce, 64);
}
export function validPolicyResult(value: unknown): value is LanePolicyResult {
  const coded = !!value && typeof value === 'object' && Object.hasOwn(value, 'code');
  return exactKeys(value, ['type', 'accepted', ...(coded ? ['code'] : [])]) && value.type === 'policy-result' && typeof value.accepted === 'boolean' &&
    (!coded || value.code === 'policy-invalid' || value.code === 'wrong-lane');
}
export const laneFrameType = (value: unknown): string | undefined =>
  !!value && typeof value === 'object' && !Array.isArray(value) && typeof (value as {type?: unknown}).type === 'string' ? (value as {type: string}).type : undefined;
