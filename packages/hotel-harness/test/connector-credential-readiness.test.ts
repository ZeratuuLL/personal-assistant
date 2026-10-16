// L-ready review finding 2: the shared credential document (no provider override) is the
// sign-in tab only once Chrome reports it complete. Marriott's identity-401 proof can leave
// a cached sign-in tab that was never waited on; its still-loading, DOM-interactive page
// must not become the document the credential channel fills and submits.
// Synthetic Chrome and the composed executor only (Rule 11).
import test from 'node:test';
import assert from 'node:assert/strict';
import {chromeMock} from '../../browser-extension/test/fixtures/hotel-connector-runtime.js';
import {bundledPrimitiveInjections} from '../../browser-extension/test/fixtures/hotel-primitives.js';
import {HotelTabLifecycle} from '../../browser-extension/src/hotel/tab-lifecycle.js';
import {ComposedExecutor} from '../../browser-extension/src/hotel/connector/runtime/executor.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {MarriottAccountDriver} from '../src/providers/marriott/connector-account.js';
import {marriottTiming} from '../src/providers/marriott/connector-browser.js';
import {credentialDocument} from '../src/providers/connector-run.js';

const login = 'https://www.marriott.com/sign-in.mi';
const html = '<form action="/sign-in.mi"><input type="text"><input type="password"><button type="submit">Sign In</button></form>';

test('a cached Marriott sign-in tab that is still loading is not a credential document until Chrome reports it complete', async t => {
    const chrome = chromeMock({extensionId: 'a'.repeat(32), heldLoading: url => url === login, pages: () => html});
    const lifecycle = new HotelTabLifecycle(chrome.api as any, 'b'.repeat(64), bundledPrimitiveInjections.probes.pin);
    await lifecycle.ledger.ready;
    const executor = new ComposedExecutor(chrome.api, lifecycle, bundledPrimitiveInjections);
    const owner = {clientId: randomHex(), operationId: randomHex(), epoch: randomHex()};
    const context = {owner, provider: 'marriott', deadline: Date.now() + 60000, signal: new AbortController().signal, bindHandle() {}, capture() {}, retainPrivateBytes() {}, releaseCaptures() {}, async report429() {}};
    t.after(async () => { await executor.settle(owner, Date.now() + 5000); lifecycle.dispose(); chrome.dispose(); });
    let limit = context.deadline;
    const call = (method: string, params: unknown) => executor.execute({protocol: 1, requestId: randomHex(), owner, method, params, deadline: limit} as any, {...context, deadline: limit} as any) as Promise<any>;
    chrome.onPage(id => { chrome.documents.get(id)!.dom.window.fetch = (async () => new Response('{}', {status: 401, headers: {'content-type': 'application/json'}})) as any; });
    const op = {call, check() {}, reference: {owner}, deadline: context.deadline, signal: context.signal};
    const driver = new MarriottAccountDriver({...marriottTiming, settleMs: 3000, pollMs: 10, accountGapMs: 1});
    const proof = await driver.prove(op as any, 'a'.repeat(64));
    assert.equal(proof.status, 'signed-out'); assert.equal(driver.reason, 'identity-401');
    const tab = await driver.humanTab(op as any);
    const id = [...chrome.tabs.values()].find(entry => entry.url === login)!.id!;
    assert.equal(chrome.tabs.get(id)!.status, 'loading', 'the cached sign-in tab never completed');
    assert.equal((await call('tab.state', {tab})).ready, 'interactive', 'its DOM is interactive');
    limit = Date.now() + 500;
    await assert.rejects(credentialDocument(op as any, async () => tab), {code: 'timeout'}, 'no credential document while Chrome reports loading');
    limit = context.deadline;
    chrome.finishLoading(id);
    const document = await credentialDocument(op as any, async () => tab);
    assert.equal(document.kind, 'document');
});
