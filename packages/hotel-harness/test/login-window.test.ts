// The human sign-in window through the layer command path (`runLayer`), with IHG's production reader
// and driver, the real operation and recovery policy, a connector double over the IHG page model and a
// simulated clock. No real wait, browser, account or provider is involved.
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {ConnectorError} from '../src/connector/client.js';
import {pageSeams} from '../src/connector/page-budget.js';
import {runLayer} from '../src/layers/dispatch.js';
import type {LayerReader} from '../src/layers/reader.js';
import {renderLayer} from '../src/layers/render.js';
import {ihgLayers} from '../src/providers/ihg/layers.js';
import {localFixture} from './fixtures/connector-operation.js';
import {IhgFixtureOperation} from './fixtures/ihg-connector.js';

const S = 'Human login is still needed. This attempt timed out after 10 minutes. Make sure the person is available to sign in before calling this tool again.';
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

test('a sign-in that never completes ends as LOGIN_TIMEOUT 600 s after the prompt, even late in the operation, with one prompt and no retry', async t => {
    // One simulated clock: Date, setTimeout and the page clock (wall and monotonic alike) all read it, and
    // no real time is measured. Outside the prompt it moves one millisecond per event-loop turn, so the
    // command's own pauses and the page model's timers end after as many turns as their milliseconds,
    // whatever the host's speed. At the prompt it stands still and only the test's steps below move it.
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: Date.now()});
    const realPageClock = pageSeams.clock;
    pageSeams.clock = {wall: () => Date.now(), mono: () => Date.now()};
    t.after(() => { pageSeams.clock = realPageClock; });
    let held = false, stopped = false;
    const pump = () => { if (stopped) return; if (!held) t.mock.timers.tick(1); setImmediate(pump); };
    setImmediate(pump); t.after(() => { stopped = true; });

    const f = await localFixture(t, 'ihg'), pages = new IhgFixtureOperation({account: 'signed-out'});
    t.after(() => pages.close());
    const calls: {method: string; at: number}[] = [], notices: string[] = [], cancelled: number[] = [];
    let operations = 0, promptedAt = 0, endedAt = 0, waitingAt599 = false;
    const connect = async (options: {hello: {clientId: string}}) => {
        const reference = {owner: {clientId: options.hello.clientId, operationId: randomHex(), epoch: randomHex()}, resumeProof: 'f'.repeat(64), deadline: 0};
        const mine = new Set<string>(), operation = ++operations;
        return {
            async open(params: {durationMs: number}) {
                pages.beginOperation(); reference.deadline = Date.now() + params.durationMs;
                // The authentication operation's earlier work: the prompt comes 25 simulated minutes in.
                if (operation === 2) t.mock.timers.tick(25 * 60000);
                return reference;
            },
            async call(_reference: unknown, method: string, params: any, callOptions: any) {
                calls.push({method, at: Date.now()});
                if (params?.tab && !mine.has(params.tab.id)) throw new ConnectorError('ownership-mismatch');
                if (method === 'human.wait') {
                    held = true; promptedAt = Date.now();
                    assert.deepEqual([params.durationMs, callOptions.timeoutMs], [600000, 600000]);
                    await turn();
                    t.mock.timers.tick(599000); for (let i = 0; i < 20; i++) await turn();
                    waitingAt599 = cancelled.length === 0;
                    t.mock.timers.tick(1000); endedAt = Date.now(); held = false;
                    return new Promise(() => {}); // the person is still on the page: the connector never answers
                }
                const result: any = await (pages.call as any)(method, params, callOptions);
                if ((method === 'tab.create' || method === 'tab.adopt') && result?.tab?.id) mine.add(result.tab.id);
                return result;
            },
            async cancel() { if (operation === 2) cancelled.push(Date.now()); return {cancelled: true, effects: 'none', cleanup: 'complete'}; },
            async finish() { return {closed: true, cleanup: 'complete'}; },
            async close() {},
        } as any;
    };
    const connector = {assertWorker: () => undefined, sessions: f.sessions, connect, credentials: async () => ({invoke: async () => 'not-enrolled' as const, receipts: {consume: async () => 'submitted'} as never})};
    const reader = {points: (input: any, context: any) => ihgLayers.points!(input, {...context, connector, onHumanLogin: (message: string) => notices.push(message)})} as unknown as LayerReader;
    const sections = await runLayer({command: 'points', targets: [{source: 'ihg', profile: f.profile}], queries: []} as never, {sessions: f.sessions, readers: () => reader});

    assert.deepEqual([sections[0]!.failure?.code, sections[0]!.failure?.message, sections[0]!.parts.length], ['LOGIN_TIMEOUT', S, 0]);
    assert.equal(renderLayer('points', sections).split('LOGIN_TIMEOUT: ' + S).length - 1, 1);
    assert.equal(waitingAt599, true, 'still waiting 599 s after the prompt, past the operation\'s 30 minutes of working time');
    assert.equal(endedAt - promptedAt, 600000);
    // One prompt, then nothing further: no later connector call, no second operation, the authentication operation cancelled.
    assert.equal(notices.length, 1); assert.equal(operations, 2); assert.equal(cancelled.length, 1);
    assert.deepEqual(calls.filter(call => call.at >= endedAt && call.method !== 'human.wait'), []);
});

