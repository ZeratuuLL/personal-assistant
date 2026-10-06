import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {extensionId,type Connection} from '../../browser-extension/src/install.js';
import type {IhgOwnershipRequest} from '../../browser-extension/src/hotel/ihg-ownership-protocol.js';
import {hotelConnectionRoot} from '../src/browser-connection.js';
import {ihgOrdinaryAccountName,ihgOrdinaryRouteName} from '../src/ihg-browser-account.js';
import {probeIhgOwnership} from '../src/ihg-ownership-probe.js';
import {Sessions} from '../src/session.js';

// Synthetic route, binding and host only: no browser, Keychain or device state.
const expected={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
function setup(t:TestContext){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ihg-ownership-probe-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const prior=process.env.HOTEL_DEV_OBSERVATION;t.after(()=>{if(prior===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=prior;});
 const sessions=new Sessions(path.join(root,'sessions')),ihgDirectory=sessions.ensure('ihg','personal'),bridge=hotelConnectionRoot(sessions.ensure('hilton','transport'));
 const publicKey=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64');
 const connection:Connection={version:2,token:'c'.repeat(64),port:32123,publicKey,extensionId:extensionId(publicKey),extensionDirectory:'extension'};
 const digest=createHash('sha256').update(JSON.stringify([connection.extensionId,connection.port,connection.token])).digest('hex');
 fs.mkdirSync(path.join(bridge,'extension'),{recursive:true,mode:0o700});
 for(const [name,value] of [['connection.json',connection],['hotel.json',{version:2,source:'hilton',profile:'transport'}]] as const)fs.writeFileSync(path.join(bridge,name),JSON.stringify(value)+'\n',{mode:0o600});
 fs.writeFileSync(path.join(ihgDirectory,ihgOrdinaryRouteName),JSON.stringify({version:1,source:'ihg',profile:'personal',transport:{source:'hilton',profile:'transport'},connectionDigest:digest})+'\n',{mode:0o600});
 fs.writeFileSync(path.join(ihgDirectory,ihgOrdinaryAccountName),JSON.stringify({version:1,source:'ihg',profile:'personal',connectionDigest:digest,installationId:'d'.repeat(64),establishedAt:1,...expected})+'\n',{mode:0o600});
 const requests:IhgOwnershipRequest[]=[],options:unknown[]=[];let closed=0;
 const host:any={wait:async()=>{},close:async()=>{closed++;},inspectIhgOwnership:async(request:IhgOwnershipRequest)=>{
  requests.push(structuredClone(request));
  await assert.rejects(sessions.locked('ihg','personal',async()=>{}),{code:'PROFILE_BUSY'});
  await assert.rejects(sessions.locked('hilton','transport',async()=>{}),{code:'PROFILE_BUSY'});
  return {status:'ownership',ownership:'stale-v2-live'};
 }};
 const entries=()=>fs.readdirSync(ihgDirectory).sort().map(name=>[name,fs.readFileSync(path.join(ihgDirectory,name),'utf8')]);
 return {sessions,host,requests,options,closed:()=>closed,entries,hostFactory:async(_connection:Connection,value:unknown)=>{options.push(value);return host;}};
}

test('IHG ownership probe is developer-gated and touches nothing without HOTEL_DEV_OBSERVATION=1',async t=>{
 const s=setup(t);delete process.env.HOTEL_DEV_OBSERVATION;let hosts=0;
 await assert.rejects(probeIhgOwnership('personal',{sessions:s.sessions,hostFactory:async()=>{hosts++;return s.host;}}),{code:'DEVELOPER_OBSERVATION_DISABLED'});assert.equal(hosts,0);
});

test('IHG ownership probe holds both locks, sends only the binding proof and writes nothing',async t=>{
 const s=setup(t);process.env.HOTEL_DEV_OBSERVATION='1';const before=s.entries();
 assert.deepEqual(await probeIhgOwnership('personal',{sessions:s.sessions,hostFactory:s.hostFactory as never}),{status:'ownership',ownership:'stale-v2-live'});
 assert.deepEqual(s.requests,[{source:'ihg',profile:'personal',action:'inspect-ownership',expected}]);
 assert.deepEqual(s.options,[{expectedInstallationId:'d'.repeat(64)}]);assert.equal(s.closed(),1);
 assert.deepEqual(s.entries(),before,'no binding, suppression or outcome is written');
});

test('IHG recovery preflight target sends only the target under the same locks and binds its outcome',async t=>{
 const s=setup(t);process.env.HOTEL_DEV_OBSERVATION='1';const before=s.entries();
 s.host.inspectIhgOwnership=async(request:IhgOwnershipRequest)=>{s.requests.push(structuredClone(request));await assert.rejects(s.sessions.locked('ihg','personal',async()=>{}),{code:'PROFILE_BUSY'});return {status:'preflight',outcome:'authenticated'};};
 assert.deepEqual(await probeIhgOwnership('personal',{sessions:s.sessions,hostFactory:s.hostFactory as never,target:'recovery-preflight'}),{status:'preflight',outcome:'authenticated'});
 assert.deepEqual(s.requests,[{source:'ihg',profile:'personal',action:'inspect-ownership',expected,target:'recovery-preflight'}]);assert.deepEqual(s.entries(),before);
 // An ownership class is refused for the preflight target, and an unknown target never reaches a host.
 s.host.inspectIhgOwnership=async()=>({status:'ownership',ownership:'stale-v2-live'});
 await assert.rejects(probeIhgOwnership('personal',{sessions:s.sessions,hostFactory:async()=>s.host,target:'recovery-preflight'}),{code:'UNEXPECTED_RESPONSE'});
 await assert.rejects(probeIhgOwnership('personal',{sessions:s.sessions,hostFactory:async()=>s.host,target:'recover' as never}),{code:'INVALID_INPUT'});
 // Explicit `ownership` keeps the original request bytes.
 s.host.inspectIhgOwnership=async(request:IhgOwnershipRequest)=>{s.requests.push(structuredClone(request));return {status:'ownership',ownership:'none'};};
 await probeIhgOwnership('personal',{sessions:s.sessions,hostFactory:async()=>s.host,target:'ownership'});assert.deepEqual(s.requests.at(-1),{source:'ihg',profile:'personal',action:'inspect-ownership',expected});
});

test('IHG ownership probe refuses old hosts and any non-ownership or extended result',async t=>{
 const s=setup(t);process.env.HOTEL_DEV_OBSERVATION='1';
 await assert.rejects(probeIhgOwnership('personal',{sessions:s.sessions,hostFactory:async()=>({...s.host,inspectIhgOwnership:undefined})}),{code:'HOTEL_BROWSER_UPDATE_REQUIRED'});
 for(const result of [{status:'authenticated',proof:expected,confirmation:null},{status:'ownership',ownership:'stale-v2-live',root:20},{status:'ownership',ownership:'PRIVATE'}]){
  s.host.inspectIhgOwnership=async()=>result;
  await assert.rejects(probeIhgOwnership('personal',{sessions:s.sessions,hostFactory:async()=>s.host}),(error:unknown)=>(error as {code?:unknown}).code==='UNEXPECTED_RESPONSE'&&!JSON.stringify(error).includes('PRIVATE'),JSON.stringify(result));
 }
});
