import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {extensionId} from '../../browser-extension/src/install.js';
import {identityDigest} from '../src/account-binding.js';
import {establishExtensionBinding,extensionBindingProvenance,readExtensionBinding,type ExtensionBinding} from '../src/extension-binding.js';
import {readAccountConnection,readAccountBinding,readAccountIdentityAnchor,readAccountProofs,type AccountConnection} from '../src/browser-transport.js';
import {readFormerConnection,defaultFormerRoot,formerBindingFile,formerStampLabel} from '../src/former-identity.js';

// All connection, profile and account data below are synthetic private fixtures.
// No installation, browser, Keychain or saved device profile is consulted.
// "former" is the state folder and binding a profile kept from the Firefox era:
// Chrome is the only route, and that binding is read for identity alone.
const kinds=['chrome','former'] as const;type Kind=typeof kinds[number];
const keys=Object.fromEntries(kinds.map(kind=>[kind,generateKeyPairSync('rsa',{
 modulusLength:2048,publicKeyEncoding:{type:'spki',format:'der'},privateKeyEncoding:{type:'pkcs8',format:'der'},
}).publicKey.toString('base64')])) as Record<Kind,string>;
const bindingName=(kind:Kind)=>kind==='chrome'?'.extension-account-binding.json':'.firefox-account-binding.json';
const expected=(binding:ExtensionBinding)=>({salt:binding.salt,identityDigest:binding.identityDigest});
const uuid='11111111-2222-4333-8444-555555555555';
function fixture(t:{after(fn:()=>void):void}) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'account-route-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const directory=path.join(root,'profile');fs.mkdirSync(directory,{mode:0o700});
 const roots={chromeRoot:path.join(root,'chrome'),formerRoot:path.join(root,'firefox-browser')};
 const stateRoot=(kind:Kind)=>kind==='chrome'?roots.chromeRoot:roots.formerRoot;
 const connectionFile=(kind:Kind)=>path.join(stateRoot(kind),'connection.json');
 for(const kind of kinds) {
  fs.mkdirSync(path.join(stateRoot(kind),'extension'),{recursive:true,mode:0o700});
  const connection={version:2,token:(kind==='chrome'?'1':'2').repeat(64),port:kind==='chrome'?12345:12346,
   publicKey:keys[kind],extensionId:extensionId(keys[kind]),extensionDirectory:'extension',
   ...(kind==='former'?{origin:'moz-extension://'+uuid,uuid,gecko:'personal-assistant@local.invalid'}:{}),
  };
  fs.writeFileSync(connectionFile(kind),JSON.stringify(connection),{mode:0o600});
 }
 const connection=()=>readAccountConnection(directory,roots.chromeRoot);
 const bindingFile=(kind:Kind)=>path.join(directory,bindingName(kind));
 const bind=(kind:Kind,identity='SYNTHETIC_ACCOUNT_A')=>{
  const salt=(kind==='chrome'?'a':'b').repeat(64);
  const binding:ExtensionBinding={version:2,transport:'extension',source:'delta',profile:'fixture',extensionId:extensionId(keys[kind]),
   salt,identityDigest:identityDigest(salt,identity),establishedAt:123456789};
  fs.writeFileSync(bindingFile(kind),JSON.stringify(binding),{mode:0o600});return binding;
 };
 const proofs=()=>readAccountProofs(directory,'delta','fixture',connection(),roots);
 return {root,directory,roots,stateRoot,connectionFile,connection,bindingFile,bind,proofs};
}
function snapshot(root:string):unknown[] {
 return fs.readdirSync(root).sort().map(name=>{
  const file=path.join(root,name),stat=fs.lstatSync(file);
  return [name,stat.mode,stat.mtimeMs,stat.isDirectory()?snapshot(file):fs.readFileSync(file,'utf8')];
 });
}
// Fails the test if `file` is opened, read or inspected while `work` runs.
function untouched<T>(t:{mock:typeof test.mock},file:string,work:()=>T):T {
 const seen:string[]=[];
 for(const name of ['openSync','readFileSync','lstatSync','statSync','existsSync','accessSync'] as const){
  const original=fs[name] as (...args:unknown[])=>unknown;
  t.mock.method(fs,name,(...args:unknown[])=>{if(String(args[0])===file)seen.push(name);return original.apply(fs,args);});
 }
 try{return work();}finally{t.mock.restoreAll();assert.deepEqual(seen,[],'The saved browser choice must not be opened');}
}

