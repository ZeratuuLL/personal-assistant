import assert from 'node:assert/strict';
import test from 'node:test';
import { hotelAccountLoginURL } from '../src/account-routes.js';
import { hotelProviderDefinitions, type HotelSource } from '../src/provider-definitions.js';
import { hotelProvider } from '../src/providers/index.js';
import { distanceScanPolicies, hotelCapabilities, hotelSourceCatalog, loyaltyPrograms } from '../src/sources.js';

test('provider compatibility views and runtime adapters derive from one definition registry', () => {
    const sources = Object.keys(hotelProviderDefinitions) as HotelSource[];
    assert.deepEqual(sources, ['ihg', 'hilton', 'marriott']);

    for (const source of sources) {
        const definition = hotelProviderDefinitions[source];
        const provider = hotelProvider(source);
        assert.deepEqual(hotelSourceCatalog[source], { name: definition.name, label: definition.label });
        assert.equal(loyaltyPrograms[source], definition.loyaltyProgram);
        assert.equal(hotelAccountLoginURL(source), definition.accountLoginUrl);
        assert.equal(hotelCapabilities[source], definition.capabilities);
        assert.equal(distanceScanPolicies[source], definition.distanceScan);
        assert.equal(provider.source, source);
        assert.equal(provider.label, definition.label);
        assert.equal(provider.capabilities, definition.capabilities);
    }
});
