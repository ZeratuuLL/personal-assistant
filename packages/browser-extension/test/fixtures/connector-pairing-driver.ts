// Offline fixture: real installer, ingress, listener, relay, and worker pairing
// mode. Chrome APIs are in-memory; all executable/state/configuration bytes live
// under private temporary roots. No installed worker or accessor is invoked.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import type {TestContext} from 'node:test';
import {build} from 'esbuild';
import {WebSocket} from 'ws';
import {connectorProtocol} from '../../src/hotel/connector/contract.js';
import {sessionCapabilities} from '../../src/hotel/connector/transport/session.js';
import {ConnectorInstaller, type InstallerOptions, type ReleaseArtifact} from '../../src/hotel/connector/release/installer.js';
import {pairAndPublishInstallation, type PairingDriverOptions} from '../../src/hotel/connector/release/pairing-driver.js';
import {InstallationIngress, type InstallationIngressOptions} from '../../src/hotel/connector/credentials/installation-ingress.js';
import {runInstallationPage, type PageSocket} from '../../src/hotel/connector/credentials/installation-page.js';
import {installationCapabilityFile} from '../../src/hotel/connector/credentials/installation-constants.js';
import {readDeviceConnection} from '../../src/install.js';
import {memoryIdentityStore, memoryStorage, portPair} from './connector-pairing-ingress.js';
import {createConnectorHost} from '../../src/hotel/connector/transport/host.js';
import {ConnectorTransport} from '../../src/hotel/connector/transport/worker.js';
import {ConnectorScheduler} from '../../src/hotel/connector/transport/scheduler.js';
import {ConnectorSessions} from '../../src/hotel/connector/transport/session.js';
import {command, emptyExecutor, hello, memoryStore} from './hotel-connector-transport.js';
import {randomHex} from '../../src/hotel/connector/transport/wire.js';