test('Chrome is the only connection; a saved Firefox choice is neither opened nor changed',t=>{
 const f=fixture(t),selector=path.join(f.directory,'.browser-transport.json');
 const chrome=f.connection();assert.equal('origin' in chrome,false);assert.equal(chrome.port,12345);
 for(const contents of [JSON.stringify({version:1,browser:'firefox'}),'malformed selector']){
  fs.writeFileSync(selector,contents,{mode:0o600});f.bind('chrome');const before=snapshot(f.root);
  untouched(t,selector,()=>{
   assert.deepEqual(readAccountConnection(f.directory,f.roots.chromeRoot),chrome);
   assert.ok(f.proofs().cacheProvenance);
   assert.ok(readAccountBinding(f.directory,'delta','fixture',chrome));
  });
  assert.equal(fs.readFileSync(selector,'utf8'),contents);
  assert.deepEqual(snapshot(f.root),before,'Profile, Chrome state and the former folder are byte-identical');
 }
});

test('the reader returns the validated former connection and only reads',t=>{
 const f=fixture(t),before=snapshot(f.root);
 const former=readFormerConnection(f.roots.formerRoot);
 assert.deepEqual(former,{version:2,token:'2'.repeat(64),port:12346,publicKey:keys.former,extensionId:extensionId(keys.former),extensionDirectory:'extension',origin:'moz-extension://'+uuid});
 assert.deepEqual(snapshot(f.root),before);
 assert.equal(path.basename(defaultFormerRoot()),'firefox-browser');assert.equal(formerBindingFile,'.firefox-account-binding.json');
 const state=JSON.parse(fs.readFileSync(f.connectionFile('former'),'utf8'));
 for(const change of [{version:1},{token:'short'},{port:80},{extensionId:'c'.repeat(32)},{extensionDirectory:'elsewhere'},{origin:'moz-extension://other'},{gecko:'other@local.invalid'},{extra:true}]){
  fs.writeFileSync(f.connectionFile('former'),JSON.stringify({...state,...change}));
  assert.throws(()=>readFormerConnection(f.roots.formerRoot),{code:'BRIDGE_STATE_INVALID'});
 }
 fs.rmSync(f.connectionFile('former'));assert.throws(()=>readFormerConnection(f.roots.formerRoot),{code:'BRIDGE_SETUP_REQUIRED'});
 const absent=path.join(f.root,'never-created');
 assert.throws(()=>readFormerConnection(absent),{code:'BRIDGE_SETUP_REQUIRED'});assert.equal(fs.existsSync(absent),false,'The reader creates no folder');
});

test('a Firefox-era binding can be the only proof without establishing a binding',t=>{
 const f=fixture(t),anchor=f.bind('former'),before=snapshot(f.root);
 const result=f.proofs();
 assert.equal(result.binding,undefined);assert.deepEqual(result.anchor,anchor);
 assert.deepEqual(result.expected,expected(anchor));assert.equal(result.secondaryExpected,undefined);
 assert.match(result.cacheProvenance!,/^[a-f0-9]{64}$/);
 assert.deepEqual(readAccountIdentityAnchor(f.directory,'delta','fixture',f.roots),anchor);
 assert.equal(fs.existsSync(f.bindingFile('chrome')),false);
 assert.deepEqual(snapshot(f.root),before);
});

