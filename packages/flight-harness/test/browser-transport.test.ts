import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {extensionId} from '../../browser-extension/src/install.js';
import {identityDigest} from '../src/account-binding.js';
import {establishExtensionBinding,extensionBindingProvenance,readExtensionBinding,type ExtensionBinding} from '../src/extension-binding.js';
import {readAccountConnection,readAccountProofs,type AccountConnection} from '../src/browser-transport.js';

// All connection, profile and account data below are synthetic private fixtures.
// No installation, browser, Keychain or saved device profile is consulted.
const key=generateKeyPairSync('rsa',{
 modulusLength:2048,publicKeyEncoding:{type:'spki',format:'der'},privateKeyEncoding:{type:'pkcs8',format:'der'},
}).publicKey.toString('base64');
const expected=(binding:ExtensionBinding)=>({salt:binding.salt,identityDigest:binding.identityDigest});
function fixture(t:{after(fn:()=>void):void}) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'account-route-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const directory=path.join(root,'profile');fs.mkdirSync(directory,{mode:0o700});
 const chromeRoot=path.join(root,'chrome'),connectionFile=path.join(chromeRoot,'connection.json');
 fs.mkdirSync(path.join(chromeRoot,'extension'),{recursive:true,mode:0o700});
 fs.writeFileSync(connectionFile,JSON.stringify({version:2,token:'1'.repeat(64),port:12345,publicKey:key,extensionId:extensionId(key),extensionDirectory:'extension'}),{mode:0o600});
 const connection=()=>readAccountConnection(directory,chromeRoot);
 const bindingFile=path.join(directory,'.extension-account-binding.json');
 const bind=(identity='SYNTHETIC_ACCOUNT_A')=>{
  const salt='a'.repeat(64);
  const binding:ExtensionBinding={version:2,transport:'extension',source:'delta',profile:'fixture',extensionId:extensionId(key),
   salt,identityDigest:identityDigest(salt,identity),establishedAt:123456789};
  fs.writeFileSync(bindingFile,JSON.stringify(binding),{mode:0o600});return binding;
 };
 const proofs=()=>readAccountProofs(directory,'delta','fixture',connection());
 return {root,directory,connectionFile,connection,bindingFile,bind,proofs};
}
function snapshot(root:string):unknown[] {
 return fs.readdirSync(root).sort().map(name=>{
  const file=path.join(root,name),stat=fs.lstatSync(file);
  return [name,stat.mode,stat.mtimeMs,stat.isDirectory()?snapshot(file):fs.readFileSync(file,'utf8')];
 });
}

test('no binding is no proof; a Chrome binding is the only expected identity and is only read',t=>{
 const f=fixture(t),empty=snapshot(f.root);
 assert.deepEqual(f.proofs(),{});assert.deepEqual(snapshot(f.root),empty);
 const binding=f.bind(),before=snapshot(f.root),result=f.proofs();
 assert.deepEqual(result.binding,binding);assert.deepEqual(result.expected,expected(binding));
 assert.equal(result.anchor,undefined);assert.equal(result.secondaryExpected,undefined);assert.match(result.cacheProvenance!,/^[a-f0-9]{64}$/);
 assert.deepEqual(snapshot(f.root),before);
});

test('a malformed Chrome binding is terminal',t=>{
 const f=fixture(t),binding=f.bind(),file=f.bindingFile;
 const invalid=[
  'malformed','',JSON.stringify({...binding,source:'united'}),JSON.stringify({...binding,profile:'someone_else'}),
  JSON.stringify({...binding,extensionId:'c'.repeat(32)}),JSON.stringify({...binding,salt:'bad'}),
  JSON.stringify({...binding,identityDigest:[]}),JSON.stringify({...binding,unexpected:true}),
  JSON.stringify({...binding,version:1}),' '.repeat(4097),
 ];
 for(const value of invalid) {
  fs.writeFileSync(file,value);assert.throws(()=>f.proofs(),{code:'ACCOUNT_BINDING_INVALID'});
 }
 fs.writeFileSync(file,JSON.stringify(binding));fs.chmodSync(file,0o644);
 assert.throws(()=>f.proofs(),{code:'ACCOUNT_BINDING_INVALID'});fs.chmodSync(file,0o600);
 fs.unlinkSync(file);fs.symlinkSync(path.join(f.directory,'missing'),file);
 assert.throws(()=>f.proofs(),{code:'ACCOUNT_BINDING_INVALID'});
 fs.unlinkSync(file);fs.mkdirSync(file,{mode:0o700});
 assert.throws(()=>f.proofs(),{code:'ACCOUNT_BINDING_INVALID'});
});

