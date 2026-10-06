import {emptyHiltonPrepareResult,hiltonPrepareVersion,type HiltonPrepareRequest} from '../src/hotel/hilton-prepare-protocol.js';
import {emptyMarriottPublicPrices,marriottPublicPriceVersion,type MarriottPublicPriceRequest} from '../src/hotel/marriott-public-price-protocol.js';
import {emptyIhgPriceResult,ihgPriceVersion,type IhgPriceRequest} from '../src/hotel/ihg-price-protocol.js';
import {emptyIhgPrepareResult,ihgPrepareVersion,type IhgPrepareRequest} from '../src/hotel/ihg-prepare-protocol.js';
import {emptyIhgActivationResult,ihgActivationVersion,type IhgActivationRequest} from '../src/hotel/ihg-activation-protocol.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import net from 'node:net';
import {WebSocket} from 'ws';
import {createHotelHost, HotelHostError, type HotelHost} from '../src/hotel/host.js';
import {hotelCapabilities, hotelProtocolVersion, type HotelAccountRequest, type HotelAccountResult} from '../src/hotel/protocol.js';
import {discoveryRevision} from '../src/hotel/discovery-protocol.js';
import {hiltonRecoveryVersion} from '../src/hotel/recovery-protocol.js';
import {observationRequest,observationResult} from './hotel-observation-fixtures.js';

// These tests exercise the host with real loopback HTTP/WebSocket connections.
// Proofs and tokens below are synthetic; no installed extension or account is used.
const token = 'a'.repeat(64);
const extensionId = 'a'.repeat(32);
const origin = `chrome-extension://${extensionId}`;
const proof = {salt: 'b'.repeat(64), identityDigest: 'c'.repeat(64)};
const attach: HotelAccountRequest = {source: 'hilton', profile: 'personal', action: 'attach', salt: proof.salt, nonce: 'd'.repeat(64)};
const check: HotelAccountRequest = {source: 'hilton', profile: 'personal', action: 'check', expected: proof};
const authenticated: HotelAccountResult = {status: 'authenticated', proof, confirmation: attach.nonce};
const checked: HotelAccountResult = {status: 'authenticated', proof, confirmation: null, loginObservation:{version:1,rows:[],truncated:false}};
const manuallyChecked: HotelAccountResult = checked;
const signal = () => new AbortController().signal;
const hello = {type: 'hello', token, version: hotelProtocolVersion, capabilities: hotelCapabilities};
const testOptions = {timeout: 5000};
interface Command {type: 'hotel-command'; id: string; request: HotelAccountRequest}

async function unusedPort(): Promise<number> {
 const reservation = net.createServer();
 reservation.listen(0, '127.0.0.1');
 await once(reservation, 'listening');
 const address = reservation.address();
 assert.ok(address && typeof address !== 'string');
 await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
 return address.port;
}
async function message(client: WebSocket): Promise<Record<string, unknown>> {
 const [raw] = await once(client, 'message', {signal: AbortSignal.timeout(2000)});
 return JSON.parse(raw.toString()) as Record<string, unknown>;
}
function send(client: WebSocket, value: unknown): void {client.send(JSON.stringify(value));}
function rejected(promise: Promise<unknown>, reason: HotelHostError['reason']): Promise<void> {
 return assert.rejects(promise, error => error instanceof HotelHostError && error.reason === reason);
}
function observed<T>(promise: Promise<T>): {promise: Promise<T>; settled: () => boolean} {
 let settled = false;
 void promise.then(() => {settled = true;}, () => {settled = true;});
 return {promise, settled: () => settled};
}
async function ping(client: WebSocket): Promise<void> {
 const incoming = message(client);
 send(client, {type: 'ping'});
 assert.deepEqual(await incoming, {type: 'pong'});
}
function result(command: Command, outcome: HotelAccountResult = authenticated, changes: Record<string, unknown> = {}): Record<string, unknown> {
 return {type: 'hotel-result', id: command.id, source: command.request.source, profile: command.request.profile,
  result: outcome, cleanupComplete: true, ...changes};
}
async function command(host: HotelHost, client: WebSocket, request = attach, abortSignal = signal(), timeout = 2000,
 onProgress?: (event: 'login-required' | 'account-confirmation') => void): Promise<{command: Command; answer: Promise<HotelAccountResult>}> {
 const incoming = message(client);
 const answer = host.run(request, abortSignal, timeout, onProgress);
 // Install a rejection handler immediately, including for tests that inspect cancellation first.
 void answer.catch(() => {});
 let value = await incoming;
 // Hilton account commands first negotiate the Hilton capability (once per live socket).
 if (value.type === 'hotel-hilton-recovery-version') {
  const next = message(client);
  send(client, {type: value.type, id: value.id, version: hiltonRecoveryVersion});
  value = await next;
 }
 assert.equal(value.type, 'hotel-command');
 assert.match(String(value.id), /^[a-f0-9]{32}$/);
 assert.deepEqual(value.request, request);
 return {command: value as unknown as Command, answer};
}
async function fixture(t: TestContext, cleanupTimeoutMs = 1000) {
 const port = await unusedPort();
 const connection = {port, token, extensionId};
 const host = await createHotelHost(connection, {cleanupTimeoutMs});
 const clients = new Set<WebSocket>();
 t.after(async () => {
  for (const client of clients) client.terminate();
  await host.close();
 });
 const open = async (options: {origin?: string; path?: string; host?: string} = {}) => {
  const client = new WebSocket(`ws://127.0.0.1:${port}${options.path ?? '/browser'}`, {
   origin: options.origin ?? origin, ...(options.host ? {headers: {Host: options.host}} : {}),
  });
  clients.add(client);
  client.on('error', () => {});
  await once(client, 'open', {signal: AbortSignal.timeout(2000)});
  return client;
 };
 const connect = async () => {
  const client = await open();
  const ready = message(client);
  send(client, hello);
  assert.deepEqual(await ready, {type: 'ready'});
  return client;
 };
 return {host, port, connection, open, connect};
}

test('hotel handshake and attach/check/manual round trips preserve request scope and account proof', testOptions, async t => {
 const {host, connect} = await fixture(t);
 const waiting = host.wait(signal(), 2000);
 const client = await connect();
 await waiting;
 await host.wait(signal(), 2000);
 const ids = new Set<string>();
 for (const [request, outcome] of [[attach, authenticated], [check, checked], [{...check, action: 'manual'}, manuallyChecked]] as const) {
  const operation = await command(host, client, request);
  assert.equal(ids.has(operation.command.id), false, 'each command has a fresh request ID');
  ids.add(operation.command.id);
  send(client, result(operation.command, outcome));
  assert.deepEqual(await operation.answer, outcome);
 }
});

test('wrong upgrade origin, URL or Host header cannot claim the hotel connection', testOptions, async t => {
 const {host, open, connect} = await fixture(t);
 for (const options of [{origin: `chrome-extension://${'b'.repeat(32)}`}, {path: '/other'}, {host: 'localhost:1234'}]) {
  await assert.rejects(open(options));
 }
 await rejected(host.run(attach, signal()), 'connection-required');
 const client = await connect();
 await ping(client);
});

test('invalid tokens and malformed hello messages cannot authenticate or consume a connection waiter', testOptions, async t => {
 const {host, open, connect} = await fixture(t);
 const waiting = observed(host.wait(signal(), 2000));
 for (const value of [{...hello, token: 'e'.repeat(64)}, {...hello, token: 'short'}, null, ['hello'], {type: 'ping'}]) {
  const client = await open();
  const closed = once(client, 'close', {signal: AbortSignal.timeout(2000)});
  send(client, value);
  await closed;
  assert.equal(waiting.settled(), false);
 }
 await connect();
 await waiting.promise;
});

test('unsupported version, capabilities and extra hello fields require an extension update', testOptions, async t => {
 for (const changes of [{version: hotelProtocolVersion + 1}, {version:3,capabilities:['hotel-account-v2','hotel-hilton-search-observation-v1']}, {capabilities: []}, {capabilities: [...hotelCapabilities, 'flight-search']}, {profile: 'untrusted'}]) {
  await t.test(JSON.stringify(changes), async child => {
   const {host, open, connect} = await fixture(child);
   const waiting = rejected(host.wait(signal(), 2000), 'update-required');
   const client = await open();
   const closed = once(client, 'close', {signal: AbortSignal.timeout(2000)});
   send(client, {...hello, ...changes});
   await waiting;
   await closed;
   await connect();
   await host.wait(signal(), 2000);
  });
 }
});

test('token-authenticated duplicate peers cancel cleanup and leave the host unusable', testOptions, async t => {
 for(const changes of [{}, {version:hotelProtocolVersion+1}, {capabilities:[]}])await t.test(JSON.stringify(changes),async child=>{
  const {host,open,connect}=await fixture(child);
  const client=await connect(),operation=await command(host,client),answer=observed(operation.answer);
  const cancellation=message(client),duplicate=await open();
  const closed=once(duplicate,'close',{signal:AbortSignal.timeout(2000)});
  send(duplicate,{...hello,...changes});await closed;
  assert.deepEqual(await cancellation,{type:'hotel-cancel',id:operation.command.id});
  assert.equal(answer.settled(),false,'the operation waits for owned cleanup');
  send(client,result(operation.command));await rejected(answer.promise,'busy');
  await rejected(host.run(check,signal()),'busy');await rejected(host.wait(signal()),'busy');
 });
});

test('invalid request fields fail before dispatch and leave a connected peer usable', testOptions, async t => {
 const {host, connect} = await fixture(t);
 const client = await connect();
 for (const request of [null, {...attach, source: 'marriott'}, {...attach, profile: '../other'}, {...attach, url: 'https://example.com'},
  {...attach, nonce: 'short'}, {...check, expected: {...proof, memberId: 'untrusted'}}]) {
  await rejected(host.run(request as unknown as HotelAccountRequest, signal()), 'invalid-response');
  await ping(client);
 }
});

test('wrong response scope, confirmation, account identity and extra fields cannot authenticate', testOptions, async t => {
 const cases: {name: string; request?: HotelAccountRequest; outcome?: HotelAccountResult; changes?: Record<string, unknown>}[] = [
  {name: 'wrong source', changes: {source: 'marriott'}},
  {name: 'wrong profile', changes: {profile: 'other'}},
  {name: 'wrong attach nonce', outcome: {...authenticated, confirmation: 'e'.repeat(64)}},
  {name: 'missing attach confirmation', outcome: {...authenticated, confirmation: null}},
  {name: 'wrong attach salt', outcome: {...authenticated, proof: {...proof, salt: 'e'.repeat(64)}}},
  {name: 'changed bound identity', request: check, outcome: {...checked, proof: {...proof, identityDigest: 'e'.repeat(64)}}},
  {name: 'changed bound salt', request: check, outcome: {...checked, proof: {...proof, salt: 'e'.repeat(64)}}},
  {name: 'unexpected check confirmation', request: check, outcome: authenticated},
  {name: 'extra response field', changes: {identity: 'must-not-be-accepted'}},
  {name: 'success cannot have a diagnostic stage', outcome: {...authenticated,stage:'sdk-missing'} as any},
  {name: 'unknown diagnostic stage', outcome: {status:'site-changed',stage:'private account text'} as any},
  {name: 'diagnostic cannot include extra fields', outcome: {status:'site-changed',stage:'sdk-missing',details:'private'} as any},
 ];
 for (const scenario of cases) await t.test(scenario.name, async child => {
  const {host, connect} = await fixture(child);
  const client = await connect();
  const operation = await command(host, client, scenario.request ?? attach);
  const denied = rejected(operation.answer, 'invalid-response');
  const closed = once(client, 'close', {signal: AbortSignal.timeout(2000)});
  send(client, result(operation.command, scenario.outcome ?? authenticated, scenario.changes));
  await denied;
  await closed;
  await rejected(host.run(check, signal()), 'connection-required');
 });
});