test('both independently salted proofs are passed through, including conflicting identities',t=>{
 for(const identity of ['SYNTHETIC_ACCOUNT_A','SYNTHETIC_ACCOUNT_B']) {
  const f=fixture(t),binding=f.bind('chrome'),anchor=f.bind('former',identity),before=snapshot(f.root);
  assert.notEqual(binding.salt,anchor.salt);assert.notEqual(binding.identityDigest,anchor.identityDigest);
  const result=f.proofs();
  assert.deepEqual(result.binding,binding);assert.deepEqual(result.anchor,anchor);
  assert.deepEqual(result.expected,expected(binding));assert.deepEqual(result.secondaryExpected,expected(anchor));
  // The transport cannot detect agreement/conflict by comparing salted digests.
  // It forwards both strict proof shapes so the browser checks actual identity.
  assert.deepEqual(Object.keys(result.expected!).sort(),['identityDigest','salt']);
  assert.deepEqual(Object.keys(result.secondaryExpected!).sort(),['identityDigest','salt']);
  assert.deepEqual(snapshot(f.root),before);
 }
});

test('no proof needs no former folder, and never supplies unverified cache provenance',t=>{
 const f=fixture(t);fs.rmSync(f.stateRoot('former'),{recursive:true});
 const empty=snapshot(f.root);
 assert.deepEqual(f.proofs(),{});assert.deepEqual(snapshot(f.root),empty);
 const binding=f.bind('chrome'),before=snapshot(f.root),result=f.proofs();
 assert.deepEqual(result.binding,binding);assert.deepEqual(result.expected,expected(binding));
 assert.equal(result.anchor,undefined);assert.equal(result.secondaryExpected,undefined);assert.ok(result.cacheProvenance);
 assert.deepEqual(snapshot(f.root),before);assert.equal(fs.existsSync(f.stateRoot('former')),false);
});

test('a malformed Chrome or Firefox-era binding is terminal even when the other proof is usable',t=>{
 for(const malformed of kinds) {
  const f=fixture(t);for(const kind of kinds)f.bind(kind);
  const binding=f.bind(malformed),file=f.bindingFile(malformed);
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
 }
});

test('a present Firefox-era binding fails closed when its connection file is missing, malformed or unsafe',t=>{
 for(const hasOwnBinding of [false,true])for(const failure of ['missing','file-missing','malformed','unsafe'] as const) {
  const f=fixture(t);if(hasOwnBinding)f.bind('chrome');f.bind('former');
  const file=f.connectionFile('former');
  if(failure==='missing')fs.rmSync(f.stateRoot('former'),{recursive:true});
  else if(failure==='file-missing')fs.rmSync(file);
  else if(failure==='malformed')fs.writeFileSync(file,'malformed');
  else fs.chmodSync(file,0o644);
  const before=snapshot(f.root);
  assert.throws(()=>f.proofs(),{code:'ACCOUNT_BINDING_INVALID'});
  assert.throws(()=>readAccountIdentityAnchor(f.directory,'delta','fixture',f.roots),{code:'ACCOUNT_BINDING_INVALID'});
  assert.deepEqual(snapshot(f.root),before);
 }
});

