// The shadow's own small parts: when it may start, what its grant changes, and the proof lines it writes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {installationInstances} from '../../browser-extension/src/installation-instance.mjs';
import type {PrimitiveGrant} from '../../browser-extension/src/primitives/client.js';
import {hiddenTabs} from '../../domain_api/tab-placement.js';
import {hiddenGrant, isShadow, shadowArguments, shadowStop} from '../src/shadow.js';

const {installed, test: testInstance} = installationInstances;
const search = ['search', '--source', 'ihg'];

test('the test installation and --shadow start a shadow only together, and its proof tells the tabs\' whole life', async t => {
    const directory = path.resolve(import.meta.dirname, '../../../.dev', `shadow-${process.pid}`), file = path.join(directory, 'proof.jsonl');
    fs.mkdirSync(directory, {recursive: true}); t.after(() => fs.rmSync(directory, {recursive: true, force: true}));

    assert.deepEqual(shadowArguments({args: search, instance: installed}), search);
    assert.throws(() => shadowArguments({args: [...search, '--shadow', file], instance: installed}), {code: 'INVALID_INPUT'});
    assert.throws(() => shadowArguments({args: search, instance: testInstance}), {code: 'INVALID_INPUT'});
    assert.throws(() => shadowArguments({args: [...search, '--shadow'], instance: testInstance}), {code: 'INVALID_INPUT'});
    assert.equal(isShadow(), false);
    assert.equal(hiddenTabs('ihg'), false);
    assert.deepEqual(shadowArguments({args: ['search', '--shadow', file, '--source', 'ihg'], instance: testInstance}), search);
    assert.equal(isShadow(), true);
    assert.equal(hiddenTabs('ihg'), true);

    const sent: unknown[] = [], hidden = {created: 1, removed: 1, front: 0, presented: 0, detached: 0, replaced: 0, childFront: 0, complete: true};
    const grant = hiddenGrant({
        id: 'grant-1', deadline: 1, epoch: 'epoch', onEvent: () => () => {},
        call: async (command: string, params: unknown) => { sent.push([command, params]); if (sent.length === 2) throw new Error('no tab'); return {tab: 'tab-1'}; },
        close: async () => ({cleanup: 'confirmed', hidden}),
    } as unknown as PrimitiveGrant, 'ihg');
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
