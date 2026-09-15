import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {getEventListeners, once} from 'node:events';
import {runInNewContext} from 'node:vm';
import {requestFirefoxQuit} from '../src/firefox-quit.js';
import {BridgeError} from '../src/errors.js';

type Packet = Record<string, unknown>;
const PID = 43210;
const CONSOLE = 'server1.conn1.parent/console1';
const DESCRIPTOR = 'server1.conn1.processDescriptor1';
const frame = (packet: unknown) => {
  const body = Buffer.from(JSON.stringify(packet));
  return Buffer.concat([Buffer.from(`${body.length}:`), body]);
};
const ack = (id: string | number) => ({from: CONSOLE, resultID: id});
const result = (id: string | number, value: unknown) => ({from: CONSOLE, type: 'evaluationResult', resultID: id, result: value});
const connectionError = (error: unknown) => error instanceof BridgeError && error.code === 'BROWSER_CONNECTION_REQUIRED';
const cancelled = (error: unknown) => error instanceof BridgeError && error.code === 'CANCELLED';

type FixtureOptions = {
  greeting?: Buffer | false;
  fragmented?: boolean;
  proof?: (profile: string) => unknown;
  onRequest?: (packet: Packet, index: number, socket: net.Socket, fixture: Fixture) => boolean;
};
type Fixture = {
  profile: string;
  root: string;
  port: number;
  requests: Packet[];
  sockets: Set<net.Socket>;
  failures: unknown[];
  send: (socket: net.Socket, ...packets: unknown[]) => void;
  later: (fn: () => void, ms: number) => void;
  call: (options?: Partial<Parameters<typeof requestFirefoxQuit>[0]>) => ReturnType<typeof requestFirefoxQuit>;
};
async function fixture(t: TestContext, options: FixtureOptions = {}): Promise<Fixture> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'firefox-quit-test-'));
  const profile = path.join(root, 'profile 雪');
  fs.mkdirSync(profile);
  const sockets = new Set<net.Socket>();
  const requests: Packet[] = [];
  const failures: unknown[] = [];
  const timers: ReturnType<typeof setTimeout>[] = [];
  const send = (socket: net.Socket, ...packets: unknown[]) => {
    const bytes = Buffer.concat(packets.map(frame));
    if (!options.fragmented) { socket.write(bytes); return; }
    // Split the header, multibyte JSON and coalesced frames at arbitrary boundaries.
    let offset = 0;
    const next = () => {
      if (socket.destroyed || offset === bytes.length) return;
      const end = Math.min(offset + (offset % 7) + 1, bytes.length);
      socket.write(bytes.subarray(offset, end));
      offset = end;
      setImmediate(next);
    };
    next();
  };
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    let input = Buffer.alloc(0);
    socket.on('data', data => {
      input = Buffer.concat([input, data]);
      while (input.length) {
        const colon = input.indexOf(':');
        if (colon < 0) return;
        const length = Number(input.subarray(0, colon).toString());
        if (input.length < colon + 1 + length) return;
        try {
          const request = JSON.parse(input.subarray(colon + 1, colon + 1 + length).toString()) as Packet;
          input = input.subarray(colon + 1 + length);
          const index = requests.push(request) - 1;
          if (options.onRequest?.(request, index, socket, value)) continue;
          if (index === 0) send(socket, {from: 'root', processDescriptor: {actor: DESCRIPTOR, id: 0, isParent: true}});
          else if (index === 1) send(socket, {from: DESCRIPTOR, process: {consoleActor: CONSOLE}});
          else if (index === 2) send(socket, ack('proof-1'), result('proof-1', JSON.stringify(options.proof?.(profile) ?? {pid: PID, profile})));
          else if (index === 3) send(socket, ack('quit-2'), result('quit-2', true));
          else throw Error('Unexpected extra request');
        } catch (error) { failures.push(error); socket.destroy(); return; }
      }
    });
    if (options.greeting !== false) {
      if (options.greeting) socket.write(options.greeting);
      else send(socket, {from: 'root', applicationType: 'browser', traits: {}});
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const value: Fixture = {
    root, profile, port: address.port, requests, sockets, failures, send,
    later: (fn, ms) => { timers.push(setTimeout(fn, ms)); },
    call: extra => requestFirefoxQuit({port: address.port, pid: PID, profile, timeoutMs: 1000, ...extra}),
  };
  t.after(async () => {
    timers.forEach(clearTimeout);
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(root, {recursive: true, force: true});
    assert.deepEqual(failures, []);
  });
  return value;
}

