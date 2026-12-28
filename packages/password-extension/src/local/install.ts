/** Install, pair, status and the switch, behind `bin/password-extension`. A `SetupError`'s message is
 * for the person who ran the command. */
import {generateKeyPairSync, randomBytes} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {connectionFile, ports, sources, type Source} from '../protocol.js';
import {connect, type Client} from './client.js';
import {extensionPin, pairExtension, pinsAgree, type WorkerPin} from './pair.js';
import {connectMs} from './side.js';
import {startPairingWorker, verifySignedWorker, workerDeclaresRoute, workerPin, type PairingWorker} from './signed-worker.js';
import {appRoot, extensionFolder, extensionId, readInstallation, writeInstallation, writePrivate, type Installation} from './state.js';
import {sitesFile, sitesOn, switchSite} from './switch.js';

export class SetupError extends Error {}
/** Said whenever the extension does not answer: seen from here, all of these look the same. */
const whenSilent = 'Chrome must be running, and in chrome://extensions "Developer mode" must be on and "Personal Assistant Passwords" enabled.';
export interface BuiltExtension {build: string; files: Record<string, string>}
/** The parts of the signed worker the commands use; the rehearsal runs the same mode from source. */
export interface WorkerSetup {verify(): Promise<void>; start(): PairingWorker; pin(installationId: string): Promise<WorkerPin | undefined>; declaresRoute(): Promise<boolean>}
const signedWorker: WorkerSetup = {verify: verifySignedWorker, start: startPairingWorker, pin: workerPin, declaresRoute: workerDeclaresRoute};

const installed = (): Installation | undefined => {
    try { return readInstallation(); }
    catch { throw new SetupError('The password extension\'s installation.json cannot be read. Nothing was changed.'); }
};
const requireInstalled = (): Installation => { const value = installed(); if (!value) throw new SetupError('The password extension is not installed. Run: bin/password-extension install'); return value; };
/** The build now in the folder; the running one is in the extension's hello. */
export const folderBuild = (): string => (JSON.parse(fs.readFileSync(path.join(extensionFolder(), 'build.json'), 'utf8')) as BuiltExtension).build;

function newInstallation(): Installation {
    // Only the public half is used, for a stable extension ID; the private half is never kept.
    const publicKey = generateKeyPairSync('rsa', {modulusLength: 2048, publicKeyEncoding: {type: 'spki', format: 'der'}, privateKeyEncoding: {type: 'pkcs8', format: 'pem'}}).publicKey.toString('base64');
    return {version: 1, connection: {version: 1, token: randomBytes(32).toString('hex'), ports}, publicKey, extensionId: extensionId(publicKey), installationId: null};
}
/** Writes the extension folder. The installation's token, key, ports and pairing are kept when there is one. */
export function writeExtension({files}: BuiltExtension): {installation: Installation; first: boolean} {
    const existing = installed(), installation = existing ?? newInstallation(), folder = extensionFolder();
    if (!existing) writeInstallation(installation);
    const manifest = {...JSON.parse(files['manifest.json']!) as object, key: installation.publicKey};
    const wanted: Record<string, string> = {...files, 'manifest.json': JSON.stringify(manifest, null, 2) + '\n', [connectionFile]: JSON.stringify(installation.connection) + '\n'};
    for (const [name, contents] of Object.entries(wanted)) writePrivate(path.join(folder, name), contents);
    for (const name of fs.readdirSync(folder)) if (!(name in wanted)) fs.rmSync(path.join(folder, name), {recursive: true});
    return {installation, first: !existing};
}

/** Any site's port reaches the same extension; the first free one is used. */
async function reach(installation: Installation, signal: AbortSignal, waitMs: number, only?: Source): Promise<Client | undefined> {
    const {connection: {token, ports}, extensionId} = installation;
    for (const source of only ? [only] : sources) {
        const client = await connect({source, port: ports[source], token, extensionId, signal, waitMs});
        if (!('unavailable' in client)) return client;
        if (client.unavailable !== 'port-in-use') return undefined;
    }
    return undefined;
}
/** Restarts the extension if it runs another build than the folder's. */
async function upToDate(installation: Installation, client: Client, signal: AbortSignal, waitMs: number): Promise<Client> {
    const build = folderBuild();
    if (client.build === build) return client;
    try {
        await client.request('reload', {}, signal);
        // Until it has ended, the old build could still answer the next connection.
        await Promise.race([client.ended, new Promise(resolve => setTimeout(resolve, 5000).unref())]);
    } finally { await client.close(); }
    const next = await reach(installation, signal, waitMs);
    if (next?.build === build) return next;
    await next?.close();
    throw new SetupError('The extension did not restart with the new files. ' + whenSilent + ' Reload it there, then run this again.');
}

export async function install(build: BuiltExtension, signal: AbortSignal, waitMs = connectMs): Promise<string> {
    const {installation, first} = writeExtension(build);
    if (first) return `Installed in ${extensionFolder()}\nIn chrome://extensions, turn on Developer mode and leave it on, choose "Load unpacked" and select that folder. Then run: bin/password-extension pair`;
    const client = await reach(installation, signal, waitMs);
    if (!client) return `The files are updated, but the extension did not answer. ${whenSilent} Reload it there to use the new files.`;
    await (await upToDate(installation, client, signal, waitMs)).close();
    return 'Updated and running. The pairing is unchanged.';
}

