import readline from 'node:readline';
import {beginPairing, finishPairing, pairingSignature, type PairingSession} from '../../../browser-extension/src/hotel/connector/credentials/bootstrap.js';
import {identitySchema} from '../../../browser-extension/src/hotel/connector/credentials/crypto.js';
import * as s from '../../../browser-extension/src/hotel/connector/schema.js';
import {ConnectorError} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import type {IdentityStore} from '../../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {fileIdentityStore, prepareWorkerFirstInstall, withWorkerIdentityLock, workerIdentityDirectory} from './store.js';
const authorization = s.object({mode: s.literal('trusted-deliberate-installation'), installationId: s.installationId});
const offer = s.object({mode: s.literal('credential-free-pairing'), version: s.literal(1), bootstrapId: s.id, endpoint: identitySchema, challenge: s.digest, expiresAt: s.timestamp});
const start = s.object({action: s.literal('begin'), installation: s.enumeration(['first-install', 'upgrade']), authorization, bootstrapId: s.id});
const peer = s.object({action: s.literal('sign'), offer});
const finish = s.object({action: s.literal('finish'), connectorSignature: s.text(128, 128, /^[a-f0-9]+$/), workerSignature: s.text(128, 128, /^[a-f0-9]+$/), replacePin: s.boolean});
/** Invoked directly by the trusted deliberate installer against the verified
 * signed worker, never through `recover` or the native accessor. Public JSON
 * only; extra fields (including credential payloads) are rejected. */
async function exchange(directory: string, assertHeld: () => void): Promise<void> {
    let bytes = 0;
    const cap = (chunk: Buffer) => { bytes += chunk.length; if (bytes > 24576) process.stdin.destroy(); };
    process.stdin.on('data', cap);
    const lines = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
    const timer = setTimeout(() => { lines.close(); process.stdin.destroy(); }, 60000);
    const files = fileIdentityStore(directory);
    const store: IdentityStore = {
        readIdentity: async () => { assertHeld(); const value = await files.readIdentity(); assertHeld(); return value; },
        readPin: async () => { assertHeld(); const value = await files.readPin(); assertHeld(); return value; },
        writeIdentity: async value => { assertHeld(); await files.writeIdentity(value); assertHeld(); },
        writePin: async value => { assertHeld(); await files.writePin(value); assertHeld(); },
    };
    let session: PairingSession | undefined, other: s.Infer<typeof offer> | undefined, auth: s.Infer<typeof authorization> | undefined;
    try {
        for await (const line of lines) {
            if (line.length > 8192) throw Error();
            const value: unknown = JSON.parse(line);
            if (!session && start.check(value)) {
                auth = value.authorization;
                try {
                    if (value.installation === 'first-install') await prepareWorkerFirstInstall(directory, auth.installationId, assertHeld);
                    session = await beginPairing(store, 'signed-worker', auth, value.bootstrapId);
                } catch (error) {
                    if (error instanceof ConnectorError && error.code === 'pin-mismatch') {
                        process.stdout.write(JSON.stringify({type: 'worker-refused', code: 'identity-mismatch'}) + '\n');
                        process.exitCode = 1; return;
                    }
                    throw error;
                }
                process.stdout.write(JSON.stringify(session.offer) + '\n');
            } else if (session && !other && peer.check(value)) {
                other = value.offer;
                process.stdout.write(JSON.stringify({signature: await pairingSignature(session, other)}) + '\n');
            } else if (session && other && auth && finish.check(value)) {
                const result = await finishPairing(store, session, other, value.connectorSignature, value.workerSignature, auth, value.replacePin);
                process.stdout.write(JSON.stringify(result) + '\n'); return;
            } else throw Error();
        }
    } finally { process.stdin.off('data', cap); clearTimeout(timer); lines.close(); process.stdin.destroy(); }
}
export async function runHotelPairingMode(): Promise<void> {
    const directory = workerIdentityDirectory();
    // Keep the private request buffered until the directory descriptor is locked.
    process.stdin.pause();
    try { await withWorkerIdentityLock(directory, assertHeld => exchange(directory, assertHeld)); }
    catch { process.stdout.write('failed\n'); process.exitCode = 1; }
}
