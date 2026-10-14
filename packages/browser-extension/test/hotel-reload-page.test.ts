// The Hotels self-reload page (assets/hotel/reload.js) under a mocked chrome: one reload
// for the exact own URL with the on-disk build, none for any mismatch.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import {packageDirectory} from '../generate-hotel-primitives.mjs';

const source = fs.readFileSync(path.join(packageDirectory, 'assets/hotel/reload.js'), 'utf8');
const id = 'a'.repeat(32), build = 'b1'.repeat(32), other = 'c2'.repeat(32);
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

async function run(href: string, options: {disk?: string; ok?: boolean; framed?: boolean} = {}): Promise<number> {
    let reloads = 0;
    const window: Record<string, unknown> = {};
    window.top = options.framed ? {} : window;
    const context = vm.createContext({
        window, location: {href}, URL, URLSearchParams, AbortSignal,
        chrome: {runtime: {getURL: (name: string) => `chrome-extension://${id}/${name}`, reload: () => { reloads++; }}},
        fetch: async (url: string) => {
            assert.equal(url, `chrome-extension://${id}/worker.js`);
            return {ok: options.ok ?? true, text: async () => `const BUILD = ${JSON.stringify(options.disk ?? build)};`};
        },
    });
    vm.runInContext(source, context);
    await settle();
    return reloads;
}
const own = `chrome-extension://${id}/reload.html`;

test('reload.js reloads exactly once for the exact own URL when the disk build matches', async () => {
    assert.equal(await run(`${own}?build=${build}`), 1);
});

test('reload.js does nothing for any mismatch', async () => {
    assert.equal(await run(`${own}?build=${other}`), 0, 'different build on disk');
    assert.equal(await run(`${own}?build=${build}`, {ok: false}), 0, 'disk read fails');
    assert.equal(await run(`${own}?build=${build}`, {framed: true}), 0, 'framed');
    assert.equal(await run(`${own}`), 0, 'no build');
    assert.equal(await run(`${own}?build=${build}&x=1`), 0, 'extra key');
    assert.equal(await run(`${own}?version=1.0.0`), 0, 'wrong key');
    assert.equal(await run(`${own}?build=${build.toUpperCase()}`), 0, 'not lowercase hex');
    assert.equal(await run(`${own}?build=abc`), 0, 'not 64 hex');
    assert.equal(await run(`chrome-extension://${id}/other.html?build=${build}`), 0, 'other path');
    assert.equal(await run(`chrome-extension://${'d'.repeat(32)}/reload.html?build=${build}`), 0, 'other origin');
    assert.equal(await run(`https://example.com/reload.html?build=${build}`), 0, 'other scheme');
});
