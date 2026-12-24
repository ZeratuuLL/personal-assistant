// Every hotel error text as the CLI and the layered results render it names no removed extension
// or command. errors.ts stays byte-identical for the signed worker; rendered-message.ts rewrites
// those parts at render time.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {HotelError} from '../src/errors.js';
import {renderedHotelMessage} from '../src/rendered-message.js';
import {jointExtensionName} from '../../browser-extension/src/installation-name.mjs';

const removed = ['Personal Assistant — Hotels', 'Personal Assistant — Browser', 'Delta Background Diagnostic',
    'npm run browser', 'browser setup', 'browser restore', 'hotel-connector -- attach', 'hotel browser setup', 'restore-attachment', 'restore-backup', '--state-dir'];
// The codes of errors.ts's explanation table, read from its source (the table is not exported).
const source = fs.readFileSync(new URL('../src/errors.ts', import.meta.url), 'utf8');
const codes = [...source.slice(0, source.indexOf('} as const')).matchAll(/^\s+([A-Z][A-Z0-9_]+)\s*:/gm)].map(match => match[1]!);

test('no rendered hotel error text names a removed extension or command', () => {
    assert.ok(codes.length > 40 && codes.includes('HOTEL_EXTENSION_NOT_STARTED'), String(codes.length));
    for (const code of codes) {
        const text = renderedHotelMessage(new HotelError(code as HotelError['code']).message);
        for (const name of removed) assert.ok(!text.includes(name), `${code} names ${name}`);
    }
});

test('the extension-not-started text names the joint extension', () => {
    assert.ok(renderedHotelMessage(new HotelError('HOTEL_EXTENSION_NOT_STARTED').message).includes('Reload on ' + jointExtensionName + '.'));
});