for (const fragmented of [false, true]) {
  test(`normal Quit handles ${fragmented ? 'fragmented byte' : 'coalesced'} frames and fixed parent requests`, async t => {
    const f = await fixture(t, {fragmented});
    assert.deepEqual(await f.call(), {acknowledged: true});
    assert.deepEqual(f.requests.slice(0, 2), [
      {to: 'root', type: 'getProcess', id: 0},
      {to: DESCRIPTOR, type: 'getTarget'},
    ]);
    assert.deepEqual(f.requests[2], {to: CONSOLE, type: 'evaluateJSAsync', text: 'JSON.stringify({pid:Services.appinfo.processID,profile:Services.dirsvc.get("ProfD",Ci.nsIFile).path})'});
    assert.equal(f.requests.length, 4);
    assert.equal(f.requests[3]?.to, CONSOLE);
  });
}

test('evaluations correlate actor and resultID, including results before ACK and unrelated events', async t => {
  const f = await fixture(t, {onRequest: (_request, index, socket, f) => {
    if (index !== 2 && index !== 3) return false;
    const id = index === 2 ? 91 : 92;
    const answer = index === 2 ? JSON.stringify({pid: PID, profile: f.profile}) : true;
    f.send(socket,
      {...result(id, false), from: 'unrelated-console'},
      {from: CONSOLE, type: 'consoleAPICall', message: {private: 'not a reply'}},
      result('unrelated-id', false), result(id, answer), ack(id));
    return true;
  }});
  assert.deepEqual(await f.call(), {acknowledged: true});
  assert.equal(f.requests.length, 4);
});

test('a result after ACK must match its ID; a proof result cannot satisfy the Quit result', async t => {
  const f = await fixture(t, {onRequest: (_request, index, socket, f) => {
    if (index !== 2 && index !== 3) return false;
    const id = index === 2 ? 'proof' : 'quit';
    const answer = index === 2 ? JSON.stringify({pid: PID, profile: f.profile}) : true;
    if (index === 3) f.send(socket, result('proof', true));
    f.send(socket, ack(id), {...result('wrong', false), error: 'unrelated failure'}, result(id, answer));
    return true;
  }});
  assert.deepEqual(await f.call(), {acknowledged: true});
});

for (const mismatch of ['pid', 'profile', 'missing-profile', 'null-byte-profile'] as const) {
  test(`${mismatch} identity mismatch sends no Quit and never marks shutdown pending`, async t => {
    let marked = 0;
    const f = await fixture(t, {proof: profile => ({pid: mismatch === 'pid' ? PID + 1 : PID, profile: mismatch === 'profile' ? path.dirname(profile) : mismatch === 'missing-profile' ? `${profile}/absent` : mismatch === 'null-byte-profile' ? `${profile}\0` : profile})});
    await assert.rejects(f.call({beforeQuit: () => { marked++; }}), connectionError);
    assert.equal(f.requests.length, 3);
    assert.equal(marked, 0);
  });
}

test('canonical profile aliases match while both Quit guards retain the verified browser spelling', async t => {
  let reported = '';
  const f = await fixture(t, {proof: () => ({pid: PID, profile: reported})});
  reported = path.join(f.root, 'profile-alias');
  fs.symlinkSync(f.profile, reported, 'dir');
  assert.deepEqual(await f.call({profile: fs.realpathSync(f.profile)}), {acknowledged: true});
  const expression = f.requests[3]?.text;
  assert.equal(typeof expression, 'string');
  let quitCount = 0;
  const callbacks: (() => void)[] = [];
  const Services = {
    appinfo: {processID: PID},
    dirsvc: {get: () => ({path: reported})},
    tm: {dispatchToMainThread: (callback: () => void) => callbacks.push(callback)},
    startup: {quit: (flag: number) => { assert.equal(flag, 17); quitCount++; }},
  };
  assert.equal(runInNewContext(expression as string, {Services, Ci: {nsIFile: {}, nsIAppStartup: {eAttemptQuit: 17}}}), true);
  callbacks[0]!();
  assert.equal(quitCount, 1);
});