test('validated account diagnostics cross the host only after owned cleanup',testOptions,async t=>{
 const {host,connect}=await fixture(t);const client=await connect();
 const operation=await command(host,client);
 const outcome:HotelAccountResult={status:'site-changed',stage:'guest-promise-missing'};
 send(client,result(operation.command,outcome));assert.deepEqual(await operation.answer,outcome);
 const next=await command(host,client);const denied=rejected(next.answer,'cleanup-failed');
 send(client,result(next.command,outcome,{cleanupComplete:false}));await denied;
});

test('unrelated request IDs are ignored while the matching response can complete', testOptions, async t => {
 const {host, connect} = await fixture(t);
 const client = await connect();
 const operation = await command(host, client);
 const answer = observed(operation.answer);
 const wrongId = operation.command.id === 'f'.repeat(32) ? 'e'.repeat(32) : 'f'.repeat(32);
 send(client, result(operation.command, authenticated, {id: wrongId, profile: 'other'}));
 await ping(client);
 assert.equal(answer.settled(), false);
 send(client, result(operation.command));
 assert.deepEqual(await answer.promise, authenticated);
});

test('cleanup proof is mandatory even for valid authenticated and signed-out results', testOptions, async t => {
 for (const scenario of [
  {name: 'authenticated without completed cleanup', outcome: authenticated, cleanup: false, reason: 'cleanup-failed'},
  {name: 'signed-out without completed cleanup', outcome: {status: 'signed-out'} as HotelAccountResult, cleanup: false, reason: 'cleanup-failed'},
  {name: 'missing cleanup flag', outcome: authenticated, cleanup: undefined, reason: 'invalid-response'},
  {name: 'non-boolean cleanup flag', outcome: authenticated, cleanup: 'true', reason: 'invalid-response'},
 ] as const) await t.test(scenario.name, async child => {
  const {host, connect} = await fixture(child);
  const client = await connect();
  const operation = await command(host, client);
  const denied = rejected(operation.answer, scenario.reason);
  const closed = once(client, 'close', {signal: AbortSignal.timeout(2000)});
  send(client, result(operation.command, scenario.outcome, {cleanupComplete: scenario.cleanup}));
  await denied;
  await closed;
 });
});

test('abort waits for cleanup acknowledgment, suppresses later progress and never returns late authentication', testOptions, async t => {
 const {host, connect} = await fixture(t);
 const client = await connect();
 const abort = new AbortController();
 const progress: string[] = [];
 const operation = await command(host, client, attach, abort.signal, 2000, event => progress.push(event));
 const answer = observed(operation.answer);
 send(client, {type: 'hotel-progress', id: operation.command.id, source: attach.source, profile: attach.profile, event: 'account-confirmation'});
 await ping(client);
 assert.deepEqual(progress, ['account-confirmation']);
 const cancellation = message(client);
 abort.abort();
 assert.deepEqual(await cancellation, {type: 'hotel-cancel', id: operation.command.id});
 send(client, {type: 'hotel-progress', id: operation.command.id, source: attach.source, profile: attach.profile, event: 'login-required'});
 await ping(client);
 assert.deepEqual(progress, ['account-confirmation']);
 assert.equal(answer.settled(), false, 'abort is pending until owned-tab cleanup is acknowledged');
 await rejected(host.run(check, signal()), 'busy');
 const denied = rejected(answer.promise, 'cancelled');
 send(client, result(operation.command));
 await denied;
 const next = await command(host, client, check);
 send(client, result(next.command, checked));
 assert.deepEqual(await next.answer, checked);
});

test('operation timeout requests cancellation and waits for cleanup before reporting timeout', testOptions, async t => {
 const {host, connect} = await fixture(t);
 const client = await connect();
 // Negotiate readiness first: this test covers cancellation of a dispatched
 // command; the separate capability-budget test covers pre-dispatch expiry.
 const ready = await command(host, client, check);
 send(client, result(ready.command, checked));
 assert.deepEqual(await ready.answer, checked);
 const operation = await command(host, client, check, signal(), 30);
 const answer = observed(operation.answer);
 assert.deepEqual(await message(client), {type: 'hotel-cancel', id: operation.command.id});
 await ping(client);
 assert.equal(answer.settled(), false);
 await rejected(host.run(check, signal()), 'busy');
 const denied = rejected(answer.promise, 'timeout');
 send(client, result(operation.command, {status: 'cancelled',loginObservation:{version:1,rows:[],truncated:false}}));
 await denied;
});

test('missing cancellation cleanup acknowledgment fails and disconnects the peer', testOptions, async t => {
 const {host, connect} = await fixture(t, 30);
 const client = await connect();
 const abort = new AbortController();
 const operation = await command(host, client, attach, abort.signal);
 const denied = rejected(operation.answer, 'cleanup-failed');
 const cancellation = message(client);
 const closed = once(client, 'close', {signal: AbortSignal.timeout(2000)});
 abort.abort();
 assert.deepEqual(await cancellation, {type: 'hotel-cancel', id: operation.command.id});
 await denied;
 await closed;
 await rejected(host.run(check, signal()), 'connection-required');
});

test('disconnect during an operation is a cleanup failure and a new peer can reconnect', testOptions, async t => {
 const {host, connect} = await fixture(t);
 const client = await connect();
 const operation = await command(host, client);
 const denied = rejected(operation.answer, 'cleanup-failed');
 client.terminate();
 await denied;
 const replacement = await connect();
 const next = await command(host, replacement, check);
 const signedOut:HotelAccountResult={status:'signed-out',loginObservation:{version:1,rows:[],truncated:false}};
 send(replacement, result(next.command, signedOut));
 assert.deepEqual(await next.answer, signedOut);
});

test('host close retains its listener until cancellation cleanup completes, then releases the port', testOptions, async t => {
 const {host, connect, connection} = await fixture(t);
 const client = await connect();
 const operation = await command(host, client);
 const denied = rejected(operation.answer, 'cancelled');
 const cancellation = message(client);
 const closing = observed(host.close());
 assert.deepEqual(await cancellation, {type: 'hotel-cancel', id: operation.command.id});
 await ping(client);
 assert.equal(closing.settled(), false);
 await rejected(createHotelHost(connection), 'busy');
 await rejected(host.run(check, signal()), 'cancelled');
 await rejected(host.wait(signal()), 'cancelled');
 send(client, result(operation.command, {status: 'cancelled'}));
 await denied;
 await closing.promise;
 await host.close();
 const replacement = await createHotelHost(connection);
 await replacement.close();
});

test('connection waiting distinguishes missing peers and cancellation, and close releases waiters', testOptions, async t => {
 const {host} = await fixture(t);
 await rejected(host.wait(signal(), 20), 'connection-required');
 const abort = new AbortController();
 const cancelled = rejected(host.wait(abort.signal, 2000), 'cancelled');
 abort.abort();
 await cancelled;
 await rejected(host.run(attach, abort.signal), 'cancelled');
 const waiting = rejected(host.wait(signal(), 2000), 'cancelled');
 await host.close();
 await waiting;
});

test('a progress callback exception cancels safely and still requires cleanup acknowledgment', testOptions, async t => {
 const {host, connect} = await fixture(t);
 const client = await connect();
 let calls = 0;
 const operation = await command(host, client, attach, signal(), 2000, () => {
  calls++;
  throw new Error('synthetic consumer failure');
 });
 const answer = observed(operation.answer);
 const cancellation = message(client);
 send(client, {type: 'hotel-progress', id: operation.command.id, source: attach.source, profile: attach.profile, event: 'account-confirmation'});
 assert.deepEqual(await cancellation, {type: 'hotel-cancel', id: operation.command.id});
 assert.equal(calls, 1);
 await ping(client);
 assert.equal(answer.settled(), false);
 await rejected(host.run(check, signal()), 'busy');
 const denied = rejected(answer.promise, 'cancelled');
 send(client, result(operation.command));
 await denied;
 await ping(client);
});

test('malformed JSON during a request disconnects without treating absent cleanup as success', testOptions, async t => {
 const {host, connect} = await fixture(t);
 const client = await connect();
 const operation = await command(host, client);
 const denied = rejected(operation.answer, 'cleanup-failed');
 const closed = once(client, 'close', {signal: AbortSignal.timeout(2000)});
 client.send('{malformed');
 await denied;
 await closed;
});

test('account and observation share one pending slot and cancellation waits for cleanup',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect();
 const account=await command(host,client,check);
 await rejected(host.observe(observationRequest,signal()),'busy');
 send(client,result(account.command,checked));await account.answer;
 const abort=new AbortController(),incoming=message(client),answer=observed(host.observe(observationRequest,abort.signal,2000));
 const commandValue=await incoming;assert.deepEqual(commandValue.request,observationRequest);
 await rejected(host.run(check,signal()),'busy');await rejected(host.observe(observationRequest,signal()),'busy');
 const cancellation=message(client);abort.abort();assert.deepEqual(await cancellation,{type:'hotel-cancel',id:commandValue.id});
 await ping(client);assert.equal(answer.settled(),false);
 const denied=rejected(answer.promise,'cancelled');
 send(client,{type:'hotel-result',id:commandValue.id,source:'hilton',profile:observationRequest.profile,result:observationResult(),cleanupComplete:true});await denied;
 const next=await command(host,client,check);send(client,result(next.command,checked));assert.deepEqual(await next.answer,checked);
});

test('observation validates binding, query, result kind and cleanup before releasing evidence',testOptions,async t=>{
 for(const scenario of ['success','proof','query','account-result','cleanup'] as const)await t.test(scenario,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),incoming=message(client);
  const answer=host.observe(observationRequest,signal(),2000);void answer.catch(()=>{});const commandValue=await incoming;
  const value=observationResult();
  if(scenario==='proof')value.proof.identityDigest='f'.repeat(64);
  if(scenario==='query')value.evidence!.navigation.destination='Another city';
  const denied=scenario==='success'?undefined:rejected(answer,scenario==='cleanup'?'cleanup-failed':'invalid-response');
  send(client,{type:'hotel-result',id:commandValue.id,source:'hilton',profile:observationRequest.profile,result:scenario==='account-result'?checked:value,cleanupComplete:scenario!=='cleanup'});
  if(denied)await denied;else assert.deepEqual(await answer,value);
 });
});

test('an installed account-only hotel bundle requires Reload for observation capability',testOptions,async t=>{
 const {host,open}=await fixture(t),client=await open(),waiting=rejected(host.wait(signal(),2000),'update-required');
 send(client,{...hello,version:1,capabilities:['hotel-account-v1']});await waiting;
});

test('provider discovery uses the existing single slot and exact source/result scope',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect();
 const {discoveryAction}=await import('../src/hotel/discovery-protocol.js');
 const {emptyDiscovery}=await import('../src/hotel/discovery-flow.js');
 const request={source:'hyatt' as const,profile:'synthetic',action:discoveryAction,step:'entry'} as const;
 const incoming=message(client),answer=host.discover(request,signal(),2000);void answer.catch(()=>{});
 const probe=await incoming;assert.equal(probe.type,'hotel-discovery-version');
 await rejected(host.run(check,signal()),'busy');
 const next=message(client);send(client,{...probe,version:discoveryRevision});const command=await next;
 await rejected(host.run(check,signal()),'busy');await rejected(host.observe(observationRequest,signal()),'busy');
 send(client,{type:'hotel-result',id:command.id,source:request.source,profile:request.profile,result:emptyDiscovery(request,'permission-required'),cleanupComplete:true});
 const received=await answer;assert.equal(received.outcome,'permission-required');assert.equal(received.context,'unverified-browser');assert.equal(received.evidence,null);
 const account=await commandAfterDiscovery();assert.equal(account.status,'authenticated');
 async function commandAfterDiscovery(){const ready=message(client),next=host.run(check,signal());const sent=await acceptHiltonProbe(client,ready);send(client,{type:'hotel-result',id:sent.id,source:check.source,profile:check.profile,result:checked,cleanupComplete:true});return next;}
});

