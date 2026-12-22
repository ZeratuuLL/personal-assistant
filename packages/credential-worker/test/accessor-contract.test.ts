import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {accessorPlistSupported} from '../../credential-client/src/client.js';

test('the client accepts only protocol 4, the version in the accessor plist template', () => {
    const plist = fs.readFileSync(new URL('../../credential-accessor/Info.plist.template', import.meta.url), 'utf8');
    assert.equal(accessorPlistSupported(plist), true);
    assert.equal(accessorPlistSupported(plist.replace(/(<key>PAAccessorProtocolVersion<\/key>\s*<integer>)4/, '$13')), false);
    assert.equal(accessorPlistSupported(plist.replace(/(<key>PAAccessorProtocolVersion<\/key>\s*<integer>)4/, '$15')), false);
});