test('the saved-results stamp is computed as before, and changes with connections or proof establishment and revision',t=>{
 const f=fixture(t),anchor=f.bind('former');
 const baseline=f.proofs().cacheProvenance!;
 // The formula as it has always been for the Chrome route, written out in full.
 const connectionStamp=(label:string,c:Record<string,unknown>)=>createHash('sha256').update(JSON.stringify([
  'pa.account-connection.v1',label,c.version,c.token,c.port,c.publicKey,c.extensionId,c.extensionDirectory,c.origin??null])).digest('hex');
 const stamp=(own:ExtensionBinding|undefined)=>createHash('sha256').update(JSON.stringify([
  'pa.account-route-cache-provenance.v1','delta','fixture','chrome',connectionStamp('chrome',{...f.connection()}),
  own?['chrome',extensionBindingProvenance(own)]:null,
  ['firefox',connectionStamp('firefox',{...readFormerConnection(f.roots.formerRoot)}),extensionBindingProvenance(anchor)],
 ])).digest('hex');
 assert.equal(formerStampLabel,'firefox');assert.equal(baseline,stamp(undefined));
 fs.writeFileSync(f.bindingFile('former'),JSON.stringify(Object.fromEntries(Object.entries(anchor).reverse())));
 assert.equal(f.proofs().cacheProvenance,baseline);
 const reversed=Object.fromEntries(Object.entries(f.connection()).reverse()) as AccountConnection;
 assert.equal(readAccountProofs(f.directory,'delta','fixture',reversed,f.roots).cacheProvenance,baseline);
 for(const changed of kinds) {
  const file=f.connectionFile(changed),original=fs.readFileSync(file,'utf8'),connection=JSON.parse(original);
  for(const change of [{token:'c'.repeat(64)},{port:12347},...(changed==='former'?[{uuid:'66666666-7777-4888-9999-aaaaaaaaaaaa',origin:'moz-extension://66666666-7777-4888-9999-aaaaaaaaaaaa'}]:[])]) {
   fs.writeFileSync(file,JSON.stringify({...connection,...change}));assert.notEqual(f.proofs().cacheProvenance,baseline);
   fs.writeFileSync(file,original);assert.equal(f.proofs().cacheProvenance,baseline);
  }
 }
 // A first Chrome sign-in records the Firefox-era identity it was checked against.
 assert.throws(()=>establishExtensionBinding(f.directory,'delta','fixture',f.connection().extensionId,'SYNTHETIC_ACCOUNT_B',{passwordAttempted:true,identityAnchor:expected(anchor)}),{code:'IDENTITY_MISMATCH'});
 const own=establishExtensionBinding(f.directory,'delta','fixture',f.connection().extensionId,'SYNTHETIC_ACCOUNT_A',{
  passwordAttempted:false,identityAnchor:expected(anchor),
 });
 const established=f.proofs().cacheProvenance;
 assert.notEqual(established,baseline);assert.equal(established,stamp(own));assert.deepEqual(f.proofs().expected,expected(own));
 assert.deepEqual(f.proofs().secondaryExpected,expected(anchor));
 for(const change of [{establishedAt:anchor.establishedAt+1},{salt:'d'.repeat(64),identityDigest:identityDigest('d'.repeat(64),'SYNTHETIC_ACCOUNT_A')}]) {
  fs.writeFileSync(f.bindingFile('former'),JSON.stringify({...anchor,...change}));assert.notEqual(f.proofs().cacheProvenance,established);
  fs.writeFileSync(f.bindingFile('former'),JSON.stringify(anchor));assert.equal(f.proofs().cacheProvenance,established);
 }
 const result=JSON.stringify(f.proofs());
 for(const kind of kinds)assert.ok(!result.includes(JSON.parse(fs.readFileSync(f.connectionFile(kind),'utf8')).token));
 assert.ok(!result.includes('SYNTHETIC_ACCOUNT_A'));
});

test('a Chrome binding in the existing format is accepted, with and without a carried Firefox-era identity',t=>{
 // What the installed worker writes: the same eight fields either way. A binding
 // made from a Firefox-era identity differs only in how its identity was proven.
 for(const carried of [false,true]){
  const f=fixture(t),anchor=carried?f.bind('former'):undefined,id=f.connection().extensionId;
  const written=establishExtensionBinding(f.directory,'delta','fixture',id,'SYNTHETIC_ACCOUNT_A',carried?{passwordAttempted:false,identityAnchor:expected(anchor!)}:{passwordAttempted:true});
  const onDisk=JSON.parse(fs.readFileSync(f.bindingFile('chrome'),'utf8'));
  assert.deepEqual(Object.keys(onDisk).sort(),['establishedAt','extensionId','identityDigest','profile','salt','source','transport','version']);
  assert.equal(fs.statSync(f.bindingFile('chrome')).mode&0o777,0o600);
  assert.deepEqual(readExtensionBinding(f.directory,'delta','fixture',id),written);
  const result=f.proofs();
  assert.deepEqual(result.binding,written);assert.deepEqual(result.expected,expected(written));
  assert.deepEqual(result.anchor,anchor);assert.deepEqual(result.secondaryExpected,anchor&&expected(anchor));
 }
});
