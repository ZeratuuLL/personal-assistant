import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture} from './fixtures/hotel-primitives.js';

// A rejected document release counts as released only on positive evidence:
// the tab shows another document, or the tab is confirmed missing.
async function released(mode: 'temporary' | 'slow' | 'navigated' | 'closed') {
    const f = primitiveFixture();
    await f.pin();
    const run = f.api.scripting.executeScript.bind(f.api.scripting);
    let failing = true;
    const stale = () => new Error("No document with id 'chrome-document-one' in tab with id 5.");
    f.api.scripting.executeScript = (async (script: any) => {
        if (failing && script.target.documentIds) { if (mode === 'slow') await new Promise(r => setTimeout(r, 120)); throw stale(); }
        if (failing && script.target.frameIds && (mode === 'temporary' || mode === 'closed')) throw new Error('temporary scripting failure');
        return run(script);
    }) as any;
    const tabs = f.api.tabs.get.bind(f.api.tabs);
    f.api.tabs.get = (async (id: number) => {
        if (failing && mode === 'closed') throw new Error(`No tab with id: ${id}.`);
        if (failing && mode === 'temporary') throw new Error('temporary tabs failure');
        return (tabs as any)();
    }) as any;
    if (mode === 'navigated') f.replaceDocument();
    const size = () => (f.win as any).__hotelConnectorDocumentsV1.size as number;
    const first = await f.primitive.settle(f.context.owner, Date.now() + (mode === 'slow' ? 60 : 1000));
    return {f, first, size, retry: async () => { failing = false; return f.primitive.settle(f.context.owner, Date.now() + 1000); }};
}

test('temporary errors on both release checks leave cleanup unconfirmed with the pin retained, and a retry releases it', async () => {
    const r = await released('temporary');
    try { assert.equal(r.first, false); assert.equal(r.size(), 1); assert.equal(await r.retry(), true); assert.equal(r.size(), 0); } finally { r.f.close(); }
});
test('a release crossing its deadline while the tab still exists stays unconfirmed', async () => {
    const r = await released('slow');
    try { assert.equal(r.first, false); assert.equal(r.size(), 1); assert.equal(await r.retry(), true); assert.equal(r.size(), 0); } finally { r.f.close(); }
});
test('a tab that navigated to another document counts as released', async () => {
    const r = await released('navigated');
    try { assert.equal(r.first, true); } finally { r.f.close(); }
});
test('a confirmed closed tab counts as released', async () => {
    const r = await released('closed');
    try { assert.equal(r.first, true); } finally { r.f.close(); }
});
