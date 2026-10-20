// Contract 4b: credential preparation is provider evidence, never route readiness and never Chrome
// complete. Without a provider `credentialDocument` there is no credential document at all. Marriott's
// identity-401 proof can leave a cached sign-in tab that was never waited on: while Chrome still
// reports it loading, its interactive document becomes the credential document only through the
// provider's own stable single-form evidence. Synthetic Chrome and the composed executor only (Rule 11).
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

test('without a provider credential document there is no saved credential document: route readiness is not preparation', async () => {
    let opened = 0;
    await assert.rejects(credentialDocument({} as any, async () => { opened++; return {kind: 'tab', id: randomHex()} as any; }), {code: 'CREDENTIAL_RECOVERY_UNAVAILABLE'});
    assert.equal(opened, 0, 'no sign-in tab is prepared for it');
});
test('a cached Marriott sign-in tab that Chrome still reports loading becomes the credential document from its stable interactive form', async t => {
    const chrome = chromeMock({extensionId: 'a'.repeat(32), heldLoading: url => url === login, pages: () => html});
    const lifecycle = new HotelTabLifecycle(chrome.api as any, 'b'.repeat(64), bundledPrimitiveInjections.probes.pin);
    await lifecycle.ledger.ready;
    const executor = new ComposedExecutor(chrome.api, lifecycle, bundledPrimitiveInjections);
    const owner = {clientId: randomHex(), operationId: randomHex(), epoch: randomHex()};
    const context = {owner, provider: 'marriott', deadline: Date.now() + 60000, signal: new AbortController().signal, bindHandle() {}, capture() {}, retainPrivateBytes() {}, releaseCaptures() {}, async report429() {}};
    t.after(async () => { await executor.settle(owner, Date.now() + 5000); lifecycle.dispose(); chrome.dispose(); });
    const call = (method: string, params: unknown, options: {end?: number} = {}) => executor.execute({protocol: 1, requestId: randomHex(), owner, method, params, deadline: Math.min(options.end ?? Infinity, context.deadline)} as any, {...context, deadline: Math.min(options.end ?? Infinity, context.deadline)} as any) as Promise<any>;
    chrome.onPage(id => { chrome.documents.get(id)!.dom.window.fetch = (async () => new Response('{}', {status: 401, headers: {'content-type': 'application/json'}})) as any; });
    const op = {call, check() {}, reference: {owner}, deadline: context.deadline, signal: context.signal};
    const driver = new MarriottAccountDriver({...marriottTiming, pollMs: 10, accountGapMs: 1});
    const proof = await driver.prove(op as any, 'a'.repeat(64));
    // The interactive sign-in document now also supplies D1's paired form evidence (no Chrome complete).
    assert.equal(proof.status, 'signed-out'); assert.equal(driver.reason, 'page-login');
    const tab = await driver.humanTab(op as any);
    const id = [...chrome.tabs.values()].find(entry => entry.url === login)!.id!;
    assert.equal(chrome.tabs.get(id)!.status, 'loading', 'the cached sign-in tab never completed');
    assert.equal((await call('tab.state', {tab})).ready, 'interactive', 'its DOM is interactive');
    const document = await credentialDocument(op as any, async () => tab, driver.credentialDocument.bind(driver));
    assert.equal(document.kind, 'document');
    assert.equal(chrome.tabs.get(id)!.status, 'loading', 'no Chrome complete was required');
});
