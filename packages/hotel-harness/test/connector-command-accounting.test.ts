import test from 'node:test';
import assert from 'node:assert/strict';
import {ConnectorError} from '../src/connector/client.js';
import {localFixture} from './fixtures/connector-operation.js';

/** B3-F: `LocalHotelOperation.commands` counts every connector command record the operation
 * may have used, before submission and whatever the outcome; it never refuses anything itself. */
const submitted = (events: string[]) => events.filter(name => !['connect', 'disconnect', 'cancel', 'finish'].includes(name)).length;

test('the command count starts with operation.open and counts each submitted call, failed or not', async t => {
    const f = await localFixture(t, 'marriott');
    f.hooks.event = async name => { if (name === 'tab.close') throw new ConnectorError('network-error'); };
    const op = await f.open();
    assert.equal(op.commands, 1);
    const created = await op.call('tab.create', {route: 'marriott.home', href: 'https://www.marriott.com/', intentId: 'a'.repeat(32)});
    assert.equal(op.commands, 2);
    await assert.rejects(op.call('tab.close', {tab: created.tab}), (error: unknown) => error instanceof ConnectorError && error.code === 'network-error');
    assert.equal(op.commands, 3);
    // Refused locally before any submission: no record can have been used.
    await assert.rejects(op.call('fetch.read', {document: {kind: 'document', id: 'b'.repeat(32)}, endpoint: 'marriott.session', input: {}, salt: 'c'.repeat(64)}), (error: unknown) => error instanceof ConnectorError && error.code === 'update-required');
    assert.equal(op.commands, 3);
    await op.waitForHuman(created.tab);
    assert.equal(op.commands, 4);
    // A resume takes no record; it is counted anyway.
    await op.reconnect();
    assert.equal(op.commands, 5);
    assert.ok(op.commands >= submitted(f.events));
    await op.close();
    assert.equal(op.commands, 5);
});
test('a call stopped by cancellation is still counted and keeps its cancellation code', async t => {
    const f = await localFixture(t, 'marriott'), controller = new AbortController();
    const op = await f.open({signal: controller.signal});
    controller.abort();
    await assert.rejects(op.call('tab.create', {route: 'marriott.home', href: 'https://www.marriott.com/', intentId: 'a'.repeat(32)}), (error: unknown) => error instanceof ConnectorError && error.code === 'cancelled');
    assert.equal(op.commands, 2);
    await op.close(true);
});
