import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {extensionId} from '../../browser-extension/src/install.js';
import {GECKO_ID} from '../../browser-extension/src/firefox-runtime.js';
import {identityDigest} from '../src/account-binding.js';
import {establishExtensionBinding,type ExtensionBinding} from '../src/extension-binding.js';
import {accountBrowser,accountHostOptions,readAccountConnection,readAccountIdentityAnchor,readAccountProofs,type AccountBrowser,type AccountConnection} from '../src/browser-transport.js';

// All connection, profile and account data below are synthetic private fixtures.
// No installation, browser, Keychain or saved device profile is consulted.
const browsers=['chrome','firefox'] as const;
const keys=Object.fromEntries(browsers.map(browser=>[browser,generateKeyPairSync('rsa',{
 modulusLength:2048,publicKeyEncoding:{type:'spki',format:'der'},privateKeyEncoding:{type:'pkcs8',format:'der'},
}).publicKey.toString('base64')])) as Record<AccountBrowser,string>;
const bindingName=(browser:AccountBrowser)=>browser==='chrome'?'.extension-account-binding.json':'.firefox-account-binding.json';
const other=(browser:AccountBrowser):AccountBrowser=>browser==='chrome'?'firefox':'chrome';
const expected=(binding:ExtensionBinding)=>({salt:binding.salt,identityDigest:binding.identityDigest});
function fixture(t:{after(fn:()=>void):void}) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'account-route-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const directory=path.join(root,'profile');fs.mkdirSync(directory,{mode:0o700});
 const roots={chromeRoot:path.join(root,'chrome'),firefoxRoot:path.join(root,'firefox')};
 const browserRoot=(browser:AccountBrowser)=>browser==='chrome'?roots.chromeRoot:roots.firefoxRoot;
 const connectionFile=(browser:AccountBrowser)=>path.join(browserRoot(browser),'connection.json');
 for(const browser of browsers) {
  fs.mkdirSync(path.join(browserRoot(browser),'extension'),{recursive:true,mode:0o700});
  const uuid='11111111-2222-4333-8444-555555555555';
  const connection={version:2,token:(browser==='chrome'?'1':'2').repeat(64),port:browser==='chrome'?12345:12346,
   publicKey:keys[browser],extensionId:extensionId(keys[browser]),extensionDirectory:'extension',
   ...(browser==='firefox'?{origin:'moz-extension://'+uuid,uuid,gecko:GECKO_ID}:{}),
  };
  fs.writeFileSync(connectionFile(browser),JSON.stringify(connection),{mode:0o600});
 }
 const connection=(browser:AccountBrowser)=>readAccountConnection(directory,roots.chromeRoot,browser,roots.firefoxRoot);
 const bindingFile=(browser:AccountBrowser)=>path.join(directory,bindingName(browser));
 const bind=(browser:AccountBrowser,identity='SYNTHETIC_ACCOUNT_A')=>{
  const salt=(browser==='chrome'?'a':'b').repeat(64);
  const binding:ExtensionBinding={version:2,transport:'extension',source:'delta',profile:'fixture',extensionId:connection(browser).extensionId,
   salt,identityDigest:identityDigest(salt,identity),establishedAt:123456789};
  fs.writeFileSync(bindingFile(browser),JSON.stringify(binding),{mode:0o600});return binding;
 };
 const proofs=(browser:AccountBrowser)=>readAccountProofs(directory,'delta','fixture',connection(browser),roots);
 return {root,directory,roots,browserRoot,connectionFile,connection,bindingFile,bind,proofs};
}
function snapshot(root:string):unknown[] {
 return fs.readdirSync(root).sort().map(name=>{
  const file=path.join(root,name),stat=fs.lstatSync(file);
  return [name,stat.mode,stat.mtimeMs,stat.isDirectory()?snapshot(file):fs.readFileSync(file,'utf8')];
 });
}

