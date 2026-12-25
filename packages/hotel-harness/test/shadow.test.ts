// The shadow's own small parts: when it may start, what its grant changes, and the proof lines it writes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {installationInstances} from '../../browser-extension/src/installation-instance.mjs';
import type {PrimitiveGrant} from '../../browser-extension/src/primitives/client.js';
import {hiddenTabs} from '../../domain_api/tab-placement.js';
import {IhgTab, type IhgPage} from '../src/providers/ihg/primitive/session.js';
import {hiddenGrant, isShadow, shadowArguments, shadowStop} from '../src/shadow.js';

const {installed, test: testInstance} = installationInstances;
const search = ['search', '--source', 'ihg'];

test('outside the read a hidden operation\'s tabs are ordinary; in it they are emulated and never shown', async () => {
    const sent: unknown[] = [];
    let reading = false;
    const grant = hiddenGrant({id: 'grant-2', deadline: 1, epoch: 'epoch', onEvent: () => () => {},
        call: async (command: string, params: unknown) => { sent.push([command, params]); return {tab: 'tab-1'}; }} as unknown as PrimitiveGrant, 'ihg', () => reading);
    const create = {url: 'https://www.ihg.com/', placement: 'inactive-tab'} as const;
    await grant.call('tab.create', create);
    await grant.call('tab.present', {tab: 'tab-1'});
    reading = true;
    await grant.call('tab.create', create);
    await assert.rejects(grant.call('tab.present', {tab: 'tab-1'}), {code: 'unauthorized-action'});
    assert.deepEqual(sent, [['tab.create', create], ['tab.present', {tab: 'tab-1'}], ['tab.create', {...create, focus: 'emulated'}]]);
});

test('the test installation and --shadow start a shadow only together, and its proof tells the tabs\' whole life', async t => {
    const directory = path.resolve(import.meta.dirname, '../../../.dev', `shadow-${process.pid}`), file = path.join(directory, 'proof.jsonl');
    fs.mkdirSync(directory, {recursive: true}); t.after(() => fs.rmSync(directory, {recursive: true, force: true}));

    assert.deepEqual(shadowArguments({args: search, instance: installed}), search);
    assert.throws(() => shadowArguments({args: [...search, '--shadow', file], instance: installed}), {code: 'INVALID_INPUT'});
    assert.throws(() => shadowArguments({args: search, instance: testInstance}), {code: 'INVALID_INPUT'});
    assert.throws(() => shadowArguments({args: [...search, '--shadow'], instance: testInstance}), {code: 'INVALID_INPUT'});
    assert.equal(isShadow(), false);
    assert.equal(hiddenTabs('hilton'), false);
    assert.deepEqual(shadowArguments({args: ['search', '--shadow', file, '--source', 'ihg'], instance: testInstance}), search);
    assert.equal(isShadow(), true);
    assert.equal(hiddenTabs('hilton'), true);

    const sent: unknown[] = [], hidden = {created: 1, removed: 1, front: 0, presented: 0, detached: 0, replaced: 0, childFront: 0, complete: true};
    const grant = hiddenGrant({
        id: 'grant-1', deadline: 1, epoch: 'epoch', onEvent: () => () => {},
        call: async (command: string, params: unknown) => { sent.push([command, params]); if (sent.length === 2) throw new Error('no tab'); return {tab: 'tab-1'}; },
        close: async () => ({cleanup: 'confirmed', hidden}),
    } as unknown as PrimitiveGrant, 'ihg', () => true);
    const create = {url: 'https://www.ihg.com/', placement: 'inactive-tab'} as const;
    await grant.call('tab.create', create);
    await assert.rejects(grant.call('tab.create', create));
    await assert.rejects(grant.call('tab.present', {tab: 'tab-1'}), {code: 'unauthorized-action', effect: 'none'});
    await grant.call('tab.state', {tab: 'tab-1'});
    assert.deepEqual(sent, [['tab.create', {...create, focus: 'emulated'}], ['tab.create', {...create, focus: 'emulated'}], ['tab.state', {tab: 'tab-1'}]]);
    await grant.close();
    assert.equal((shadowStop(new Error('initial session'), true) as {code?: string}).code, 'SIGNED_OUT');
    const other = new Error('other');
    assert.equal(shadowStop(other, false), other);

    assert.deepEqual(fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)), [
        {event: 'grant-open', grant: 'grant-1'},
        {event: 'grant-close', grant: 'grant-1', cleanup: 'confirmed', requested: 1, hidden},
        {event: 'stopped', at: 'sign-in-or-verification'},
    ]);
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
