import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {extensionId} from '../../browser-extension/src/install.js';
import {hyattWorkerStateAccess} from '../src/hyatt-state.js';

function fixture(t:test.TestContext){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hyatt-worker-state-')),directory=path.join(root,'hyatt','personal'),bridge=path.join(root,'hilton','chrome','.hotel-browser-bridge'),extension=path.join(bridge,'extension');
 for(const value of [path.join(root,'hyatt'),directory,path.join(root,'hilton'),path.join(root,'hilton','chrome'),bridge,extension])fs.mkdirSync(value,{recursive:true,mode:0o700});
 const {publicKey}=generateKeyPairSync('rsa',{modulusLength:2048}),encoded=publicKey.export({type:'spki',format:'der'}).toString('base64'),id=extensionId(encoded);
 const privateFile=(name:string,value:unknown)=>fs.writeFileSync(name,JSON.stringify(value)+'\n',{mode:0o600});
 privateFile(path.join(directory,'.hyatt-public-route.json'),{version:1,source:'hyatt',profile:'personal',transport:{source:'hilton',profile:'chrome'}});
 privateFile(path.join(directory,'.hyatt-account-binding.json'),{version:1,source:'hyatt',profile:'personal',transport:{source:'hilton',profile:'chrome',extensionId:id},salt:'a'.repeat(64),identityDigest:'b'.repeat(64),establishedAt:1});
 privateFile(path.join(bridge,'hotel.json'),{version:2,source:'hilton',profile:'chrome'});
 privateFile(path.join(bridge,'connection.json'),{version:2,token:'c'.repeat(64),port:12345,publicKey:encoded,extensionId:id,extensionDirectory:'extension'});
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return {root,directory,bridge,id,privateFile};
}

test('sealed Hyatt worker reads only exact target-owned binding and selected transport state',t=>{
 const f=fixture(t),state=hyattWorkerStateAccess.read(f.directory,'personal');
 assert.equal(state.route.transport.profile,'chrome');assert.equal(state.binding.transport.extensionId,f.id);assert.equal(state.connection.extensionId,f.id);
 assert.equal(hyattWorkerStateAccess.suppressed(f.directory,state.binding),false);
 hyattWorkerStateAccess.suppress(f.directory,state.binding);assert.equal(hyattWorkerStateAccess.suppressed(f.directory,state.binding),true);
 assert.equal(hyattWorkerStateAccess.clear(f.directory,state.binding),true);assert.equal(hyattWorkerStateAccess.suppressed(f.directory,state.binding),false);
});

test('sealed Hyatt worker rejects route, binding, connection, and suppression drift',t=>{
 const f=fixture(t),state=hyattWorkerStateAccess.read(f.directory,'personal'),bindingFile=path.join(f.directory,'.hyatt-account-binding.json');
 f.privateFile(bindingFile,{...state.binding,transport:{...state.binding.transport,profile:'other'}});assert.throws(()=>hyattWorkerStateAccess.read(f.directory,'personal'));
 f.privateFile(bindingFile,state.binding);hyattWorkerStateAccess.suppress(f.directory,state.binding);
 f.privateFile(path.join(f.directory,'.hyatt-recovery-suppression.json'),{version:1,source:'hyatt',profile:'personal',transport:state.binding.transport,bindingFingerprint:'0'.repeat(64),reason:'password-effect-unknown',createdAt:1});
 assert.throws(()=>hyattWorkerStateAccess.suppressed(f.directory,state.binding));
});

test('bootstrap state refuses any existing binding and publishes once without overwrite',t=>{
 const f=fixture(t),file=path.join(f.directory,'.hyatt-account-binding.json');assert.throws(()=>hyattWorkerStateAccess.readUnbound(f.directory,'personal'));
 fs.unlinkSync(file);const state=hyattWorkerStateAccess.readUnbound(f.directory,'personal'),identity={source:'hyatt' as const,profile:'personal',transport:{source:'hilton' as const,profile:'chrome',extensionId:f.id}};
 hyattWorkerStateAccess.suppress(f.directory,identity);assert.equal(hyattWorkerStateAccess.suppressed(f.directory,identity),true);
 const binding=hyattWorkerStateAccess.establish(f.directory,'personal',{salt:'e'.repeat(64),identityDigest:'f'.repeat(64)},state);assert.equal(fs.statSync(file).mode&0o777,0o600);
 assert.equal(hyattWorkerStateAccess.suppressed(f.directory,binding),true,'unbound marker must block bound replay');assert.throws(()=>hyattWorkerStateAccess.establish(f.directory,'personal',{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},state));
 assert.equal(hyattWorkerStateAccess.clear(f.directory,binding),true);assert.equal(hyattWorkerStateAccess.read(f.directory,'personal').binding.salt,'e'.repeat(64));
});
test('bootstrap state refuses dangling binding paths and transport drift',t=>{
 const f=fixture(t),file=path.join(f.directory,'.hyatt-account-binding.json');fs.unlinkSync(file);fs.symlinkSync(path.join(f.root,'absent'),file);assert.throws(()=>hyattWorkerStateAccess.readUnbound(f.directory,'personal'));fs.unlinkSync(file);
 const state=hyattWorkerStateAccess.readUnbound(f.directory,'personal');f.privateFile(path.join(f.bridge,'hotel.json'),{version:2,source:'hilton',profile:'different'});
 assert.throws(()=>hyattWorkerStateAccess.establish(f.directory,'personal',{salt:'e'.repeat(64),identityDigest:'f'.repeat(64)},state));assert.equal(fs.existsSync(file),false);
});
