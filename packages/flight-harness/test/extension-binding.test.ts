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

test('without a password, a Chrome binding is established only for the identity its anchor proves',()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'anchored-binding-'));const chromeId='a'.repeat(32);
 try{
  const salt='c'.repeat(64),anchor={salt,identityDigest:identityDigest(salt,'SYNTHETIC_A')};
  assert.throws(()=>establishExtensionBinding(directory,'alaska','alice',chromeId,'SYNTHETIC_B',{passwordAttempted:false,identityAnchor:anchor}),{code:'IDENTITY_MISMATCH'});
  assert.equal(readExtensionBinding(directory,'alaska','alice',chromeId),undefined);
  const chrome=establishExtensionBinding(directory,'alaska','alice',chromeId,'SYNTHETIC_A',{passwordAttempted:false,identityAnchor:anchor});
  assert.deepEqual(readExtensionBinding(directory,'alaska','alice',chromeId),chrome);
  assert.notEqual(chrome.salt,anchor.salt);
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
