/** The installed signed worker, for the first pairing: the check that it is the approved one, its
 * public pin, and its `--password-pairing` mode (one JSON line in, one out, public values only). */
import {execFile, spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {promisify} from 'node:util';
import type {WorkerPin} from './pair.js';
import {appRoot, stateRoot} from './state.js';

const run = promisify(execFile), codesign = (...args: string[]) => run('/usr/bin/codesign', args, {timeout: 60_000});
const bundle = () => path.join(appRoot(), 'PersonalAssistantWorker.app');

/** The certificate a bundle is signed with, after macOS checked its signature and every sealed file. */
async function signer(app: string, identifier: string): Promise<Buffer> {
    await codesign('--verify', '--strict', '--deep', app);
    if (!(await codesign('-d', '-vv', app)).stderr.split('\n').includes('Identifier=' + identifier)) throw new Error('identifier');
    const scratch = fs.mkdtempSync(path.join(stateRoot(), '.signer-'));
    try {
        await codesign('-d', '--extract-certificates=' + path.join(scratch, 'cert'), app);
        return fs.readFileSync(path.join(scratch, 'cert0')); // absent when signed without a certificate
    } finally { fs.rmSync(scratch, {recursive: true, force: true}); }
}
/** The accessor's own rule for the worker it starts: intact, the fixed identifier, and the accessor's certificate. */
export async function verifySignedWorker(): Promise<void> {
    const [worker, accessor] = await Promise.all([signer(bundle(), 'com.personal-assistant.credential-worker'),
        signer(path.join(appRoot(), 'PersonalAssistantKeychainAccessor.app'), 'com.personal-assistant.keychain-accessor')]);
    if (!worker.equals(accessor)) throw new Error('signer');
}

export interface PairingWorker {ask(message: object): Promise<unknown>; close(): void}
export function startPairingWorker(): PairingWorker {
    const child = spawn(path.join(bundle(), 'Contents', 'MacOS', 'node'), [path.join(bundle(), 'Contents', 'Resources', 'worker', 'entry.js'), '--password-pairing'], {stdio: ['pipe', 'pipe', 'ignore']});
    child.on('error', () => {}); child.stdin.on('error', () => {});
    const answers = readline.createInterface({input: child.stdout})[Symbol.asyncIterator]();
    return {
        // Its exit code says nothing: only the answer itself counts.
        ask: async message => {
            child.stdin.write(JSON.stringify(message) + '\n');
            const {value, done} = await answers.next();
            if (done) throw new Error('the worker ended');
            return JSON.parse(value) as unknown;
        },
        close: () => { child.stdin.end(); child.kill(); },
    };
}
/** Undefined when the worker holds no pairing of this ID. */
export async function workerPin(installationId: string): Promise<WorkerPin | undefined> {
    const {passwordIdentity, pinnedWorker} = await workerModules();
    try { return await pinnedWorker(passwordIdentity(installationId)); }
    catch (error) { if ((error as {code?: unknown}).code === 'pairing-required') return undefined; throw error; }
}
const workerModules = async () => {
    const [{passwordIdentity}, {pinnedWorker}] = await Promise.all([import('../../../credential-worker/src/prepared-recovery/transport.js'), import('../../../credential-worker/src/prepared-recovery/channel.js')]);
    return {passwordIdentity, pinnedWorker};
};
/** Whether the installed worker knows the password route. */
export async function workerDeclaresRoute(): Promise<boolean> {
    const {requirePasswordWorker} = await import('../../../credential-worker/src/prepared-recovery/channel.js');
    try { requirePasswordWorker(); return true; } catch { return false; }
}
