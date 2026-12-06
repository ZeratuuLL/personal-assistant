import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {establishExtensionBinding,readExtensionBinding} from '../src/extension-binding.js';
import {readAccountBinding,identityDigest} from '../src/account-binding.js';
test('extension account bindings require password proof, stay immutable, and never select managed browser state',()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'extension-binding-'));const id='a'.repeat(32);
 try {
  assert.throws(()=>establishExtensionBinding(directory,'delta','a',id,'SYNTHETIC_A',{passwordAttempted:false}),{code:'ACCOUNT_BINDING_INVALID'});
  const bound=establishExtensionBinding(directory,'delta','a',id,'SYNTHETIC_A',{passwordAttempted:true});
  assert.deepEqual(readExtensionBinding(directory,'delta','a',id),bound);assert.equal(readAccountBinding(directory,'delta','a'),undefined);
  assert.ok(!fs.readFileSync(path.join(directory,'.extension-account-binding.json'),'utf8').includes('SYNTHETIC_A'));
  assert.throws(()=>readExtensionBinding(directory,'delta','b',id),{code:'ACCOUNT_BINDING_INVALID'});
  assert.throws(()=>readExtensionBinding(directory,'delta','a','b'.repeat(32)),{code:'ACCOUNT_BINDING_INVALID'});
  assert.throws(()=>establishExtensionBinding(directory,'delta','a',id,'SYNTHETIC_B',{passwordAttempted:true},bound),{code:'IDENTITY_MISMATCH'});
  assert.deepEqual(readExtensionBinding(directory,'delta','a',id),bound);
  fs.writeFileSync(path.join(directory,'.account-binding.json'),JSON.stringify(bound),{mode:0o600});
  assert.throws(()=>readAccountBinding(directory,'delta','a'),{code:'ACCOUNT_BINDING_INVALID'});
  fs.chmodSync(path.join(directory,'.extension-account-binding.json'),0o644);
  assert.throws(()=>readExtensionBinding(directory,'delta','a',id),{code:'ACCOUNT_BINDING_INVALID'});
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});

test('a Firefox-era binding is read under its own name, and a Chrome binding carries its identity forward',()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'former-binding-'));const chromeId='a'.repeat(32),formerId='b'.repeat(32),formerFile='.firefox-account-binding.json';
 try{
  assert.equal(readExtensionBinding(directory,'united','alice',formerId,formerFile),undefined);
  const salt='c'.repeat(64),former={version:2,transport:'extension',source:'united',profile:'alice',extensionId:formerId,salt,identityDigest:identityDigest(salt,'SYNTHETIC_A'),establishedAt:1};
  fs.writeFileSync(path.join(directory,formerFile),JSON.stringify(former),{mode:0o600});
  assert.deepEqual(readExtensionBinding(directory,'united','alice',formerId,formerFile),former);
  assert.throws(()=>readExtensionBinding(directory,'united','alice',chromeId,formerFile),{code:'ACCOUNT_BINDING_INVALID'});
  const anchor={salt:former.salt,identityDigest:former.identityDigest};
  assert.throws(()=>establishExtensionBinding(directory,'united','alice',chromeId,'SYNTHETIC_B',{passwordAttempted:false,identityAnchor:anchor}),{code:'IDENTITY_MISMATCH'});
  const chrome=establishExtensionBinding(directory,'united','alice',chromeId,'SYNTHETIC_A',{passwordAttempted:false,identityAnchor:anchor});
  assert.deepEqual(readExtensionBinding(directory,'united','alice',chromeId),chrome);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory,formerFile),'utf8')),former,'The former binding is never rewritten');
  assert.notEqual(chrome.salt,former.salt);
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
