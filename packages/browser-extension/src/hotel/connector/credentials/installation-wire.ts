/** Installation-only pairing ingress wire (Ruling 5 Q1/Q6/Q11), shared by the
 * connector service worker and the installer-owned listener. WebCrypto only.
 *
 * The 256-bit capability never appears in a frame: every proof and frame MAC is
 * HMAC-SHA256 keyed by the capability over a fixed domain label, so a device
 * token (or any other key) cannot produce one, and a proof for one role, phase,
 * direction or sequence number is not valid for another. */
import * as s from '../schema.js';
import {ConnectorError} from '../transport/wire.js';
import {canonical, identitySchema, unhex} from './crypto.js';
import {installationSocketPath} from './installation-constants.js';

export const installationPhases = ['pairing', 'maintenance-fence', 'maintenance-quiescence', 'maintenance-settled-proof', 'maintenance-abort', 'maintenance-activation'] as const;
export type InstallationPhase = typeof installationPhases[number];
/** The fixed maintenance control namespace (Ruling 5 Q6). Semantics belong to
 * S-N9-maintenance; this module owns only envelope, authentication and refusal. */
export const maintenanceControls = ['fence', 'quiescence', 'settled-proof', 'abort', 'activation'] as const;
export type MaintenanceControl = typeof maintenanceControls[number];
export const phaseControl = (phase: InstallationPhase): MaintenanceControl | undefined =>
    phase === 'pairing' ? undefined : phase.slice('maintenance-'.length) as MaintenanceControl;

const port = s.integer(1024, 65535);
export const listenerConfigSchema = s.object({version: s.literal(1), port});
export type ListenerConfig = s.Infer<typeof listenerConfigSchema>;
export const capabilityConfigSchema = s.object({
    version: s.literal(1), transactionId: s.id, phase: s.enumeration(installationPhases),
    installation: s.enumeration(['first-install', 'upgrade']), intent: s.enumeration(['pair', 're-pair', 'maintenance']),
    listenerPort: port, expiresAt: s.timestamp, capability: s.digest, targetArtifact: s.digest, transitionMarker: s.digest,
});
export type CapabilityConfig = s.Infer<typeof capabilityConfigSchema>;
export type InstallationContext = Omit<CapabilityConfig, 'version' | 'capability' | 'expiresAt'> & {extensionId: string};
/** Pairing capabilities carry pair/re-pair intent; maintenance capabilities carry
 * only `maintenance` and can never invoke pairing. */
export function validCapabilityConfig(value: unknown): value is CapabilityConfig {
    return capabilityConfigSchema.check(value) && (value.phase === 'pairing' ? value.intent !== 'maintenance' : value.intent === 'maintenance');
}

/** The fixed maintenance control registry (Ruling 5 Q6): one exact request and
 * one exact result schema per control. Only registered, value-free public facts:
 * fixed status enumerations, bounded counts and the transaction's absolute
 * maintenance deadline. No free text, no generic hex/number slots and no
 * additional keys; anything else is refused. Transaction, phase, current build,
 * target artifact and transition marker are bound by the authenticated
 * transcript, not repeated here. S-N9-maintenance owns the semantics; changing
 * this registry is a registry change under that owner's review. */
const count = s.integer(0, 65535);
export const controlSchemas = {
    fence: {request: s.object({maintenanceDeadline: s.timestamp}), result: s.object({status: s.enumeration(['fenced', 'refused'])})},
    quiescence: {request: s.object({}), result: s.object({status: s.enumeration(['settled', 'pending', 'blocked']), admittedOperations: count, pendingInjections: count, pendingCleanups: count})},
    'settled-proof': {request: s.object({}), result: s.object({status: s.enumeration(['settled', 'blocked']), currentEpochRecords: count, unresolvedRecords: count, quarantinedRecords: count})},
    abort: {request: s.object({}), result: s.object({status: s.enumeration(['aborted', 'refused'])})},
    activation: {request: s.object({}), result: s.object({status: s.enumeration(['activating', 'refused'])})},
} as const satisfies Record<MaintenanceControl, {request: s.Schema<unknown>; result: s.Schema<unknown>}>;
export type ControlFields = Record<string, string | number>;
export const controlFieldsSchema = s.schema<ControlFields>(v => s.record(v) && Reflect.ownKeys(v).length <= 8);
export function validControlRequest(name: MaintenanceControl, fields: unknown): boolean { return controlSchemas[name]?.request.check(fields) === true; }
export function validControlResult(name: MaintenanceControl, fields: unknown): boolean { return controlSchemas[name]?.result.check(fields) === true; }

export const listenerHelloSchema = s.object({type: s.literal('listener-hello'), version: s.literal(1), nonce: s.digest});
export const connectorHelloSchema = s.object({type: s.literal('connector-hello'), nonce: s.digest, build: s.digest, proof: s.digest});
export const listenerProofSchema = s.object({type: s.literal('listener-proof'), proof: s.digest});
export const refusalCodes = ['access-denied', 'unauthorized-action', 'invalid-input', 'pin-mismatch', 'pairing-required', 'timeout', 'rate-limited', 'internal-error'] as const;
export const refusedSchema = s.object({type: s.literal('refused'), code: s.enumeration(refusalCodes)});
export const maxFrames = 8;
export const frameSchema = s.object({type: s.literal('frame'), seq: s.integer(0, maxFrames - 1), body: s.schema<Record<string, unknown>>(s.record), mac: s.digest});
export type Frame = s.Infer<typeof frameSchema>;
export const refusalCode = (code: string): typeof refusalCodes[number] => (refusalCodes as readonly string[]).includes(code) ? code as typeof refusalCodes[number] : 'internal-error';