for (const change of ['pid', 'profile'] as const) {
  test(`fixed expression checks ${change} before dispatch and again inside queued callback`, async t => {
    const f = await fixture(t);
    await f.call();
    const callbacks: (() => void)[] = [];
    let currentProfile = f.profile;
    let quitCount = 0;
    const Services = {
      appinfo: {processID: PID},
      dirsvc: {get: () => ({path: currentProfile})},
      tm: {dispatchToMainThread: (callback: () => void) => callbacks.push(callback)},
      startup: {quit: () => { quitCount++; }},
    };
    const execute = () => runInNewContext(f.requests[3]?.text as string, {Services, Ci: {nsIFile: {}, nsIAppStartup: {eAttemptQuit: 17}}});
    assert.equal(execute(), true);
    if (change === 'pid') Services.appinfo.processID++;
    else currentProfile = f.root;
    callbacks[0]!();
    assert.equal(quitCount, 0);
    assert.equal(execute(), false);
    assert.equal(callbacks.length, 1);
  });
}

test('beforeQuit runs once after proof and before the guarded request reaches the socket', async t => {
  let marked = 0;
  const f = await fixture(t, {onRequest: (_request, index) => {
    assert.equal(marked, index === 3 ? 1 : 0);
    return false;
  }});
  await f.call({beforeQuit: () => { assert.equal(f.requests.length, 3); marked++; }});
  assert.equal(marked, 1);
});

test('a failed beforeQuit callback sends no Quit and hides its private error', async t => {
  const f = await fixture(t);
  await assert.rejects(f.call({beforeQuit: () => { throw Error('PRIVATE METADATA'); }}), error => connectionError(error) && !(error as Error).message.includes('PRIVATE'));
  assert.equal(f.requests.length, 3);
});

for (const greeting of [
  Buffer.from('0:'), Buffer.from('01:x'), Buffer.from('-1:x'), Buffer.from('1.2:x'),
  Buffer.from('123456'), Buffer.from('65537:'), Buffer.from('5:abcde'), frame([]), frame(null),
  Buffer.from([0xb1, 58, 49]), Buffer.from([51, 58, 34, 0xff, 34]),
  frame({from: 'root', applicationType: 'unsupported'}), frame({applicationType: 'browser'}),
]) {
  test(`invalid framing or greeting ${greeting.toString('hex').slice(0, 24)} fails closed`, async t => {
    const f = await fixture(t, {greeting});
    await assert.rejects(f.call(), connectionError);
    assert.equal(f.requests.length, 0);
  });
}

test('an exact 64 KiB frame is accepted; an oversized unrelated frame still fails closed', async t => {
  const prefix = {from: 'unrelated', type: 'event', padding: ''};
  const packet = {...prefix, padding: 'a'.repeat(65536 - Buffer.byteLength(JSON.stringify(prefix)))};
  assert.equal(Buffer.byteLength(JSON.stringify(packet)), 65536);
  const f = await fixture(t, {onRequest: (_request, index, socket, f) => {
    if (index !== 0) return false;
    f.send(socket, packet, {from: 'root', processDescriptor: {actor: DESCRIPTOR, id: 0, isParent: true}});
    return true;
  }});
  assert.deepEqual(await f.call(), {acknowledged: true});
  const oversize = await fixture(t, {onRequest: (_request, _index, socket) => { socket.write(Buffer.from('65537:')); return true; }});
  await assert.rejects(oversize.call(), connectionError);
  assert.equal(oversize.requests.length, 1);
});

test('the total input bound rejects a stream of otherwise valid unrelated frames', async t => {
  const f = await fixture(t, {onRequest: (_request, _index, socket, f) => {
    f.send(socket, ...Array.from({length: 32}, () => ({from: 'unrelated', type: 'event', padding: 'x'.repeat(60000)})));
    return true;
  }});
  await assert.rejects(f.call(), connectionError);
  assert.equal(f.requests.length, 1);
});

test('early evaluation storage is bounded even for unrelated result IDs', async t => {
  const f = await fixture(t, {onRequest: (_request, index, socket, f) => {
    if (index !== 2) return false;
    f.send(socket, ...Array.from({length: 17}, (_, id) => result(id, false)));
    return true;
  }});
  await assert.rejects(f.call(), connectionError);
  assert.equal(f.requests.length, 3);
});

