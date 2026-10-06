import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { extensionId } from '../../browser-extension/src/install.js';
import { HotelError } from '../src/errors.js';
import { marriottPublicRouteName,setupMarriottPublicRoute } from '../src/providers/marriott/state.js';
import {
clearMarriottRecoverySuppression,
establishMarriottAccountBinding,
hasMarriottRecoverySuppression,
marriottAccountBindingName,
marriottRecoverySuppressed,
marriottRecoverySuppressionName,
readMarriottAccountBinding,
suppressMarriottRecovery,
type MarriottAccountBinding,
} from '../src/providers/marriott/state.js';
import { Sessions } from '../src/session.js';

const denied=(value:()=>unknown,code:HotelError['code'])=>assert.throws(value,e=>e instanceof HotelError&&e.code===code);
const proof={salt:'b'.repeat(64),identityDigest:'c'.repeat(64)};

function writeConnection(bridge:string){
 const publicKey=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64');
 const connection={version:2 as const,token:'a'.repeat(64),port:23456,publicKey,extensionId:extensionId(publicKey),extensionDirectory:'extension'};
 fs.writeFileSync(path.join(bridge,'connection.json'),JSON.stringify(connection),{mode:0o600});
 return connection;
}
function fixture(){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'marriott-account-state-')));
 const sessions=new Sessions(path.join(root,'profiles'));
 const directory=sessions.ensure('hilton','transport'),bridge=path.join(directory,'.hotel-browser-bridge');
 fs.mkdirSync(bridge,{mode:0o700});fs.mkdirSync(path.join(bridge,'extension'),{mode:0o700});
 const connection=writeConnection(bridge);
 fs.writeFileSync(path.join(bridge,'hotel.json'),JSON.stringify({version:2,source:'hilton',profile:'transport'}),{mode:0o600});
 fs.writeFileSync(path.join(bridge,'account.json'),'untouched-hilton-marker',{mode:0o600});
 return {root,sessions,bridge,connection,close:()=>fs.rmSync(root,{recursive:true,force:true})};
}
async function route(sessions:Sessions,profile='personal',transportProfile='transport'){
 await setupMarriottPublicRoute(profile,'hilton',transportProfile,sessions);
}
function bindingPath(sessions:Sessions,profile='personal'){return path.join(sessions.directory('marriott',profile),marriottAccountBindingName);}
function suppressionPath(sessions:Sessions,profile='personal'){return path.join(sessions.directory('marriott',profile),marriottRecoverySuppressionName);}
function assertUntouchedHilton(f:ReturnType<typeof fixture>){assert.equal(fs.readFileSync(path.join(f.bridge,'account.json'),'utf8'),'untouched-hilton-marker');}

