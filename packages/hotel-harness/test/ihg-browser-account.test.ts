import {hotelHost} from './fixtures/host.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test,{ type TestContext } from 'node:test';
import { HotelHostError,type HotelHost,type createHotelHost } from '../../browser-extension/src/hotel/host.js';
import type { HotelAccountRequest,HotelAccountResult } from '../../browser-extension/src/hotel/protocol.js';
import { hotelConnectionRoot,setupHotelBrowser } from '../src/browser-connection.js';
import {connectIhgOrdinaryBrowser,retainIhgRecoverySuppression,setupIhgOrdinaryRoute} from '../src/providers/ihg/account.js';
import { clearIhgRecoverySuppression,hasIhgRecoverySuppression,ihgOrdinaryAccountName,ihgOrdinaryRouteName,ihgRecoverySuppressed,readBoundIhgOrdinaryConnection,suppressIhgRecovery } from '../src/providers/ihg/state.js';
import { Sessions } from '../src/session.js';
const profile='fixture',installation='a'.repeat(64),digest='d'.repeat(64),salt='e'.repeat(64);
const write=(file:string,value:unknown)=>fs.writeFileSync(file,JSON.stringify(value)+'\n',{mode:0o600});
async function fixture(t:TestContext){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ihg-ordinary-account-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const sessions=new Sessions(path.join(root,'sessions')),bundle=path.join(root,'bundle');fs.mkdirSync(bundle,{mode:0o700});
 // C1b-1 lease (Ruling 7 item 5; disposition C1b-1-5): synthetic bundle gains only the new inventory name hotel-injections.js.
 // S-N9-pairing-b: synthetic bundle gains only the installation inventory names install.html and install.js.
 for(const [name,text] of Object.entries({'manifest.json':JSON.stringify({manifest_version:3,name:'Personal Assistant — Hotels',version:'0.0.1'}),'worker.js':'// fixture','staging.html':'fixture','connect.html':'fixture','connect.js':'// fixture','sites.html':'fixture','sites.js':'// fixture','bridge-wakeup.html':'fixture','bridge-wakeup.js':'// fixture','bridge-wakeup-worker.js':'// fixture','reload.html':'fixture','reload.js':'// fixture','hotel-injections.js':'// fixture','install.html':'fixture','install.js':'// fixture'}))fs.writeFileSync(path.join(bundle,name),text,{mode:0o600});
 await setupHotelBrowser('hilton',profile,{sessions,bundleDirectory:bundle});
 const directory=sessions.directory('ihg',profile),account=path.join(directory,ihgOrdinaryAccountName),route=path.join(directory,ihgOrdinaryRouteName);
 return {root,sessions,directory,account,route,setup:()=>setupIhgOrdinaryRoute(profile,'hilton',profile,sessions)};
}
function double(options:{run?:(request:HotelAccountRequest)=>HotelAccountResult|Promise<HotelAccountResult>;close?:()=>void;installation?:string;afterRun?:()=>void}={}){
 const requests:HotelAccountRequest[]=[],events:string[]=[],pins:(string|undefined)[]=[];
 const host=hotelHost({wait:async()=>{events.push('wait');},installation:async(_signal:AbortSignal,expected?:string)=>{events.push('installation');pins.push(expected);return options.installation??installation;},run:async(request:HotelAccountRequest)=>{
  events.push('run');requests.push(structuredClone(request));const result=options.run?await options.run(request):{status:'authenticated' as const,proof:request.action==='attach'?{salt:request.salt,identityDigest:digest}:request.expected,confirmation:request.action==='attach'?request.nonce:null};options.afterRun?.();return result;
 },close:async()=>{events.push('close');options.close?.();}});
 const hostFactory:typeof createHotelHost=async(_connection,config)=>{pins.push(config?.expectedInstallationId);return host;};
 return {hostFactory,requests,events,pins};
}
const connect=(f:Awaited<ReturnType<typeof fixture>>,action:'attach'|'setup'|'check'|'manual',host:ReturnType<typeof double>)=>connectIhgOrdinaryBrowser(profile,action,{sessions:f.sessions,hostFactory:host.hostFactory,signal:new AbortController().signal});