test('explicit browser routes ignore the legacy selector and preserve every fixture file',t=>{
 const f=fixture(t),selector=path.join(f.directory,'.browser-transport.json');
 assert.equal(accountBrowser(readAccountConnection(f.directory,f.roots.chromeRoot)), 'chrome');
 fs.writeFileSync(selector,JSON.stringify({version:1,browser:'firefox'}),{mode:0o600});
 assert.equal(accountBrowser(readAccountConnection(f.directory,f.roots.chromeRoot,undefined,f.roots.firefoxRoot)),'firefox');
 assert.equal(accountBrowser(f.connection('chrome')),'chrome');
 fs.writeFileSync(selector,'malformed selector');const before=snapshot(f.root);
 for(const browser of browsers)assert.equal(accountBrowser(f.connection(browser)),browser);
 assert.throws(()=>readAccountConnection(f.directory,f.roots.chromeRoot,undefined,f.roots.firefoxRoot),{code:'BRIDGE_STATE_INVALID'});
 assert.throws(()=>readAccountConnection(f.directory,f.roots.chromeRoot,'edge' as AccountBrowser,f.roots.firefoxRoot),{code:'INVALID_INPUT'});
 assert.deepEqual(snapshot(f.root),before);
 assert.deepEqual(accountHostOptions(f.connection('chrome')),{});
 const options=accountHostOptions(f.connection('firefox'),'headless');
 assert.equal(options.firefoxMode,'headless');assert.equal(typeof options.prepare,'function');assert.equal(typeof options.onUncleanDisconnect,'function');
});

test('either browser can use only the other browser proof without establishing a binding',t=>{
 for(const browser of browsers) {
  const f=fixture(t),anchor=f.bind(other(browser)),before=snapshot(f.root);
  const result=f.proofs(browser);
  assert.equal(result.binding,undefined);assert.deepEqual(result.anchor,anchor);
  assert.deepEqual(result.expected,expected(anchor));assert.equal(result.secondaryExpected,undefined);
  assert.match(result.cacheProvenance!,/^[a-f0-9]{64}$/);
  assert.deepEqual(readAccountIdentityAnchor(f.directory,'delta','fixture',f.connection(browser),f.roots),anchor);
  assert.equal(fs.existsSync(f.bindingFile(browser)),false);
  assert.deepEqual(snapshot(f.root),before);
 }
});

test('both independently salted proofs are passed through, including conflicting identities',t=>{
 for(const browser of browsers)for(const identity of ['SYNTHETIC_ACCOUNT_A','SYNTHETIC_ACCOUNT_B']) {
  const f=fixture(t),binding=f.bind(browser),anchor=f.bind(other(browser),identity),before=snapshot(f.root);
  assert.notEqual(binding.salt,anchor.salt);assert.notEqual(binding.identityDigest,anchor.identityDigest);
  const result=f.proofs(browser);
  assert.deepEqual(result.binding,binding);assert.deepEqual(result.anchor,anchor);
  assert.deepEqual(result.expected,expected(binding));assert.deepEqual(result.secondaryExpected,expected(anchor));
  // The transport cannot detect agreement/conflict by comparing salted digests.
  // It forwards both strict proof shapes so the browser checks actual identity.
  assert.deepEqual(Object.keys(result.expected!).sort(),['identityDigest','salt']);
  assert.deepEqual(Object.keys(result.secondaryExpected!).sort(),['identityDigest','salt']);
  assert.deepEqual(snapshot(f.root),before);
 }
});

test('absent proof permits an absent other installation, but never supplies unverified cache provenance',t=>{
 for(const browser of browsers) {
  const f=fixture(t);fs.rmSync(f.browserRoot(other(browser)),{recursive:true});
  assert.deepEqual(f.proofs(browser),{});
  const binding=f.bind(browser),before=snapshot(f.root),result=f.proofs(browser);
  assert.deepEqual(result.binding,binding);assert.deepEqual(result.expected,expected(binding));
  assert.equal(result.anchor,undefined);assert.equal(result.secondaryExpected,undefined);assert.ok(result.cacheProvenance);
  assert.deepEqual(snapshot(f.root),before);
 }
});

test('malformed own or other proof is terminal even when the other proof is usable',t=>{
 for(const browser of browsers)for(const malformedBrowser of browsers) {
  const f=fixture(t);for(const route of browsers)f.bind(route);
  const binding=f.bind(malformedBrowser),file=f.bindingFile(malformedBrowser);
  const invalid=[
   'malformed','',JSON.stringify({...binding,source:'united'}),JSON.stringify({...binding,profile:'someone_else'}),
   JSON.stringify({...binding,extensionId:'c'.repeat(32)}),JSON.stringify({...binding,salt:'bad'}),
   JSON.stringify({...binding,identityDigest:[]}),JSON.stringify({...binding,unexpected:true}),
   JSON.stringify({...binding,version:1}),' '.repeat(4097),
  ];
  for(const value of invalid) {
   fs.writeFileSync(file,value);assert.throws(()=>f.proofs(browser),{code:'ACCOUNT_BINDING_INVALID'});
  }
  fs.writeFileSync(file,JSON.stringify(binding));fs.chmodSync(file,0o644);
  assert.throws(()=>f.proofs(browser),{code:'ACCOUNT_BINDING_INVALID'});fs.chmodSync(file,0o600);
  fs.unlinkSync(file);fs.symlinkSync(path.join(f.directory,'missing'),file);
  assert.throws(()=>f.proofs(browser),{code:'ACCOUNT_BINDING_INVALID'});
  fs.unlinkSync(file);fs.mkdirSync(file,{mode:0o700});
  assert.throws(()=>f.proofs(browser),{code:'ACCOUNT_BINDING_INVALID'});
 }
});

