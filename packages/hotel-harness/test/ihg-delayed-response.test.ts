import assert from 'node:assert/strict';
import test from 'node:test';
import {ConnectorError} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {searchIhgPrices} from '../src/providers/ihg/connector-search.js';
import type {IhgProfilePriceRequest as IhgPriceRequest} from '../src/providers/ihg/protocol.js';
import {IhgFixtureOperation, json, offersPayload} from './fixtures/ihg-connector.js';

const request = (): IhgPriceRequest => ({
    source: 'ihg',
    profile: 'synthetic',
    action: 'search-prices-v2',
    query: {
        destination: 'Miami',
        checkIn: '2026-11-23',
        checkOut: '2026-11-25',
        adults: 2,
        currency: 'USD',
        payments: ['cash'],
    },
    maxDistanceKm: 48.28032,
    name: null,
    brand: null,
});
const fast = {pause: async () => {}, configWaitMs: 50};

test('a timeout on one hotel stops the scan as time-budget, as in 0.3, keeping verified hotels', async () => {
    const op = new IhgFixtureOperation({hotels: [{code: 'MIABC', km: 1}, {code: 'MIABD', km: 2}, {code: 'MIABE', km: 3}]});
    const real = op.call.bind(op);
    let offers = 0;
    (op as any).call = async (method: string, params: any, options: any) => {
        if (method === 'fetch.read' && params.endpoint === 'ihg.offers' && ++offers === 2) throw new ConnectorError('timeout');
        return real(method as any, params, options);
    };
    try {
        const raw = await searchIhgPrices(op, request(), fast);
        assert.equal(raw.status, 'partial');
        assert.deepEqual(raw.hotels.map(hotel => hotel.code), ['MIABC']);
        assert.deepEqual(raw.scanCoverage!.attempts, {attempted: 2, noVerifiedPrice: 0, failed: 1, stopReason: 'time-budget'});
        assert.equal(offers, 2, 'the third hotel is not requested');
    } finally {
        op.close();
    }
});

// Keep the fake clock in its own test process. Advancing Node 23's global mock clock after the
// larger connector-search file has run can also advance fixture timers that are still settling.
test('a valid offers response delayed 31 s is accepted', async t => {
    t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: Date.now()});
    let waiting = false;
    const op = new IhgFixtureOperation({
        hotels: [{code: 'MIABC', km: 1}],
        offers: (_request, code) => {
            waiting = true;
            return new Promise(resolve => setTimeout(() => resolve(json(offersPayload({code}))), 31000)) as never;
        },
    });
    const ticker = (async () => {
        while (!waiting) await new Promise(resolve => setImmediate(resolve));
        t.mock.timers.tick(31000);
    })();
    try {
        const raw = await searchIhgPrices(op, request(), fast);
        assert.equal(raw.status, 'complete');
        assert.equal(raw.hotels.length, 1);
    } finally {
        await ticker;
        t.mock.timers.reset();
        op.close();
    }
});