test('a discovery result cannot accept a bound account proof',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect();
 const {discoveryAction}=await import('../src/hotel/discovery-protocol.js');
 const {emptyDiscovery}=await import('../src/hotel/discovery-flow.js');
 const request={source:'marriott' as const,profile:'synthetic',action:discoveryAction,step:'entry'} as const;
 const incoming=message(client),answer=host.discover(request,signal(),2000);void answer.catch(()=>{});const probe=await incoming;const next=message(client);send(client,{...probe,version:discoveryRevision});const command=await next;
 send(client,{type:'hotel-result',id:command.id,source:request.source,profile:request.profile,result:{...emptyDiscovery(request,'permission-required'),proof},cleanupComplete:true});
 await rejected(answer,'invalid-response');
});

test('price results require exact query, account, bounded fields and owned cleanup',testOptions,async t=>{
 const {emptyPriceResult}=await import('../src/hotel/price-flow.js');
 const request={source:'hilton',profile:'synthetic',action:'search-prices-v1',expected:proof,query:{destination:'Miami, FL, United States',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']},scanLimit:1,name:null,brand:null} as const;
 for(const scenario of ['success','query','proof','private-field','cleanup','account-result'] as const)await t.test(scenario,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),incoming=message(client);
  const input=structuredClone(request) as unknown as import('../src/hotel/price-protocol.js').HiltonPriceRequest;
  const answer=host.search(input,signal(),2000);void answer.catch(()=>{});const sent=await incoming;
  assert.deepEqual(sent.request,input);await rejected(host.run(check,signal()),'busy');
  const value:any=emptyPriceResult(input,'complete','completed');value.resolvedDestination='Miami, Florida, USA';
  if(scenario==='query')value.query={...value.query,destination:'Paris'};
  if(scenario==='proof')value.proof={...proof,identityDigest:'f'.repeat(64)};
  if(scenario==='private-field')value.rawGuest={secret:'synthetic'};
  send(client,{type:'hotel-result',id:sent.id,source:'hilton',profile:'synthetic',result:scenario==='account-result'?checked:value,cleanupComplete:scenario!=='cleanup'});
  if(scenario==='success')assert.deepEqual(await answer,value);else await rejected(answer,scenario==='cleanup'?'cleanup-failed':'invalid-response');
 });
});

const recoveryRequest=()=>({source:'hilton' as const,profile:'synthetic',action:'recover' as const,expected:{...proof},credential:{username:'synthetic@example.test',password:'synthetic-password'},automaticTimeoutMs:5000});
// Hilton recovery v17: an authenticated result carries its finite evidence.
const recovered={status:'authenticated',proof,passwordSubmission:true,human:'none'};
// Hilton recovery v12 negotiates a credential-free probe before the command.
async function acceptHiltonProbe(client:WebSocket,incoming:Promise<Record<string,unknown>>):Promise<Record<string,any>>{
 const probe=await incoming;assert.deepEqual(Object.keys(probe).sort(),['id','type']);assert.equal(probe.type,'hotel-hilton-recovery-version');
 const next=message(client);send(client,{type:probe.type,id:probe.id,version:hiltonRecoveryVersion});return next as Promise<Record<string,any>>;
}
test('recovery sends the fixed secret payload once, immediately scrubs it and retains immutable nonsecret scope',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect(),request=recoveryRequest();
 const before=structuredClone(request),incoming=message(client),answer=host.recover(request,signal());void answer.catch(()=>{});
 const sent=await acceptHiltonProbe(client,incoming);
 // The probe's elapsed time is subtracted from the promised automatic time.
 const sentTimeout=sent.request.automaticTimeoutMs as number;assert.ok(sentTimeout<=before.automaticTimeoutMs&&sentTimeout>=1000);
 assert.deepEqual({...sent.request,automaticTimeoutMs:before.automaticTimeoutMs},before);
 assert.deepEqual(request.credential,{username:'',password:''});
 // Response validation must not depend on caller-owned mutable proof or credentials.
 request.expected.identityDigest='f'.repeat(64);
 const busy=recoveryRequest();await rejected(host.recover(busy,signal()),'busy');assert.deepEqual(busy.credential,{username:'',password:''});
 send(client,{type:'hotel-result',id:sent.id,source:'hilton',profile:'synthetic',result:recovered,cleanupComplete:true});
 assert.deepEqual(await answer,recovered);
});

test('recovery scrubs connection and validation failures and never returns private error details',testOptions,async t=>{
 const {host}=await fixture(t);
 const request=recoveryRequest();await rejected(host.recover(request,signal()),'connection-required');assert.deepEqual(request.credential,{username:'',password:''});
 const invalid={...recoveryRequest(),url:'https://example.test'};
 try{await host.recover(invalid,signal());assert.fail('must reject');}catch(error){assert.equal(error instanceof HotelHostError,true);assert.equal((error as HotelHostError).reason,'invalid-response');assert.equal(JSON.stringify(error).includes('synthetic-password'),false);}
 assert.deepEqual(invalid.credential,{username:'',password:''});
});

test('recovery rejects wrong proof, unbounded or missing evidence fields and missing cleanup',testOptions,async t=>{
 for(const kind of ['proof','extra','cleanup','v16-shape','submission','human'] as const)await t.test(kind,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.recover(recoveryRequest(),signal());void answer.catch(()=>{});
  const sent=await acceptHiltonProbe(client,incoming);const value:Record<string,unknown>={...recovered,proof:kind==='proof'?{...proof,identityDigest:'f'.repeat(64)}:proof};
  if(kind==='extra')value.raw='private';
  if(kind==='v16-shape'){delete value.passwordSubmission;delete value.human;}
  if(kind==='submission')value.passwordSubmission='dispatched';
  if(kind==='human')value.human='partial';
  send(client,{type:'hotel-result',id:sent.id,source:'hilton',profile:'synthetic',result:value,cleanupComplete:kind!=='cleanup'});
  await rejected(answer,kind==='cleanup'?'cleanup-failed':'invalid-response');
 });
});

test('genuine recovery progress extends only once and cancellation still waits for cleanup',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect(),controller=new AbortController(),incoming=message(client);
 let progress=0;const request=recoveryRequest(),answer=observed(host.recover(request,controller.signal,()=>{progress++;assert.deepEqual(request.credential,{username:'',password:''});}));
 const sent=await acceptHiltonProbe(client,incoming);
 send(client,{type:'hotel-progress',id:sent.id,source:'hilton',profile:'synthetic',event:'verification-ready'});
 await new Promise(resolve=>setTimeout(resolve,1100));assert.equal(progress,1);assert.equal(answer.settled(),false);
 const cancellation=message(client);controller.abort();assert.deepEqual(await cancellation,{type:'hotel-cancel',id:sent.id});assert.equal(answer.settled(),false);
 send(client,{type:'hotel-result',id:sent.id,source:'hilton',profile:'synthetic',result:{status:'cancelled'},cleanupComplete:true});await rejected(answer.promise,'cancelled');
});

test('mismatched recovery verification progress cannot extend the operation',testOptions,async t=>{
 for(const kind of ['scope','event'] as const)await t.test(kind,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),incoming=message(client);let calls=0;
  const answer=host.recover(recoveryRequest(),signal(),()=>{calls++;});void answer.catch(()=>{});const sent=await acceptHiltonProbe(client,incoming);
  const progress={type:'hotel-progress',id:sent.id,source:'hilton',profile:'synthetic',event:'verification-ready'};
  send(client,{...progress,...(kind==='scope'?{profile:'other'}:kind==='event'?{event:'login-required'}:{})});
  await rejected(answer,'invalid-response');assert.equal(calls,0);
 });
});

test('Hilton recovery v12 probe is cached on the live socket and repeated after reconnect',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect();
 // prepareHiltonRecovery is probe-only and carries no credential.
 const first=message(client),ready=host.prepareHiltonRecovery!(signal());const probe=await first;
 assert.deepEqual(Object.keys(probe).sort(),['id','type']);assert.equal(probe.type,'hotel-hilton-recovery-version');
 send(client,{type:probe.type,id:probe.id,version:hiltonRecoveryVersion});await ready;
 // Same live socket: recover sends the command directly with the promised time intact.
 const request=recoveryRequest(),incoming=message(client),answer=host.recover(request,signal());void answer.catch(()=>{});
 const command=await incoming;assert.equal(command.type,'hotel-command');assert.equal((command.request as {automaticTimeoutMs:number}).automaticTimeoutMs,5000);
 send(client,{type:'hotel-result',id:command.id,source:'hilton',profile:'synthetic',result:recovered,cleanupComplete:true});await answer;
 // Disconnect invalidates the cache; the next recover probes the new socket again.
 const closed=once(client,'close');client.terminate();await closed;await new Promise(resolve=>setTimeout(resolve,100));
 const next=await connect(),again=message(next),second=host.recover(recoveryRequest(),signal());void second.catch(()=>{});
 const sent=await acceptHiltonProbe(next,again);assert.equal(sent.type,'hotel-command');
 send(next,{type:'hotel-result',id:sent.id,source:'hilton',profile:'synthetic',result:recovered,cleanupComplete:true});await second;
});
test('Hilton account commands negotiate the v14 capability, cached per live socket and repeated after reconnect',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect();
 // Current extension: probe, then the command.
 const firstIncoming=message(client),first=host.run(check,signal(),2000);void first.catch(()=>{});
 const sent=await acceptHiltonProbe(client,firstIncoming);assert.equal(sent.type,'hotel-command');send(client,result(sent as unknown as Command,checked));assert.deepEqual(await first,checked);
 // Same socket: cached, the command is sent directly.
 const incoming=message(client),cached=host.run(check,signal(),2000);void cached.catch(()=>{});
 const direct=await incoming;assert.equal(direct.type,'hotel-command');send(client,result(direct as unknown as Command,checked));await cached;
 // Reconnect invalidates the cache; the next Hilton account command probes again.
 const closed=once(client,'close');client.terminate();await closed;await new Promise(resolve=>setTimeout(resolve,100));
 const next=await connect(),again=message(next),second=host.run(attach,signal(),2000);void second.catch(()=>{});
 const resent=await acceptHiltonProbe(next,again);assert.equal(resent.type,'hotel-command');send(next,result(resent as unknown as Command));await second;
});
test('Hilton account commands to stale or silent extensions, or without enough caller time, are refused before dispatch',testOptions,async t=>{
 for(const version of [hiltonRecoveryVersion-1,undefined]){
  const {host,connect}=await fixture(t),client=await connect();
  const incoming=message(client),answer=host.run(check,signal(),2000);void answer.catch(()=>{});
  const stale=await incoming;assert.equal(stale.type,'hotel-hilton-recovery-version');
  const frames:unknown[]=[],collect=(raw:Buffer)=>frames.push(JSON.parse(raw.toString()));client.on('message',collect);
  if(version!==undefined)send(client,{type:stale.type,id:stale.id,version});
  await rejected(answer,'update-required');client.off('message',collect);
  assert.equal(frames.some(frame=>(frame as {type?:unknown}).type==='hotel-command'),false);
 }
 // The probe's time comes out of the caller's timeout; too little left is refused without a command.
 const {host,connect}=await fixture(t),client=await connect();
 const incoming=message(client),answer=host.run(check,signal(),900);void answer.catch(()=>{});
 const frames:unknown[]=[],collect=(raw:Buffer)=>frames.push(JSON.parse(raw.toString()));
 const probe=await incoming;client.on('message',collect);send(client,{type:probe.type,id:probe.id,version:hiltonRecoveryVersion});
 await rejected(answer,'timeout');client.off('message',collect);assert.equal(frames.some(frame=>(frame as {type?:unknown}).type==='hotel-command'),false);
});
test('the Hilton capability probe is scoped to Hilton account and recovery commands',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect();
 const incoming=message(client),answer=host.run({...check,source:'ihg'} as HotelAccountRequest,signal(),2000);void answer.catch(()=>{});
 assert.equal((await incoming).type,'hotel-ihg-account-version','IHG keeps its own capability probe');
});