for (const invalid of ['parent', 'target', 'error', 'proof-exception', 'proof-shape', 'ack', 'quit-false', 'quit-error']) {
  test(`unsupported ${invalid} response fails without exposing its payload`, async t => {
    const at = invalid === 'parent' ? 0 : invalid === 'target' ? 1 : invalid.startsWith('quit') ? 3 : 2;
    const f = await fixture(t, {onRequest: (_request, index, socket, f) => {
      if (index !== at) return false;
      if (invalid === 'parent') f.send(socket, {from: 'root', processDescriptor: {actor: DESCRIPTOR, id: 1, isParent: false}});
      else if (invalid === 'target') f.send(socket, {from: DESCRIPTOR, target: {consoleActor: CONSOLE}});
      else if (invalid === 'ack') f.send(socket, {from: CONSOLE, resultID: {private: 'PRIVATE'}});
      else if (invalid === 'proof-shape') f.send(socket, ack('p'), result('p', {pid: PID, profile: f.profile}));
      else if (invalid === 'proof-exception') f.send(socket, ack('p'), {...result('p', 'PRIVATE'), exception: {message: 'PRIVATE'}});
      else if (invalid === 'quit-false') f.send(socket, ack('q'), result('q', false));
      else f.send(socket, {from: CONSOLE, error: 'unsupported', message: 'PRIVATE'});
      return true;
    }});
    await assert.rejects(f.call(), error => connectionError(error) && !(error as Error).message.includes('PRIVATE'));
    assert.equal(f.requests.length, at + 1);
  });
}

for (const at of [0, 2, 3]) {
  test(`connection closes during request ${at}: only a sent Quit permits an uncertain acknowledgement`, async t => {
    const f = await fixture(t, {onRequest: (_request, index, socket) => {
      if (index !== at) return false;
      socket.end();
      return true;
    }});
    if (at === 3) assert.deepEqual(await f.call(), {acknowledged: false});
    else await assert.rejects(f.call(), connectionError);
    assert.equal(f.requests.length, at + 1);
  });
}

test('a single timeout covers the entire handshake and proof', async t => {
  const f = await fixture(t, {onRequest: (_request, index, socket, f) => {
    if (index === 0) f.later(() => f.send(socket, {from: 'root', processDescriptor: {actor: DESCRIPTOR, id: 0, isParent: true}}), 30);
    else if (index === 1) f.later(() => f.send(socket, {from: DESCRIPTOR, process: {consoleActor: CONSOLE}}), 80);
    else return false;
    return true;
  }});
  await assert.rejects(f.call({timeoutMs: 70}), connectionError);
  assert.ok(f.requests.length >= 1 && f.requests.length <= 2);
});

test('timeout after dispatch reports uncertain acknowledgement and closes the socket', async t => {
  const f = await fixture(t, {onRequest: (_request, index) => index === 3});
  assert.deepEqual(await f.call({timeoutMs: 300}), {acknowledged: false});
  assert.equal(f.requests.length, 4);
  const closed = Promise.all([...f.sockets].map(socket => once(socket, 'close')));
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([closed, new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('client left the socket open')), 500); })]);
  } finally { clearTimeout(timeout); }
  assert.equal(f.sockets.size, 0);
});

for (const at of ['already', 'greeting', 'proof', 'beforeQuit', 'quit'] as const) {
  test(`abort at ${at} always returns CANCELLED and removes its signal listener`, async t => {
    const controller = new AbortController();
    if (at === 'already') controller.abort();
    const f = await fixture(t, {
      greeting: at === 'greeting' ? false : undefined,
      onRequest: (_request, index) => {
        if ((at === 'proof' && index === 2) || (at === 'quit' && index === 3)) { controller.abort(); return true; }
        return false;
      },
    });
    let marked = 0;
    if (at === 'greeting') f.later(() => controller.abort(), 20);
    await assert.rejects(f.call({signal: controller.signal, beforeQuit: () => { marked++; if (at === 'beforeQuit') controller.abort(); }}), cancelled);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    assert.equal(marked, at === 'beforeQuit' || at === 'quit' ? 1 : 0);
    if (at !== 'quit') assert.ok(f.requests.length <= 3);
  });
}

test('invalid inputs and a missing profile fail before any socket connection', async t => {
  const f = await fixture(t);
  for (const extra of [{port: 0}, {port: 65536}, {pid: -1}, {pid: 0.5}, {timeoutMs: 0}, {timeoutMs: Infinity}, {profile: 'relative'}, {profile: `${f.profile}\0`}, {profile: `${f.profile}/missing`}]) {
    await assert.rejects(f.call(extra), connectionError);
  }
  assert.equal(f.sockets.size, 0);
  assert.equal(f.requests.length, 0);
});

test('connection refusal becomes a safe connection-required error', async t => {
  const f = await fixture(t);
  const unused = net.createServer();
  await new Promise<void>(resolve => unused.listen(0, '127.0.0.1', resolve));
  const address = unused.address();
  assert.ok(address && typeof address === 'object');
  await new Promise<void>(resolve => unused.close(() => resolve()));
  await assert.rejects(f.call({port: address.port}), connectionError);
});
