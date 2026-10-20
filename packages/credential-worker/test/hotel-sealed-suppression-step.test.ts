import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {extensionId} from '../../browser-extension/src/install.js';
import {authAttemptName, authAttemptState} from '../../hotel-state/src/auth-attempt.js';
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

type Layout = 'neutral' | 'old-only' | 'wrong-marker';
async function run(source: Source, record: Record, legacy: boolean, layout: Layout = 'neutral') {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sealed-step-')));
    try {
        const profile = 'personal';
        const directory = path.join(root, source, profile); fs.mkdirSync(directory, {recursive: true, mode: 0o700});
        // The neutral same-name connection, or only the old provider-owned one a manual move leaves behind.
        const shared = path.join(root, layout === 'old-only' ? 'hilton' : 'hotels', profile), bridge = path.join(shared, '.hotel-browser-bridge');
        fs.mkdirSync(bridge, {recursive: true, mode: 0o700});
        fs.writeFileSync(path.join(shared, '.harness-profile.json'), JSON.stringify({version: 1, source: layout === 'neutral' ? 'hotels' : 'hilton', profile}), {mode: 0o600});
        const connection = {version: 2 as const, token: 'a'.repeat(64), port: 23456, publicKey, extensionId: extensionId(publicKey), extensionDirectory: 'extension'};
        fs.writeFileSync(path.join(bridge, 'connection.json'), JSON.stringify(connection) + '\n', {mode: 0o600});
        fs.mkdirSync(path.join(bridge, 'extension'), {mode: 0o700});
        fs.writeFileSync(path.join(bridge, 'hotel.json'), JSON.stringify({version: 2, source: layout === 'old-only' ? 'hilton' : 'hotels', profile}) + '\n', {mode: 0o600});
        const dispatched = {...ticket(), provider: source};
        if (record === 'exact') authAttemptState.reserveAuthAttempt(directory, source, profile, undefined, dispatched.ticket.id);
        if (record === 'other-id') authAttemptState.reserveAuthAttempt(directory, source, profile, undefined, randomHex());
        if (record === 'malformed') fs.writeFileSync(path.join(directory, authAttemptName), '{"version":1}\n', {mode: 0o600});
        if (record === 'other-profile') fs.writeFileSync(path.join(directory, authAttemptName), JSON.stringify({version: 1, source, profile: 'other', attemptId: dispatched.ticket.id, attemptedAt: Date.now()}) + '\n', {mode: 0o600});
        // Legacy markers written after the record: the record is authoritative and never re-imported.
        if (legacy) for (const marker of legacyMarkers[source]) fs.mkdirSync(path.dirname(path.join(directory, marker)), {recursive: true, mode: 0o700});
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
    for (const layout of ['old-only', 'wrong-marker'] as const)
        test(`${source}: ${layout === 'old-only' ? 'only the old provider-owned connection' : 'a shared profile marker naming a provider'} fails before the attempt gate and discovery`, async () => {
            const refused = await run(source, 'exact', false, layout);
            assert.equal(refused.result, 'failed'); assert.deepEqual(refused.steps, ['dispatch']);
            assert.equal(refused.after, refused.before);
        });
}