test('IHG setup selects an existing extension and attachment pins live account plus installation without browser directories',async t=>{
 const f=await fixture(t);assert.match(await f.setup(),/existing|already installed/);assert.deepEqual(fs.readdirSync(f.directory).sort(),['.harness-profile.json',ihgOrdinaryRouteName].sort());
 const host=double();await connect(f,'attach',host);
 assert.equal(host.requests[0]?.source,'ihg');assert.equal(host.requests[0]?.action,'attach');
 const binding=JSON.parse(fs.readFileSync(f.account,'utf8'));assert.equal(binding.installationId,installation);assert.equal(binding.identityDigest,digest);assert.equal(binding.source,'ihg');
 assert.deepEqual(host.events,['wait','installation','run','installation','close']);assert.equal(fs.existsSync(path.join(f.directory,'browser')),false);
 const existing=fs.readFileSync(f.account,'utf8'),next=double();await connect(f,'check',next);assert.equal(next.requests[0]?.action,'check');assert.equal(next.pins[0],installation);assert.equal(fs.readFileSync(f.account,'utf8'),existing);
});
test('old IHG binding constrains account proof without opening or copying its browser directory',async t=>{
 const f=await fixture(t);await f.setup();const old={version:1,source:'ihg',profile,salt,identityDigest:digest,browserSubdir:'.account-session-12345678-1234-1234-1234-123456789abc',establishedAt:1};
 const file=path.join(f.directory,'.account-binding.json');write(file,old);const original=fs.readFileSync(file,'utf8');
 const host=double();await connect(f,'attach',host);assert.deepEqual(host.requests[0],{source:'ihg',profile,action:'manual',expected:{salt,identityDigest:digest}});
 assert.equal(fs.existsSync(path.join(f.directory,old.browserSubdir)),false);assert.equal(fs.readFileSync(file,'utf8'),original);
 for(const patch of [{source:'hilton'},{profile:'other'},{browserSubdir:'../browser'},{salt:'bad'},{identityDigest:'bad'},{establishedAt:0},{version:2},{extra:true}]){
  write(file,{...old,...patch});const invalid=double();
  await assert.rejects(connect(f,'attach',invalid),{code:'HOTEL_BROWSER_STATE_INVALID'});assert.deepEqual(invalid.pins,[]);
 }
 fs.writeFileSync(file,'{',{mode:0o600});
 await assert.rejects(connect(f,'attach',double()),{code:'HOTEL_BROWSER_STATE_INVALID'});
});
test('unattached checks and wrong-account proofs never create bindings',async t=>{
 const f=await fixture(t);await f.setup();const host=double();await assert.rejects(connect(f,'check',host),{code:'HOTEL_ACCOUNT_CONNECT_REQUIRED'});assert.deepEqual(host.events,[]);
 const wrong=double({run:()=>({status:'identity-mismatch'})});await assert.rejects(connect(f,'attach',wrong),{code:'IDENTITY_MISMATCH'});assert.equal(fs.existsSync(f.account),false);assert.equal(wrong.events.at(-1),'close');
});
test('invalid or changed installation cannot pass verification or overwrite expected account',async t=>{
 const f=await fixture(t);await f.setup();await connect(f,'attach',double());const original=fs.readFileSync(f.account,'utf8');
 const changed=double({installation:'b'.repeat(64)});await assert.rejects(connect(f,'manual',changed),{code:'PROFILE_MISMATCH'});assert.equal(changed.requests.length,0);assert.equal(fs.readFileSync(f.account,'utf8'),original);
});
test('cleanup, malformed proof, stale adapter and route mutation prevent attachment',async t=>{
 for(const failure of ['cleanup','proof','adapter','route'] as const){await t.test(failure,async st=>{
  const f=await fixture(st);await f.setup();const host=double({close:failure==='cleanup'?()=>{throw new HotelHostError('cleanup-failed');}:undefined,
   run:failure==='proof'?request=>({status:'authenticated',proof:{salt:'f'.repeat(64),identityDigest:digest},confirmation:request.action==='attach'?request.nonce:null}):undefined,
   afterRun:failure==='route'?()=>{const value=JSON.parse(fs.readFileSync(f.route,'utf8'));value.connectionDigest='0'.repeat(64);write(f.route,value);}:undefined});
  if(failure==='adapter'){const original=host.hostFactory;host.hostFactory=async(...args)=>{const value=await original(...args);delete value.installation;return value;};}
  await assert.rejects(connect(f,'attach',host),{code:{cleanup:'HOTEL_CLEANUP_FAILED',proof:'UNEXPECTED_RESPONSE',adapter:'HOTEL_BROWSER_UPDATE_REQUIRED',route:'PROFILE_MISMATCH'}[failure]});
  assert.equal(fs.existsSync(f.account),false);assert.equal(host.events.at(-1),'close');
 });}
});
test('ordinary route change does not silently rebind a pinned IHG alias',async t=>{
 const f=await fixture(t);await f.setup();await connect(f,'attach',double());const account=fs.readFileSync(f.account,'utf8'),route=fs.readFileSync(f.route,'utf8');
 const connectionFile=path.join(hotelConnectionRoot(f.sessions.directory('hilton',profile)),'connection.json');const connection=JSON.parse(fs.readFileSync(connectionFile,'utf8'));connection.token='f'.repeat(64);write(connectionFile,connection);
 await assert.rejects(f.setup(),{code:'PROFILE_MISMATCH'});assert.equal(fs.readFileSync(f.account,'utf8'),account);assert.equal(fs.readFileSync(f.route,'utf8'),route);
});