test('Hilton recovery v12 stale or silent extensions get no credential command',testOptions,async t=>{
 for(const version of [hiltonRecoveryVersion-1,undefined]){
  const {host,connect}=await fixture(t),client=await connect();
  const request=recoveryRequest(),incoming=message(client),answer=host.recover(request,signal());void answer.catch(()=>{});
  const stale=await incoming;assert.equal(stale.type,'hotel-hilton-recovery-version');
  // An old extension ignores the probe; a stale one answers another version.
  const frames:unknown[]=[],collect=(raw:Buffer)=>frames.push(JSON.parse(raw.toString()));client.on('message',collect);
  if(version!==undefined)send(client,{type:stale.type,id:stale.id,version});
  await rejected(answer,'update-required');client.off('message',collect);
  assert.equal(frames.some(frame=>(frame as {type?:unknown}).type==='hotel-command'),false);assert.deepEqual(request.credential,{username:'',password:''});
 }
});

 test('an exact duplicate recovery progress frame neither notifies again nor interrupts the human',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect(),incoming=message(client);let calls=0;
 const answer=host.recover(recoveryRequest(),signal(),()=>{calls++;});void answer.catch(()=>{});const sent=await acceptHiltonProbe(client,incoming);
 const progress={type:'hotel-progress',id:sent.id,source:'hilton',profile:'synthetic',event:'verification-ready'};
 send(client,progress);await ping(client);send(client,progress);await ping(client);assert.equal(calls,1);
 const humanRecovered={...recovered,human:'completed'};
 send(client,{type:'hotel-result',id:sent.id,source:'hilton',profile:'synthetic',result:humanRecovered,cleanupComplete:true});
 assert.deepEqual(await answer,humanRecovered);
});

test('host accepts a corrective-points partial only with prior quotes and completed owned cleanup',testOptions,async t=>{
 const {emptyPriceResult}=await import('../src/hotel/price-flow.js');
 const request:import('../src/hotel/price-protocol.js').HiltonPriceRequest={source:'hilton',profile:'synthetic',action:'search-prices-v1',expected:proof,query:{destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']},scanLimit:1,name:null,brand:null};
 for(const scenario of ['valid','no-quote','reason-and-validation','cleanup'] as const)await t.test(scenario,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.search(request,signal(),2000);void answer.catch(()=>{});const sent=await incoming;
  const value:any={...emptyPriceResult(request,'partial','completed'),catalogCount:1,plannedHotels:1,requestCount:9,resolvedDestination:'Miami',hotels:[{code:'MIABVHX',name:'Synthetic hotel',brand:'Hampton',address:'Miami',open:true,reservationEnabled:true,prices:{status:'partial',phase:'completed',requestCount:9,cacheOrigin:'existing',quotes:[{payment:'cash',strategy:'cash-nonrefundable',ctyhocn:'MIABVHX',checkIn:request.query.checkIn,checkOut:request.query.checkOut,occupancy:request.query.occupancy,scope:'all_rooms_stay',rooms:[{roomTypeCode:'KING',roomTypeName:'King',ratePlanCode:'ADV',ratePlanName:'Advance',adults:1,childAges:[]}],cash:{currency:'USD',totalMinor:30000,totalMajor:300,currencyExponent:2,taxes:30,serviceCharges:0,mandatoryFees:'unverified',serviceChargeDetails:[]},points:0,cancellation:{refundable:false,descriptions:[]}}],coverage:[{strategy:'cash-refundable',status:'unverified'},{strategy:'cash-nonrefundable',status:'quoted'},{strategy:'points',status:'unverified',reason:'graphql-errors'}]}}]};
  if(scenario==='no-quote'){value.hotels[0].prices.quotes=[];value.hotels[0].prices.coverage[1].status='unverified';}
  if(scenario==='reason-and-validation')value.hotels[0].prices.coverage[2].validationReason='points-total';
  send(client,{type:'hotel-result',id:sent.id,source:'hilton',profile:'synthetic',result:value,cleanupComplete:scenario!=='cleanup'});
  if(scenario==='valid')assert.deepEqual(await answer,value);else await rejected(answer,scenario==='cleanup'?'cleanup-failed':'invalid-response');
 });
});

const discoveryRequest={source:'hyatt',profile:'synthetic',action:'dev-discover-hotel-entry-v2',step:'entry'} as const;
const destinationRequest={source:'marriott',profile:'synthetic',action:'dev-observe-marriott-destination-v1',destination:'Miami'} as const;
test('Marriott destination independently negotiates a fresh v10 support ID for each operation and shares the busy slot',testOptions,async t=>{
 const {emptyMarriottDestination}=await import('../src/hotel/marriott-destination-protocol.js');
 const {host,connect}=await fixture(t),client=await connect(),ids=new Set<string>();
 for(let n=0;n<2;n++){
  const incoming=message(client),answer=host.marriottDestination(destinationRequest,signal());void answer.catch(()=>{});
  const probe=await incoming;assert.equal(probe.type,'hotel-marriott-destination-version');assert.match(String(probe.id),/^[a-f0-9]{32}$/);assert.equal(ids.has(String(probe.id)),false);ids.add(String(probe.id));
  await rejected(host.run(check,signal()),'busy');await rejected(host.discover(discoveryRequest,signal()),'busy');
  const next=message(client);send(client,{...probe,version:10});const sent=await next;assert.equal(sent.type,'hotel-command');assert.deepEqual(sent.request,destinationRequest);
  await rejected(host.marriottDestination(destinationRequest,signal()),'busy');
  send(client,{type:'hotel-result',id:sent.id,source:'marriott',profile:'synthetic',result:emptyMarriottDestination(destinationRequest,'permission-required'),cleanupComplete:true});
  assert.equal((await answer).outcome,'permission-required');
 }
});
test('Marriott missing negotiation support sends no provider command and preserves v11 account access',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect(),seen:any[]=[];client.on('message',raw=>seen.push(JSON.parse(raw.toString())));
 await rejected(host.marriottDestination(destinationRequest,signal()),'update-required');assert.equal(seen.length,1);assert.equal(seen[0].type,'hotel-marriott-destination-version');
 const account=await command(host,client,check);send(client,result(account.command,checked));assert.deepEqual(await account.answer,checked);
});
test('Marriott malformed, stale and unsupported negotiation answers never dispatch an action',testOptions,async t=>{
 for(const invalid of [{version:0},{version:1},{version:2},{version:3},{version:4},{version:5},{version:6},{version:7},{version:8},{version:9},{version:11},{version:'10'},{version:10,extra:true},{type:'hotel-discovery-version',version:10},{id:'f'.repeat(32),version:10}])await t.test(JSON.stringify(invalid),async child=>{
  const {host,connect}=await fixture(child),client=await connect(),seen:any[]=[];client.on('message',raw=>seen.push(JSON.parse(raw.toString())));
  const incoming=message(client),answer=host.marriottDestination(destinationRequest,signal());void answer.catch(()=>{});const probe=await incoming;send(client,{...probe,...invalid});
  await rejected(answer,'update-required');assert.equal(seen.filter(value=>value.type==='hotel-command').length,0);
 });
});
test('Marriott negotiation abort, close and disconnect do not carry support into another socket',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect(),abort=new AbortController();
 let incoming=message(client),answer=host.marriottDestination(destinationRequest,abort.signal);void answer.catch(()=>{});const old=await incoming;abort.abort();await rejected(answer,'cancelled');
 incoming=message(client);answer=host.marriottDestination(destinationRequest,signal());void answer.catch(()=>{});await incoming;client.terminate();await rejected(answer,'update-required');
 const replacement=await connect();incoming=message(replacement);answer=host.marriottDestination(destinationRequest,signal());void answer.catch(()=>{});const fresh=await incoming;assert.notEqual(fresh.id,old.id);send(replacement,{...old,version:10});await rejected(answer,'update-required');
 incoming=message(replacement);answer=host.marriottDestination(destinationRequest,signal());void answer.catch(()=>{});await incoming;await host.close();await rejected(answer,'cancelled');
});
test('Marriott response scope, malformed evidence, cancellation and cleanup remain strict',testOptions,async t=>{
 const {emptyMarriottDestination}=await import('../src/hotel/marriott-destination-protocol.js');
 for(const scenario of ['scope','extra','cleanup','cancel','diagnostic','malformed-diagnostic'])await t.test(scenario,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),abort=new AbortController();
  const incoming=message(client),answer=host.marriottDestination(destinationRequest,abort.signal);void answer.catch(()=>{});const probe=await incoming;
  let next=message(client);send(client,{...probe,version:10});const sent=await next;
  if(scenario==='cancel'){next=message(client);abort.abort();assert.deepEqual(await next,{type:'hotel-cancel',id:sent.id});}
  const value:any=emptyMarriottDestination(destinationRequest,scenario==='cancel'?'cancelled':'permission-required');
  if(scenario==='diagnostic'||scenario==='malformed-diagnostic'){value.outcome='site-changed';value.phase='destination';value.diagnostic={stage:'input-reacquisition',reason:scenario==='diagnostic'?'context-account':'PRIVATE_VALUE'};}
  if(scenario==='scope')value.profile='different';if(scenario==='extra')value.destination='private';
  send(client,{type:'hotel-result',id:sent.id,source:'marriott',profile:'synthetic',result:value,cleanupComplete:scenario!=='cleanup'});
  if(scenario==='diagnostic')assert.deepEqual((await answer).diagnostic,{stage:'input-reacquisition',reason:'context-account'});
  else await rejected(answer,scenario==='cancel'?'cancelled':scenario==='cleanup'?'cleanup-failed':'invalid-response');
 });
});
test('Marriott v10 delivers structure evidence without pretending it is a catalog and rejects retired outcomes',testOptions,async t=>{
 const {emptyMarriottDestination}=await import('../src/hotel/marriott-destination-protocol.js');
 for(const outcome of ['structure','no-catalog','unsupported-relationship'])await t.test(outcome,async child=>{
  const {host,connect}=await fixture(child),client=await connect();
  const incoming=message(client),answer=host.marriottDestination(destinationRequest,signal());void answer.catch(()=>{});
  const probe=await incoming,next=message(client);send(client,{...probe,version:10});const sent=await next;
  const evidence={scopeStatus:'unresolved',catalogCount:0,relationships:[{owner:'input',attribute:'aria-controls',status:'unresolved',ids:['destination-options']}],options:[],formControls:[],candidates:[]};
  const value={...emptyMarriottDestination(destinationRequest,'permission-required'),outcome,phase:'completed',evidence};
  send(client,{type:'hotel-result',id:sent.id,source:'marriott',profile:'synthetic',result:value,cleanupComplete:true});
  if(outcome==='structure')assert.deepEqual(await answer,value);else await rejected(answer,'invalid-response');
 });
});
test('Marriott readiness context is bound to its original failure and validated before delivery',testOptions,async t=>{
 const {emptyMarriottDestination}=await import('../src/hotel/marriott-destination-protocol.js');
 for(const scenario of ['captured','refusal','null-context','missing-context','wrong-trigger','malformed-page','oversized','cleanup'])await t.test(scenario,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.marriottDestination(destinationRequest,signal());void answer.catch(()=>{});
  const probe=await incoming,next=message(client);send(client,{...probe,version:10});const sent=await next;
  const page:any={state:'ready',evidence:{readyState:'complete',controls:[],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},pageText:[{kind:'leaf',text:'This request could not be processed.'}]}};
  const value:any={...emptyMarriottDestination(destinationRequest,'site-changed','destination',{stage:'input-readiness',reason:'input-missing'}),failureContext:{status:'captured',page}};
  if(scenario==='refusal')value.failureContext.page={state:'access-denied',evidence:null};
  if(scenario==='null-context')value.failureContext=null;
  if(scenario==='missing-context')delete value.failureContext;
  if(scenario==='wrong-trigger')value.diagnostic.stage='focus';
  if(scenario==='malformed-page')page.evidence.pageText[0].value='must never be exported';
  if(scenario==='oversized')page.evidence.scripts=Array.from({length:24},()=>`https://www.marriott.com/static/${'c'.repeat(950)}.js`);
  send(client,{type:'hotel-result',id:sent.id,source:'marriott',profile:'synthetic',result:value,cleanupComplete:scenario!=='cleanup'});
  if(scenario==='captured'||scenario==='refusal'){const delivered=await answer;assert.deepEqual(delivered,value);assert.equal(delivered.outcome,'site-changed');assert.deepEqual(delivered.diagnostic,{stage:'input-readiness',reason:'input-missing'});}
  else await rejected(answer,scenario==='cleanup'?'cleanup-failed':'invalid-response');
 });
});
test('old v11 extension fails discovery negotiation before any provider command',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect(),seen:unknown[]=[];
 client.on('message',raw=>seen.push(JSON.parse(raw.toString())));
 await rejected(host.discover(discoveryRequest,signal()),'update-required');
 assert.equal(seen.length,1);assert.equal((seen[0] as any).type,'hotel-discovery-version');
 const account=await command(host,client,check);send(client,result(account.command,checked));assert.deepEqual(await account.answer,checked);
});
test('discovery rejects malformed and unsupported negotiation without opening a tab',testOptions,async t=>{
 for(const invalid of [{version:1},{version:2},{version:3},{version:4},{version:5},{version:6},{version:7},{version:8},{version:9},{version:10},{version:11},{version:12},{version:13},{version:15},{version:discoveryRevision,extra:true},{type:'error',version:discoveryRevision}])await t.test(JSON.stringify(invalid),async child=>{
  const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.discover(discoveryRequest,signal());void answer.catch(()=>{});
  const probe=await incoming;send(client,{...probe,...invalid});await rejected(answer,'update-required');
  await ping(client);
 });
});
test('negotiation handles cancellation and disconnect and never caches across sockets',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect();
 let incoming=message(client);const abort=new AbortController(),cancelled=host.discover(discoveryRequest,abort.signal);void cancelled.catch(()=>{});
 await incoming;abort.abort();await rejected(cancelled,'cancelled');
 incoming=message(client);const disconnected=host.discover(discoveryRequest,signal());void disconnected.catch(()=>{});await incoming;
 client.terminate();await rejected(disconnected,'update-required');
 const replacement=await connect();incoming=message(replacement);const again=host.discover(discoveryRequest,signal());void again.catch(()=>{});
 const probe=await incoming;assert.equal(probe.type,'hotel-discovery-version');send(replacement,{...probe,version:1});await rejected(again,'update-required');
});
test('close cancels a pending discovery probe promptly',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect(),incoming=message(client),answer=host.discover(discoveryRequest,signal());void answer.catch(()=>{});
 await incoming;await host.close();await rejected(answer,'cancelled');
});

