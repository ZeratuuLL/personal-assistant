// Inert synthetic readers only: no HOME, filesystem setup, host or credential calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {flightInstallationArgs} from '../src/installation.js';
import {assertInstallationTarget,installationArguments} from '../../browser-extension/src/installation-target.js';

const target={kind:'joint' as const,extensionId:'a'.repeat(32)};

test('private selection requires exactly one complete pair and leaves legacy arguments intact',()=>{
 assert.deepEqual(flightInstallationArgs(['sources']),{args:['sources']});
 const selected=flightInstallationArgs(['auth','check','--installation','joint','--extension-id',target.extensionId]);
 assert.deepEqual(selected,{args:['auth','check'],target});assert.ok(Object.isFrozen(selected.target));
 assert.deepEqual(installationArguments(target),['--installation','joint','--extension-id',target.extensionId]);
 for(const args of [['--installation','joint'],['--extension-id',target.extensionId],['--installation','legacy','--extension-id',target.extensionId],
  ['--installation','joint','--installation','joint','--extension-id',target.extensionId],['--installation','joint','--extension-id',target.extensionId,'--extension-id',target.extensionId],
  ['--installation=joint'],['--installation','joint','--extension-id','invalid']])assert.throws(()=>flightInstallationArgs(args));
 for(const value of [{kind:'joint'},{kind:'joint',extensionId:target.extensionId,token:'raw'},{kind:'legacy',extensionId:target.extensionId}])assert.throws(()=>assertInstallationTarget(value));
});
