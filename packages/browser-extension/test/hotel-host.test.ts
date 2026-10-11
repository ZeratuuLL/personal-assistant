
import {emptyMarriottPublicPrices,marriottPublicPriceVersion,type MarriottPublicPriceRequest} from '../src/hotel/providers/marriott/protocol.js';
import {emptyIhgPriceResult,ihgPriceVersion,type IhgPriceRequest} from '../src/hotel/providers/ihg/protocol.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import net from 'node:net';
import {WebSocket} from 'ws';
import {createHotelHost, HotelHostError, type HotelHost} from '../src/hotel/host.js';
import {hotelCapabilities, hotelProtocolVersion, type HotelAccountRequest, type HotelAccountResult} from '../src/hotel/protocol.js';
import {hiltonRecoveryVersion} from '../src/hotel/recovery-protocol.js';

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

test('stale and newer versions, unsupported capabilities and extra hello fields require an extension update', testOptions, async t => {
 for (const changes of [{version: hotelProtocolVersion - 1}, {version: hotelProtocolVersion + 1}, {version:3,capabilities:['hotel-account-v2','hotel-hilton-search-observation-v1']}, {capabilities: []}, {capabilities: [...hotelCapabilities, 'flight-search']}, {profile: 'untrusted'}]) {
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
 for(const changes of [{}, {version:hotelProtocolVersion-1}, {version:hotelProtocolVersion+1}, {capabilities:[]}])await t.test(JSON.stringify(changes),async child=>{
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

test('an installed account-only hotel bundle requires Reload for observation capability',testOptions,async t=>{
 const {host,open}=await fixture(t),client=await open(),waiting=rejected(host.wait(signal(),2000),'update-required');
 send(client,{...hello,version:1,capabilities:['hotel-account-v1']});await waiting;
});

test('price results require exact query, account, bounded fields and owned cleanup',testOptions,async t=>{
 const {emptyPriceResult}=await import('../src/hotel/providers/hilton/search.js');
 const request={source:'hilton',profile:'synthetic',action:'search-prices-v2',expected:proof,query:{destination:'Miami, FL, United States',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']},maxDistanceKm:48.28032,name:null,brand:null} as const;
 for(const scenario of ['success','query','proof','private-field','cleanup','account-result'] as const)await t.test(scenario,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),incoming=message(client);
  const input=structuredClone(request) as unknown as import('../src/hotel/providers/hilton/protocol.js').HiltonPriceRequest;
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
 const {emptyPriceResult}=await import('../src/hotel/providers/hilton/search.js');
 const request:import('../src/hotel/providers/hilton/protocol.js').HiltonPriceRequest={source:'hilton',profile:'synthetic',action:'search-prices-v2',expected:proof,query:{destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']},maxDistanceKm:48.28032,name:null,brand:null};
 for(const scenario of ['valid','no-quote','reason-and-validation','cleanup'] as const)await t.test(scenario,async child=>{
  const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.search(request,signal(),2000);void answer.catch(()=>{});const sent=await incoming;
  const value:any={...emptyPriceResult(request,'partial','completed'),scan:{catalog:{hotels:1,matching:1,withinDistance:1,distanceUnknown:0,extent:'provider-defined',stopReason:'completed'},attempts:{attempted:1,noVerifiedPrice:0,failed:0,stopReason:'completed'},maxDistanceKm:request.maxDistanceKm},resolvedDestination:'Miami',requestCount:9,hotels:[{code:'MIABVHX',name:'Synthetic hotel',brand:'Hampton',address:'Miami',open:true,reservationEnabled:true,distanceKm:1,prices:{status:'partial',phase:'completed',requestCount:9,cacheOrigin:'existing',quotes:[{payment:'cash',strategy:'cash-nonrefundable',ctyhocn:'MIABVHX',checkIn:request.query.checkIn,checkOut:request.query.checkOut,occupancy:request.query.occupancy,scope:'all_rooms_stay',rooms:[{roomTypeCode:'KING',roomTypeName:'King',ratePlanCode:'ADV',ratePlanName:'Advance',adults:1,childAges:[]}],cash:{currency:'USD',totalMinor:30000,totalMajor:300,currencyExponent:2,taxes:30,serviceCharges:0,mandatoryFees:'unverified',serviceChargeDetails:[]},points:0,cancellation:{refundable:false,descriptions:[]}}],coverage:[{strategy:'cash-refundable',status:'unverified'},{strategy:'cash-nonrefundable',status:'quoted'},{strategy:'points',status:'unverified',reason:'graphql-errors'}]}}]};
  if(scenario==='no-quote'){value.hotels[0].prices.quotes=[];value.hotels[0].prices.coverage[1].status='unverified';}
  if(scenario==='reason-and-validation')value.hotels[0].prices.coverage[2].validationReason='points-total';
  send(client,{type:'hotel-result',id:sent.id,source:'hilton',profile:'synthetic',result:value,cleanupComplete:scenario!=='cleanup'});
  if(scenario==='valid')assert.deepEqual(await answer,value);else await rejected(answer,scenario==='cleanup'?'cleanup-failed':'invalid-response');
 });
});

const discoveryRequest={source:'hyatt',profile:'synthetic',action:'dev-discover-hotel-entry-v2',step:'entry'} as const;
const destinationRequest={source:'marriott',profile:'synthetic',action:'dev-observe-marriott-destination-v1',destination:'Miami'} as const;

const staticRequest={source:'hyatt',profile:'synthetic',action:'dev-read-hyatt-static-cache-v3'} as const;

const marriottCacheRequest={source:'marriott',profile:'synthetic',action:'dev-read-marriott-static-cache-v1'} as const;

const nativeSearchRequest={source:'marriott',profile:'synthetic',action:'dev-marriott-native-search-v1',destination:'Miami',optionLabel:'MiamiFL, USA'} as const;

const publicPriceRequest:MarriottPublicPriceRequest={source:'marriott',profile:'synthetic',action:'search-public-prices-v1',query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},maxDistanceKm:48.28032,name:null,brand:null};
const ihgPriceRequest:IhgPriceRequest={source:'ihg',profile:'synthetic',action:'search-prices-v2',expected:proof,query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2,currency:'USD',payments:['cash']},maxDistanceKm:48.28032,name:null,brand:null};
test('IHG price capability is independently negotiated before one finite command',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect();assert.equal(ihgPriceVersion,32);
 const incoming=message(client),answer=host.ihgPrices!(ihgPriceRequest,signal());void answer.catch(()=>{});const probe=await incoming;assert.equal(probe.type,'hotel-ihg-price-version');
 const next=message(client);send(client,{...probe,version:ihgPriceVersion});const command=await next;assert.deepEqual(command.request,ihgPriceRequest);
 const outcome=emptyIhgPriceResult(ihgPriceRequest,'permission-required','initialization');send(client,{type:'hotel-result',id:command.id,source:'ihg',profile:'synthetic',result:outcome,cleanupComplete:true});assert.deepEqual(await answer,outcome);
});
test('IHG price capability rejects adjacent, malformed and legacy versions before reuse',async t=>{
 for(const version of [ihgPriceVersion-1,ihgPriceVersion+1,0,String(ihgPriceVersion),null])await t.test('version '+String(version),testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.ihgPrices!(ihgPriceRequest,signal());void answer.catch(()=>{});const probe=await incoming;send(client,{...probe,version});await rejected(answer,'update-required');await ping(client);});
 for(const kind of ['proof','query','private','cleanup'] as const)await t.test(kind,testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.ihgPrices!(ihgPriceRequest,signal());void answer.catch(()=>{});const probe=await incoming,next=message(client);send(client,{...probe,version:ihgPriceVersion});const command=await next;const outcome:any=structuredClone(emptyIhgPriceResult(ihgPriceRequest,'site-changed','property'));if(kind==='proof')outcome.proof.identityDigest='d'.repeat(64);if(kind==='query')outcome.query.adults=1;if(kind==='private')outcome.apiKey='api_key=KEY_CANARY';send(client,{type:'hotel-result',id:command.id,source:'ihg',profile:'synthetic',result:outcome,cleanupComplete:kind!=='cleanup'});await rejected(answer,kind==='cleanup'?'cleanup-failed':'invalid-response');});
});
test('public Marriott price capability is socket-bound, independent of v11/observer6/native5 and required before one finite command',testOptions,async t=>{
 const {host,connect}=await fixture(t),client=await connect();assert.equal(marriottPublicPriceVersion,38);
 for(let i=0;i<2;i++){
  const incoming=message(client),answer=host.marriottPublicPrices(publicPriceRequest,signal());void answer.catch(()=>{});const probe=await incoming;assert.equal(probe.type,'hotel-marriott-public-price-version');
  const next=message(client);send(client,{...probe,version:marriottPublicPriceVersion});const command=await next;assert.deepEqual(command.request,publicPriceRequest);
  const outcome=emptyMarriottPublicPrices(publicPriceRequest,'permission-required');send(client,{type:'hotel-result',id:command.id,source:'marriott',profile:'synthetic',result:outcome,cleanupComplete:true});assert.deepEqual(await answer,outcome);
 }
});
test('public Marriott price old/malformed capability rejects before action, and result provenance/cleanup remain strict',async t=>{
	for(const version of [marriottPublicPriceVersion-1,marriottPublicPriceVersion+1,0,String(marriottPublicPriceVersion),null])await t.test('unsupported capability '+String(version),testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.marriottPublicPrices(publicPriceRequest,signal());void answer.catch(()=>{});const probe=await incoming;send(client,{...probe,version});await rejected(answer,'update-required');await ping(client);});
 for(const kind of ['profile','query','context','diagnostic','missing-diagnostic','cleanup'])await t.test(kind,testOptions,async child=>{const {host,connect}=await fixture(child),client=await connect(),incoming=message(client),answer=host.marriottPublicPrices(publicPriceRequest,signal());void answer.catch(()=>{});const probe=await incoming,next=message(client);send(client,{...probe,version:marriottPublicPriceVersion});const command=await next;
  const result:any=emptyMarriottPublicPrices(publicPriceRequest,'site-changed');if(kind==='profile')result.profile='other';if(kind==='query')result.query={...result.query,adults:1};if(kind==='context')result.accountContext='verified';if(kind==='diagnostic')result.diagnostic={stage:'private'};if(kind==='missing-diagnostic')delete result.diagnostic;send(client,{type:'hotel-result',id:command.id,source:'marriott',profile:'synthetic',result,cleanupComplete:kind!=='cleanup'});await rejected(answer,kind==='cleanup'?'cleanup-failed':'invalid-response');
 });
});

test('direct Marriott action shares capability negotiation but rejects a native-kind replay',testOptions,async t=>{
 for(const stale of [false,true])await t.test(String(stale),testOptions,async child=>{
  const request:MarriottPublicPriceRequest={...publicPriceRequest,action:'search-public-prices-direct-v1'},f=await fixture(child),client=await f.connect(),incoming=message(client),pending=f.host.marriottPublicPrices(request,signal());void pending.catch(()=>{});const probe=await incoming,next=message(client);send(client,{...probe,version:marriottPublicPriceVersion});const command=await next;assert.deepEqual(command.request,request);
  const result=emptyMarriottPublicPrices(stale?publicPriceRequest:request,'query-unverified');send(client,{type:'hotel-result',id:command.id,source:'marriott',profile:'synthetic',result,cleanupComplete:true});if(stale)await rejected(pending,'invalid-response');else assert.deepEqual(await pending,result);
 });
});

const hyattNativeRequest={source:'hyatt',profile:'synthetic',action:'dev-hyatt-native-search-v1',destination:'Miami, FL, USA',tabId:321} as const;

const hyattPublicRequest={source:'hyatt',profile:'synthetic',action:'search-hyatt-public-prices-v1',query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},maxDistanceKm:48.28032} as const;

const roomQuotesRequest={source:'hyatt',profile:'synthetic',action:'search-hyatt-room-quotes-v1',query:{spiritCode:'abcde',checkIn:'2027-02-02',checkOut:'2027-02-05',adults:2,payments:['cash','points']}} as const;
