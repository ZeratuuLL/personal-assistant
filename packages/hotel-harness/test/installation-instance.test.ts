import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {defaultStateRoot} from '../../browser-extension/src/install.js';
import {installationInstance,installationInstances,selectTestInstance} from '../../browser-extension/src/installation-instance.mjs';
import {installationArguments,installationRoot,testPinDirectory} from '../../browser-extension/src/installation-target.js';
import {hotelBridgeRoot} from '../../hotel-state/src/bridge.js';
import {hotelInstallationArguments} from '../src/connector/installation.js';
import {HotelError} from '../src/errors.js';
import {renderedHotelMessage} from '../src/rendered-message.js';

// One file is one process: it starts on the installed instance and can move to the test one only
// here, where nothing has read the instance yet. joint-target.test.ts covers the installed side.
test('--installation test moves the process to folders the installed extension never uses',()=>{
  const id='b'.repeat(32),support=path.dirname(defaultStateRoot());
  const selected=hotelInstallationArguments(['search','--installation','test','--extension-id',id]);
  assert.deepEqual(selected,{args:['search'],target:{kind:'joint',extensionId:id},instance:installationInstances.test});
  assert.equal(installationInstance().extensionName,'Personal Assistant Hidden Test');
  assert.equal(installationRoot('joint'),path.join(support,'browser-bridge-test'));
  assert.equal(hotelBridgeRoot('/profiles','fixture',selected.target),'/profiles/hotels/fixture/.hotel-browser-bridge-test');
  assert.equal(testPinDirectory('c'.repeat(64)),path.join(support,'hidden-test','pin','c'.repeat(64)));
  assert.ok(renderedHotelMessage(new HotelError('HOTEL_EXTENSION_NOT_STARTED').message).includes('Reload on Personal Assistant Hidden Test.'));
  // The arguments for the Keychain accessor and the signed worker do not exist for the test extension.
  assert.throws(()=>installationArguments(selected.target!),{code:'INVALID_INPUT'});
});

test('a process that already used the installed folders cannot move to the test ones',async()=>{
  const fresh=await import('../../browser-extension/src/installation-instance.mjs?fresh' as string) as {installationInstance:typeof installationInstance;selectTestInstance:typeof selectTestInstance};
  assert.equal(fresh.installationInstance().id,'installed');
  assert.throws(()=>fresh.selectTestInstance());
  assert.equal(fresh.installationInstance().id,'installed');
});