const staticRequest={source:'hyatt',profile:'synthetic',action:'dev-read-hyatt-static-cache-v3'} as const;
async function staticCommand(host:HotelHost,client:WebSocket,abortSignal=signal()){
 const incoming=message(client),answer=host.cacheAssets(staticRequest,abortSignal,4000);void answer.catch(()=>{});
 const probe=await incoming;assert.equal(probe.type,'hotel-discovery-version');const next=message(client);send(client,{...probe,version:discoveryRevision});return {command:await next,answer};
}
test('static cache result accepts bounded code larger than the old frame cap only in its own kind',testOptions,async t=>{
 const {staticCacheUrls,emptyStaticCache}=await import('../src/hotel/static-cache-protocol.js');
 const {host,connect}=await fixture(t),client=await connect(),run=await staticCommand(host,client);
 assert.deepEqual(run.command.request,staticRequest);await rejected(host.run(check,signal()),'busy');
 const bytes=Buffer.from('/*'+'a'.repeat(220000)+'*/');
 const value={...emptyStaticCache(staticRequest,'ready'),files:staticCacheUrls.map(url=>({url,status:'cached',mime:'text/javascript',bytes:bytes.length,body:bytes.toString('base64')}))};
 send(client,{type:'hotel-result',id:run.command.id,source:'hyatt',profile:'synthetic',result:value,cleanupComplete:true});assert.deepEqual(await run.answer,value);
});
test('static cache rejects wrong result kind and failed cleanup',testOptions,async t=>{
 const {emptyStaticCache}=await import('../src/hotel/static-cache-protocol.js');
 for(const cleanup of [true,false])await t.test(String(cleanup),async child=>{
  const {host,connect}=await fixture(child),client=await connect(),run=await staticCommand(host,client);
  send(client,{type:'hotel-result',id:run.command.id,source:'hyatt',profile:'synthetic',result:cleanup?checked:emptyStaticCache(staticRequest,'permission-required'),cleanupComplete:cleanup});
  await rejected(run.answer,cleanup?'invalid-response':'cleanup-failed');
 });
});
test('static cache cancellation waits for owned cleanup and discards bytes',testOptions,async t=>{
 const {emptyStaticCache}=await import('../src/hotel/static-cache-protocol.js');
 const {host,connect}=await fixture(t),client=await connect(),abort=new AbortController(),run=await staticCommand(host,client,abort.signal);
 const incoming=message(client);abort.abort();assert.deepEqual(await incoming,{type:'hotel-cancel',id:run.command.id});
 send(client,{type:'hotel-result',id:run.command.id,source:'hyatt',profile:'synthetic',result:emptyStaticCache(staticRequest,'cancelled'),cleanupComplete:true});await rejected(run.answer,'cancelled');
});
test('cache revision4 fails before any fixed cache command',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect(),incoming=message(client),answer=host.cacheAssets(staticRequest,signal());void answer.catch(()=>{});
 const probe=await incoming;send(client,{...probe,version:4});await rejected(answer,'update-required');await ping(client);
});
test('unrelated oversized frames retain the old ceiling including during a cache request',testOptions,async t=>{
 for(const cache of [true,false])await t.test(String(cache),async child=>{
  const {host,connect}=await fixture(child),client=await connect();
  const run=cache?await staticCommand(host,client):await command(host,client,check);
  send(client,{type:'unrelated',id:run.command.id,padding:'a'.repeat(280000)});await rejected(run.answer,'invalid-response');
 });
});


test('Hyatt active comparison negotiates support and preserves mode across the authenticated result',testOptions,async t=>{
 const {discoveryAction,discoveryRevision}=await import('../src/hotel/discovery-protocol.js');
 const {emptyDiscovery}=await import('../src/hotel/discovery-flow.js');
 for(const missing of [false,true])await t.test(String(missing),async child=>{
  const {host,connect}=await fixture(child),client=await connect();
  const request={source:'hyatt',profile:'synthetic',action:discoveryAction,step:'entry-activation-check'} as const;
  const incoming=message(client),answer=host.discover(request,signal(),2000);void answer.catch(()=>{});
  const probe=await incoming;assert.equal(probe.type,'hotel-discovery-version');const next=message(client);send(client,{...probe,version:discoveryRevision});const command=await next;
  assert.deepEqual(command.request,request);
  const result=emptyDiscovery(request,'activation-unavailable','activation');
  if(missing)delete result.comparison;
  send(client,{type:'hotel-result',id:command.id,source:request.source,profile:request.profile,result,cleanupComplete:true});
  if(missing)await rejected(answer,'invalid-response');else{const received=await answer;assert.equal(received.outcome,'activation-unavailable');assert.equal(received.comparison,null);}
 });
});


for(const source of ['marriott','hyatt'] as const)test(source+': existing entry read preserves explicit target and provenance across authenticated delivery',testOptions,async t=>{
 const {discoveryAction,discoveryRevision}=await import('../src/hotel/discovery-protocol.js');
 const {emptyDiscovery}=await import('../src/hotel/discovery-flow.js');
 for(const scenario of ['valid','missing-marker','wrong-marker','unexpected-marker','source-mismatch','cleanup'] as const)await t.test(scenario,async child=>{
  const {host,connect}=await fixture(child),client=await connect();
  const request=scenario==='unexpected-marker'?{source,profile:'synthetic',action:discoveryAction,step:'entry'} as const:{source,profile:'synthetic',action:discoveryAction,step:'existing-entry',tabId:321} as const;
  const incoming=message(client),answer=host.discover(request,signal(),2000);void answer.catch(()=>{});
  const probe=await incoming;const next=message(client);send(client,{...probe,version:discoveryRevision});const command=await next;
  assert.deepEqual(command.request,request);
  const result:any=emptyDiscovery(request,'permission-required');
  if(scenario==='missing-marker')delete result.inspection;
  if(scenario==='wrong-marker')result.inspection=null;
  if(scenario==='unexpected-marker')result.inspection='existing-tab';
  if(scenario==='source-mismatch')result.source=source==='hyatt'?'marriott':'hyatt';
  send(client,{type:'hotel-result',id:command.id,source:request.source,profile:request.profile,result,cleanupComplete:scenario!=='cleanup'});
  if(scenario==='valid')assert.equal((await answer).inspection,'existing-tab');
  else await rejected(answer,scenario==='cleanup'?'cleanup-failed':'invalid-response');
 });
});

const marriottCacheRequest={source:'marriott',profile:'synthetic',action:'dev-read-marriott-static-cache-v1'} as const;
test('Marriott cache rejects old or mismatched capability before any hotel command',{timeout:10000},async t=>{
 for(const scenario of ['old','wrong-id','extra','ignored'] as const)await t.test(scenario,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.cacheAssets(marriottCacheRequest,signal());void answer.catch(()=>{});
  const probe=await incoming;assert.equal(probe.type,'hotel-marriott-static-cache-version');await rejected(host.run(check,signal()),'busy');
  if(scenario!=='ignored')send(client,{...probe,version:scenario==='old'?1:2,...(scenario==='wrong-id'?{id:'f'.repeat(32)}:scenario==='extra'?{extra:'untrusted'}:{})});
  await rejected(answer,'update-required');await ping(client);
 });
});
test('Marriott cache capability is fresh for each call and precedes bounded results with matched scope',testOptions,async t=>{
 const {emptyStaticCache}=await import('../src/hotel/static-cache-protocol.js');
 const {host,connect}=await fixture(t),client=await connect();let previous='';
 for(let i=0;i<2;i++){
  const incoming=message(client),answer=host.cacheAssets(marriottCacheRequest,signal());void answer.catch(()=>{});
  const probe=await incoming;assert.equal(probe.type,'hotel-marriott-static-cache-version');assert.notEqual(probe.id,previous);previous=String(probe.id);
  const next=message(client);send(client,{...probe,version:2});const command=await next;assert.deepEqual(command.request,marriottCacheRequest);
  const result=emptyStaticCache(marriottCacheRequest,'permission-required');send(client,{type:'hotel-result',id:command.id,source:'marriott',profile:'synthetic',result,cleanupComplete:true});assert.deepEqual(await answer,result);
 }
});
test('Marriott cache pending capability handles cancel, close and disconnect without commands',testOptions,async t=>{
 for(const scenario of ['cancel','close','disconnect'] as const)await t.test(scenario,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),abort=new AbortController(),answer=host.cacheAssets(marriottCacheRequest,abort.signal);void answer.catch(()=>{});
  await incoming;if(scenario==='cancel')abort.abort();else if(scenario==='close')await host.close();else client.terminate();await rejected(answer,scenario==='disconnect'?'update-required':'cancelled');
 });
});
test('Marriott cache source/action mismatch and extra URL fail before capability probe',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect();
 for(const request of [{...marriottCacheRequest,action:staticRequest.action},{...marriottCacheRequest,url:'https://www.marriott.com/other.js'}])await rejected(host.cacheAssets(request as never,signal()),'invalid-response');await ping(client);
});

