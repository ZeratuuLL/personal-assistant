// Live all1 (891ffbef): Marriott's sold-out banner read sent a 1192-character selector; the extension's
// wire schema refuses one over 1024 characters, and the refused frame closed the connection (epoch-lost,
// then HOTEL_CLEANUP_FAILED). The selectors this provider sends pass the real wire schema.
import assert from 'node:assert/strict';
import test from 'node:test';
import {paramSchemas, primitiveLimits} from '../../browser-extension/src/primitives/wire.js';
import {bannerSelector} from '../src/providers/marriott/layers.js';
import {notMember} from '../src/providers/marriott/connector-browser.js';

/** The `dom.read` frame Marriott's primitive operation sends for one selector (primitive-operation.ts). */
const accepted = (css: string) => (paramSchemas['dom.read'] as {check(value: unknown): boolean}).check({document: 'd'.repeat(32), path: [{css}], fields: ['text'], text: 'rendered', limit: 200, maxText: 400, maxNodes: 24000});

test('the sold-out banner selector is within the wire limit and accepted; the live 1192-character one is refused', () => {
    const live = ['[role="alert"]', '[class*="alert" i]', '[class*="error" i]', '[class*="message" i]', '[class*="banner" i]', 'p', 'h1', 'h2', 'h3'].map(part => part + notMember).join(', ');
    assert.equal(live.length, 1192);
    assert.equal(accepted(live), false);
    assert.ok(bannerSelector.length <= primitiveLimits.selectorLength);
    assert.equal(accepted(bannerSelector), true);
});
