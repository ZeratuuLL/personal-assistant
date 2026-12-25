// The page text a shadow run keeps (domain_api/shadow.py): written only in such a run, and privately.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {keepPageText} from '../src/layers/hotel-info.js';

test('the page text is kept only in a shadow run, one private JSON line per extraction', t => {
    const folder = path.resolve(import.meta.dirname, '../../../.dev', `page-text-${process.pid}`), file = path.join(folder, 'c-1-page-text.jsonl');
    const saved = {...process.env};
    fs.mkdirSync(folder, {recursive: true});
    t.after(() => { process.env = saved; fs.rmSync(folder, {recursive: true, force: true}); });
    process.env.PA_TRACE_ID = 'c-1';
    delete process.env.PA_SHADOW_RUN;
    keepPageText('Pool\nPets');
    assert.deepEqual(fs.readdirSync(folder), []);

    process.env.PA_SHADOW_RUN = folder;
    keepPageText('Pool\nPets');
    keepPageText('Parking 40');
    assert.deepEqual(fs.readFileSync(file, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line)), [{text: 'Pool\nPets'}, {text: 'Parking 40'}]);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});