test('destination and Marriott cache capability probes reject each other as busy',testOptions,async t=>{
 const {marriottDestinationAction}=await import('../src/hotel/marriott-destination-protocol.js');
 const {host,connect}=await fixture(t),client=await connect();
 const destination={source:'marriott',profile:'synthetic',action:marriottDestinationAction,destination:'Miami'} as const;
 for(const first of ['destination','cache'] as const){
  const incoming=message(client),abort=new AbortController();
  const answer=first==='destination'?host.marriottDestination(destination,abort.signal):host.cacheAssets(marriottCacheRequest,abort.signal);void answer.catch(()=>{});await incoming;
  await rejected(first==='destination'?host.cacheAssets(marriottCacheRequest,signal()):host.marriottDestination(destination,signal()),'busy');
  abort.abort();await rejected(answer,'cancelled');await ping(client);
 }
});

const nativeSearchRequest={source:'marriott',profile:'synthetic',action:'dev-marriott-native-search-v1',destination:'Miami',optionLabel:'MiamiFL, USA'} as const;
test('native Marriott capability is fresh and independent with authenticated scoped result correlation',testOptions,async t=>{
 const {emptyMarriottNativeSearch}=await import('../src/hotel/marriott-native-search-protocol.js');
 const {host,connect}=await fixture(t),client=await connect(),ids=new Set<string>();
 for(let i=0;i<2;i++){
  const incoming=message(client),answer=host.marriottNativeSearch(nativeSearchRequest,signal());void answer.catch(()=>{});
  const probe=await incoming;assert.equal(probe.type,'hotel-marriott-native-search-version');assert.equal(ids.has(String(probe.id)),false);ids.add(String(probe.id));
  const next=message(client);send(client,{...probe,version:6});const sent=await next;assert.equal(sent.type,'hotel-command');assert.deepEqual(sent.request,nativeSearchRequest);
  const result=emptyMarriottNativeSearch(nativeSearchRequest,'permission-required');send(client,{type:'hotel-result',id:sent.id,source:'marriott',profile:'synthetic',result,cleanupComplete:true});assert.deepEqual(await answer,result);
 }
});
test('native Marriott pending probe blocks every entry and every other pending probe blocks native search',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect(),abort=new AbortController(),incoming=message(client),answer=host.marriottNativeSearch(nativeSearchRequest,abort.signal);void answer.catch(()=>{});await incoming;
 const price:import('../src/hotel/price-protocol.js').HiltonPriceRequest={source:'hilton',profile:'synthetic',action:'search-prices-v1',expected:proof,query:{destination:'Miami',checkIn:'2027-01-02',checkOut:'2027-01-04',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash']},scanLimit:1,name:null,brand:null};
 for(const attempt of [()=>host.run(check,signal()),()=>host.observe(observationRequest,signal()),()=>host.recover(recoveryRequest(),signal()),()=>host.search(price,signal()),()=>host.discover(discoveryRequest,signal()),()=>host.cacheAssets(staticRequest,signal()),()=>host.cacheAssets(marriottCacheRequest,signal()),()=>host.marriottDestination(destinationRequest,signal()),()=>host.marriottNativeSearch(nativeSearchRequest,signal())])await rejected(attempt(),'busy');
 abort.abort();await rejected(answer,'cancelled');
 for(const first of ['destination','cache','discovery'] as const){
  const controller=new AbortController(),next=message(client),pending=first==='destination'?host.marriottDestination(destinationRequest,controller.signal):first==='cache'?host.cacheAssets(marriottCacheRequest,controller.signal):host.discover(discoveryRequest,controller.signal);void pending.catch(()=>{});await next;
  await rejected(host.marriottNativeSearch(nativeSearchRequest,signal()),'busy');controller.abort();await rejected(pending,'cancelled');await ping(client);
 }
});
test('native capability rejects old, stale, malformed or disconnected replies before commands',async t=>{
 for(const changes of [{version:0},{version:1},{version:2},{version:3},{version:4},{version:5},{version:7},{id:'0'.repeat(32),version:6},{version:6,extra:'private'}])await t.test(JSON.stringify(changes),testOptions,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.marriottNativeSearch(nativeSearchRequest,signal());void answer.catch(()=>{});const probe=await incoming;send(client,{...probe,...changes});await rejected(answer,'update-required');await ping(client);
 });
 await t.test('old bundle ignores native capability',testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.marriottNativeSearch(nativeSearchRequest,signal());void answer.catch(()=>{});await incoming;await rejected(answer,'update-required');await ping(client);});
 await t.test('socket disconnect invalidates probe',testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.marriottNativeSearch(nativeSearchRequest,signal());void answer.catch(()=>{});await incoming;client.terminate();await rejected(answer,'update-required');});
});
test('native request validation precedes probe and result validation enforces exact context/cleanup',async t=>{
 const {emptyMarriottNativeSearch}=await import('../src/hotel/marriott-native-search-protocol.js');
 for(const kind of ['invalid-input','wrong-label','authenticated','extra-controls','cleanup'] as const)await t.test(kind,testOptions,async child=>{
  const {host,connect}=await fixture(child),client=await connect();
  if(kind==='invalid-input'){await rejected(host.marriottNativeSearch({...nativeSearchRequest,url:'https://www.marriott.com/search'} as never,signal()),'invalid-response');await ping(client);return;}
  const incoming=message(client),answer=host.marriottNativeSearch(nativeSearchRequest,signal());void answer.catch(()=>{});const probe=await incoming,next=message(client);send(client,{...probe,version:6});const sent=await next;
  const result:any=emptyMarriottNativeSearch(nativeSearchRequest,'permission-required');if(kind==='wrong-label')result.optionLabel='Orlando';if(kind==='authenticated')result.context='authenticated';if(kind==='extra-controls')result.controls=[{value:'private'}];
  send(client,{type:'hotel-result',id:sent.id,source:'marriott',profile:'synthetic',result,cleanupComplete:kind!=='cleanup'});await rejected(answer,kind==='cleanup'?'cleanup-failed':'invalid-response');
 });
});
test('native in-flight cancellation waits for correlated owned cleanup and excludes another command',testOptions,async t=>{
 const {emptyMarriottNativeSearch}=await import('../src/hotel/marriott-native-search-protocol.js');
 const {host,connect}=await fixture(t),client=await connect(),abort=new AbortController(),incoming=message(client),answer=host.marriottNativeSearch(nativeSearchRequest,abort.signal);void answer.catch(()=>{});const probe=await incoming,next=message(client);send(client,{...probe,version:6});const sent=await next;
 await rejected(host.marriottDestination(destinationRequest,signal()),'busy');await rejected(host.marriottNativeSearch(nativeSearchRequest,signal()),'busy');
 const cancellation=message(client);abort.abort();assert.deepEqual(await cancellation,{type:'hotel-cancel',id:sent.id});send(client,{type:'hotel-result',id:sent.id,source:'marriott',profile:'synthetic',result:emptyMarriottNativeSearch(nativeSearchRequest,'cancelled'),cleanupComplete:true});await rejected(answer,'cancelled');await ping(client);
});

test('r5 host forwards borrowed tab only after capability5 and validates exact optional inspection provenance',async t=>{
 const {emptyMarriottNativeSearch}=await import('../src/hotel/marriott-native-search-protocol.js');
 for(const kind of ['valid','missing-marker','forged-marker','raw-id'] as const)await t.test(kind,testOptions,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),request=kind==='forged-marker'?nativeSearchRequest:{...nativeSearchRequest,tabId:321};
  const incoming=message(client),answer=host.marriottNativeSearch(request,signal());void answer.catch(()=>{});const probe=await incoming,next=message(client);assert.equal(probe.type,'hotel-marriott-native-search-version');send(client,{...probe,version:6});const command=await next;assert.deepEqual(command.request,request);
  const result:any=emptyMarriottNativeSearch(request,'permission-required');if(kind==='missing-marker')delete result.inspection;if(kind==='forged-marker')result.inspection='existing-tab';if(kind==='raw-id')result.tabId=321;
  send(client,{type:'hotel-result',id:command.id,source:'marriott',profile:'synthetic',result,cleanupComplete:true});if(kind==='valid'){assert.deepEqual(await answer,result);assert.equal(Object.hasOwn(result,'tabId'),false);}else await rejected(answer,'invalid-response');
 });
});


test('r7 host delivers native selection reasons and rejects uncoupled or missing reason fields',async t=>{
 const {emptyMarriottNativeSearch}=await import('../src/hotel/marriott-native-search-protocol.js');
 for(const kind of ['no-option','ambiguous','option-unusable','post-click','missing','array','foreign-outcome'] as const)await t.test(kind,testOptions,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),request={...nativeSearchRequest,tabId:321};
  const incoming=message(client),answer=host.marriottNativeSearch(request,signal());void answer.catch(()=>{});const probe=await incoming,next=message(client);send(client,{...probe,version:6});const command=await next;
  const result:any={...emptyMarriottNativeSearch(request,'selection-unverified','completed'),selectionReason:kind,selectionEvidence:kind==='post-click'?{reason:'value-mismatch',acceptedDestination:null}:null};
  if(kind==='missing')delete result.selectionReason;if(kind==='array')result.selectionReason=['no-option'];if(kind==='foreign-outcome')Object.assign(result,{outcome:'permission-required',phase:'initialization',selectionReason:'no-option',selectionEvidence:null});
  send(client,{type:'hotel-result',id:command.id,source:'marriott',profile:'synthetic',result,cleanupComplete:true});
  if(['missing','array','foreign-outcome'].includes(kind))await rejected(answer,'invalid-response');else{const value=await answer;assert.equal(value.selectionReason,kind);assert.equal(value.inspection,'existing-tab');assert.equal(value.submission,'not-attempted');}
 });
});