test('the saved-results stamp is computed as before, and changes with the connection or binding revision',t=>{
 const f=fixture(t),binding=f.bind();
 // The formula as it has always been for the Chrome route, written out in full.
 const connectionStamp=(c:Record<string,unknown>)=>createHash('sha256').update(JSON.stringify([
  'pa.account-connection.v1','chrome',c.version,c.token,c.port,c.publicKey,c.extensionId,c.extensionDirectory,null])).digest('hex');
 const stamp=(own:ExtensionBinding)=>createHash('sha256').update(JSON.stringify([
  'pa.account-route-cache-provenance.v1','delta','fixture','chrome',connectionStamp({...f.connection()}),
  ['chrome',extensionBindingProvenance(own)],null,
 ])).digest('hex');
 const baseline=f.proofs().cacheProvenance!;assert.equal(baseline,stamp(binding));
 fs.writeFileSync(f.bindingFile,JSON.stringify(Object.fromEntries(Object.entries(binding).reverse())));
 assert.equal(f.proofs().cacheProvenance,baseline);
 const reversed=Object.fromEntries(Object.entries(f.connection()).reverse()) as AccountConnection;
 assert.equal(readAccountProofs(f.directory,'delta','fixture',reversed).cacheProvenance,baseline);
 const original=fs.readFileSync(f.connectionFile,'utf8'),connection=JSON.parse(original);
 for(const change of [{token:'c'.repeat(64)},{port:12347}]) {
  fs.writeFileSync(f.connectionFile,JSON.stringify({...connection,...change}));assert.notEqual(f.proofs().cacheProvenance,baseline);
  fs.writeFileSync(f.connectionFile,original);assert.equal(f.proofs().cacheProvenance,baseline);
 }
 for(const change of [{establishedAt:binding.establishedAt+1},{salt:'d'.repeat(64),identityDigest:identityDigest('d'.repeat(64),'SYNTHETIC_ACCOUNT_A')}]) {
  fs.writeFileSync(f.bindingFile,JSON.stringify({...binding,...change}));assert.notEqual(f.proofs().cacheProvenance,baseline);
  fs.writeFileSync(f.bindingFile,JSON.stringify(binding));assert.equal(f.proofs().cacheProvenance,baseline);
 }
 const result=JSON.stringify(f.proofs());
 assert.ok(!result.includes(connection.token));assert.ok(!result.includes('SYNTHETIC_ACCOUNT_A'));
});

test('a Chrome binding is written in the existing format and read back as the expected identity',t=>{
 const f=fixture(t),id=f.connection().extensionId;
 const written=establishExtensionBinding(f.directory,'delta','fixture',id,'SYNTHETIC_ACCOUNT_A',{passwordAttempted:true});
 const onDisk=JSON.parse(fs.readFileSync(f.bindingFile,'utf8'));
 assert.deepEqual(Object.keys(onDisk).sort(),['establishedAt','extensionId','identityDigest','profile','salt','source','transport','version']);
 assert.equal(fs.statSync(f.bindingFile).mode&0o777,0o600);
 assert.deepEqual(readExtensionBinding(f.directory,'delta','fixture',id),written);
 const result=f.proofs();
 assert.deepEqual(result.binding,written);assert.deepEqual(result.expected,expected(written));
 assert.equal(result.anchor,undefined);assert.equal(result.secondaryExpected,undefined);
});
