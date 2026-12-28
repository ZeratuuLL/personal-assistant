/** The service worker: one connection per site to local code (`protocol.ts`), and one channel, one
 * pairing and one store for all of them. It decides nothing; it checks and carries out requests.
 *
 * Chrome stops it when idle. The page in `wake/` stays, and says once a second which sites have a
 * listener; that starts the service worker, or keeps it running while a connection is in use. */
import {Filler, Refusal, type FillChrome} from './fill.js';
import {Pairing, pairedWith} from './pairing.js';
import {address, connection, connectionFile, frameRequest, messageLimit, newHello, pairingFile, pairRequest, prepareRequest, proveExtension, reloadRequest, sources, type Exchange, type Reply, type Source} from './protocol.js';
import {ChannelError, SealedChannel, id, shape} from './sealed.js';
import {passwordStore, type StorageArea} from './store.js';

interface Event<A extends unknown[]> {addListener(listener: (...args: A) => void): void}
declare const chrome: FillChrome & {
    runtime: {id: string; getURL(path: string): string; reload(): void; onInstalled: Event<[]>; onStartup: Event<[]>; onMessage: Event<[unknown, {id?: string}]>};
    storage: {local: StorageArea & {setAccessLevel(options: {accessLevel: 'TRUSTED_CONTEXTS'}): Promise<void>}};
    alarms: {create(name: string, options: {periodInMinutes: number}): Promise<void>; onAlarm: Event<[]>};
    offscreen: {createDocument(options: {url: string; reasons: ['WORKERS']; justification: string}): Promise<void>};
};
/** Replaced by the build with the digest of the built files. */
declare const passwordExtensionBuild: string;

/** A file the installer put into the extension folder, as it is on disk now. */
const folderFile = async (name: string): Promise<unknown> => (await fetch(chrome.runtime.getURL(name), {cache: 'no-store'})).json();
// The signing key is stored here, and by default code injected into a page could read it.
void chrome.storage.local.setAccessLevel({accessLevel: 'TRUSTED_CONTEXTS'});
const store = passwordStore(chrome.storage.local), channel = new SealedChannel(store), filler = new Filler(chrome, store);
const pairing = new Pairing({store, extensionId: chrome.runtime.id, build: passwordExtensionBuild, authority: () => folderFile(pairingFile).catch(() => undefined)});

// ---------- requests ----------
async function perform(source: Source, message: unknown): Promise<Exchange[keyof Exchange]['result']> {
    if (prepareRequest(message)) return filler.prepare(source, message);
    if (frameRequest(message)) return channel.handle(message.frame, {source, fill: request => filler.fill(source, request)});
    if (pairRequest(message)) return (message.message as {kind?: unknown} | null)?.kind === 'pairing-state' ? {kind: 'pairing-state', pin: await pairedWith(store) ?? null} : pairing.handle(message.message);
    // Everything is dropped by the restart, so the answer leaves first.
    if (reloadRequest(message)) { setTimeout(() => chrome.runtime.reload(), 200); return true; }
    throw new ChannelError('invalid-input');
}
async function answer(source: Source, message: {id: string}): Promise<Reply> {
    const head = {type: 'reply', id: message.id} as const;
    try { return {...head, ok: true, result: await perform(source, message)}; }
    catch (error) { return {...head, ok: false, code: error instanceof Refusal || error instanceof ChannelError ? error.code : 'internal-error'}; }
}

// ---------- connections ----------
const dialled = new Set<Source>();
/** Resolves when the connection has ended. */
async function connect(source: Source): Promise<void> {
    const {token, ports} = await folderFile(connectionFile).then(value => { if (!connection(value)) throw new Error('connection file'); return value; });
    const socket = new WebSocket(address(ports[source])), hello = newHello(source, passwordExtensionBuild);
    const send = (message: object) => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); };
    let asked = false, proven = false;
    socket.onopen = () => send(hello);
    socket.onmessage = async ({data}) => {
        let message: unknown;
        try { message = typeof data === 'string' && data.length <= messageLimit ? JSON.parse(data) : undefined; } catch { /* closed below */ }
        if (!asked) {
            asked = true;
            const proof = await proveExtension(token, hello, message);
            if (proof) { proven = true; send(proof); return; }
        } else if (proven && id((message as {id?: unknown} | undefined)?.id)) { send(await answer(source, message as {id: string})); return; }
        socket.close();
    };
    await new Promise(resolve => { socket.onclose = resolve; });
}
const isWake = shape({listening: (value): value is Source => (sources as unknown[]).includes(value)});
chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.id !== chrome.runtime.id || !isWake(message) || dialled.has(message.listening)) return;
    const source = message.listening;
    dialled.add(source);
    void connect(source).catch(() => {}).finally(() => dialled.delete(source));
});

// ---------- waking ----------
/** Refused by Chrome while the page is open, which is the usual case. */
const watch = () => { void chrome.offscreen.createDocument({url: 'wake.html', reasons: ['WORKERS'], justification: 'Notices when the Personal Assistant on this Mac is waiting for a sign-in, without opening a tab.'}).catch(() => {}); };
// The listeners let Chrome start this file, which already opens the page. The alarm is for a page that
// was lost; as often as the idle limit of 30 seconds it would keep the service worker running for good.
chrome.runtime.onInstalled.addListener(watch);
chrome.runtime.onStartup.addListener(watch);
chrome.alarms.onAlarm.addListener(watch);
void chrome.alarms.create('watch', {periodInMinutes: 5});
watch();
