/** Library-only deliberate installation driver (Ruling 5 Q1/Q2/Q11). N9a-4
 * supplies operator interaction and signed executable verification; N10b supplies
 * the ordinary 1.0 handshake verifier. Never imported by ordinary recovery.
 */
import * as s from '../schema.js';
import {connectorHelloSchema} from '../contract.js';
import type {ConnectorHello, Discovery} from '../transport/wire.js';
import {installationCapabilityFile} from '../credentials/installation-constants.js';
import {canonical} from '../credentials/crypto.js';
import type {PairingAcceptance} from '../pairing.js';
import {ConnectorInstaller, type BrowserTransportConfiguration} from './installer.js';
import {ReleaseError} from './errors.js';
import {openPairingIngress, PairingIngressError} from './pairing-ingress.js';
import {pairWithSignedWorker, PairingWorkerError} from './pairing-worker.js';

export type PairingDriverErrorCode = 'invalid-input' | 'cancelled' | 'timeout' | 'page-failed' | 'build-mismatch' | 'handshake-failed';
export class PairingDriverError extends Error {
    constructor(readonly code: PairingDriverErrorCode) { super(code); }
}
export interface PairingDriverOptions {
    /** Approved release metadata; never treated as observed handshake evidence. */
    target: ConnectorHello;
    /** Mandatory on upgrade, from the authorized installer's expected identity.
     * The new publication always uses the actual authenticated connector offer. */
    expectedInstallationId?: string;
    intent?: 'pair' | 're-pair';
    worker: {executable: string; verifyExecutable(executable: string): Promise<void>};
    configuration: BrowserTransportConfiguration;
    /** Opens exactly chrome-extension://<id>/install.html, with no parameters.
     * The callback must stop pending interaction when its signal aborts. */
    openInstallationPage(url: string, signal: AbortSignal): Promise<void>;
    /** Run the existing authenticated 1.0 handshake against this discovery and
     * return its observed ConnectorHello. No admission is enabled by this API.
     * The composition must keep admission fenced until this resolves/validates. */
    verifyHandshake(discovery: Discovery, signal: AbortSignal): Promise<ConnectorHello>;
    signal?: AbortSignal;
}

/** Caller prepares/verifies the approved release with ConnectorInstaller first.
 * This function pairs, cleans transient files, publishes discovery/configuration,
 * then verifies the loaded build. It does not activate, protect, or complete the
 * install: the owning installer performs those steps after packaged verification.
 * Failure preserves identities/pins and leaves the transition unfinished. */
