import assert from 'node:assert/strict';
import test from 'node:test';
import type {IhgPriceQuery} from '../../browser-extension/src/hotel/providers/ihg/protocol.js';
import {catalogPayload, resolvedLabel, type CatalogHotel} from './fixtures/ihg-connector.js';
import {engineCatalog, legacyCatalog} from './fixtures/ihg-legacy.js';

const query: IhgPriceQuery = {destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2, currency: 'USD', payments: ['cash']};
const destinations = [{clarifiedLocation: resolvedLabel, searchContext: {documentId: 'public-doc'}}];
const hotels: CatalogHotel[] = [{code: 'MIAFR', km: 90}, {code: 'MIABC', km: 4}, {code: 'MIAM2', miles: 2}, {code: 'MIAUK'}, {code: 'MIAAB', km: 4}, {code: 'MIAWT', km: 3, miles: 9}, {code: 'MIAHI', km: 1.5, brand: 'Crowne Plaza', name: 'Crowne Plaza Miami'}];
const cases: [string, (body: any) => void, {name?: string | null; brand?: string | null; max?: number}?][] = [
    ['dual-unit distance, ordering by distance then code, unknown and far hotels', () => {}],
    ['name filter', () => {}, {name: 'crowne'}],
    ['brand filter', () => {}, {brand: 'holiday'}],
    ['a small radius', () => {}, {max: 3}],
    ['a duplicate hotel code', b => { b.data.getHotels.hotelInfo.push(structuredClone(b.data.getHotels.hotelInfo[0])); }],
    ['an invalid hotel code', b => { b.data.getHotels.hotelInfo[0].hotelCode = 'toolongcode'; }],
    ['a hotel list over the 120 cap', b => { b.data.getHotels.hotelInfo = Array.from({length: 121}, (_, i) => ({hotelCode: 'H' + String(i).padStart(4, '0'), profile: {name: 'Holiday Inn ' + i}})); }],
    ['no hotel list', b => { b.data.getHotels = {}; }],
    ['unclean address text', b => { b.data.getHotels.hotelInfo[1].address.city = 'Visit https://private.example'; }],
    ['an unclean hotel name', b => { b.data.getHotels.hotelInfo[1].profile.name = 'secret: abc'; }],
    ['a missing hotel name', b => { delete b.data.getHotels.hotelInfo[1].profile; }],
    ['GraphQL errors', b => { b.errors = [{message: 'x'}]; }],
];
for (const [name, edit, options = {}] of cases) test(`engine and 0.3 catalog agree: ${name}`, async () => {
    const body = catalogPayload(hotels); edit(body);
    const max = options.max ?? 48.28032, legacy = await legacyCatalog(destinations, body, query, options.name ?? null, options.brand ?? null, max);
    const engine = await engineCatalog(destinations, body, query, options.name ?? null, options.brand ?? null, max);
    if (process.env.IHG_PARITY_TRACE) console.log(name, '=>', legacy.status, legacy.phase, legacy.properties?.map((p: any) => p.code).join(','));
    if (legacy.status === 'ready') assert.deepEqual({...engine, resultsHref: undefined}, {...legacy, resultsHref: undefined});
    else assert.deepEqual(engine, {status: legacy.status, phase: legacy.phase});
});
