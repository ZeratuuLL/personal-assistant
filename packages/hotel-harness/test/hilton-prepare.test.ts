import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {generateKeyPairSync} from 'node:crypto';
import {extensionId,type Connection} from '../../browser-extension/src/install.js';
import type {HiltonPrepareRequest} from '../../browser-extension/src/hotel/hilton-prepare-protocol.js';
import {hotelConnectionRoot,type HotelBrowserBinding} from '../src/browser-connection.js';
import {prepareHiltonRecovery} from '../src/hilton-prepare.js';
import {Sessions} from '../src/session.js';

// Synthetic connection, binding and host only: no browser, Keychain or device state.
const inspected={status:'inspected',control:'one',menu:'none',action:'none',stage:null},signedOut={status:'signed-out',control:null,menu:null,action:'clicked',stage:null};
function setup(t:TestContext){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'hilton-prepare-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const prior=process.env.HOTEL_DEV_OBSERVATION;t.after(()=>{if(prior===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=prior;});
 const sessions=new Sessions(path.join(root,'sessions')),directory=sessions.ensure('hilton','personal'),bridge=hotelConnectionRoot(directory);
 const publicKey=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64');
 const connection:Connection={version:2,token:'c'.repeat(64),port:32123,publicKey,extensionId:extensionId(publicKey),extensionDirectory:'extension'};
 const binding:HotelBrowserBinding={version:1,source:'hilton',profile:'personal',extensionId:connection.extensionId,establishedAt:1,salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
 for(const dir of [bridge,path.join(bridge,'extension'),path.join(directory,'.hotel-browser-chrome')])fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const write=(file:string,value:unknown)=>fs.writeFileSync(file,JSON.stringify(value)+'\n',{mode:0o600});
 write(path.join(bridge,'connection.json'),connection);write(path.join(bridge,'hotel.json'),{version:1,source:'hilton',profile:'personal',browserSubdir:'.hotel-browser-chrome'});write(path.join(bridge,'account.json'),binding);
 const requests:HiltonPrepareRequest[]=[];let closed=0,during:(()=>void)|undefined;
 const host:any={wait:async()=>{},close:async()=>{closed++;during?.();},prepareHiltonSignOut:async(request:HiltonPrepareRequest)=>{
  requests.push(structuredClone(request));
  await assert.rejects(sessions.locked('hilton','personal',async()=>{}),{code:'PROFILE_BUSY'});
  return request.mode==='inspect'?inspected:signedOut;
 }};
 const entries=()=>fs.readdirSync(bridge).sort().map(name=>[name,fs.statSync(path.join(bridge,name)).isFile()?fs.readFileSync(path.join(bridge,name),'utf8'):'dir']);
 return {root,sessions,host,requests,binding,bridge,closed:()=>closed,entries,write,setDuring:(value:()=>void)=>{during=value;},hostFactory:async()=>host};
}

test('Hilton prepare-recovery is developer-gated and opens nothing without HOTEL_DEV_OBSERVATION=1',async t=>{
 const s=setup(t);delete process.env.HOTEL_DEV_OBSERVATION;let hosts=0;
 await assert.rejects(prepareHiltonRecovery('personal','inspect',{sessions:s.sessions,hostFactory:async()=>{hosts++;return s.host;}}),{code:'DEVELOPER_OBSERVATION_DISABLED'});assert.equal(hosts,0);
 process.env.HOTEL_DEV_OBSERVATION='1';
 await assert.rejects(prepareHiltonRecovery('personal','click' as never,{sessions:s.sessions,hostFactory:async()=>{hosts++;return s.host;}}),{code:'INVALID_INPUT'});assert.equal(hosts,0);
});

test('Hilton prepare-recovery holds the profile lock, sends only the binding proof and mode, and writes nothing',async t=>{
 const s=setup(t);process.env.HOTEL_DEV_OBSERVATION='1';const before=s.entries();
 assert.deepEqual(await prepareHiltonRecovery('personal','inspect',{sessions:s.sessions,hostFactory:s.hostFactory as never}),inspected);
 assert.deepEqual(await prepareHiltonRecovery('personal','sign-out',{sessions:s.sessions,hostFactory:s.hostFactory as never}),signedOut);
 const expected={salt:s.binding.salt,identityDigest:s.binding.identityDigest};
 assert.deepEqual(s.requests,[{source:'hilton',profile:'personal',action:'hilton-prepare-recovery-v1',expected,mode:'inspect'},{source:'hilton',profile:'personal',action:'hilton-prepare-recovery-v1',expected,mode:'sign-out'}]);
 assert.equal(s.closed(),2);assert.deepEqual(s.entries(),before,'no binding or marker is written');
});

test('an invalid or extra-field result, a missing capability and a changed binding are errors after close',async t=>{
 const s=setup(t);process.env.HOTEL_DEV_OBSERVATION='1';
 s.host.prepareHiltonSignOut=async()=>({...signedOut,label:'Sign out'});
 await assert.rejects(prepareHiltonRecovery('personal','sign-out',{sessions:s.sessions,hostFactory:s.hostFactory as never}),{code:'UNEXPECTED_RESPONSE'});assert.equal(s.closed(),1);
 s.host.prepareHiltonSignOut=async()=>({...signedOut,action:'possible'});
 await assert.rejects(prepareHiltonRecovery('personal','sign-out',{sessions:s.sessions,hostFactory:s.hostFactory as never}),{code:'UNEXPECTED_RESPONSE'});
 const withoutCapability={...s.host};delete withoutCapability.prepareHiltonSignOut;
 await assert.rejects(prepareHiltonRecovery('personal','inspect',{sessions:s.sessions,hostFactory:async()=>withoutCapability}),{code:'HOTEL_BROWSER_UPDATE_REQUIRED'});
 s.host.prepareHiltonSignOut=async()=>signedOut;s.setDuring(()=>s.write(path.join(s.bridge,'account.json'),{...s.binding,establishedAt:2}));
 await assert.rejects(prepareHiltonRecovery('personal','sign-out',{sessions:s.sessions,hostFactory:s.hostFactory as never}),{code:'PROFILE_MISMATCH'});
});

test('the developer CLI routes --source hilton with exactly one of --inspect or --sign-out before any account access',t=>{
 const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'hilton-prepare-cli-')));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const run=(...args:string[])=>spawnSync(process.execPath,['--import','tsx','packages/hotel-harness/src/cli.ts','dev','prepare-recovery','--source','hilton','--profile','synthetic',...args],{cwd:path.resolve('.'),encoding:'utf8',timeout:20000,env:{...process.env,HOME:home,HOTEL_DEV_OBSERVATION:'1'}});
 for(const args of [[],['--inspect','--sign-out'],['--inspect','--structure'],['--sign-in']]){
  const child=run(...args);assert.equal(child.error,undefined);assert.notEqual(child.status,0,args.join(' '));assert.match(child.stderr,/INVALID_INPUT/,args.join(' '));
 }
});
