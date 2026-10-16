// B3-I: the IHG engine releases each private observation after its last local consumer
// (merged.md, B3-I release table): configuration polls after classification, root
// destinations after selection, the redirect result once the navigation settled, the
// results destinations once the catalog continuation settled, the catalog after its
// continuity check and parsing, each offers response after its projection, and account
// reads after classification except the authenticated candidate. Live captures stay a small
// constant over more than 64 reads without raising the 64-capture or 8 MiB budget. Pages,
// injections and projections are the real HotelPrimitives (the shared fixture is read only:
// releases are routed here, to the page that captured the result).
import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {bounds} from '../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import type {IhgPriceRequest} from '../../browser-extension/src/hotel/providers/ihg/protocol.js';
import {IhgAccountDriver, ihgAccountMethods} from '../src/providers/ihg/connector-account.js';
import {ihgSearchMethods, searchIhgPrices} from '../src/providers/ihg/connector-search.js';
import {IhgFixtureOperation, offersPayload, resolvedLabel, salt, uid, type Scenario} from './fixtures/ihg-connector.js';

const request = (change: Partial<IhgPriceRequest> = {}): IhgPriceRequest =>
    ({source: 'ihg', profile: 'synthetic', action: 'search-prices-v2', expected: {salt, identityDigest: 'c'.repeat(64)}, query: {destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2, currency: 'USD', payments: ['cash']}, maxDistanceKm: 48.28032, name: null, brand: null, ...change});
const quick = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, Math.min(ms, 5)));
const hotels = (count: number) => Array.from({length: count}, (_, i) => ({code: 'H' + String(i).padStart(4, '0'), km: 1 + i / 100}));
/** The page configuration appears only after a delay on every page: several pending polls per document. */
const slowConfiguration = (delayMs: number) => (win: any) => { const data = win.IHG_Page; delete win.IHG_Page; win.setTimeout(() => { win.IHG_Page = data; }, delayMs); };
type Hook = (method: string, params: any, options: any, op: Tracked) => Promise<unknown> | unknown;
const sourceOf = (params: any) => params.operation ?? params.endpoint;

/** The fixture operation as one connector operation's capture budget sees it: every private
 * result handed out and released, the live set and its peak, and the session's 64-capture
 * refusal. A release goes to the page HotelPrimitives that captured the result. */
class Tracked extends IhgFixtureOperation {
    hook?: Hook;
    readonly handed: {id: string; source: string}[] = [];
    readonly released: string[] = [];
    readonly order: string[] = [];
    readonly live = new Set<string>();
    peak = 0;
    exhausted = 0;
    private readonly pages = new Map<string, any>();
    constructor(scenario: Scenario = {}) { super(scenario); }
    async forward(method: string, params: any, options: any = {}): Promise<any> {
        if (method === 'private.release') {
            const page = this.pages.get(params.result.id);
            assert.ok(page, 'released result was captured by a fixture page');
            page.context.releaseCaptures ??= () => {};
            this.calls.push({method, params});
            const result = await page.execute(method, params, options.timeoutMs);
            this.released.push(params.result.id); this.live.delete(params.result.id); this.order.push('release:' + this.handed.find(h => h.id === params.result.id)?.source);
            return result;
        }
        const read = method === 'sdk.read' || method === 'fetch.read';
        if (read && this.live.size >= bounds.privateResultsPerOperation) { this.exhausted++; throw new ConnectorError('buffer-exhausted'); }
        const result: any = await super.call(method as never, params as never, options);
        if (read) {
            this.pages.set(result.result.id, (this as any).byDocument.get(params.document.id));
            this.handed.push({id: result.result.id, source: sourceOf(params)}); this.live.add(result.result.id); this.peak = Math.max(this.peak, this.live.size);
            this.order.push('read:' + sourceOf(params));
        }
        return result;
    }
    override async call(method: any, params: any, options: any = {}): Promise<any> {
        const answered = await this.hook?.(method, params, options, this);
        if (answered !== undefined) return answered;
        return this.forward(method, params, options);
    }
    reads() { return this.handed.length; }
    unreleased() { return this.handed.filter(h => !this.released.includes(h.id)); }
}
async function search(op: Tracked, req = request(), options: Record<string, unknown> = {}) {
    try { return await searchIhgPrices(op, req, {pause: (ms: number) => quick(ms), configWaitMs: 2000, ...options}); } finally { op.close(); }
}

test('the search and account drivers require the release method', () => {
    assert.ok(ihgSearchMethods.includes('private.release'));
    assert.ok(ihgAccountMethods.includes('private.release'));
});