test('a wait that completes before the sign-in is done: the in-place proof navigates nothing, and the next wait carries the same end', async t => {
    // The same simulated clock, moving one millisecond per event-loop turn.
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: Date.now()});
    const realPageClock = pageSeams.clock;
    pageSeams.clock = {wall: () => Date.now(), mono: () => Date.now()};
    t.after(() => { pageSeams.clock = realPageClock; });
    let stopped = false;
    const pump = () => { if (stopped) return; t.mock.timers.tick(1); setImmediate(pump); };
    setImmediate(pump); t.after(() => { stopped = true; });

    const f = await localFixture(t, 'ihg'), pages = new IhgFixtureOperation({account: 'signed-out'});
    t.after(() => pages.close());
    const calls: string[] = [], notices: string[] = [], waits: {deadline: number; at: number}[] = [];
    // The lifecycle's completion contract: a wait completes only after the tab's URL left the page it
    // presented and a registered provider page then completed. Here the person's sign-in attempt leaves
    // the account page and lands back on it as a new document (site navigation, not the driver's).
    const departAndReturn = async (tab: unknown) => {
        await (pages.call as any)('tab.navigate', {tab, href: 'https://www.ihg.com/hotels/us/en/sign-in'});
        await (pages.call as any)('tab.navigate', {tab, route: 'ihg.home', href: 'https://www.ihg.com/hotels/us/en/reservation'});
    };
    const connect = async (options: {hello: {clientId: string}}) => {
        const reference = {owner: {clientId: options.hello.clientId, operationId: randomHex(), epoch: randomHex()}, resumeProof: 'f'.repeat(64), deadline: 0};
        const mine = new Set<string>();
        return {
            async open(params: {durationMs: number}) { pages.beginOperation(); reference.deadline = Date.now() + params.durationMs; return reference; },
            async call(request: {deadline: number}, method: string, params: any, callOptions: any) {
                calls.push(method);
                if (params?.tab && !mine.has(params.tab.id)) throw new ConnectorError('ownership-mismatch');
                if (method === 'human.wait') {
                    waits.push({deadline: request.deadline, at: calls.length - 1});
                    // The first attempt lands back signed out; during the second the person signs in. Each
                    // wait completes only after its departure and the completed landing.
                    if (waits.length === 2) pages.signInNow();
                    await departAndReturn(params.tab);
                    return {ended: 'completed'};
                }
                const result: any = await (pages.call as any)(method, params, callOptions);
                if ((method === 'tab.create' || method === 'tab.adopt') && result?.tab?.id) mine.add(result.tab.id);
                return result;
            },
            async cancel() { return {cancelled: true, effects: 'none', cleanup: 'complete'}; },
            async finish() { return {closed: true, cleanup: 'complete'}; },
            async close() {},
        } as any;
    };
    const connector = {assertWorker: () => undefined, sessions: f.sessions, connect, credentials: async () => ({invoke: async () => 'not-enrolled' as const, receipts: {consume: async () => 'submitted'} as never})};
    const reader = {points: (input: any, context: any) => ihgLayers.points!(input, {...context, connector, onHumanLogin: (message: string) => notices.push(message)})} as unknown as LayerReader;
    const sections = await runLayer({command: 'points', targets: [{source: 'ihg', profile: f.profile}], queries: []} as never, {sessions: f.sessions, readers: () => reader});

    assert.equal(sections[0]!.failure, undefined);
    assert.equal(notices.length, 1); assert.equal(waits.length, 2);
    assert.equal(waits[0]!.deadline, waits[1]!.deadline, 'one fixed window end');
    const between = calls.slice(waits[0]!.at + 1, waits[1]!.at);
    assert.ok(between.includes('sdk.read'), 'an in-place proof read the page between the waits');
    assert.deepEqual(between.filter(method => /navigate|create|adopt|click|close/.test(method)), [], 'nothing navigated, created or clicked away from the live page');
});