test('only explicit reattachment can replace an installation pin after re-verifying the same account',async t=>{
 const f=await fixture(t);await f.setup();await connect(f,'attach',double());const original=JSON.parse(fs.readFileSync(f.account,'utf8'));
 const denied=double({installation:'b'.repeat(64),run:()=>({status:'identity-mismatch'})});
 await assert.rejects(connect(f,'attach',denied),{code:'IDENTITY_MISMATCH'});assert.deepEqual(JSON.parse(fs.readFileSync(f.account,'utf8')),original);
 const replacement=double({installation:'b'.repeat(64)});await connect(f,'attach',replacement);
 assert.equal(replacement.pins[0],undefined);assert.equal(replacement.requests[0]?.action,'manual');
 assert.deepEqual(replacement.requests[0]&&'expected' in replacement.requests[0]?replacement.requests[0].expected:undefined,{salt:original.salt,identityDigest:original.identityDigest});
 const updated=JSON.parse(fs.readFileSync(f.account,'utf8'));assert.equal(updated.installationId,'b'.repeat(64));assert.equal(updated.salt,original.salt);assert.equal(updated.identityDigest,original.identityDigest);
});

test('fixed IHG operations require a verified binding and matching saved connection',async t=>{
 const f=await fixture(t);await f.setup();assert.throws(()=>readBoundIhgOrdinaryConnection(profile,f.sessions),{code:'HOTEL_ACCOUNT_CONNECT_REQUIRED'});
 await connect(f,'attach',double());const context=readBoundIhgOrdinaryConnection(profile,f.sessions);
 assert.equal(context.binding.installationId,installation);assert.equal(context.route.profile,profile);
 const route=JSON.parse(fs.readFileSync(f.route,'utf8'));route.connectionDigest='0'.repeat(64);write(f.route,route);
 assert.throws(()=>readBoundIhgOrdinaryConnection(profile,f.sessions),{code:'PROFILE_MISMATCH'});
});

test('IHG unknown password effect suppresses automatic retries until explicit clearing',async t=>{
 const f=await fixture(t);await f.setup();await connect(f,'attach',double());const {binding}=readBoundIhgOrdinaryConnection(profile,f.sessions);
 assert.equal(hasIhgRecoverySuppression(f.directory),false);suppressIhgRecovery(f.directory,binding);
 assert.equal(hasIhgRecoverySuppression(f.directory),true);assert.equal(ihgRecoverySuppressed(f.directory,binding),true);
 assert.equal(clearIhgRecoverySuppression(f.directory,binding),true);assert.equal(hasIhgRecoverySuppression(f.directory),false);
});
test('a cleaned authenticated check clears only the matching stale IHG suppression',async t=>{
 const f=await fixture(t);await f.setup();await connect(f,'attach',double());const original=fs.readFileSync(f.account,'utf8'),{binding}=readBoundIhgOrdinaryConnection(profile,f.sessions);
 suppressIhgRecovery(f.directory,binding);assert.equal(hasIhgRecoverySuppression(f.directory),true);
 await connect(f,'check',double());assert.equal(hasIhgRecoverySuppression(f.directory),false);assert.equal(fs.readFileSync(f.account,'utf8'),original);
});
test('contradictory postchecks retain one exact suppression marker and reject mismatched evidence',async t=>{
 const f=await fixture(t);await f.setup();await connect(f,'attach',double());await retainIhgRecoverySuppression(profile,f.sessions);
 const marker=path.join(f.directory,'.ihg-recovery-suppression.json'),first=fs.readFileSync(marker,'utf8');
 await retainIhgRecoverySuppression(profile,f.sessions);assert.equal(fs.readFileSync(marker,'utf8'),first);assert.equal(fs.statSync(marker).mode&0o777,0o600);
 const value=JSON.parse(first);value.installationId='f'.repeat(64);write(marker,value);
 await assert.rejects(retainIhgRecoverySuppression(profile,f.sessions),{code:'HOTEL_BROWSER_STATE_INVALID'});
});