test('initial proof, slow root and results configuration, 120 offers on one results document and the final proof keep a small constant of live captures', async () => {
    const op = new Tracked({hotels: hotels(120), configure: slowConfiguration(300)});
    op.snapshot = {binding: {identityDigest: createHash('sha256').update(salt + '\0' + uid).digest('hex')}};
    const driver = new IhgAccountDriver({pause: (ms, _signal) => quick(ms)});
    try {
        const first = await driver.prove(op, salt);
        assert.equal(first.status, 'authenticated');
        const raw = await searchIhgPrices(op, request(), {pause: (ms: number) => quick(ms), configWaitMs: 2000});
        assert.equal(raw.status, 'complete', raw.phase);
        assert.equal(raw.hotels.length, 120);
        assert.deepEqual(raw.scanCoverage!.attempts, {attempted: 120, noVerifiedPrice: 0, failed: 0, stopReason: 'completed'});
        const last = await driver.prove(op, salt);
        assert.equal(last.status, 'authenticated');
        // More than 64 private reads in one operation, never more than a small constant alive.
        const configs = op.handed.filter(h => h.source === 'ihg.configuration').length;
        assert.ok(configs >= 4, 'the configuration was polled on both pages: ' + configs);
        assert.equal(op.handed.filter(h => h.source === 'ihg.offers').length, 120);
        assert.ok(op.reads() > 2 * bounds.privateResultsPerOperation, 'reads: ' + op.reads());
        assert.ok(op.peak <= 8, 'peak live captures: ' + op.peak);
        assert.equal(op.exhausted, 0, 'no 64-capture exhaustion');
        assert.equal(bounds.privateResultsPerOperation, 64, 'the capture budget is unchanged');
        assert.equal(bounds.operationBufferedBytes, 8 * 1024 * 1024, 'the byte budget is unchanged');
        // Everything is released exactly once, except the two authenticated candidates the policy keeps.
        assert.equal(new Set(op.released).size, op.released.length, 'no double release');
        assert.deepEqual(op.unreleased().map(h => h.source), ['ihg.account', 'ihg.account']);
        assert.deepEqual(op.unreleased().map(h => h.id), [first.status === 'authenticated' && first.candidate.id, last.status === 'authenticated' && last.candidate.id]);
        // One-mnemonic offers; credentials omitted on the public lookups and included on the catalog/offers reads.
        assert.equal(op.log.offers.length, 120);
        for (const offer of op.log.offers) assert.equal(offer.body.hotelMnemonics.length, 1);
        for (const sent of [...op.log.destinations, ...op.log.redirects]) assert.equal(sent.init.credentials, 'omit');
        for (const sent of [...op.log.catalogs, ...op.log.offers]) assert.equal(sent.init.credentials, 'include');
        assert.equal(op.closed.length, 1, 'the search tab is closed');
    } finally { op.close(); }
});

test('each observation is released after its last consumer, before the next private read', async () => {
    const op = new Tracked({hotels: hotels(3), configure: slowConfiguration(30)});
    const raw = await search(op);
    assert.equal(raw.status, 'complete');
    const events = op.order;
    // Configuration polls, root destinations, catalog and offers: released before the next read.
    for (let i = 0; i < events.length; i++) {
        const event = events[i]!, source = event.slice(5);
        if (!event.startsWith('read:') || source === 'ihg.redirect' || source === 'ihg.catalog' || source === 'ihg.destinations' && op.order.slice(0, i).includes('read:ihg.redirect')) continue;
        assert.equal(events[i + 1], 'release:' + source, 'released before the next read: ' + i + ' ' + source);
    }
    // The redirect result is kept through the navigation, then released before the results page is read.
    assert.ok(events.indexOf('release:ihg.redirect') < events.indexOf('read:ihg.configuration', events.indexOf('read:ihg.redirect')));
    // The results destinations stay alive for the catalog (configuration continuation), then go.
    const results = events.lastIndexOf('read:ihg.destinations');
    assert.deepEqual(events.slice(results, results + 4), ['read:ihg.destinations', 'read:ihg.catalog', 'release:ihg.destinations', 'release:ihg.catalog']);
    assert.deepEqual(op.unreleased(), []);
});

test('the private search context reaches the catalog while live, and a released result is no longer a private input', async () => {
    const op = new Tracked({destinationRows: () => [{clarifiedLocation: resolvedLabel, searchContext: {destinationsIndexVersion: 'v2', documentId: 'public-doc'}}]});
    let before: string | undefined, after: string | undefined, catalog: any, engineCatalogs = 0;
    op.hook = async (method, params, options, chrome) => {
        if (method === 'fetch.read' && params.endpoint === 'ihg.catalog') { catalog = params; engineCatalogs++; }
        if (method === 'private.release' && catalog && params.result.id === catalog.configurationSource.id && after === undefined) {
            // A consumer of the private pair alone (the one-shot continuation is already spent).
            const {configurationSource: _source, ...consumer} = catalog;
            const attempt = () => chrome.forward('fetch.read', consumer).then(() => 'ok', (error: ConnectorError) => error.code);
            before = await attempt();
            const released = await chrome.forward(method, params, options);
            after = await attempt();
            return released;
        }
        return undefined;
    };
    const raw = await search(op);
    assert.equal(raw.status, 'complete', raw.phase);
    assert.equal(raw.scanCoverage!.catalog.extent, 'provider-defined');
    assert.deepEqual(op.log.catalogs[0]!.body.variables.detailsInput.destinationsSearchContext, {destinationsIndexVersion: 'v2', documentId: 'public-doc'}, 'the live capture fed the private input');
    assert.equal(engineCatalogs, 1, 'the one-shot continuation is used once');
    assert.equal(before, 'ok', 'a consumer of the live capture still works up to the release');
    assert.equal(after, 'ownership-mismatch', 'a released capture is no longer a private input');
});