/** `waitMs` is long because a person loads the folder meanwhile. */
export async function pair(signal: AbortSignal, waitMs = 5 * 60_000, worker = signedWorker): Promise<string> {
    const installation = requireInstalled();
    if (!await worker.declaresRoute()) throw new SetupError('The installed signed worker does not support the password extension. Update it first.');
    const reached = await reach(installation, signal, waitMs);
    if (!reached) throw new SetupError(`The extension did not answer. ${whenSilent} If it is not listed there, load ${extensionFolder()} with "Load unpacked". Then run this again.`);
    const client = await upToDate(installation, reached, signal, connectMs);
    try {
        let pin = await extensionPin(client, signal);
        const already = pin !== null;
        if (!pin) {
            try { await worker.verify(); } catch { throw new SetupError('The installed signed worker did not pass its signature check. Nothing was paired.'); }
            const session = worker.start();
            try { pin = await pairExtension(client, session, installation.extensionId, signal); } finally { session.close(); }
        }
        const theirs = await worker.pin(pin.local.installationId);
        if (!theirs || !pinsAgree(pin, theirs)) throw new SetupError('The extension and the signed worker do not hold the same pairing. Remove the extension in chrome://extensions, load the folder again, then run: bin/password-extension pair');
        writeInstallation({...installation, installationId: pin.local.installationId});
        return already ? 'Already paired; both sides hold the same pairing.' : 'Paired; both sides hold the same pairing.';
    } finally { await client.close(); }
}

/** The installed browser extension's version, or undefined when it cannot be read. Read from its folder:
 * nothing of that package is loaded here. */
export function browserExtensionVersion(): string | undefined {
    const root = path.join(appRoot(), 'browser-bridge-joint');
    try {
        const {extensionDirectory} = JSON.parse(fs.readFileSync(path.join(root, 'connection.json'), 'utf8')) as {extensionDirectory: string};
        const {version} = JSON.parse(fs.readFileSync(path.join(root, extensionDirectory, 'manifest.json'), 'utf8')) as {version: unknown};
        return typeof version === 'string' && /^\d+(\.\d+){0,3}$/.test(version) ? version : undefined;
    } catch { return undefined; }
}
/** 1.0.5 is the first that withholds the inputs of a page marked private. */
const oldestBrowserExtension = '1.0.5';
export const atLeast = (version: string, oldest: string): boolean => version.localeCompare(oldest, 'en', {numeric: true}) >= 0;

interface Findings {installation?: Installation; build?: string; running?: string; paired: boolean; workerRoute: boolean; browser?: string}
async function look(signal: AbortSignal, waitMs: number, worker: WorkerSetup, source?: Source): Promise<Findings> {
    const installation = installed(), workerRoute = await worker.declaresRoute(), browser = browserExtensionVersion();
    if (!installation) return {paired: false, workerRoute, browser};
    const client = await reach(installation, signal, waitMs, source);
    try {
        const pin = client && await extensionPin(client, signal), theirs = pin && await worker.pin(pin.local.installationId);
        return {installation, build: folderBuild(), running: client?.build, workerRoute, browser,
            paired: !!pin && !!theirs && pinsAgree(pin, theirs) && installation.installationId === pin.local.installationId};
    } finally { await client?.close(); }
}
export async function switchOn(source: Source, signal: AbortSignal, waitMs = connectMs, worker = signedWorker): Promise<string> {
    const found = await look(signal, waitMs, worker, source);
    const missing = [
        !found.installation && 'the password extension is not installed',
        found.installation && !found.running && `the extension did not answer on ${source}'s port`,
        found.running && !found.paired && 'it is not paired with the signed worker',
        !found.workerRoute && 'the installed signed worker does not support it',
        (!found.browser || !atLeast(found.browser, oldestBrowserExtension)) && `the browser extension is older than ${oldestBrowserExtension} or missing`,
    ].filter(Boolean);
    if (missing.length) throw new SetupError(`${source} stays as it was: ${missing.join('; ')}.${found.installation && !found.running ? ' ' + whenSilent : ''}`);
    change(source, true);
    return `${source}: the password extension enters the password from now on.`;
}
export function switchOff(source: Source): string {
    change(source, false);
    return `${source}: the browser extension enters the password from now on.`;
}
function change(source: Source, on: boolean): void {
    try { switchSite(source, on); }
    catch { throw new SetupError(`${source} was not switched: ${sitesFile()} cannot be read or written. Run bin/password-extension status to see which sites are on. Only while the file cannot be read does every site count as on; deleting it turns all sites off.`); }
}
export async function status(signal: AbortSignal, waitMs = connectMs, worker = signedWorker): Promise<string> {
    const found = await look(signal, waitMs, worker);
    let on: string;
    try { on = sitesOn().join(', ') || 'none'; } catch { on = `unknown, so every site counts as on (${sitesFile()} cannot be read)`; }
    return [
        `Installed: ${found.installation ? extensionFolder() : 'no'}`,
        `Running in Chrome: ${!found.installation ? 'no' : !found.running ? `no answer. ${whenSilent}` : found.running === found.build ? 'yes, this build' : 'yes, another build than the folder; run install again'}`,
        `Paired with the signed worker: ${found.installation && !found.running ? 'unknown without an answer' : found.paired ? 'yes' : 'no'}`,
        `Signed worker supports it: ${found.workerRoute ? 'yes' : 'no'}`,
        `Browser extension: ${found.browser ?? 'not found'} (needs ${oldestBrowserExtension})`,
        `Sites on: ${on}`,
    ].join('\n');
}
