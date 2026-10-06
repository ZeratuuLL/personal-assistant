import type { OwnedHotelTabs } from '../src/hotel/owned-tabs.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { serializeHotelPage } from './fixtures/hotel-page.js';
import { MarriottTabAdapter } from '../src/hotel/providers/marriott/tab-adapter.js';
import { waitForMarriottRoomDocument } from '../src/hotel/providers/marriott/room-search.js';
import type { HotelBrowserApi } from '../src/hotel/runtime.js';

const source = serializeHotelPage(new URL('../src/hotel/providers/marriott/tab-adapter.ts', import.meta.url), 'hotelEntryDocument');
assert.doesNotMatch(source, /__name|kernel\./);
const pin = {documentId: 'room', href: 'https://www.marriott.com/reservation/rateListMenu.mi'};

function fixture() {
    let state = 'interactive';
    let documentId = pin.documentId;
    let href = pin.href;
    let pendingUrl: string | undefined;
    let reads = 0;
    const api = {
        tabs: {get: async () => ({url: href, pendingUrl})},
        scripting: {executeScript: async (options: any) => {
            reads++;
            const context = vm.createContext({location: {origin: 'https://www.marriott.com'}, document: {readyState: state}});
            const fn = vm.runInContext(`(${source})`, context);
            return [{documentId, result: fn(...options.args)}];
        }},
    } as unknown as HotelBrowserApi;
    const controller = new AbortController();
    const adapter = new MarriottTabAdapter(api, controller.signal, {
        check: () => { if (controller.signal.aborted) throw Error('unexpected cancellation'); },
        owns: (id:number) => id === 7,
        inject: (options:any) => api.scripting.executeScript(options),
        closing: false,
    } as unknown as OwnedHotelTabs);
    return {
        adapter, controller, reads: () => reads,
        complete: () => { state = 'complete'; },
        replace: () => { documentId = 'replacement'; },
        navigate: () => { pendingUrl = pin.href; },
        changeHref: () => { href += '?changed=1'; },
    };
}

test('serialized Marriott document readiness keeps interactive forms usable but waits for complete rooms', async () => {
    const f = fixture();
    assert.deepEqual(await f.adapter.marriottDestinationDocument(7, pin), pin);
    assert.equal(await f.adapter.marriottDestinationDocument(7, pin, 'final-pin', undefined, undefined, undefined, 'complete'), null);
    f.complete();
    assert.deepEqual(await waitForMarriottRoomDocument(f.adapter, 7, pin, Date.now() + 1000, f.controller.signal), pin);
});

test('room readiness waits are bounded and retry only the same verified document', async t => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1000});
    const f = fixture();
    const waiting = waitForMarriottRoomDocument(f.adapter, 7, pin, Date.now() + 5000, f.controller.signal);
    await new Promise(resolve => setImmediate(resolve));
    f.complete();
    t.mock.timers.tick(250);
    assert.deepEqual(await waiting, pin);
    assert.equal(f.reads(), 2);
    const never = fixture();
    const timeout = waitForMarriottRoomDocument(never.adapter, 7, pin, Date.now() + 100, never.controller.signal);
    const rejected = assert.rejects(timeout, {reason: 'timeout'});
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(100);
    await rejected;
    assert.equal(never.reads(), 1);
});

test('room readiness refuses document replacement, URL changes and pending navigation without rediscovery', async () => {
    for (const change of ['replace', 'changeHref', 'navigate'] as const) {
        const f = fixture();
        f[change]();
        await assert.rejects(waitForMarriottRoomDocument(f.adapter, 7, pin, Date.now() + 1000, f.controller.signal), {reason: 'site-changed'});
        assert.ok(f.reads() <= 1);
    }
});
