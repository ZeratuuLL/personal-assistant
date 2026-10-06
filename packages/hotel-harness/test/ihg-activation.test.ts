import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {extensionId,type Connection} from '../../browser-extension/src/install.js';
import type {IhgActivationRequest} from '../../browser-extension/src/hotel/ihg-activation-protocol.js';
import {hotelConnectionRoot} from '../src/browser-connection.js';
import {ihgOrdinaryAccountName,ihgOrdinaryRouteName} from '../src/ihg-browser-account.js';
import {activateIhgSignIn} from '../src/ihg-activation.js';
import {Sessions} from '../src/session.js';

// Synthetic route, binding and host only: no browser, Keychain or device state.
const expected={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},installation='d'.repeat(64);
const confirmed={status:'site-session-confirmed',action:'clicked',stage:null,header:{signIn:'none',signOut:'visible'}};

function setup(t:TestContext){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ihg-activation-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const prior=process.env.HOTEL_DEV_OBSERVATION;t.after(()=>{if(prior===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=prior;});
 const sessions=new Sessions(path.join(root,'sessions')),ihgDirectory=sessions.ensure('ihg','personal'),bridge=hotelConnectionRoot(sessions.ensure('hilton','transport'));
 const publicKey=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64');
 const connection:Connection={version:2,token:'c'.repeat(64),port:32123,publicKey,extensionId:extensionId(publicKey),extensionDirectory:'extension'};
 const digest=createHash('sha256').update(JSON.stringify([connection.extensionId,connection.port,connection.token])).digest('hex');
 fs.mkdirSync(path.join(bridge,'extension'),{recursive:true,mode:0o700});
 for(const [name,value] of [['connection.json',connection],['hotel.json',{version:2,source:'hilton',profile:'transport'}]] as const)fs.writeFileSync(path.join(bridge,name),JSON.stringify(value)+'\n',{mode:0o600});
 fs.writeFileSync(path.join(ihgDirectory,ihgOrdinaryRouteName),JSON.stringify({version:1,source:'ihg',profile:'personal',transport:{source:'hilton',profile:'transport'},connectionDigest:digest})+'\n',{mode:0o600});
 fs.writeFileSync(path.join(ihgDirectory,ihgOrdinaryAccountName),JSON.stringify({version:1,source:'ihg',profile:'personal',connectionDigest:digest,installationId:installation,establishedAt:1,...expected})+'\n',{mode:0o600});
 const requests:IhgActivationRequest[]=[],installations:string[]=[];let closed=0,answer:unknown=confirmed;
 const host:any={wait:async()=>{},close:async()=>{closed++;},installation:async(_signal:AbortSignal,id:string)=>{installations.push(id);return installation;},activateIhgSignIn:async(request:IhgActivationRequest)=>{
  requests.push(structuredClone(request));
  await assert.rejects(sessions.locked('ihg','personal',async()=>{}),{code:'PROFILE_BUSY'});
  await assert.rejects(sessions.locked('hilton','transport',async()=>{}),{code:'PROFILE_BUSY'});
  return answer;
 }};
 const entries=()=>fs.readdirSync(ihgDirectory).sort().map(name=>[name,fs.readFileSync(path.join(ihgDirectory,name),'utf8')]);
 return {sessions,host,requests,installations,closed:()=>closed,entries,respond:(value:unknown)=>{answer=value;}};
}

test('IHG sign-in activation is developer-gated and opens nothing without HOTEL_DEV_OBSERVATION=1',async t=>{
 const s=setup(t);delete process.env.HOTEL_DEV_OBSERVATION;let hosts=0;
 await assert.rejects(activateIhgSignIn('personal',{sessions:s.sessions,hostFactory:async()=>{hosts++;return s.host;}}),{code:'DEVELOPER_OBSERVATION_DISABLED'});assert.equal(hosts,0);
});

test('IHG sign-in activation holds both locks, sends only the binding proof, rechecks installation and writes nothing',async t=>{
 const s=setup(t);process.env.HOTEL_DEV_OBSERVATION='1';const before=s.entries();
 assert.deepEqual(await activateIhgSignIn('personal',{sessions:s.sessions,hostFactory:async()=>s.host}),confirmed);
 assert.deepEqual(s.requests,[{source:'ihg',profile:'personal',action:'activate-sign-in-v1',expected}]);
 assert.deepEqual(s.installations,[installation]);assert.equal(s.closed(),1);assert.deepEqual(s.entries(),before,'no binding, suppression or outcome is written');
});

test('IHG sign-in activation refuses old hosts, changed installations and contradictory results',async t=>{
 const s=setup(t);process.env.HOTEL_DEV_OBSERVATION='1';
 await assert.rejects(activateIhgSignIn('personal',{sessions:s.sessions,hostFactory:async()=>({...s.host,activateIhgSignIn:undefined})}),{code:'HOTEL_BROWSER_UPDATE_REQUIRED'});
 await assert.rejects(activateIhgSignIn('personal',{sessions:s.sessions,hostFactory:async()=>({...s.host,installation:async()=>'e'.repeat(64)})}),{code:'PROFILE_MISMATCH'});
 for(const result of [{...confirmed,action:'none'},{...confirmed,header:null},{status:'form-shown',action:'none',stage:null,header:null},{...confirmed,text:'PRIVATE'}]){
  s.respond(result);
  await assert.rejects(activateIhgSignIn('personal',{sessions:s.sessions,hostFactory:async()=>s.host}),(error:unknown)=>(error as {code?:unknown}).code==='UNEXPECTED_RESPONSE'&&!JSON.stringify(error).includes('PRIVATE'),JSON.stringify(result));
 }
});
