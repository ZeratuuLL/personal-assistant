import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {extensionId,type Connection} from '../../browser-extension/src/install.js';
import type {IhgPrepareRequest} from '../../browser-extension/src/hotel/ihg-prepare-protocol.js';
import {hotelConnectionRoot} from '../src/browser-connection.js';
import {ihgOrdinaryAccountName,ihgOrdinaryRouteName} from '../src/ihg-browser-account.js';
import {prepareIhgRecovery} from '../src/ihg-prepare.js';
import {Sessions} from '../src/session.js';

// Synthetic route, binding and host only: no browser, Keychain or device state.
const expected={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},installation='d'.repeat(64);
// v3: an inspected result carries the finite inspect-only topology; others carry none.
const topology={eligibleHidden:'one',truncated:false,targets:[{reason:'no-rects',ancestor:{depth:'3',cause:'display-none',role:'none',header:true,nav:true},relations:{ariaControls:'none',ariaOwns:'none',menuLabelledby:'none',details:'none',sibling:'one'},candidate:{kind:'button',expanded:'false',haspopup:'menu',safeExpander:true}}]};
const inspected={status:'inspected',control:'hidden-only',menu:'one',hiddenReason:'hidden-attr',action:'none',stage:null,topology},signedOut={status:'signed-out',control:null,menu:null,hiddenReason:null,action:'clicked',stage:null,topology:null};
function setup(t:TestContext){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ihg-prepare-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const prior=process.env.HOTEL_DEV_OBSERVATION;t.after(()=>{if(prior===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=prior;});
 const sessions=new Sessions(path.join(root,'sessions')),ihgDirectory=sessions.ensure('ihg','personal'),bridge=hotelConnectionRoot(sessions.ensure('hilton','transport'));
 const publicKey=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64');
 const connection:Connection={version:2,token:'c'.repeat(64),port:32123,publicKey,extensionId:extensionId(publicKey),extensionDirectory:'extension'};
 const digest=createHash('sha256').update(JSON.stringify([connection.extensionId,connection.port,connection.token])).digest('hex');
 fs.mkdirSync(path.join(bridge,'extension'),{recursive:true,mode:0o700});
 for(const [name,value] of [['connection.json',connection],['hotel.json',{version:2,source:'hilton',profile:'transport'}]] as const)fs.writeFileSync(path.join(bridge,name),JSON.stringify(value)+'\n',{mode:0o600});
 fs.writeFileSync(path.join(ihgDirectory,ihgOrdinaryRouteName),JSON.stringify({version:1,source:'ihg',profile:'personal',transport:{source:'hilton',profile:'transport'},connectionDigest:digest})+'\n',{mode:0o600});
 fs.writeFileSync(path.join(ihgDirectory,ihgOrdinaryAccountName),JSON.stringify({version:1,source:'ihg',profile:'personal',connectionDigest:digest,installationId:installation,establishedAt:1,...expected})+'\n',{mode:0o600});
 const requests:IhgPrepareRequest[]=[],options:unknown[]=[],installations:string[]=[];let closed=0;
 const host:any={wait:async()=>{},close:async()=>{closed++;},installation:async(_signal:AbortSignal,id:string)=>{installations.push(id);return installation;},prepareIhgRecovery:async(request:IhgPrepareRequest)=>{
  requests.push(structuredClone(request));
  await assert.rejects(sessions.locked('ihg','personal',async()=>{}),{code:'PROFILE_BUSY'});
  await assert.rejects(sessions.locked('hilton','transport',async()=>{}),{code:'PROFILE_BUSY'});
  return request.mode==='inspect'?inspected:signedOut;
 }};
 const entries=()=>fs.readdirSync(ihgDirectory).sort().map(name=>[name,fs.readFileSync(path.join(ihgDirectory,name),'utf8')]);
 return {sessions,host,requests,options,installations,closed:()=>closed,entries,hostFactory:async(_connection:Connection,value:unknown)=>{options.push(value);return host;}};
}

test('IHG prepare-recovery is developer-gated and opens nothing without HOTEL_DEV_OBSERVATION=1',async t=>{
 const s=setup(t);delete process.env.HOTEL_DEV_OBSERVATION;let hosts=0;
 await assert.rejects(prepareIhgRecovery('personal','inspect',{sessions:s.sessions,hostFactory:async()=>{hosts++;return s.host;}}),{code:'DEVELOPER_OBSERVATION_DISABLED'});assert.equal(hosts,0);
 process.env.HOTEL_DEV_OBSERVATION='1';
 await assert.rejects(prepareIhgRecovery('personal','click' as never,{sessions:s.sessions,hostFactory:async()=>{hosts++;return s.host;}}),{code:'INVALID_INPUT'});assert.equal(hosts,0);
});

test('IHG prepare-recovery holds both locks, sends only the binding proof and mode, rechecks installation and writes nothing',async t=>{
 const s=setup(t);process.env.HOTEL_DEV_OBSERVATION='1';const before=s.entries();
 assert.deepEqual(await prepareIhgRecovery('personal','inspect',{sessions:s.sessions,hostFactory:s.hostFactory as never}),inspected);
 assert.deepEqual(await prepareIhgRecovery('personal','sign-out',{sessions:s.sessions,hostFactory:s.hostFactory as never}),signedOut);
 assert.deepEqual(s.requests,[{source:'ihg',profile:'personal',action:'prepare-recovery-v1',expected,mode:'inspect'},{source:'ihg',profile:'personal',action:'prepare-recovery-v1',expected,mode:'sign-out'}]);
 assert.deepEqual(s.options,[{expectedInstallationId:installation},{expectedInstallationId:installation}]);assert.deepEqual(s.installations,[installation,installation]);assert.equal(s.closed(),2);
 assert.deepEqual(s.entries(),before,'no binding, suppression or outcome is written');
});

test('IHG prepare-recovery --structure sends only the fixed inspect flag and requires the structure on the result',async t=>{
 const s=setup(t);process.env.HOTEL_DEV_OBSERVATION='1';const before=s.entries();
 const structure={version:6,unsafeSources:'none',signinLabels:[],signinTruncated:false,target:'none',header:'found',chain:[],chainTruncated:false,controls:[],controlsTruncated:false,exactControls:[],exactTruncated:false,css:{readable:0,unreadable:0,selectors:[],truncated:false},truncated:false};
 s.host.prepareIhgRecovery=async(request:IhgPrepareRequest)=>{s.requests.push(structuredClone(request));return {...inspected,structure};};
 assert.deepEqual(await prepareIhgRecovery('personal','inspect',{sessions:s.sessions,hostFactory:s.hostFactory as never,structure:true}),{...inspected,structure});
 assert.deepEqual(s.requests,[{source:'ihg',profile:'personal',action:'prepare-recovery-v1',expected,mode:'inspect',structure:true}]);assert.deepEqual(s.entries(),before);
 // v5: a structure result may name the reader's last stage (no account claim); plain inspect may not.
 s.host.prepareIhgRecovery=async()=>({...inspected,stage:'ihg-signin-signout-conflict',structure});
 assert.deepEqual(await prepareIhgRecovery('personal','inspect',{sessions:s.sessions,hostFactory:s.hostFactory as never,structure:true}),{...inspected,stage:'ihg-signin-signout-conflict',structure});
 s.host.prepareIhgRecovery=async()=>({...inspected,stage:'ihg-signin-signout-conflict'});
 await assert.rejects(prepareIhgRecovery('personal','inspect',{sessions:s.sessions,hostFactory:s.hostFactory as never}),{code:'UNEXPECTED_RESPONSE'});
 // Missing structure, or structure without the flag, is refused; sign-out never takes the flag.
 s.host.prepareIhgRecovery=async()=>inspected;
 await assert.rejects(prepareIhgRecovery('personal','inspect',{sessions:s.sessions,hostFactory:s.hostFactory as never,structure:true}),{code:'UNEXPECTED_RESPONSE'});
 s.host.prepareIhgRecovery=async()=>({...inspected,structure});
 await assert.rejects(prepareIhgRecovery('personal','inspect',{sessions:s.sessions,hostFactory:s.hostFactory as never}),{code:'UNEXPECTED_RESPONSE'});
 let hosts=0;await assert.rejects(prepareIhgRecovery('personal','sign-out',{sessions:s.sessions,hostFactory:async()=>{hosts++;return s.host;},structure:true}),{code:'INVALID_INPUT'});assert.equal(hosts,0);
});

test('IHG prepare-recovery refuses old hosts, changed installations and invalid or mismatched results',async t=>{
 const s=setup(t);process.env.HOTEL_DEV_OBSERVATION='1';
 await assert.rejects(prepareIhgRecovery('personal','inspect',{sessions:s.sessions,hostFactory:async()=>({...s.host,prepareIhgRecovery:undefined})}),{code:'HOTEL_BROWSER_UPDATE_REQUIRED'});
 await assert.rejects(prepareIhgRecovery('personal','inspect',{sessions:s.sessions,hostFactory:async()=>({...s.host,installation:async()=>'e'.repeat(64)})}),{code:'PROFILE_MISMATCH'});
 // Wrong mode, a v1-shaped result, an action in inspect mode, a private value and an extra field.
 // v3: a v2-shaped inspected result (no topology) and a topology carrying a raw value are refused too.
 const {topology:_,...v2}=inspected;
 for(const result of [signedOut,{status:'inspected',control:'one',stage:null},{...inspected,action:'possible'},{...inspected,control:'PRIVATE'},{...inspected,extra:1},v2,{...inspected,topology:{...topology,targets:[{...topology.targets[0],label:'PRIVATE'}]}}]){
  s.host.prepareIhgRecovery=async()=>result;
  await assert.rejects(prepareIhgRecovery('personal','inspect',{sessions:s.sessions,hostFactory:async()=>s.host}),(error:unknown)=>(error as {code?:unknown}).code==='UNEXPECTED_RESPONSE'&&!JSON.stringify(error).includes('PRIVATE'),JSON.stringify(result));
 }
});
