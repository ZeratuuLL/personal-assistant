// A hidden read's small parts: what its grant changes and records, and IHG's first page without a tab.
import assert from 'node:assert/strict';
import test from 'node:test';
import type {PrimitiveGrant} from '../../browser-extension/src/primitives/client.js';
import {marks} from '../../password-extension/src/protocol.js';
import {hiddenGrant} from '../src/connector/hidden-grant.js';
import {traceSeams, type TraceRecord} from '../src/connector/trace.js';
import {IhgTab, type IhgPage} from '../src/providers/ihg/primitive/session.js';

const create = {url: 'https://www.ihg.com/', placement: 'inactive-tab'} as const;

test('outside the read a hidden operation\'s tabs are ordinary; in it they are emulated and never shown', async () => {
    const sent: unknown[] = [];
    let reading = false;
    const grant = hiddenGrant({id: 'grant-2', deadline: 1, epoch: 'epoch', onEvent: () => () => {},
        call: async (command: string, params: unknown) => { sent.push([command, params]); return {tab: 'tab-1'}; }} as unknown as PrimitiveGrant, 'ihg', () => reading);
    await grant.call('tab.create', create);
    await grant.call('tab.present', {tab: 'tab-1'});
    reading = true;
    await grant.call('tab.create', create);
    await assert.rejects(grant.call('tab.present', {tab: 'tab-1'}), {code: 'unauthorized-action', effect: 'none'});
    await grant.call('tab.state', {tab: 'tab-1'});
    assert.deepEqual(sent, [['tab.create', create], ['tab.present', {tab: 'tab-1'}], ['tab.create', {...create, focus: 'emulated'}], ['tab.state', {tab: 'tab-1'}]]);
});

test('a hidden tab\'s documents never take the password extension\'s tab mark, during the read or after it; an ordinary tab\'s do', async () => {
    const sent: unknown[] = [];
    let reading = false, made = 0;
    const grant = hiddenGrant({id: 'grant-3', deadline: 1, epoch: 'epoch', onEvent: () => () => {},
        call: async (command: string, params: unknown) => {
            if (command === 'tab.create') return {tab: `tab-${++made}`};
            if (command === 'document.bind') return {document: `document-${++made}`};
            sent.push(params);
            return {};
        }} as unknown as PrimitiveGrant, 'ihg', () => reading);
    const attribute = (name: string) => ({kind: 'attribute', name, value: 'a'}) as const;
    const act = (document: string, name: string) => ({document, node: 'node-1', action: attribute(name)});
    const batch = (document: string, name: string) => ({document, steps: [{op: 'find' as const, path: [{css: 'html'}], into: 'page'}, {op: 'act' as const, reg: 'page', action: attribute(name)}]});
    const refused = {code: 'unauthorized-action', effect: 'none'};
    const ordinary = (await grant.call('tab.create', create)).tab;
    reading = true;
    const hidden = (await grant.call('tab.create', create)).tab;
    const during = (await grant.call('document.bind', {tab: hidden})).document;
    await assert.rejects(grant.call('dom.act', act(during, marks.tab)), refused);
    reading = false;
    // Bound again after the read: a navigation, a detached debugger or a replaced tab leaves the tab's handle.
    const after = (await grant.call('document.bind', {tab: hidden})).document;
    for (const document of [during, after]) for (const name of ['data-pa-tab', 'DATA-PA-Tab']) {
        await assert.rejects(grant.call('dom.act', act(document, name)), refused);
        await assert.rejects(grant.call('dom.batch', batch(document, name)), refused);
    }
    assert.deepEqual(sent, []);
    const shown = (await grant.call('document.bind', {tab: ordinary})).document;
    const passed = [act(shown, marks.tab), batch(shown, marks.tab), act(after, 'data-pa-private'), batch(after, 'data-pa-private')] as const;
    await grant.call('dom.act', passed[0]); await grant.call('dom.batch', passed[1]);
    await grant.call('dom.act', passed[2]); await grant.call('dom.batch', passed[3]);
    assert.deepEqual(sent, passed);
});

test('a hidden grant\'s close returns the extension\'s summary and records it beside the creates that gave a tab', async t => {
    const records: TraceRecord[] = [], hidden = {created: 2, removed: 1, front: 0, presented: 0, detached: 0, replaced: 0, childFront: 0, complete: true};
    traceSeams.observe = record => { records.push(record); };
    t.after(() => { traceSeams.observe = undefined; });
    let creates = 0;
    const grant = hiddenGrant({id: 'grant-1', deadline: 1, epoch: 'epoch', onEvent: () => () => {},
        call: async () => { if (++creates === 2) throw new Error('no tab'); return {tab: 'tab-1'}; },
        close: async () => ({cleanup: 'confirmed', hidden})} as unknown as PrimitiveGrant, 'ihg', () => true);
    await grant.call('tab.create', create);
    await assert.rejects(grant.call('tab.create', create));
    assert.deepEqual(await grant.close(), {cleanup: 'confirmed', hidden});
    assert.deepEqual(records.map(({step, counts}) => ({step, counts})), [{step: 'hidden-tabs', counts: {requested: 1, 'cleanup-confirmed': 1,
        created: 2, removed: 1, front: 0, presented: 0, detached: 0, replaced: 0, 'child-front': 0, complete: 1}}]);
});

test('an IHG read without a tab opens one at its first page, reports it and navigates it after that', async () => {
    const sent: unknown[] = [], opened: string[] = [], session = {tab: '', opened: (tab: string) => opened.push(tab)};
    const page = {session, guard: {pause: async () => {}}, call: async (command: string, params: unknown) => {
        if (command === 'tab.state') return {pending: false, page: 'policy', status: 'complete'};
        if (command === 'document.bind') return {document: 'document-1', readyState: 'complete'};
        sent.push([command, params]);
        return {tab: 'tab-1'};
    }} as unknown as IhgPage;
    const tab = new IhgTab(session.tab), first = 'https://www.ihg.com/', second = 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search';
    assert.equal(await tab.open(page, first), 'document-1');
    await tab.open(page, second);
    assert.deepEqual(sent, [['tab.create', {url: first, placement: 'inactive-tab'}], ['tab.navigate', {tab: 'tab-1', url: second}]]);
    assert.deepEqual([session.tab, opened], ['tab-1', ['tab-1']]);
});
