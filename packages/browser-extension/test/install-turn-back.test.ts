/** Which build an unfinished upgrade may be turned back to: a known marker and target, and the marker that results. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {helloDigest, turnBack} from '../src/hotel/connector/release/installer.js';
import {connectorHello} from '../src/hotel/connector/runtime/hello.js';
import {validTransition, type InstallTransition} from '../src/hotel/connector/release/transition.js';
import {sha256} from '../src/device/state.js';

const older = connectorHello('1'.repeat(64), '1.0.4', ['one']), newer = connectorHello('2'.repeat(64), '1.0.5', ['one', 'two']);
const id = 'a'.repeat(32), name = 'connector-transport.json', before = [{name, sha256: sha256('older')}], after = [{name, sha256: sha256('newer')}];
const publication = {installationId: '6'.repeat(64), generation: id, ordinaryPorts: Array.from({length: 11}, (_, i) => 20000 + i), connectorDigest: helloDigest(older)};
const unfinished: InstallTransition = {version: 1, kind: 'install', mode: 'upgrade', phase: 'discovery-published', transaction: id, sequence: 6, target: {release: '1.0.5', build: newer.build},
    extensionId: id, connectionDigest: '3'.repeat(64), releaseInventory: [], configurationInventory: after, publication: {...publication, connectorDigest: helloDigest(newer)},
    retainedConfiguration: before, device: {root: '/device', owner: id}, jointUpdate: {completion: '4'.repeat(64), publication}};

test('an unfinished upgrade turns back only to the complete build it recorded, with the configuration found on disk', t => {
    assert.ok(validTransition(unfinished));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-back-')), file = path.join(root, 'extension', name);
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    fs.mkdirSync(path.dirname(file));
    const write = (text: string) => fs.writeFileSync(file, text, {mode: 0o600});
    const back = (connector: typeof older) => turnBack(root, unfinished, {mode: 'upgrade', connector}, {release: connector.release, build: connector.build});
    for (const [text, found] of [['older', before], ['newer', after]] as const) {
        write(text);
        const turned = back(older);
        assert.deepEqual(turned, {...unfinished, sequence: 7, phase: 'prepared', target: {release: '1.0.4', build: older.build}, releaseInventory: null, configurationInventory: null, publication: null, retainedConfiguration: found});
        assert.ok(validTransition(turned));
    }
    // The unfinished build itself, another build, and the recorded build with other capabilities.
    for (const other of [newer, connectorHello('5'.repeat(64), '1.0.3', ['one']), {...older, capabilities: ['one', 'two']}]) assert.equal(back(other), undefined);
    write('neither');
    assert.throws(() => back(older), {code: 'verification-failed'});
});