/** Explicit, ordered fields: independent of JSON key order. Binds the exact
 * listener endpoint (loopback host, port, path), extension ID, transaction,
 * phase, installation mode, intent, the connector's embedded build digest, the
 * target artifact and transition marker, and both fresh nonces. */
export function installationTranscript(context: InstallationContext, build: string, listenerNonce: string, connectorNonce: string): string {
    return JSON.stringify(['hotels-installation-v1', context.extensionId, '127.0.0.1', context.listenerPort, installationSocketPath,
        context.transactionId, context.phase, context.installation, context.intent, build, context.targetArtifact,
        context.transitionMarker, listenerNonce, connectorNonce]);
}
type Label = 'connector-proof' | 'listener-proof' | 'frame';
const message = (label: Label, text: string) => new TextEncoder().encode('hotels-installation-v1/' + label + '\n' + text);
async function key(capability: string): Promise<CryptoKey> {
    if (!s.digest.check(capability)) throw new ConnectorError('access-denied');
    return crypto.subtle.importKey('raw', unhex(capability), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']);
}
export async function installationMac(capability: string, label: Label, text: string): Promise<string> {
    return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', await key(capability), message(label, text))), n => n.toString(16).padStart(2, '0')).join('');
}
export async function verifyInstallationMac(capability: string, label: Label, text: string, mac: unknown): Promise<boolean> {
    try { return s.digest.check(mac) && await crypto.subtle.verify('HMAC', await key(capability), unhex(mac), message(label, text)); }
    catch { return false; }
}
export type Direction = 'listener-to-connector' | 'connector-to-listener';
const frameText = (transcript: string, direction: Direction, seq: number, body: Record<string, unknown>) =>
    JSON.stringify([transcript, direction, seq]) + '\n' + canonical(body);
export async function sealFrame(capability: string, transcript: string, direction: Direction, seq: number, body: Record<string, unknown>): Promise<Frame> {
    return {type: 'frame', seq, body, mac: await installationMac(capability, 'frame', frameText(transcript, direction, seq, body))};
}
/** Ordered and replay-protected: the expected sequence number is the receiver's,
 * and the MAC binds session transcript, direction and sequence. */
export async function openFrame(capability: string, transcript: string, direction: Direction, seq: number, value: unknown): Promise<Record<string, unknown>> {
    if (!frameSchema.check(value) || value.seq !== seq || !await verifyInstallationMac(capability, 'frame', frameText(transcript, direction, seq, value.body), value.mac))
        throw new ConnectorError('access-denied');
    return value.body;
}
export function parseInstallationFrame(text: unknown, maxBytes: number): unknown {
    if (typeof text !== 'string' || new TextEncoder().encode(text).byteLength > maxBytes) throw new ConnectorError('invalid-input');
    try { return JSON.parse(text); } catch { throw new ConnectorError('invalid-input'); }
}

/** Fixed bootstrap bodies: public pairing material only (offers, signatures and
 * the acceptance transcript). installationId reaches the installer only inside
 * the connector's authenticated pairing offer (Q11); there is no probe body. */
const signatureText = s.text(128, 128, /^[a-f0-9]{128}$/);
export const pairingOfferSchema = s.object({mode: s.literal('credential-free-pairing'), version: s.literal(1), bootstrapId: s.id, endpoint: identitySchema, challenge: s.digest, expiresAt: s.timestamp});
export const pairingAcceptanceSchema = s.object({mode: s.literal('credential-free-pairing'), version: s.literal(1), bootstrapId: s.id,
    connector: identitySchema, worker: identitySchema, connectorChallenge: s.digest, workerChallenge: s.digest, transcriptDigest: s.digest,
    connectorSignature: signatureText, workerSignature: signatureText});
export const bodies = {
    begin: s.object({kind: s.literal('pairing-begin'), bootstrapId: s.id}),
    offer: s.object({kind: s.literal('pairing-offer'), offer: pairingOfferSchema}),
    peer: s.object({kind: s.literal('pairing-peer'), offer: pairingOfferSchema}),
    signature: s.object({kind: s.literal('pairing-signature'), signature: signatureText}),
    finish: s.object({kind: s.literal('pairing-finish'), workerSignature: signatureText}),
    complete: s.object({kind: s.literal('pairing-complete'), acceptance: pairingAcceptanceSchema}),
    control: s.object({kind: s.literal('maintenance-control'), name: s.enumeration(maintenanceControls), fields: controlFieldsSchema}),
    result: s.object({kind: s.literal('maintenance-result'), name: s.enumeration(maintenanceControls), fields: controlFieldsSchema}),
    refused: s.object({kind: s.literal('refused'), code: s.enumeration(refusalCodes)}),
} as const;
