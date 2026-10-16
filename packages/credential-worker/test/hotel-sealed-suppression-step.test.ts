import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {extensionId} from '../../browser-extension/src/install.js';
import {authAttemptName, authAttemptState} from '../../hotel-state/src/auth-attempt.js';
import {ihgState} from '../../hotel-state/src/ihg.js';
import {publishDispatch} from '../src/hotel-credential-channel/store.js';
import {recoverSealedHotel} from '../src/hotel-credential-channel/native-recovery.js';
import {ticket} from './fixtures/hotel-channel.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';

// The worker's exact-attempt gate: the selected provider/profile's common attempt record must
// name the dispatched ticket before anything is delivered. The worker only reads the record.
const publicKey = generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey.export({type: 'spki', format: 'der'}).toString('base64');
type Source = 'hilton' | 'ihg' | 'marriott';
type Record = 'none' | 'exact' | 'other-id' | 'malformed' | 'other-profile';
const legacyMarkers: {[S in Source]: string[]} = {
    hilton: ['.hotel-browser-bridge/recovery-suppression.json'],
    ihg: ['.ihg-recovery-suppression.json'],
    marriott: ['.marriott-recovery-suppression.json', '.marriott-bootstrap-suppression.json'],
};

async function run(source: Source, record: Record, legacy: boolean) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sealed-step-')));
    try {
        const profile = source === 'hilton' ? 'transport' : 'personal';
        const directory = path.join(root, source, profile); fs.mkdirSync(directory, {recursive: true, mode: 0o700});
        const bridge = path.join(root, 'hilton', 'transport', '.hotel-browser-bridge'); fs.mkdirSync(bridge, {recursive: true, mode: 0o700});
        const connection = {version: 2 as const, token: 'a'.repeat(64), port: 23456, publicKey, extensionId: extensionId(publicKey), extensionDirectory: 'extension'};
        fs.writeFileSync(path.join(bridge, 'connection.json'), JSON.stringify(connection) + '\n', {mode: 0o600});
        fs.mkdirSync(path.join(bridge, 'extension'), {mode: 0o700});
        fs.writeFileSync(path.join(bridge, 'hotel.json'), JSON.stringify({version: 2, source: 'hilton', profile: 'transport'}) + '\n', {mode: 0o600});
        if (source === 'ihg') fs.writeFileSync(path.join(directory, '.ihg-ordinary-route.json'), JSON.stringify({version: 1, source: 'ihg', profile, transport: {source: 'hilton', profile: 'transport'}, connectionDigest: ihgState.fingerprint(connection)}) + '\n', {mode: 0o600});
        if (source === 'marriott') fs.writeFileSync(path.join(directory, '.marriott-public-route.json'), JSON.stringify({version: 1, source: 'marriott', profile, transport: {source: 'hilton', profile: 'transport'}}) + '\n', {mode: 0o600});
        const dispatched = {...ticket(), provider: source};
        if (record === 'exact') authAttemptState.reserveAuthAttempt(directory, source, profile, undefined, dispatched.ticket.id, {explicitLogin: true});
        if (record === 'other-id') authAttemptState.reserveAuthAttempt(directory, source, profile, undefined, randomHex(), {explicitLogin: true});
        if (record === 'malformed') fs.writeFileSync(path.join(directory, authAttemptName), '{"version":1}\n', {mode: 0o600});
        if (record === 'other-profile') fs.writeFileSync(path.join(directory, authAttemptName), JSON.stringify({version: 1, source, profile: 'other', attemptId: dispatched.ticket.id, attemptedAt: Date.now()}) + '\n', {mode: 0o600});
        // Legacy markers written after the record: the record is authoritative and never re-imported.
        if (legacy) for (const marker of legacyMarkers[source]) fs.writeFileSync(path.join(directory, marker), JSON.stringify({version: 1, source, profile, reason: 'password-effect-unknown', createdAt: Date.now()}) + '\n', {mode: 0o600});
        const read = () => fs.existsSync(path.join(directory, authAttemptName)) ? fs.readFileSync(path.join(directory, authAttemptName), 'utf8') : undefined;
        const before = read();
        publishDispatch(directory, {version: 1, ticket: dispatched, document: {kind: 'document', id: randomHex()}});
        const steps: string[] = [];
        const result = await recoverSealedHotel(directory, source, profile, {username: 'u', password: 'p'}, new AbortController().signal, step => steps.push(step));
        return {result, steps, before, after: read()};
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
}

for (const source of ['hilton', 'ihg', 'marriott'] as const) {
    test(`${source}: an exact common attempt record passes the gate, with or without legacy markers, and is left unchanged`, async () => {
        for (const legacy of [false, true]) {
            const exact = await run(source, 'exact', legacy);
            // No discovery exists in this fixture, so delivery still fails after the gate.
            assert.equal(exact.result, 'failed'); assert.deepEqual(exact.steps.slice(0, 2), ['dispatch', 'suppression-armed']);
            assert.equal(exact.after, exact.before);
        }
    });
    for (const [record, legacy] of [['none', true], ['none', false], ['other-id', false], ['malformed', false], ['other-profile', true]] as const)
        test(`${source}: ${record === 'none' ? (legacy ? 'only legacy markers' : 'no record') : record + ' record'} fails before delivery and never imports, reserves or changes the record`, async () => {
            const gated = await run(source, record, legacy);
            assert.equal(gated.result, 'failed'); assert.deepEqual(gated.steps, ['dispatch']);
            assert.equal(gated.after, gated.before);
        });
}