test('establishing a binding writes the exact schema at the private path with 0600 mode, and read returns it exactly',async t=>{
 const f=fixture();t.after(f.close);await route(f.sessions);
 const binding=establishMarriottAccountBinding('personal',proof,f.sessions);
 assert.deepEqual(binding,{version:1,source:'marriott',profile:'personal',transport:{source:'hilton',profile:'transport',extensionId:f.connection.extensionId},salt:proof.salt,identityDigest:proof.identityDigest,establishedAt:binding.establishedAt});
 assert.ok(Number.isSafeInteger(binding.establishedAt)&&binding.establishedAt>0);
 const file=bindingPath(f.sessions);assert.equal(fs.statSync(file).mode&0o777,0o600);
 assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),binding);
 assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(),['.harness-profile.json',marriottAccountBindingName,marriottPublicRouteName].sort());
 const read=readMarriottAccountBinding('personal',f.sessions);
 assert.deepEqual(read.binding,binding);assert.deepEqual(read.connection,f.connection);
 assertUntouchedHilton(f);
});
test('a missing binding requires connection before any credential is read',async t=>{
 const f=fixture();t.after(f.close);await route(f.sessions);
 denied(()=>readMarriottAccountBinding('personal',f.sessions),'HOTEL_ACCOUNT_CONNECT_REQUIRED');
 assertUntouchedHilton(f);
});
test('an established binding refuses a second establishment: no silent replace or rebind',async t=>{
 const f=fixture();t.after(f.close);await route(f.sessions);
 const first=establishMarriottAccountBinding('personal',proof,f.sessions);
 denied(()=>establishMarriottAccountBinding('personal',{salt:'d'.repeat(64),identityDigest:'e'.repeat(64)},f.sessions),'PROFILE_ALREADY_EXISTS');
 assert.deepEqual(readMarriottAccountBinding('personal',f.sessions).binding,first);
});
test('a symlinked binding path is refused rather than written through or followed',async t=>{
 const f=fixture();t.after(f.close);await route(f.sessions);
 const file=bindingPath(f.sessions),target=path.join(f.root,'elsewhere.json');fs.writeFileSync(target,'{}');fs.symlinkSync(target,file);
 denied(()=>establishMarriottAccountBinding('personal',proof,f.sessions),'PROFILE_ALREADY_EXISTS');
 assert.equal(fs.lstatSync(file).isSymbolicLink(),true);assert.equal(fs.readFileSync(target,'utf8'),'{}');
});
test('a binding whose saved transport profile no longer equals the current route requires reconnection',async t=>{
 const f=fixture();t.after(f.close);await route(f.sessions,'personal','transport');
 establishMarriottAccountBinding('personal',proof,f.sessions);
 const otherDirectory=f.sessions.ensure('hilton','other'),otherBridge=path.join(otherDirectory,'.hotel-browser-bridge');
 fs.mkdirSync(otherBridge,{mode:0o700});fs.mkdirSync(path.join(otherBridge,'extension'),{mode:0o700});writeConnection(otherBridge);
 fs.writeFileSync(path.join(otherBridge,'hotel.json'),JSON.stringify({version:2,source:'hilton',profile:'other'}),{mode:0o600});
 await route(f.sessions,'personal','other');
 denied(()=>readMarriottAccountBinding('personal',f.sessions),'HOTEL_ACCOUNT_CONNECT_REQUIRED');
 assertUntouchedHilton(f);
});
test('a reinstalled extension identity on the same transport profile is a state-invalid extension mismatch',async t=>{
 const f=fixture();t.after(f.close);await route(f.sessions);
 establishMarriottAccountBinding('personal',proof,f.sessions);
 writeConnection(f.bridge);
 denied(()=>readMarriottAccountBinding('personal',f.sessions),'HOTEL_BROWSER_STATE_INVALID');
 assertUntouchedHilton(f);
});
test('malformed, extra-field, wrong-source and wrong-profile binding files fail closed',async t=>{
 const f=fixture();t.after(f.close);await route(f.sessions);
 const good=establishMarriottAccountBinding('personal',proof,f.sessions),file=bindingPath(f.sessions);
 fs.rmSync(file);
 for(const patch of [
  {...good,extra:'x'},{...good,version:2},{...good,source:'hilton'},{...good,profile:'other'},
  {...good,transport:{...good.transport,extra:'x'}},{...good,transport:{...good.transport,source:'marriott'}},{...good,transport:{...good.transport,profile:'../x'}},
  {...good,salt:'zz'.repeat(32)},{...good,identityDigest:'zz'.repeat(32)},{...good,establishedAt:0},{...good,establishedAt:1.5},{...good,establishedAt:-1},
 ]){
  fs.writeFileSync(file,JSON.stringify(patch),{mode:0o600});
  denied(()=>readMarriottAccountBinding('personal',f.sessions),'HOTEL_BROWSER_STATE_INVALID');
 }
 fs.writeFileSync(file,'not json',{mode:0o600});denied(()=>readMarriottAccountBinding('personal',f.sessions),'HOTEL_BROWSER_STATE_INVALID');
 fs.writeFileSync(file,JSON.stringify(good),{mode:0o600});fs.chmodSync(file,0o644);
 denied(()=>readMarriottAccountBinding('personal',f.sessions),'HOTEL_BROWSER_STATE_INVALID');
});
test('recovery suppression exactness, fingerprint, staleness and clear are source-specific and never touch Hilton account.json',async t=>{
 const f=fixture();t.after(f.close);await route(f.sessions);
 const binding=establishMarriottAccountBinding('personal',proof,f.sessions);
 assert.equal(hasMarriottRecoverySuppression('personal',f.sessions),false);assert.equal(marriottRecoverySuppressed('personal',binding,f.sessions),false);
 suppressMarriottRecovery('personal',binding,f.sessions);
 const file=suppressionPath(f.sessions);assert.equal(fs.statSync(file).mode&0o777,0o600);
 assert.equal(hasMarriottRecoverySuppression('personal',f.sessions),true);assert.equal(marriottRecoverySuppressed('personal',binding,f.sessions),true);
 const saved=JSON.parse(fs.readFileSync(file,'utf8'));
 assert.deepEqual(saved,{version:1,source:'marriott',profile:'personal',transport:binding.transport,bindingFingerprint:saved.bindingFingerprint,reason:'password-effect-unknown',createdAt:saved.createdAt});
 assert.match(saved.bindingFingerprint,/^[a-f0-9]{64}$/);assert.ok(Number.isSafeInteger(saved.createdAt)&&saved.createdAt>0);
 const other:MarriottAccountBinding={...binding,salt:'d'.repeat(64),identityDigest:'e'.repeat(64)};
 denied(()=>marriottRecoverySuppressed('personal',other,f.sessions),'HOTEL_BROWSER_STATE_INVALID');
 denied(()=>clearMarriottRecoverySuppression('personal',other,f.sessions),'HOTEL_BROWSER_STATE_INVALID');
 for(const patch of [{extra:'x'},{reason:'other'},{version:2},{profile:'other'},{transport:{...binding.transport,extensionId:'other'}}]){
  fs.writeFileSync(file,JSON.stringify({...saved,...patch}),{mode:0o600});
  denied(()=>marriottRecoverySuppressed('personal',binding,f.sessions),'HOTEL_BROWSER_STATE_INVALID');
 }
 fs.writeFileSync(file,JSON.stringify(saved),{mode:0o600});
 assert.equal(clearMarriottRecoverySuppression('personal',binding,f.sessions),true);
 assert.equal(hasMarriottRecoverySuppression('personal',f.sessions),false);assert.equal(marriottRecoverySuppressed('personal',binding,f.sessions),false);
 assert.equal(clearMarriottRecoverySuppression('personal',binding,f.sessions),false);
 assertUntouchedHilton(f);
});
