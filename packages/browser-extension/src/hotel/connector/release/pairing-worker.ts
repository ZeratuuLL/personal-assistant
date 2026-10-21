/** Deliberate installer's private signed-worker exchange. No accessor, browser
 * launch, discovery publication or configuration-file writes occur here.
 *
 * The operator composition supplies verification of the selected signed worker
 * bundle. This adapter calls it immediately before launching that bundle exactly
 * as the native accessor does (its own Node running its entry.js), never searches
 * PATH, and never retries or replaces a worker process.
 * Installation/bootstrap and the OS are trusted (Ruling 5 Q1).
 */
import path from 'node:path';
import {spawn, type ChildProcessByStdio} from 'node:child_process';
import type {Writable, Readable} from 'node:stream';
import * as s from '../schema.js';
import {canonical, digest, validIdentity, verify} from '../credentials/crypto.js';
import {pairingAcceptanceSchema, pairingOfferSchema} from '../credentials/installation-wire.js';
import {installationCapabilityFile, installationExchangeMs} from '../credentials/installation-constants.js';
import type {PairingAcceptance} from '../pairing.js';
import {randomHex} from '../transport/wire.js';
import {openPairingIngress, pinsAgree, type IngressExchange, type PairingIngress, type PairingIngressOptions} from './pairing-ingress.js';

export type PairingWorkerErrorCode = 'invalid-input' | 'worker-verification' | 'worker-exited' | 'worker-protocol' | 'identity-mismatch' | 'pins-disagree' | 'timeout' | 'cancelled';
/** No raw child output, exception text, path or transcript is reported. */
export class PairingWorkerError extends Error {
    constructor(readonly code: PairingWorkerErrorCode) { super(code); }
}
type Installation = {installation: 'first-install'; expectedInstallationId?: never} |
    {installation: 'upgrade'; expectedInstallationId: string};
/** The signed worker bundle as build-install.sh packages it and the native
 * accessor launches it: `Contents/MacOS/node Contents/Resources/worker/entry.js`. */
export function workerLaunch(bundle: string): {node: string; entry: string} {
    return {node: path.join(bundle, 'Contents', 'MacOS', 'node'), entry: path.join(bundle, 'Contents', 'Resources', 'worker', 'entry.js')};
}
export type PairingWorkerOptions = Installation & {
    /** Absolute path of the signed worker bundle (PersonalAssistantWorker.app). */
    bundle: string;
    /** Must verify the approved signed worker bundle at this exact path or reject.
     * A fulfilled callback is a trusted installer's assertion, not a verification
     * mechanism supplied by this library. Tests use only synthetic bundles. */
    verifyBundle(bundle: string): Promise<void>;
    /** Absolute ingress capability deadline, never renewed by worker startup. */
    deadline: number;
    signal?: AbortSignal;
};
const signatureSchema = s.object({signature: s.text(128, 128, /^[a-f0-9]{128}$/)});
const workerRefusalSchema = s.object({type: s.literal('worker-refused'), code: s.literal('identity-mismatch')});
const lineLimit = 8192, outputLimit = 24576;

/** The worker exchange is bound to the listener which authenticated its intent.
 * There is no public adapter for an arbitrary exchange plus replacement flag. */
export interface SignedWorkerPairingIngress extends PairingIngress {
    pairWithSignedWorker(options: PairingWorkerOptions): Promise<PairingAcceptance>;
}
export async function openSignedWorkerPairingIngress(options: PairingIngressOptions & {phase: 'pairing'; intent: 'pair' | 're-pair'}): Promise<SignedWorkerPairingIngress> {
    const {intent, installation} = options;
    if (options.phase !== 'pairing' || !['pair', 're-pair'].includes(intent)) throw new PairingWorkerError('invalid-input');
    const ingress = await openPairingIngress({...options, intent, installation});
    const deadline = (JSON.parse(ingress.files[installationCapabilityFile]!) as {expiresAt: number}).expiresAt;
    return {...ingress, pairWithSignedWorker: async options => {
        if (!options || options.installation !== installation) throw new PairingWorkerError('invalid-input');
        // Capture before accept yields; neither caller mutation nor extra fields
        // can change the intent which this listener authenticated.
        const worker = {...options, deadline: Math.min(options.deadline, deadline)};
        return pairWithSignedWorker(await ingress.accept(worker.signal), worker, intent);
    }};
}

