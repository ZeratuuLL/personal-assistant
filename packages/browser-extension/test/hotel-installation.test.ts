import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {installationStorageKey,readInstallationId,type InstallationStorage} from '../src/hotel/installation.js';

test('Ruling 6 mode-aware reader: ordinary/upgrade never generate; first install commits one value once; bad state is not absence',async()=>{
 const values:Record<string,unknown>={};let writes=0,failGet=false,failVerify=false;
 const storage:InstallationStorage={get:async key=>{if(failGet)throw Error('unreadable');if(failVerify&&writes){failVerify=false;throw Error('crash after commit');}return Object.hasOwn(values,key)?structuredClone({[key]:values[key]}):{};},set:async next=>{writes++;await new Promise(r=>setTimeout(r,5));Object.assign(values,next);}};
 for(const mode of ['ordinary','upgrade'] as const){
  await assert.rejects(readInstallationId(storage,mode),/installation-missing/);
  failGet=true;await assert.rejects(readInstallationId(storage,mode),/installation-unreadable|unreadable/);failGet=false;
 }
 assert.equal(writes,0);
 await assert.rejects(readInstallationId(storage,'other' as never),/invalid-installation-mode/);
 // Concurrent explicit first installs on one storage commit exactly one identity.
 const many=await Promise.all(Array.from({length:5},()=>readInstallationId(storage,'first-install',webcrypto as unknown as Crypto)));
 assert.equal(writes,1);assert.equal(new Set(many).size,1);assert.match(many[0]!,/^[a-f0-9]{64}$/);
 for(const mode of ['ordinary','upgrade','first-install'] as const)assert.equal(await readInstallationId(storage,mode,webcrypto as unknown as Crypto),many[0]);
 assert.equal(writes,1);
 // Malformed or partial state is never absence, in any mode, and is never rewritten.
 for(const bad of ['a'.repeat(32),'A'.repeat(64),'a'.repeat(65),'a'.repeat(63),null,undefined,['a'.repeat(64)],{id:'a'.repeat(64)}]){
  values[installationStorageKey]=bad;
  for(const mode of ['ordinary','upgrade','first-install'] as const)await assert.rejects(readInstallationId(storage,mode,webcrypto as unknown as Crypto),/invalid-installation/);
  assert.deepEqual(values[installationStorageKey],bad);
 }
 assert.equal(writes,1);
 // Interruption after the commit: restart reads the committed value, never a replacement.
 delete values[installationStorageKey];writes=0;failVerify=true;
 await assert.rejects(readInstallationId(storage,'first-install',webcrypto as unknown as Crypto));
 const committed=values[installationStorageKey];assert.match(String(committed),/^[a-f0-9]{64}$/);
 assert.equal(await readInstallationId(storage,'upgrade'),committed);
 assert.equal(await readInstallationId(storage,'first-install',webcrypto as unknown as Crypto),committed);assert.equal(writes,1);
 // A read-only storage object cannot be driven into generation by ordinary callers.
 const readOnly={get:storage.get};delete values[installationStorageKey];
 await assert.rejects(readInstallationId(readOnly,'first-install' as never),/installation-missing/);
 assert.equal(Object.hasOwn(values,installationStorageKey),false);
});

test('Ruling 6 review P2: distinct wrappers over one store serialize first install and return the single stored identity', async () => {
 const values:Record<string,unknown>={};let writes=0;
 const wrapper=():InstallationStorage=>({get:async key=>{await new Promise(r=>setTimeout(r,2));return Object.hasOwn(values,key)?structuredClone({[key]:values[key]}):{};},
  set:async next=>{writes++;await new Promise(r=>setTimeout(r,5));Object.assign(values,next);}});
 const ids=await Promise.all(Array.from({length:4},()=>readInstallationId(wrapper(),'first-install',webcrypto as unknown as Crypto)));
 assert.equal(writes,1);assert.equal(new Set(ids).size,1);assert.equal(ids[0],values[installationStorageKey]);
 assert.equal(await readInstallationId(wrapper(),'ordinary'),ids[0]);
});

test('Ruling 6 review P2: a write overtaken before re-read fails closed with invalid-input and returns no identity', async () => {
 const values:Record<string,unknown>={},foreign='c'.repeat(64);
 const storage:InstallationStorage={get:async key=>Object.hasOwn(values,key)?structuredClone({[key]:values[key]}):{},
  set:async next=>{Object.assign(values,next);values[installationStorageKey]=foreign;}}; // another context wins after our write
 await assert.rejects(readInstallationId(storage,'first-install',webcrypto as unknown as Crypto),(e:unknown)=>(e as {code?:string}).code==='invalid-input'&&!String((e as Error).message).includes(foreign));
 assert.equal(values[installationStorageKey],foreign,'never overwritten back');
 assert.equal(await readInstallationId(storage,'upgrade'),foreign);
 // A write that never becomes visible also returns nothing.
 const vanished:InstallationStorage={get:async()=>({}),set:async()=>{}};
 await assert.rejects(readInstallationId(vanished,'first-install',webcrypto as unknown as Crypto),{code:'invalid-input'});
});