export async function pairAndPublishInstallation(installer: ConnectorInstaller, options: PairingDriverOptions): Promise<Discovery> {
    const before = installer.transition;
    if (installer.phase !== 'release-written' || !options || !connectorHelloSchema.check(options.target) ||
        options.target.build !== before.target.build || options.target.release !== before.target.release ||
        !options.worker || typeof options.worker.executable !== 'string' || typeof options.worker.verifyExecutable !== 'function' ||
        typeof options.openInstallationPage !== 'function' || typeof options.verifyHandshake !== 'function' ||
        typeof options.configuration?.files !== 'function' || (options.intent !== undefined && !['pair', 're-pair'].includes(options.intent)) ||
        (before.mode === 'upgrade' ? !s.installationId.check(options.expectedInstallationId) : options.expectedInstallationId !== undefined)) throw new PairingDriverError('invalid-input');
    const target = structuredClone(options.target), intent = options.intent ?? 'pair';
    const {worker, configuration, openInstallationPage, verifyHandshake, expectedInstallationId, signal} = options;
    const selectedWorker = {...worker};
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, {once: true});
    if (signal?.aborted) controller.abort();
    const assertLive = () => { if (controller.signal.aborted) throw new PairingDriverError('cancelled'); };
    let acceptance: PairingAcceptance;
    try {
        assertLive();
        // A resumed marker owns any stale files. No replay of their capability.
        await installer.cleanupPairing();
        assertLive();
        const listener = await openPairingIngress({extensionId: before.extensionId!, expectedBuild: target.build, targetArtifact: target.build,
            transactionId: installer.transaction, transitionMarker: installer.transitionDigest, phase: 'pairing', installation: before.mode, intent});
        const deadline = (JSON.parse(listener.files[installationCapabilityFile]!) as {expiresAt: number}).expiresAt;
        let rejectEnd!: (error: PairingDriverError) => void;
        const ended = new Promise<never>((_resolve, reject) => { rejectEnd = reject; });
        void ended.catch(() => {});
        const cancelled = () => rejectEnd(new PairingDriverError('cancelled'));
        controller.signal.addEventListener('abort', cancelled, {once: true});
        const timer = setTimeout(() => rejectEnd(new PairingDriverError('timeout')), Math.max(0, deadline - Date.now()));
        const live = () => { assertLive(); if (Date.now() >= deadline) throw new PairingDriverError('timeout'); };
        const guard = async <T>(action: () => Promise<T>): Promise<T> => {
            live(); const value = await Promise.race([action(), ended]); live(); return value;
        };
        try {
            // Provisioning owns its write/cleanup locks; never race it against a
            // cancellation then start cleanup while that write may still land.
            live(); await installer.provisionPairing(listener.files); live();
            const accepted = listener.accept(controller.signal);
            void accepted.catch(() => {});
            try {
                await guard(() => Promise.race([
                    openInstallationPage(`chrome-extension://${before.extensionId}/install.html`, controller.signal),
                    accepted.then(() => undefined),
                ]));
            } catch (error) {
                if (error instanceof PairingDriverError || error instanceof PairingIngressError) throw error;
                throw new PairingDriverError('page-failed');
            }
            const exchange = await guard(() => accepted);
            const installation = before.mode === 'upgrade'
                ? {installation: 'upgrade' as const, expectedInstallationId: expectedInstallationId!}
                : {installation: 'first-install' as const};
            // This awaits both acceptances and pinsAgree, including normal worker
            // termination, before any publication is permitted.
            acceptance = await pairWithSignedWorker(exchange, {...selectedWorker, ...installation, deadline, signal: controller.signal, replacePin: intent === 're-pair'});
            live();
        } finally {
            clearTimeout(timer); controller.signal.removeEventListener('abort', cancelled);
            await listener.close();
            await installer.cleanupPairing();
        }
        assertLive();
        const discovery = await installer.publishDiscovery({installationId: acceptance.connector.installationId, connector: target}, configuration);
        assertLive();
        // A separate bounded verification is not renewed pairing authority.
        let rejectVerification!: (error: PairingDriverError) => void;
        const failed = new Promise<never>((_resolve, reject) => { rejectVerification = reject; });
        const cancelVerification = () => rejectVerification(new PairingDriverError('cancelled'));
        controller.signal.addEventListener('abort', cancelVerification, {once: true});
        const verificationDeadline = Date.now() + 60000;
        const verificationTimer = setTimeout(() => rejectVerification(new PairingDriverError('timeout')), 60000);
        try {
            const observed = await Promise.race([verifyHandshake(structuredClone(discovery), controller.signal), failed]);
            assertLive();
            if (Date.now() >= verificationDeadline) throw new PairingDriverError('timeout');
            if (!connectorHelloSchema.check(observed) || observed.build !== target.build || canonical(observed) !== canonical(target)) throw new PairingDriverError('build-mismatch');
        } catch (error) { if (error instanceof PairingDriverError) throw error; throw new PairingDriverError('handshake-failed'); }
        finally { clearTimeout(verificationTimer); controller.signal.removeEventListener('abort', cancelVerification); }
        return discovery;
    } catch (error) {
        if (error instanceof PairingDriverError || error instanceof PairingIngressError || error instanceof PairingWorkerError || error instanceof ReleaseError) throw error;
        throw new PairingDriverError('invalid-input');
    } finally { controller.abort(); signal?.removeEventListener('abort', abort); }
}