/** Complete ordinary pairing with an already-authenticated installation ingress.
 * Upgrade always passes expectedInstallationId to ingress.begin. Pin replacement
 * requires the explicit re-pair intent captured when this listener was opened.
 * Both acceptances must agree before returning. Callers may publish discovery
 * only afterward, then verify the real 1.0 hello before ordinary admission.
 */
async function pairWithSignedWorker(exchange: IngressExchange, options: PairingWorkerOptions, intent: 'pair' | 're-pair'): Promise<PairingAcceptance> {
    if (!options || typeof options.bundle !== 'string' || !path.isAbsolute(options.bundle) || typeof options.verifyBundle !== 'function' ||
        !s.timestamp.check(options.deadline) || !['first-install', 'upgrade'].includes(options.installation) ||
        (options.installation === 'upgrade' ? !s.installationId.check(options.expectedInstallationId) : options.expectedInstallationId !== undefined)) {
        exchange.abort(); throw new PairingWorkerError('invalid-input');
    }
    // Copy all routing/authority inputs before the first await.
    const {bundle, verifyBundle, signal, expectedInstallationId} = options;
    const replacePin = intent === 're-pair';
    const deadline = Math.min(options.deadline, Date.now() + installationExchangeMs);
    let child: ChildProcessByStdio<Writable, Readable, null> | undefined;
    let failure: PairingWorkerError | undefined, completed = false;
    let rejectFailure!: (error: PairingWorkerError) => void;
    const failed = new Promise<never>((_resolve, reject) => { rejectFailure = reject; });
    // A cancellation between awaits still has an observer.
    void failed.catch(() => {});
    let pending: {resolve(value: unknown): void; final: boolean} | undefined;
    let finalResponse = false, closed = false, cleanExit = false;
    let resolveClosed!: () => void;
    const closure = new Promise<void>(resolve => { resolveClosed = resolve; });
    const fail = (code: PairingWorkerErrorCode) => {
        if (failure || completed) return;
        failure = new PairingWorkerError(code); rejectFailure(failure);
        exchange.abort();
        if (child) { child.stdin.destroy(); child.stdout.destroy(); if (!closed) child.kill('SIGKILL'); }
    };
    const assertLive = () => {
        if (signal?.aborted) fail('cancelled');
        if (Date.now() >= deadline) fail('timeout');
        if (failure) throw failure;
    };
    const guarded = async <T>(action: () => Promise<T>): Promise<T> => {
        assertLive(); const value = await Promise.race([action(), failed]); assertLive(); return value;
    };
    const abort = () => fail('cancelled');
    signal?.addEventListener('abort', abort, {once: true});
    const timer = setTimeout(() => fail('timeout'), Math.max(0, deadline - Date.now()));
    try {
        const connector = await guarded(() => exchange.begin(randomHex(), expectedInstallationId));
        if (!pairingOfferSchema.check(connector) || connector.endpoint.role !== 'connector' ||
            !await guarded(() => validIdentity(connector.endpoint)) || connector.expiresAt <= Date.now()) throw new PairingWorkerError('identity-mismatch');
        if (expectedInstallationId !== undefined && connector.endpoint.installationId !== expectedInstallationId) throw new PairingWorkerError('identity-mismatch');
        try { await guarded(() => verifyBundle(bundle)); }
        catch (error) { if (failure) throw failure; throw new PairingWorkerError('worker-verification'); }
        assertLive();
        const launch = workerLaunch(bundle);
        try { child = spawn(launch.node, [launch.entry, '--hotel-pairing'], {stdio: ['pipe', 'pipe', 'ignore'], shell: false}); }
        catch { throw new PairingWorkerError('worker-exited'); }
        child.on('error', () => fail('worker-exited'));
        child.stdin.on('error', () => fail('worker-exited'));
        child.stdout.on('error', () => fail('worker-exited'));
        // `close` follows drained stdio, so a fixed terminal refusal is parsed
        // before a nonzero process exit can classify it as `worker-exited`.
        child.on('close', (code, signal) => {
            closed = true; cleanExit = code === 0 && signal === null;
            if (!cleanExit || !finalResponse) fail('worker-exited');
            resolveClosed();
        });
        let buffer = Buffer.alloc(0), total = 0;
        child.stdout.on('data', (chunk: Buffer) => {
            if (failure) return;
            total += chunk.length;
            if (total > outputLimit) { fail('worker-protocol'); return; }
            buffer = Buffer.concat([buffer, chunk]);
            const end = buffer.indexOf(10);
            if (end < 0) { if (buffer.length > lineLimit) fail('worker-protocol'); return; }
            if (end > lineLimit || !pending || end !== buffer.length - 1) { fail('worker-protocol'); return; }
            let value: unknown;
            try { value = JSON.parse(buffer.subarray(0, end).toString('utf8')); }
            catch { fail('worker-protocol'); return; }
            buffer = Buffer.alloc(0);
            const waiter = pending; pending = undefined; finalResponse = waiter.final;
            if (workerRefusalSchema.check(value)) { fail(value.code); return; }
            waiter.resolve(value);
        });
        child.stdout.on('end', () => { if (buffer.length || !finalResponse) fail('worker-protocol'); });
        const request = (body: unknown, final = false) => guarded(() => new Promise<unknown>(resolve => {
            if (pending || closed) { fail('worker-protocol'); return; }
            pending = {resolve, final};
            child!.stdin.write(JSON.stringify(body) + '\n');
        }));
        const worker = await request({action: 'begin', installation: options.installation,
            authorization: {mode: 'trusted-deliberate-installation', installationId: connector.endpoint.installationId}, bootstrapId: connector.bootstrapId});
        if (!pairingOfferSchema.check(worker)) throw new PairingWorkerError('worker-protocol');
        if (worker.endpoint.role !== 'signed-worker' || worker.endpoint.installationId !== connector.endpoint.installationId ||
            worker.bootstrapId !== connector.bootstrapId || !await guarded(() => validIdentity(worker.endpoint)) || worker.expiresAt <= Date.now()) throw new PairingWorkerError('identity-mismatch');
        const assertOffersLive = () => { assertLive(); if (Math.min(connector.expiresAt, worker.expiresAt) <= Date.now()) throw new PairingWorkerError('timeout'); };
        assertOffersLive();
        const signed = await request({action: 'sign', offer: connector});
        if (!signatureSchema.check(signed)) throw new PairingWorkerError('worker-protocol');
        const body = {mode: 'credential-free-pairing' as const, version: 1 as const, bootstrapId: connector.bootstrapId,
            connector: connector.endpoint, worker: worker.endpoint, connectorChallenge: connector.challenge, workerChallenge: worker.challenge,
            transcriptDigest: await guarded(() => digest([connector, worker]))};
        if (!await guarded(() => verify(worker.endpoint, 'pairing', body, signed.signature))) throw new PairingWorkerError('worker-protocol');
        assertOffersLive();
        const connectorSignature = await guarded(() => exchange.sign(worker));
        if (!await guarded(() => verify(connector.endpoint, 'pairing', body, connectorSignature))) throw new PairingWorkerError('worker-protocol');
        assertOffersLive();
        // Re-pair commits the connector first. A refusal cannot replace the
        // worker pin; a later worker failure retains partial state for a fresh
        // deliberate re-pair. Ordinary pairing preserves its existing order.
        let connectorAcceptance: PairingAcceptance | undefined;
        if (replacePin) {
            connectorAcceptance = await guarded(() => exchange.finish(signed.signature));
            if (!pairingAcceptanceSchema.check(connectorAcceptance) || canonical(connectorAcceptance) !== canonical({...body, connectorSignature, workerSignature: signed.signature})) throw new PairingWorkerError('pins-disagree');
            assertOffersLive();
        }
        const acceptance = await request({action: 'finish', connectorSignature, workerSignature: signed.signature, replacePin}, true);
        const expected = {...body, connectorSignature, workerSignature: signed.signature};
        if (!pairingAcceptanceSchema.check(acceptance) || canonical(acceptance) !== canonical(expected)) throw new PairingWorkerError('pins-disagree');
        await guarded(() => closure);
        if (!cleanExit) throw new PairingWorkerError('worker-exited');
        assertOffersLive();
        connectorAcceptance ??= await guarded(() => exchange.finish(signed.signature));
        if (!await guarded(() => pinsAgree(connectorAcceptance, acceptance))) throw new PairingWorkerError('pins-disagree');
        assertOffersLive(); completed = true;
        return structuredClone(connectorAcceptance);
    } finally {
        clearTimeout(timer); signal?.removeEventListener('abort', abort);
        if (!completed) exchange.abort();
        if (child) {
            child.stdin.destroy(); child.stdout.destroy();
            if (!closed) child.kill('SIGKILL');
            await closure;
        }
    }
}
