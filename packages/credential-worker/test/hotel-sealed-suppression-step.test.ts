import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {extensionId} from '../../browser-extension/src/install.js';
import {ihgState} from '../../hotel-state/src/ihg.js';
import {publishDispatch} from '../src/hotel-credential-channel/store.js';
import {recoverSealedHotel} from '../src/hotel-credential-channel/native-recovery.js';
import {ticket} from './fixtures/hotel-channel.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';

const publicKey = generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey.export({type: 'spki', format: 'der'}).toString('base64');
const proof = {salt: 'b'.repeat(64), identityDigest: 'c'.repeat(64)};

async function run(armed: boolean) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sealed-step-')));
    try {
        const directory = path.join(root, 'ihg', 'personal'); fs.mkdirSync(directory, {recursive: true, mode: 0o700});
        const bridge = path.join(root, 'hilton', 'transport', '.hotel-browser-bridge'); fs.mkdirSync(bridge, {recursive: true, mode: 0o700});
        const connection = {version: 2 as const, token: 'a'.repeat(64), port: 23456, publicKey, extensionId: extensionId(publicKey), extensionDirectory: 'extension'};
        fs.writeFileSync(path.join(bridge, 'connection.json'), JSON.stringify(connection) + '\n', {mode: 0o600});
        fs.mkdirSync(path.join(bridge, 'extension'), {mode: 0o700});
        fs.writeFileSync(path.join(bridge, 'hotel.json'), JSON.stringify({version: 2, source: 'hilton', profile: 'transport'}) + '\n', {mode: 0o600});
        const connectionDigest = ihgState.fingerprint(connection);
        const binding = {version: 1 as const, source: 'ihg' as const, profile: 'personal', connectionDigest, installationId: 'd'.repeat(64), establishedAt: 2, ...proof};
        fs.writeFileSync(path.join(directory, '.ihg-ordinary-route.json'), JSON.stringify({version: 1, source: 'ihg', profile: 'personal', transport: {source: 'hilton', profile: 'transport'}, connectionDigest}) + '\n', {mode: 0o600});
        ihgState.writeIhgBinding(directory, binding);
        if (armed) ihgState.suppressIhgRecovery(directory, binding);
        publishDispatch(directory, {version: 1, ticket: {...ticket(), provider: 'ihg'}, document: {kind: 'document', id: randomHex()}});
        const steps: string[] = [];
        const result = await recoverSealedHotel(directory, 'ihg', 'personal', {username: 'u', password: 'p'}, new AbortController().signal, step => steps.push(step));
        return {result, steps};
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
}

test('the suppression-armed checkpoint is emitted only once the suppression marker is armed', async () => {
    const armed = await run(true);
    assert.equal(armed.result, 'failed'); assert.deepEqual(armed.steps.slice(0, 2), ['dispatch', 'suppression-armed']);
    const open = await run(false);
    assert.equal(open.result, 'failed'); assert.deepEqual(open.steps, ['dispatch']);
});
