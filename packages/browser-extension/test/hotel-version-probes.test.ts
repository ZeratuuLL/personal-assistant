import test from 'node:test';
import assert from 'node:assert/strict';
import { hotelVersionProbes, hotelVersionProbeReply, hotelVersionReplyMatches, type HotelVersionProbe } from '../src/hotel/version-probes.js';

test('the closed version table replies only to exact credential-free capability requests', () => {
    assert.equal(hotelVersionProbes.marriottPublicPrices.version, 39);
    const id = 'a'.repeat(32);
    for (const [name, operation] of Object.entries(hotelVersionProbes)) {
        const reply = hotelVersionProbeReply({type: operation.type, id});
        assert.deepEqual(reply, {type: operation.type, id, version: operation.version});
        assert.equal(hotelVersionReplyMatches(reply, name as HotelVersionProbe, id), true);
        assert.equal(hotelVersionReplyMatches({...reply, version: -1}, name as HotelVersionProbe, id), false);
        assert.equal(hotelVersionReplyMatches({...reply, id: 'b'.repeat(32)}, name as HotelVersionProbe, id), false);
        assert.equal(hotelVersionReplyMatches({...reply, extra: true}, name as HotelVersionProbe, id), false);
        for (const request of [
            {type: operation.type, id, extra: true},
            {type: operation.type, id: 'invalid'},
            {type: operation.type},
        ]) assert.equal(hotelVersionProbeReply(request), null);
    }
    for (const type of ['hotel-installation', 'ping', 'hotel-command', '__proto__', 'unknown']) {
        assert.equal(hotelVersionProbeReply({type, id}), null);
    }
});
