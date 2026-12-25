import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {extensionId} from '../../browser-extension/src/install.js';
import {installationInstances} from '../../browser-extension/src/installation-instance.mjs';
import {installationArguments,installationRoot} from '../../browser-extension/src/installation-target.js';
import {hotelBridgeRoot} from '../../hotel-state/src/bridge.js';
import {runAccessor} from '../../credential-client/src/client.js';
import {hotelInstallationArguments} from '../src/connector/installation.js';

test('native client rejects invalid or unsupported joint selectors before filesystem/native access',async t=>{
  t.mock.method(fs,'lstatSync',()=>{throw Error('Unexpected device/accessor read');});
  const target={kind:'joint' as const,extensionId:'a'.repeat(32)};
  for(const operation of ['enroll','status','migrate'] as const)
    await assert.rejects(runAccessor(operation,[operation,'hilton','fixture'],{target}),{code:'INVALID_INPUT'});
  for(const source of ['hyatt','expedia'])await assert.rejects(runAccessor('recover',['recover',source,'fixture'],{target}),{code:'INVALID_INPUT'});
  await assert.rejects(runAccessor('recover',['recover','hilton','fixture','--installation','joint'],{target}),{code:'INVALID_INPUT'});
  await assert.rejects(runAccessor('recover',['recover','hilton','fixture'],{target:{...target,extra:true} as never}),{code:'INVALID_INPUT'});
  for(const profile of ['', '../other', 'x'.repeat(33)])
    await assert.rejects(runAccessor('recover',['recover','hilton',profile],{target}),{code:'INVALID_INPUT'});
});

test('hotel CLI pair is opt-in, exact and never carried by legacy argument vectors',()=>{
  const args=['search','--source','hilton','--profile','fixture'],id='a'.repeat(32);
  assert.deepEqual(hotelInstallationArguments(args),{args,instance:installationInstances.installed});
  const selected=hotelInstallationArguments([...args,'--installation','joint','--extension-id',id]);
  assert.deepEqual(selected,{args,target:{kind:'joint',extensionId:id},instance:installationInstances.installed});
  assert.ok(Object.isFrozen(selected.target));
  assert.ok(installationRoot('joint').endsWith('/Personal Assistant/browser-bridge-joint'));
  assert.equal(hotelBridgeRoot('/profiles','fixture',selected.target),'/profiles/hotels/fixture/.hotel-browser-bridge-joint');
  assert.deepEqual(installationArguments(selected.target!),['--installation','joint','--extension-id',id]);
  for(const extra of [['--installation','joint'],['--extension-id',id],['--installation','legacy','--extension-id',id],['--installation','joint','--extension-id','q'.repeat(32)],['--installation','joint','--extension-id',id,'--installation','joint']])
    assert.throws(()=>hotelInstallationArguments([...args,...extra]),{code:'INVALID_INPUT'});
});