test('a present anchor fails closed when its connection is missing, malformed or unsafe',t=>{
 for(const browser of browsers)for(const hasOwnBinding of [false,true])for(const failure of ['missing','malformed','unsafe'] as const) {
  const f=fixture(t);if(hasOwnBinding)f.bind(browser);f.bind(other(browser));
  const file=f.connectionFile(other(browser));
  if(failure==='missing')fs.rmSync(f.browserRoot(other(browser)),{recursive:true});
  else if(failure==='malformed')fs.writeFileSync(file,'malformed');
  else fs.chmodSync(file,0o644);
  assert.throws(()=>f.proofs(browser),{code:'ACCOUNT_BINDING_INVALID'});
  assert.throws(()=>readAccountIdentityAnchor(f.directory,'delta','fixture',f.connection(browser),f.roots),{code:'ACCOUNT_BINDING_INVALID'});
 }
});

test('canonical provenance changes with actual route, connections, or proof establishment and revision',t=>{
 for(const browser of browsers) {
  const f=fixture(t),anchor=f.bind(other(browser));
  const baseline=f.proofs(browser).cacheProvenance!;
  assert.notEqual(f.proofs(other(browser)).cacheProvenance,baseline);
  fs.writeFileSync(f.bindingFile(other(browser)),JSON.stringify(Object.fromEntries(Object.entries(anchor).reverse())));
  assert.equal(f.proofs(browser).cacheProvenance,baseline);
  const reversed=Object.fromEntries(Object.entries(f.connection(browser)).reverse()) as AccountConnection;
  assert.equal(readAccountProofs(f.directory,'delta','fixture',reversed,f.roots).cacheProvenance,baseline);
  for(const changedBrowser of browsers) {
   const file=f.connectionFile(changedBrowser),original=fs.readFileSync(file,'utf8'),connection=JSON.parse(original);
   for(const change of [{token:'c'.repeat(64)},{port:12347},...(changedBrowser==='firefox'?[{uuid:'66666666-7777-4888-9999-aaaaaaaaaaaa',origin:'moz-extension://66666666-7777-4888-9999-aaaaaaaaaaaa'}]:[])]) {
    fs.writeFileSync(file,JSON.stringify({...connection,...change}));assert.notEqual(f.proofs(browser).cacheProvenance,baseline);
    fs.writeFileSync(file,original);assert.equal(f.proofs(browser).cacheProvenance,baseline);
   }
  }
  const own=establishExtensionBinding(f.directory,'delta','fixture',f.connection(browser).extensionId,'SYNTHETIC_ACCOUNT_A',{
   passwordAttempted:false,identityAnchor:expected(anchor),
  },undefined,browser);
  const established=f.proofs(browser).cacheProvenance;
  assert.notEqual(established,baseline);assert.deepEqual(f.proofs(browser).expected,expected(own));
  for(const change of [{establishedAt:anchor.establishedAt+1},{salt:'d'.repeat(64),identityDigest:identityDigest('d'.repeat(64),'SYNTHETIC_ACCOUNT_A')}]) {
   fs.writeFileSync(f.bindingFile(other(browser)),JSON.stringify({...anchor,...change}));assert.notEqual(f.proofs(browser).cacheProvenance,established);
   fs.writeFileSync(f.bindingFile(other(browser)),JSON.stringify(anchor));assert.equal(f.proofs(browser).cacheProvenance,established);
  }
  const result=JSON.stringify(f.proofs(browser));
  for(const route of browsers)assert.ok(!result.includes(f.connection(route).token));
  assert.ok(!result.includes('SYNTHETIC_ACCOUNT_A'));
 }
});
