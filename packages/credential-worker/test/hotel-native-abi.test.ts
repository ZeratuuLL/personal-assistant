import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {fixture, command, hello} from '../../browser-extension/test/fixtures/hotel-connector-transport.js';
import {HotelCredentialChannel} from '../../browser-extension/src/hotel/connector/credentials/channel.js';
import {ConnectorTransport} from '../../browser-extension/src/hotel/connector/transport/worker.js';
import {createConnectorHost} from '../../browser-extension/src/hotel/connector/transport/host.js';
import {methods} from '../../browser-extension/src/hotel/connector/contract.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {fileIdentityStore, publishDispatch, receiptAccess} from '../src/hotel-credential-channel/store.js';
import {ReceiptConsumer} from '../../hotel-harness/src/connector/receipts.js';
import {paired, identityStore, ticket as newTicket} from './fixtures/hotel-channel.js';
import {authAttemptState} from '../../hotel-state/src/auth-attempt.js';

// macOS's unchanged native accessor has a macOS-only signed-bundle ABI. Other
// platforms must run this gate on macOS; they cannot claim native acceptance.
// The second invocation replaces only the worker bundle with a compatibly re-sealed copy and
// runs it through the same, unrebuilt test accessor bytes (3.7). Ad-hoc signing here does not
// establish certificate-backed signer continuity; that is keychain-acceptance.sh's real check.
test('G6 unchanged native accessor ABI runs the signed submission worker, then a replaced compatible worker, and N4 consumes each mechanical receipt', {skip: process.platform !== 'darwin', timeout: 90000}, async t => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-n5-native-')));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    const home = path.join(root, 'home'), device = path.join(home, 'Library', 'Application Support', 'Personal Assistant');
    // Hilton's own profile plus the neutral same-name connection the accessor and worker resolve directly.
    const directory = path.join(device, 'browser-profiles', 'hilton', 'fixture'), shared = path.join(device, 'browser-profiles', 'hotels', 'fixture'), bridge = path.join(shared, '.hotel-browser-bridge');
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    fs.mkdirSync(path.join(bridge, 'extension'), {recursive: true, mode: 0o700});
    const pinDirectory = path.join(device, 'hotel-credential-worker'); fs.mkdirSync(pinDirectory, {mode: 0o700});
    const write = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value), {mode: 0o600});
    write(path.join(directory, '.harness-profile.json'), {version: 1, source: 'hilton', profile: 'fixture'});
    write(path.join(shared, '.harness-profile.json'), {version: 1, source: 'hotels', profile: 'fixture'});
    write(path.join(bridge, 'hotel.json'), {version: 2, source: 'hotels', profile: 'fixture'});
    const store = identityStore(), document = {kind: 'document' as const, id: randomHex()}; let effects = 0;
    const channel = new HotelCredentialChannel(store, {submit: async (_document, secret) => {assert.deepEqual(secret, {username: 'native-fixture-user', password: 'native-fixture-password'}); effects++; return 'submitted';}});
    const f = await fixture({capabilities: [...channel.capabilities, methods['tab.create'].capability], async execute(c, context) {
        if (c.method === 'credentials.submit') return channel.execute(c, context);
        const tab = {kind: 'tab' as const, id: randomHex()};
        context.bindHandle({handle: document, tab: tab.id, document: document.id, connected: true, quarantined: false});
        return {tab, document, route: 'hilton.login', ready: 'complete', owned: true};
    }, settle: owner => channel.settle(owner)});
    t.after(() => f.close());
    const p = await paired(f.discovery.installationId); store.identity = p.connector.identity; store.pin = p.connector.pin;
    await fileIdentityStore(pinDirectory).writeIdentity(p.w.local); await fileIdentityStore(pinDirectory).writePin(p.worker.pin!);
    for (const name of ['connection.json', 'hotels-connector-v1.json']) fs.copyFileSync(path.join(f.root, name), path.join(bridge, name));
    const accessor = path.join(root, 'PersonalAssistantKeychainAccessor.app'), worker = path.join(root, 'PersonalAssistantWorker.app');
    const executable = path.join(accessor, 'Contents', 'MacOS', 'PersonalAssistantKeychainAccessor');
    fs.mkdirSync(path.dirname(executable), {recursive: true, mode: 0o700});
    fs.copyFileSync('packages/credential-accessor/Info.plist.template', path.join(accessor, 'Contents', 'Info.plist'));
    const core = 'packages/credential-accessor/Sources/Core';
    execFileSync('/usr/bin/xcrun', ['swiftc', '-swift-version', '5', '-suppress-warnings', '-module-cache-path', path.join(root, 'module-cache'), '-framework', 'Security',
        ...fs.readdirSync(core).filter(n => n.endsWith('.swift')).map(n => path.join(core, n)), 'packages/credential-worker/test/fixtures/native-hotel-worker/main.swift', '-o', executable], {stdio: 'pipe', timeout: 60000});
    const workerFiles = path.join(worker, 'Contents', 'Resources', 'worker');
    fs.mkdirSync(workerFiles, {recursive: true, mode: 0o700}); fs.mkdirSync(path.join(worker, 'Contents', 'MacOS'), {recursive: true, mode: 0o700});
    fs.copyFileSync(process.execPath, path.join(worker, 'Contents', 'MacOS', 'node'));
    const plist = fs.readFileSync('packages/credential-accessor/Worker-Info.plist.template', 'utf8').replace('<string>alaska</string>', '<string>hilton</string>');
    fs.writeFileSync(path.join(worker, 'Contents', 'Info.plist'), plist);
    await build({entryPoints: ['packages/credential-worker/src/entry.ts'], outfile: path.join(workerFiles, 'entry.js'), bundle: true, platform: 'node', format: 'esm', target: 'node22', external: ['playwright-core', 'ws'], logLevel: 'silent'});
    write(path.join(workerFiles, 'package.json'), {type: 'module'});
    for (const dependency of ['playwright-core', 'ws']) fs.cpSync(path.join('node_modules', dependency), path.join(workerFiles, 'node_modules', dependency), {recursive: true});
    for (const app of [worker, accessor]) execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app], {stdio: 'pipe'});
    // Executable, plist and signature bytes of the test accessor, read before and after the worker replacement.
    const accessorBytes = () => {
        const hash = createHash('sha256');
        const walk = (dir: string): void => { for (const name of fs.readdirSync(dir).sort()) { const file = path.join(dir, name), st = fs.lstatSync(file);
            hash.update(path.relative(accessor, file) + '\0'); if (st.isDirectory()) walk(file); else hash.update(fs.readFileSync(file)); } };
        walk(accessor); return hash.digest('hex');
    };
    const accessorBefore = accessorBytes();
    const transport = new ConnectorTransport({enabled: true, discovery: f.discovery, token: f.connection.token}, f.sessions, f.installation, f.factory, (peer, input) => channel.handle(f.sessions, peer, input));
    t.after(() => transport.stop());
    const client = hello(), host = await createConnectorHost({discovery: f.discovery, token: f.connection.token, slot: 0, hello: client});
    t.after(() => host.close()); transport.wake();
    const challenge = await host.ready(Date.now() + 4000), owner = {clientId: client.clientId, operationId: randomHex(), epoch: challenge.epoch}, deadline = Date.now() + 18000;
    assert.equal((await host.request(command(owner, 'operation.open', {provider: 'hilton', purpose: 'authentication'}, {deadline}))).ok, true);
    assert.equal((await host.request(command(owner, 'tab.create', {route: 'hilton.login', href: 'https://www.hilton.com/en/hilton-honors/login/', intentId: randomHex()}, {deadline}))).ok, true);
    // AUTH-P: the CLI durably reserves the exact ticket before dispatch; the worker only reads the record.
    const ticket = {...newTicket(), owner, expiresAt: deadline}, start = Date.now();
    const reserved = authAttemptState.reserveAuthAttempt(directory, 'hilton', 'fixture', undefined, ticket.ticket.id);
    assert.equal(reserved.status, 'reserved'); publishDispatch(directory, {version: 1, ticket, document});
    const run = () => new Promise<{code: number | null; text: string}>((resolve, reject) => {
        const child = spawn(executable, [home], {stdio: ['ignore', 'pipe', 'ignore']}); let text = '';
        child.stdout.on('data', chunk => {text += chunk;}); child.on('error', reject); child.on('exit', code => resolve({code, text}));
    });
    assert.deepEqual(await run(), {code: 0, text: 'signed-worker-native-failed\n'});
    assert.equal(effects, 1);
    assert.equal(await new ReceiptConsumer(await receiptAccess(directory, pinDirectory)).consume(ticket, start, deadline), 'submitted');
    assert.deepEqual(authAttemptState.readAuthAttempt(directory, 'hilton', 'fixture'), reserved.attempt);

    // Compatible worker update: changed entry.js, re-sealed with the same ad-hoc mode and identifiers, swapped in whole.
    const replacement = path.join(root, 'replacement', 'PersonalAssistantWorker.app');
    fs.cpSync(worker, replacement, {recursive: true});
    fs.appendFileSync(path.join(replacement, 'Contents', 'Resources', 'worker', 'entry.js'), '\n// compatible worker update\n');
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', replacement], {stdio: 'pipe'});
    const before = fs.readFileSync(path.join(workerFiles, 'entry.js'));
    fs.rmSync(worker, {recursive: true}); fs.renameSync(replacement, worker);
    assert.notDeepEqual(fs.readFileSync(path.join(workerFiles, 'entry.js')), before);
    assert.equal(accessorBytes(), accessorBefore, 'the test accessor is neither rebuilt nor re-signed');
    // Release the first operation so the second opens without waiting for admission.
    assert.equal((await host.request(command(owner, 'operation.close', {}, {deadline}))).ok, true);
    const second = {clientId: client.clientId, operationId: randomHex(), epoch: challenge.epoch}, secondDeadline = Date.now() + 18000;
    assert.equal((await host.request(command(second, 'operation.open', {provider: 'hilton', purpose: 'authentication'}, {deadline: secondDeadline}))).ok, true);
    assert.equal((await host.request(command(second, 'tab.create', {route: 'hilton.login', href: 'https://www.hilton.com/en/hilton-honors/login/', intentId: randomHex()}, {deadline: secondDeadline}))).ok, true);
    // A fresh ticket with its own durable reservation; the consumed first ticket is never replayed.
    const ticket2 = {...newTicket(), owner: second, expiresAt: secondDeadline}, start2 = Date.now();
    const reserved2 = authAttemptState.reserveAuthAttempt(directory, 'hilton', 'fixture', reserved.attempt, ticket2.ticket.id);
    assert.equal(reserved2.status, 'reserved'); publishDispatch(directory, {version: 1, ticket: ticket2, document});
    assert.deepEqual(await run(), {code: 0, text: 'signed-worker-native-failed\n'});
    assert.equal(effects, 2);
    assert.equal(await new ReceiptConsumer(await receiptAccess(directory, pinDirectory)).consume(ticket2, start2, secondDeadline), 'submitted');
    assert.deepEqual(authAttemptState.readAuthAttempt(directory, 'hilton', 'fixture'), reserved2.attempt);
    assert.equal(accessorBytes(), accessorBefore);

    fs.appendFileSync(path.join(workerFiles, 'entry.js'), '\n// unsealed fixture mutation\n');
    assert.deepEqual(await run(), {code: 2, text: 'accessor-invalid\n'}); assert.equal(effects, 2);
});
