import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {observeHiltonSearch} from '../src/hilton-observation.js';
import {Sessions} from '../src/session.js';
import {hotelConnectionRoot} from '../src/browser-connection.js';
import {extensionId} from '../../browser-extension/src/install.js';
import {HotelHostError,type HotelHost,type createHotelHost} from '../../browser-extension/src/hotel/host.js';
import type {HiltonObservationRequest,HiltonObservationResult} from '../../browser-extension/src/hotel/observation-protocol.js';
import {observationRequest,observationResult} from '../../browser-extension/test/hotel-observation-fixtures.js';

// Synthetic private records and injected host only: no install or browser call.
const key=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64');
function fixture(t:TestContext){
 const previous=process.env.HOTEL_DEV_OBSERVATION;process.env.HOTEL_DEV_OBSERVATION='1';
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'hotel-observer-driver-'))),sessions=new Sessions(path.join(root,'profiles'));
 t.after(()=>{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;fs.rmSync(root,{recursive:true,force:true});});
 const {source,profile,stay}=observationRequest,events:string[]=[];
 let request:HiltonObservationRequest|undefined;
 const hooks={observe:async(value:HiltonObservationRequest,_signal:AbortSignal):Promise<HiltonObservationResult>=>({...observationResult(),stay:value.stay,proof:value.expected}),close:async()=>{}};
 const host:HotelHost={marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},marriottNativeSearch:async()=>{throw Error("Must not submit Marriott native search");},marriottDestination:async()=>{throw Error("Must not mutate Marriott destination");},cacheAssets:async()=>{throw Error("Must not read static cache");},recover:async()=>{throw Error("Observer cannot recover credentials");},search:async()=>{throw Error("Fixture must not request hotel prices");},discover:async()=>{throw Error('Must not discover entries');},wait:async()=>{events.push('wait');},run:async()=>{throw Error('Must not attach or check');},observe:async(value,signal)=>{events.push('observe');request=value;return hooks.observe(value,signal);},close:async()=>{events.push('close');await hooks.close();}};
 const hostFactory:typeof createHotelHost=async()=>{events.push('host');return host;};
 const run=(signal=new AbortController().signal)=>observeHiltonSearch(source,profile,stay,{sessions,signal,hostFactory});
 const prepare=(bound=true)=>{
  const directory=sessions.ensure(source,profile),bridge=hotelConnectionRoot(directory);
  for(const dir of [bridge,path.join(bridge,'extension'),path.join(directory,'.hotel-browser-chrome')])fs.mkdirSync(dir,{mode:0o700});
  const write=(name:string,value:unknown)=>fs.writeFileSync(path.join(bridge,name),JSON.stringify(value),{mode:0o600});
  write('connection.json',{version:2,token:'a'.repeat(64),port:49152,publicKey:key,extensionId:extensionId(key),extensionDirectory:'extension'});
  write('hotel.json',{version:1,source,profile,browserSubdir:'.hotel-browser-chrome'});
  if(bound)write('account.json',{version:1,source,profile,extensionId:extensionId(key),establishedAt:Date.now(),...observationRequest.expected});
  return path.join(bridge,'account.json');
 };
 return {root,sessions,source,profile,stay,events,hooks,hostFactory,run,prepare,request:()=>request};
}
test('developer gate and invalid stay reject before any profile or host I/O',async t=>{
 const f=fixture(t);f.sessions.locked=async()=>{assert.fail('Profile I/O before validation');};
 delete process.env.HOTEL_DEV_OBSERVATION;await assert.rejects(f.run(),{code:'DEVELOPMENT_ONLY'});process.env.HOTEL_DEV_OBSERVATION='1';
 for(const stay of [{...f.stay,checkIn:'2000-01-01',checkOut:'2000-01-02'},{...f.stay,destination:'https://example.com'},{...f.stay,script:'untrusted'}])await assert.rejects(observeHiltonSearch('hilton',f.profile,stay,{sessions:f.sessions,hostFactory:f.hostFactory}),{code:'INVALID_OBSERVATION_INPUT'});
 await assert.rejects(observeHiltonSearch('marriott',f.profile,f.stay,{sessions:f.sessions,hostFactory:f.hostFactory}),{code:'INVALID_OBSERVATION_INPUT'});assert.deepEqual(f.events,[]);assert.deepEqual(fs.readdirSync(f.root),[]);
});
test('missing prepared connection or binding rejects before host creation',async t=>{
 const f=fixture(t);await assert.rejects(f.run(),{code:'HOTEL_BROWSER_SETUP_REQUIRED'});const file=f.prepare(false);
 await assert.rejects(f.run(),{code:'HOTEL_ACCOUNT_CONNECT_REQUIRED'});assert.equal(fs.existsSync(file),false);assert.deepEqual(f.events,[]);
});
test('driver uses the bound proof, closes host and holds the profile lock until close finishes',async t=>{
 const f=fixture(t),file=f.prepare(),before=fs.readFileSync(file,'utf8');
 let enter!:()=>void,release!:()=>void;const entered=new Promise<void>(resolve=>{enter=resolve;}),released=new Promise<void>(resolve=>{release=resolve;});
 f.hooks.close=async()=>{enter();await released;};const pending=f.run();void pending.catch(()=>{});
 try{await entered;await assert.rejects(f.run(),{code:'PROFILE_BUSY'});}finally{release();}
 assert.equal((await pending).outcome,'captured');assert.deepEqual(f.events,['host','wait','observe','close']);assert.deepEqual(f.request(),observationRequest);assert.equal(fs.readFileSync(file,'utf8'),before);
});
test('abort and mismatched results close the host without changing the binding',async t=>{
 const f=fixture(t),file=f.prepare(),before=fs.readFileSync(file,'utf8'),controller=new AbortController();
 f.hooks.observe=async(_request,signal)=>{controller.abort();assert.equal(signal.aborted,true);throw new HotelHostError('cancelled');};
 await assert.rejects(f.run(controller.signal),{code:'LOGIN_CANCELLED'});assert.deepEqual(f.events,['host','wait','observe','close']);
 f.events.length=0;f.hooks.observe=async()=>{const result=observationResult();result.proof.identityDigest='f'.repeat(64);return result;};
 await assert.rejects(f.run(),{code:'UNEXPECTED_RESPONSE'});assert.deepEqual(f.events,['host','wait','observe','close']);assert.equal(fs.readFileSync(file,'utf8'),before);
});