const publicPriceRequest:MarriottPublicPriceRequest={source:'marriott',profile:'synthetic',action:'search-public-prices-v1',query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},scanLimit:40};
const ihgPriceRequest:IhgPriceRequest={source:'ihg',profile:'synthetic',action:'search-prices-v1',expected:proof,query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2,currency:'USD',payments:['cash']},scanLimit:1,name:null,brand:null};
test('IHG price capability is independently negotiated before one finite command',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect();assert.equal(ihgPriceVersion,24);
 const incoming=message(client),answer=host.ihgPrices!(ihgPriceRequest,signal());void answer.catch(()=>{});const probe=await incoming;assert.equal(probe.type,'hotel-ihg-price-version');
 const next=message(client);send(client,{...probe,version:ihgPriceVersion});const command=await next;assert.deepEqual(command.request,ihgPriceRequest);
 const outcome=emptyIhgPriceResult(ihgPriceRequest,'permission-required','initialization');send(client,{type:'hotel-result',id:command.id,source:'ihg',profile:'synthetic',result:outcome,cleanupComplete:true});assert.deepEqual(await answer,outcome);
});
test('IHG price capability rejects stale versions and invalid result provenance before reuse',async t=>{
 for(const version of [0,1,2,3,13,19,20,21])await t.test('version '+version,testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.ihgPrices!(ihgPriceRequest,signal());void answer.catch(()=>{});const probe=await incoming;send(client,{...probe,version});await rejected(answer,'update-required');await ping(client);});
 for(const kind of ['proof','query','private','cleanup'] as const)await t.test(kind,testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.ihgPrices!(ihgPriceRequest,signal());void answer.catch(()=>{});const probe=await incoming,next=message(client);send(client,{...probe,version:ihgPriceVersion});const command=await next;const outcome:any=structuredClone(emptyIhgPriceResult(ihgPriceRequest,'site-changed','property'));if(kind==='proof')outcome.proof.identityDigest='d'.repeat(64);if(kind==='query')outcome.query.adults=1;if(kind==='private')outcome.apiKey='api_key=KEY_CANARY';send(client,{type:'hotel-result',id:command.id,source:'ihg',profile:'synthetic',result:outcome,cleanupComplete:kind!=='cleanup'});await rejected(answer,kind==='cleanup'?'cleanup-failed':'invalid-response');});
});
const ihgPrepareRequest:IhgPrepareRequest={source:'ihg',profile:'synthetic',action:'prepare-recovery-v1',expected:proof,mode:'sign-out'};
test('IHG prepare capability v3 is negotiated before one finite command and keeps a possible action',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect();assert.equal(ihgPrepareVersion,11);
 const incoming=message(client),answer=host.prepareIhgRecovery!(ihgPrepareRequest,signal());void answer.catch(()=>{});const probe=await incoming;assert.equal(probe.type,'hotel-ihg-prepare-version');
 const next=message(client);send(client,{...probe,version:ihgPrepareVersion});const command=await next;assert.deepEqual(command.request,ihgPrepareRequest);
 const outcome=emptyIhgPrepareResult('timeout','possible');send(client,{type:'hotel-result',id:command.id,source:'ihg',profile:'synthetic',result:outcome,cleanupComplete:true});assert.deepEqual(await answer,outcome);
});
test('IHG prepare capability rejects stale or silent extensions and results whose action contradicts mode or status',async t=>{
 for(const version of [0,1,2,3,4,5,6,7,8,9,10,12])await t.test('version '+version,testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.prepareIhgRecovery!(ihgPrepareRequest,signal());void answer.catch(()=>{});const probe=await incoming;send(client,{...probe,version});await rejected(answer,'update-required');await ping(client);});
 await t.test('silent',testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.prepareIhgRecovery!(ihgPrepareRequest,signal());void answer.catch(()=>{});await incoming;await rejected(answer,'update-required');});
 const inspect:IhgPrepareRequest={...ihgPrepareRequest,mode:'inspect'};
 for(const [kind,request,outcome] of [
  ['signed-out-without-click',ihgPrepareRequest,emptyIhgPrepareResult('signed-out','none')],
  ['mismatch-after-possible-click',ihgPrepareRequest,emptyIhgPrepareResult('identity-mismatch','possible')],
  ['inspect-action',inspect,{status:'inspected',control:'one',menu:'none',hiddenReason:null,action:'clicked',stage:null}],
  ['v1-shape',inspect,{status:'inspected',control:'one',stage:null}],
 ] as const)await t.test(kind,testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.prepareIhgRecovery!(request,signal());void answer.catch(()=>{});const probe=await incoming,next=message(client);send(client,{...probe,version:ihgPrepareVersion});const command=await next;send(client,{type:'hotel-result',id:command.id,source:'ihg',profile:'synthetic',result:outcome,cleanupComplete:true});await rejected(answer,'invalid-response');});
});
const ihgActivationRequest:IhgActivationRequest={source:'ihg',profile:'synthetic',action:'activate-sign-in-v1',expected:proof};
test('IHG activation capability v1 is negotiated separately before one finite command and keeps a possible action',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect();assert.equal(ihgActivationVersion,3);
 const incoming=message(client),answer=host.activateIhgSignIn!(ihgActivationRequest,signal());void answer.catch(()=>{});const probe=await incoming;assert.equal(probe.type,'hotel-ihg-activation-version');
 const next=message(client);send(client,{...probe,version:ihgActivationVersion});const command=await next;assert.deepEqual(command.request,ihgActivationRequest);
 const outcome=emptyIhgActivationResult('timeout','possible');send(client,{type:'hotel-result',id:command.id,source:'ihg',profile:'synthetic',result:outcome,cleanupComplete:true});assert.deepEqual(await answer,outcome);
});
test('IHG activation capability rejects stale, prepare-only or silent extensions and contradictory results',async t=>{
 for(const version of [0,1,2,4,ihgPrepareVersion])await t.test('version '+version,testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.activateIhgSignIn!(ihgActivationRequest,signal());void answer.catch(()=>{});const probe=await incoming;send(client,{...probe,version});await rejected(answer,'update-required');await ping(client);});
 await t.test('prepare-reply',testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.activateIhgSignIn!(ihgActivationRequest,signal());void answer.catch(()=>{});const probe=await incoming;send(client,{...probe,type:'hotel-ihg-prepare-version',version:ihgActivationVersion});await rejected(answer,'update-required');});
 await t.test('silent',testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.activateIhgSignIn!(ihgActivationRequest,signal());void answer.catch(()=>{});await incoming;await rejected(answer,'update-required');});
 for(const [kind,outcome] of [
  ['confirmed-without-click',{status:'site-session-confirmed',action:'none',stage:null,header:{signIn:'none',signOut:'visible'}}],
  ['unavailable-after-click',emptyIhgActivationResult('sign-in-unavailable','clicked')],
  ['prepare-shape',emptyIhgPrepareResult('timeout','possible')],
 ] as const)await t.test(kind,testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.activateIhgSignIn!(ihgActivationRequest,signal());void answer.catch(()=>{});const probe=await incoming,next=message(client);send(client,{...probe,version:ihgActivationVersion});const command=await next;send(client,{type:'hotel-result',id:command.id,source:'ihg',profile:'synthetic',result:outcome,cleanupComplete:true});await rejected(answer,'invalid-response');});
});
test('public Marriott price capability is socket-bound, independent of v11/observer6/native5 and required before one finite command',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect();assert.equal(marriottPublicPriceVersion,33);
 for(let i=0;i<2;i++){
  const incoming=message(client),answer=host.marriottPublicPrices(publicPriceRequest,signal());void answer.catch(()=>{});const probe=await incoming;assert.equal(probe.type,'hotel-marriott-public-price-version');
  const next=message(client);send(client,{...probe,version:marriottPublicPriceVersion});const command=await next;assert.deepEqual(command.request,publicPriceRequest);
  const outcome=emptyMarriottPublicPrices(publicPriceRequest,'permission-required');send(client,{type:'hotel-result',id:command.id,source:'marriott',profile:'synthetic',result:outcome,cleanupComplete:true});assert.deepEqual(await answer,outcome);
 }
});
test('public Marriott price pending probe blocks every entry and other probes block the new operation',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect(),abort=new AbortController(),incoming=message(client),answer=host.marriottPublicPrices(publicPriceRequest,abort.signal);void answer.catch(()=>{});await incoming;
 const price={source:'hilton',profile:'synthetic',action:'search-prices-v1',expected:proof,query:{destination:'Miami, FL',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']},scanLimit:3,name:null,brand:null} as const;
 for(const attempt of [()=>host.run(check,signal()),()=>host.observe(observationRequest,signal()),()=>host.recover(recoveryRequest(),signal()),()=>host.search(price as never,signal()),()=>host.discover(discoveryRequest,signal()),()=>host.cacheAssets(staticRequest,signal()),()=>host.cacheAssets(marriottCacheRequest,signal()),()=>host.marriottDestination(destinationRequest,signal()),()=>host.marriottNativeSearch(nativeSearchRequest,signal()),()=>host.marriottPublicPrices(publicPriceRequest,signal())])await rejected(attempt(),'busy');
 abort.abort();await rejected(answer,'cancelled');await ping(client);
 for(const start of [(s:AbortSignal)=>host.discover(discoveryRequest,s),(s:AbortSignal)=>host.marriottDestination(destinationRequest,s),(s:AbortSignal)=>host.cacheAssets(marriottCacheRequest,s),(s:AbortSignal)=>host.marriottNativeSearch(nativeSearchRequest,s)]){
  const controller=new AbortController(),next=message(client),pending=start(controller.signal);void pending.catch(()=>{});await next;await rejected(host.marriottPublicPrices(publicPriceRequest,signal()),'busy');controller.abort();await rejected(pending,'cancelled');await ping(client);
 }
});
test('public Marriott price old/malformed capability rejects before action, and result provenance/cleanup remain strict',async t=>{
	for(const version of [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,34])await t.test('unsupported capability '+version,testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.marriottPublicPrices(publicPriceRequest,signal());void answer.catch(()=>{});const probe=await incoming;send(client,{...probe,version});await rejected(answer,'update-required');await ping(client);});
 for(const kind of ['profile','query','context','diagnostic','missing-diagnostic','cleanup'])await t.test(kind,testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.marriottPublicPrices(publicPriceRequest,signal());void answer.catch(()=>{});const probe=await incoming,next=message(client);send(client,{...probe,version:marriottPublicPriceVersion});const command=await next;
  const result:any=emptyMarriottPublicPrices(publicPriceRequest,'site-changed');if(kind==='profile')result.profile='other';if(kind==='query')result.query={...result.query,adults:1};if(kind==='context')result.accountContext='verified';if(kind==='diagnostic')result.diagnostic={stage:'private',elapsedMs:1,stageElapsedMs:1};if(kind==='missing-diagnostic')delete result.diagnostic;send(client,{type:'hotel-result',id:command.id,source:'marriott',profile:'synthetic',result,cleanupComplete:kind!=='cleanup'});await rejected(answer,kind==='cleanup'?'cleanup-failed':'invalid-response');
 });
});


test('direct Marriott action shares capability negotiation but rejects a native-kind replay',testOptions,async t=>{
 for(const stale of [false,true])await t.test(String(stale),testOptions,async child=>{
  const request:MarriottPublicPriceRequest={...publicPriceRequest,action:'search-public-prices-direct-v1'},f=await fixture(child),client=await f.connect(),incoming=message(client),pending=f.host.marriottPublicPrices(request,signal());void pending.catch(()=>{});const probe=await incoming,next=message(client);send(client,{...probe,version:marriottPublicPriceVersion});const command=await next;assert.deepEqual(command.request,request);
  const result=emptyMarriottPublicPrices(stale?publicPriceRequest:request,'query-unverified');send(client,{type:'hotel-result',id:command.id,source:'marriott',profile:'synthetic',result,cleanupComplete:true});if(stale)await rejected(pending,'invalid-response');else assert.deepEqual(await pending,result);
 });
});

const hyattNativeRequest={source:'hyatt',profile:'synthetic',action:'dev-hyatt-native-search-v1',destination:'Miami, FL, USA',tabId:321} as const;
test('Hyatt native capability is independently negotiated and preserves supplied-tab scope and finite evidence',testOptions,async t=>{
 const {emptyHyattNativeSearch}=await import('../src/hotel/hyatt-native-search-protocol.js');
 for(const scenario of ['valid','profile','source','destination','marker','private','diagnostic','missing-state','wrong-phase-state','valid-settling','cleanup'] as const)await t.test(scenario,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.hyattNativeSearch!(hyattNativeRequest,signal());void answer.catch(()=>{});
  const probe=await incoming;assert.equal(probe.type,'hotel-hyatt-native-search-version');const next=message(client);send(client,{...probe,version:2});const sent=await next;assert.deepEqual(sent.request,hyattNativeRequest);
  const result:any=emptyHyattNativeSearch(hyattNativeRequest,'permission-required','permission','permission-absent',15);
  if(scenario==='profile')result.profile='other';if(scenario==='source')result.source='marriott';if(scenario==='destination')result.destination='Orlando';if(scenario==='marker')delete result.inspection;if(scenario==='private')result.rawHref='private';if(scenario==='diagnostic')result.diagnostic.reason='invented';if(scenario==='missing-state')delete result.diagnostic.settlingState;if(scenario==='wrong-phase-state')result.diagnostic.settlingState='document-loading';if(scenario==='valid-settling'){result.outcome='timeout';result.phase='settling';result.diagnostic={stage:'settling',reason:'deadline',elapsedMs:12000,settlingState:'pending-navigation'};}
  send(client,{type:'hotel-result',id:sent.id,source:'hyatt',profile:'synthetic',result,cleanupComplete:scenario!=='cleanup'});
  if(scenario==='valid'||scenario==='valid-settling'){assert.deepEqual(await answer,result);await ping(client);}else await rejected(answer,scenario==='cleanup'?'cleanup-failed':'invalid-response');
 });
});
test('old/malformed Hyatt capability rejects before native command and shares every provider slot',testOptions,async t=>{
 for(const version of [0,1,12,5])await t.test('unsupported '+version,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.hyattNativeSearch!(hyattNativeRequest,signal());void answer.catch(()=>{});const probe=await incoming;send(client,{...probe,version});await rejected(answer,'update-required');await ping(client);});
 const {host,connect}=await fixture(t),client=await connect(),controller=new AbortController(),incoming=message(client),answer=host.hyattNativeSearch!(hyattNativeRequest,controller.signal);void answer.catch(()=>{});await incoming;
 for(const attempt of [()=>host.run(check,signal()),()=>host.discover(discoveryRequest,signal()),()=>host.marriottNativeSearch(nativeSearchRequest,signal()),()=>host.marriottPublicPrices(publicPriceRequest,signal()),()=>host.hyattNativeSearch!(hyattNativeRequest,signal())])await rejected(attempt(),'busy');
 controller.abort();await rejected(answer,'cancelled');await ping(client);
 const next=message(client),legacy=host.marriottNativeSearch(nativeSearchRequest,signal());void legacy.catch(()=>{});
 // The legacy pending probe also blocks Hyatt; close cancels both transport waits.
 await next;await rejected(host.hyattNativeSearch!(hyattNativeRequest,signal()),'busy');await host.close();await rejected(legacy,'cancelled');
});