test('120 small offers do not waive the 4 MiB offers body bound: an oversized response is only that hotel failing', async () => {
    const op = new Tracked({hotels: hotels(3), offers: (_r, code) => code === 'H0001' ? offersPayload({code, extra: h => { h.padding = 'x'.repeat(4 * 1024 * 1024 + 1); }}) : undefined});
    const raw = await search(op);
    assert.deepEqual(raw.hotels.map(h => h.code), ['H0000', 'H0002']);
    assert.deepEqual(raw.scanCoverage!.attempts, {attempted: 3, noVerifiedPrice: 0, failed: 1, stopReason: 'completed'});
    assert.equal(op.handed.filter(h => h.source === 'ihg.offers').length, 2, 'the refused body retained no capture');
    assert.deepEqual(op.unreleased(), []);
    assert.ok(op.peak <= 3, 'peak: ' + op.peak);
});

test('a failed release stops further work, and cleanup still runs', async () => {
    for (const source of ['ihg.configuration', 'ihg.destinations', 'ihg.redirect', 'ihg.catalog', 'ihg.offers']) {
        const op = new Tracked({hotels: hotels(3)});
        let failedAt = -1;
        op.hook = (method, params, _options, chrome) => {
            if (method === 'private.release' && failedAt < 0 && chrome.handed.find(h => h.id === params.result.id)?.source === source) { failedAt = chrome.calls.length; throw new ConnectorError('internal-error'); }
            return undefined;
        };
        const raw = await search(op);
        assert.ok(failedAt >= 0, source);
        assert.ok(!['complete', 'partial'].includes(raw.status), source + ': ' + raw.status);
        const later = op.calls.slice(failedAt).map(c => c.method);
        assert.deepEqual(later.filter(m => m !== 'tab.close' && m !== 'private.release'), [], source + ': no read, fetch or navigation after the failed release: ' + later);
        assert.equal(op.closed.length, 1, source + ': the search tab is closed');
    }
});

test('account proofs release every read once classified, keeping only the authenticated candidate', async () => {
    // Signed out: the confirming second read and the restore attempt's reads are all released.
    const out = new Tracked({account: 'signed-out'});
    try {
        const result = await new IhgAccountDriver({pause: (ms, _signal) => quick(ms), windowMs: 2000}).prove(out, salt);
        assert.equal(result.status, 'signed-out');
        assert.ok(out.handed.length >= 4, 'paired negative checks: ' + out.handed.length);
        assert.deepEqual(out.unreleased(), []);
    } finally { out.close(); }
    // Signed in after a pending page: the pending read is released, the candidate kept.
    const pending = new Tracked({account: 'signed-in'});
    let reads = 0;
    pending.hook = async (method, params, options, chrome) => {
        if (method === 'sdk.read' && params.operation === 'ihg.account' && ++reads === 1) {
            const observation = await chrome.forward(method, params, options);
            return {...observation, facts: observation.facts.map((fact: any) => fact.id === 'sdk.method-before-kind' ? {...fact, value: 'absent'} : fact)};
        }
        return undefined;
    };
    try {
        const driver = new IhgAccountDriver({pause: (ms, _signal) => quick(ms), windowMs: 2000});
        const proofs = [await driver.prove(pending, salt), await driver.prove(pending, salt), await driver.prove(pending, salt)];
        for (const proof of proofs) assert.equal(proof.status, 'authenticated');
        assert.ok(pending.handed.length >= 4);
        assert.deepEqual(pending.unreleased().map(h => h.id), proofs.map(p => p.status === 'authenticated' && p.candidate.id));
        assert.ok(pending.peak <= 3, 'peak: ' + pending.peak);
    } finally { pending.close(); }
    // A failed release ends the proof.
    const failing = new Tracked({account: 'signed-out'});
    failing.hook = method => { if (method === 'private.release') throw new ConnectorError('internal-error'); return undefined; };
    try { await assert.rejects(new IhgAccountDriver({pause: (ms, _signal) => quick(ms), windowMs: 2000}).prove(failing, salt), (error: unknown) => error instanceof ConnectorError && error.code === 'internal-error'); } finally { failing.close(); }
});