export const target = {release: '1.0.0', build: 'b'.repeat(64), protocol: connectorProtocol, capabilities: sessionCapabilities, registryVersion: 1 as const};
export const artifact: ReleaseArtifact = {release: target.release, build: target.build, files: new Map([
    ['manifest.json', JSON.stringify({manifest_version: 3, name: 'Synthetic Hotels', version: target.release})],
    ['worker.js', '// synthetic release\n'], ['install.html', '<!doctype html>'],
])};
export const modeOf = (file: string) => fs.lstatSync(file).mode & 0o7777;
export async function driverFixture(t: TestContext, workerMutation = '') {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'n9a-5-')));
    fs.chmodSync(home, 0o700);
    const root = path.join(home, 'connection'), extension = path.join(root, 'extension');
    const workerHome = path.join(home, 'worker-home'), workerDirectory = path.join(workerHome, 'Library/Application Support/Personal Assistant/hotel-credential-worker');
    fs.mkdirSync(workerDirectory, {recursive: true, mode: 0o700});
    const executable = path.join(home, 'synthetic-worker'), invocations = path.join(home, 'invocations.jsonl');
    await build({stdin: {contents: `import fs from 'node:fs';
import {runHotelPairingMode} from './packages/credential-worker/src/hotel-credential-channel/pairing-mode.ts';
process.env.HOME = ${JSON.stringify(workerHome)};
fs.appendFileSync(${JSON.stringify(invocations)}, JSON.stringify({pid: process.pid, args: process.argv.slice(2)}) + '\\n', {mode: 0o600});
if (process.argv.length !== 3 || process.argv[2] !== '--hotel-pairing') process.exit(91);
${workerMutation}
await runHotelPairingMode();`, resolveDir: process.cwd(), sourcefile: 'synthetic-worker.ts', loader: 'ts'},
        outfile: executable, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent', banner: {js: '#!' + process.execPath}});
    fs.chmodSync(executable, 0o700);
    const workerHash = createHash('sha256').update(fs.readFileSync(executable)).digest('hex');
    let lockDepth = 0, verificationCalls = 0;
    const profileLock: InstallerOptions['profileLock'] = async work => {
        if (lockDepth) throw new Error('reentrant fixture lock');
        lockDepth++; try { return await work(); } finally { lockDepth--; }
    };
    let installer = await ConnectorInstaller.begin({root, mode: 'first-install', profileLock}, target);
    await installer.writeRelease(artifact);
    const connection = readDeviceConnection(root), id = connection.extensionId;
    const pageUrl = `chrome-extension://${id}/install.html`;
    const storage = memoryStorage(), connector = memoryIdentityStore();
    // Temporary ingress compatibility until S-simplify: explicit installer
    // re-pair intent needs no maintenance settlement.
    const ingressOptions: Partial<InstallationIngressOptions> = {pinReplacementSettled: async () => true};
    const urls: string[] = [], wire: string[] = [];
    const pages: ReturnType<typeof portPair>[] = [];
    let capability = '', ingress: InstallationIngress;
    const assertUnlocked = () => {
        if (lockDepth || fs.existsSync(path.join(root, '.extension-install-lock'))) throw new Error('locks held during exchange');
    };
    const options: PairingDriverOptions = {
        target,
        worker: {executable, verifyExecutable: async file => {
            assertUnlocked(); verificationCalls++;
            if (file !== executable || createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== workerHash) throw new Error('synthetic executable changed');
        }},
        configuration: {files: ({discovery}) => new Map([['connector-config.js', 'const SYNTHETIC = ' + JSON.stringify(discovery) + ';\n']])},
        openInstallationPage: async (url, signal) => {
            assertUnlocked(); urls.push(url);
            if (url !== pageUrl) throw new Error('unexpected page URL');
            const capabilityConfig = JSON.parse(fs.readFileSync(path.join(extension, installationCapabilityFile), 'utf8'));
            capability = capabilityConfig.capability;
            ingress = new InstallationIngress({extensionId: id, pageUrl, build: target.build, storage, identityStore: connector,
                readConfig: async name => fs.readFileSync(path.join(extension, name), 'utf8'), ...ingressOptions});
            const pair = portPair({id, url: pageUrl, origin: `chrome-extension://${id}`, frameId: 0, tab: {id: 7}});
            pages.push(pair); signal.addEventListener('abort', () => pair.page.disconnect(), {once: true});
            ingress.handleConnect(pair.worker);
            await runInstallationPage({runtime: {getURL: name => `chrome-extension://${id}/${name}`, connect: () => pair.page},
                fetch: async requested => {
                    urls.push(requested); const name = requested.split('/').pop()!;
                    if (name === installationCapabilityFile) throw new Error('page accessed capability');
                    return {ok: true, text: async () => fs.readFileSync(path.join(extension, name), 'utf8')};
                }, openSocket: url => {
                    urls.push(url);
                    const ws = new WebSocket(url, {origin: `chrome-extension://${id}`});
                    ws.on('message', data => wire.push(data.toString()));
                    const send = ws.send.bind(ws);
                    (ws as unknown as {send(data: string): void}).send = data => { wire.push(data); send(data); };
                    return ws as unknown as PageSocket;
                }, topLevel: true, status: () => {}});
        },
        verifyHandshake: async (discovery, signal) => {
            assertUnlocked();
            if (!connector.pin || discovery.installationId !== connector.pin.local.installationId) throw new Error('unpaired publication');
            if (!fs.existsSync(path.join(root, 'hotels-connector-v1.json')) || !fs.existsSync(path.join(extension, 'connector-config.js'))) throw new Error('handshake before publication');
            if (fs.existsSync(path.join(extension, installationCapabilityFile))) throw new Error('capability not cleaned');
            const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), emptyExecutor);
            // Stop ordinary dispatch while still allowing transport authentication.
            // The production maintenance/admission composition belongs to N10b.
            sessions.stop();
            const client = hello(), host = await createConnectorHost({discovery, token: connection.token, slot: 0, hello: client});
            const transport = new ConnectorTransport({enabled: true, discovery, token: connection.token}, sessions, storage,
                url => new WebSocket(url, {origin: `chrome-extension://${id}`}) as unknown as globalThis.WebSocket);
            try {
                await transport.wake();
                const observed = await host.ready(Date.now() + 10000, signal);
                const refused = await host.request(command({clientId: client.clientId, operationId: randomHex(), epoch: observed.epoch}, 'operation.open', {provider: 'hilton', purpose: 'search'}));
                if (refused.ok) throw new Error('ordinary admission before verification');
                return observed.hello;
            } finally { transport.stop(); await host.close(); }
        },
    };
    t.after(() => {
        for (const pair of pages) pair.page.disconnect();
        if (fs.existsSync(extension)) { fs.chmodSync(extension, 0o700); for (const file of fs.readdirSync(extension)) fs.chmodSync(path.join(extension, file), 0o600); }
        fs.rmSync(home, {recursive: true, force: true});
    });
    return {home, root, extension, workerDirectory, executable, invocations, storage, connector, ingressOptions, options, urls, wire, profileLock,
        get installer() { return installer; }, get capability() { return capability; }, get verificationCalls() { return verificationCalls; },
        run: () => pairAndPublishInstallation(installer, options),
        async upgrade(expectedInstallationId: string) {
            await installer.protect(); await installer.complete();
            installer = await ConnectorInstaller.begin({root, mode: 'upgrade', profileLock}, target);
            await installer.writeRelease(artifact); options.expectedInstallationId = expectedInstallationId;
        },
    };
}