const hyattPublicRequest={source:'hyatt',profile:'synthetic',action:'search-hyatt-public-prices-v1',query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},scanLimit:40} as const;
test('Hyatt public transport preserves mode/query/evidence and requires completed cleanup',testOptions,async t=>{
 const {emptyHyattPublicPrices}=await import('../src/hotel/hyatt-public-price-protocol.js');
 for(const scenario of ['owned','existing','read','readiness','initial-capture','invalid-capture','invalid-read','marker','profile','query','context','private','diagnostic','cleanup'] as const)await t.test(scenario,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),request=['owned','initial-capture','invalid-capture'].includes(scenario)?hyattPublicRequest:{...hyattPublicRequest,tabId:321};
  const incoming=message(client),answer=host.hyattPublicPrices!(request,signal());void answer.catch(()=>{});
  const probe=await incoming;assert.equal(probe.type,'hotel-hyatt-public-price-version');const next=message(client);send(client,{...probe,version:15});const command=await next;assert.deepEqual(command.request,request);
  const result:any=emptyHyattPublicPrices(request,'permission-required');
  if(scenario==='initial-capture'||scenario==='invalid-capture'){result.status='site-changed';result.initialData=null;result.diagnostic={stage:'price-read',reason:'page-invalid',elapsedMs:3032,stageElapsedMs:100,settlingState:null,read:{operation:'price-page',settlement:'resolved',elapsedMs:48,budgetMs:8000},initialCapture:{outcome:'schema-invalid',...(scenario==='invalid-capture'?{props:'PRIVATE'}:{})}};}
  if(scenario==='read'||scenario==='invalid-read')result.diagnostic.read={operation:scenario==='read'?'permissions':'private-value',settlement:'resolved',elapsedMs:0,budgetMs:2000};
  if(scenario==='readiness'){result.diagnostic.stage='price-ready';result.diagnostic.read={operation:'price-readiness',settlement:'pending',elapsedMs:2500,budgetMs:2500};}
  if(scenario==='marker')result.inspection='owned-tab';if(scenario==='profile')result.profile='other';if(scenario==='query')result.query={...result.query,adults:1};if(scenario==='context')result.accountContext='verified';if(scenario==='private')result.rawHref='private';if(scenario==='diagnostic')result.diagnostic.settlingState='document-loading';
  send(client,{type:'hotel-result',id:command.id,source:'hyatt',profile:'synthetic',result,cleanupComplete:scenario!=='cleanup'});
  if(scenario==='owned'||scenario==='existing'||scenario==='read'||scenario==='readiness'||scenario==='initial-capture')assert.deepEqual(await answer,result);else await rejected(answer,scenario==='cleanup'?'cleanup-failed':'invalid-response');
 });
});
test('Hyatt public rejects stale capability and serializes with every existing probe',testOptions,async t=>{
 for(const version of [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,16])await t.test('unsupported '+version,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.hyattPublicPrices!(hyattPublicRequest,signal());void answer.catch(()=>{});const probe=await incoming;send(client,{...probe,version});await rejected(answer,'update-required');await ping(client);});
 const {host,connect}=await fixture(t),client=await connect(),abort=new AbortController(),incoming=message(client),answer=host.hyattPublicPrices!(hyattPublicRequest,abort.signal);void answer.catch(()=>{});await incoming;
 for(const attempt of [()=>host.run(check,signal()),()=>host.observe(observationRequest,signal()),()=>host.recover(recoveryRequest(),signal()),()=>host.discover(discoveryRequest,signal()),()=>host.cacheAssets(staticRequest,signal()),()=>host.cacheAssets(marriottCacheRequest,signal()),()=>host.marriottDestination(destinationRequest,signal()),()=>host.marriottNativeSearch(nativeSearchRequest,signal()),()=>host.marriottPublicPrices(publicPriceRequest,signal()),()=>host.hyattNativeSearch!(hyattNativeRequest,signal()),()=>host.hyattPublicPrices!(hyattPublicRequest,signal())])await rejected(attempt(),'busy');
 abort.abort();await rejected(answer,'cancelled');await ping(client);
 for(const start of [(s:AbortSignal)=>host.discover(discoveryRequest,s),(s:AbortSignal)=>host.marriottDestination(destinationRequest,s),(s:AbortSignal)=>host.cacheAssets(marriottCacheRequest,s),(s:AbortSignal)=>host.marriottNativeSearch(nativeSearchRequest,s),(s:AbortSignal)=>host.marriottPublicPrices(publicPriceRequest,s),(s:AbortSignal)=>host.hyattNativeSearch!(hyattNativeRequest,s)]){
  const controller=new AbortController(),next=message(client),pending=start(controller.signal);void pending.catch(()=>{});await next;await rejected(host.hyattPublicPrices!(hyattPublicRequest,signal()),'busy');controller.abort();await rejected(pending,'cancelled');await ping(client);
 }
});


const roomQuotesRequest={source:'hyatt',profile:'synthetic',action:'search-hyatt-room-quotes-v1',query:{spiritCode:'abcde',checkIn:'2027-02-02',checkOut:'2027-02-05',adults:2,payments:['cash','points']}} as const;
test('Hyatt rooms negotiate their own exact capability and retain closed scope/cleanup validation',testOptions,async t=>{
 const {emptyHyattRoomQuotes}=await import('../src/hotel/hyatt-room-quotes-protocol.js');
 for(const scenario of ['valid','query','extra','cleanup','contradictory-cleanup'])await t.test(scenario,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),request=structuredClone(roomQuotesRequest) as any;
  const incoming=message(client),answer=host.hyattRoomQuotes!(request,signal());void answer.catch(()=>{});
  const probe=await incoming;assert.equal(probe.type,'hotel-hyatt-room-quotes-version');const next=message(client);send(client,{...probe,version:18});const command=await next;assert.deepEqual(command.request,request);
  const value:any=emptyHyattRoomQuotes(request,scenario==='cleanup'?'cleanup-failed':'permission-required');
  if(scenario==='query')value.query.adults=3;if(scenario==='extra')value.privateExtra='must-reject';
  if(scenario==='contradictory-cleanup')value.cleanupComplete=false;
  send(client,{type:'hotel-result',id:command.id,source:request.source,profile:request.profile,result:value,cleanupComplete:scenario!=='cleanup'});
  if(scenario==='valid')assert.deepEqual(await answer,value);else await rejected(answer,scenario==='cleanup'?'cleanup-failed':'invalid-response');
 });
});
test('Hyatt room probe rejects card/old/new version, is mutually exclusive, and cancels without a command',testOptions,async t=>{
 const request=structuredClone(roomQuotesRequest) as any;
 for(const version of [0,12,13,14,15,16,17,19])await t.test('wrong '+version,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.hyattRoomQuotes!(request,signal());void answer.catch(()=>{});const probe=await incoming;send(client,{...probe,version});await rejected(answer,'update-required');await ping(client);});
 const {host,connect}=await fixture(t),client=await connect(),abort=new AbortController(),incoming=message(client),answer=host.hyattRoomQuotes!(request,abort.signal);void answer.catch(()=>{});await incoming;
 for(const attempt of [()=>host.run(check,signal()),()=>host.hyattPublicPrices!(hyattPublicRequest,signal()),()=>host.hyattRoomQuotes!(request,signal()),()=>host.marriottPublicPrices(publicPriceRequest,signal())])await rejected(attempt(),'busy');
 abort.abort();await rejected(answer,'cancelled');await ping(client);
 const cardsAbort=new AbortController(),cardsIncoming=message(client),cards=host.hyattPublicPrices!(hyattPublicRequest,cardsAbort.signal);void cards.catch(()=>{});await cardsIncoming;
 await rejected(host.hyattRoomQuotes!(request,signal()),'busy');cardsAbort.abort();await rejected(cards,'cancelled');await ping(client);
});
test('Hyatt room cancellation awaits owned cleanup acknowledgement',testOptions,async t=>{
 const {emptyHyattRoomQuotes}=await import('../src/hotel/hyatt-room-quotes-protocol.js');
 const {host,connect}=await fixture(t),client=await connect(),request=structuredClone(roomQuotesRequest) as any,abort=new AbortController(),incoming=message(client),answer=host.hyattRoomQuotes!(request,abort.signal);void answer.catch(()=>{});
 const probe=await incoming,next=message(client);send(client,{...probe,version:18});const command=await next,cancel=message(client);abort.abort();assert.deepEqual(await cancel,{type:'hotel-cancel',id:command.id});
 send(client,{type:'hotel-result',id:command.id,source:request.source,profile:request.profile,result:emptyHyattRoomQuotes(request,'cancelled'),cleanupComplete:true});await rejected(answer,'cancelled');
});

const hiltonPrepareRequest:HiltonPrepareRequest={source:'hilton',profile:'synthetic',action:'hilton-prepare-recovery-v1',expected:proof,mode:'sign-out'};
test('Hilton preparation negotiates its own version, excludes overlapping probes and preserves a confirmed result',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect(),incoming=message(client);
 const answer=host.prepareHiltonSignOut!(hiltonPrepareRequest,signal());void answer.catch(()=>{});
 const probe=await incoming;assert.equal(probe.type,'hotel-hilton-prepare-version');
 await rejected(host.prepareHiltonSignOut!(hiltonPrepareRequest,signal()),'busy');
 const next=message(client);send(client,{...probe,version:hiltonPrepareVersion});const command=await next;
 assert.deepEqual(command.request,hiltonPrepareRequest);
 const result=emptyHiltonPrepareResult('signed-out','clicked');
 send(client,{type:'hotel-result',id:command.id,source:'hilton',profile:'synthetic',result,cleanupComplete:true});
 assert.deepEqual(await answer,result);await ping(client);
});
test('Hilton preparation rejects missing or stale capability and contradictory action evidence',async t=>{
 for(const version of [0,2,null])await t.test(String(version),testOptions,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),incoming=message(client);
  const answer=host.prepareHiltonSignOut!(hiltonPrepareRequest,signal());void answer.catch(()=>{});
  const probe=await incoming;if(version!==null)send(client,{...probe,version});
  await rejected(answer,'update-required');await ping(client);
 });
 await t.test('unconfirmed action cannot claim signed out',testOptions,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),incoming=message(client);
  const answer=host.prepareHiltonSignOut!(hiltonPrepareRequest,signal());void answer.catch(()=>{});
  const probe=await incoming,next=message(client);send(client,{...probe,version:hiltonPrepareVersion});const command=await next;
  send(client,{type:'hotel-result',id:command.id,source:'hilton',profile:'synthetic',result:emptyHiltonPrepareResult('signed-out','none'),cleanupComplete:true});
  await rejected(answer,'invalid-response');
 });
});
