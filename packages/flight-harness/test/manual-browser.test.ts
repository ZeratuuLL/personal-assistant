import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {ChildProcess} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {manualChrome} from '../src/manual-browser.js';
import {ProfileStore} from '../src/profile.js';
import {FlightError} from '../src/errors.js';

function fixture(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'flight-native-'));
  const store=new ProfileStore(root);store.create('united','one');
  const child=new EventEmitter() as ChildProcess;
  const signals:string[]=[];
  child.kill=((signal:string)=>{signals.push(signal);queueMicrotask(()=>child.emit('exit',0,null));return true;}) as ChildProcess['kill'];
  const launch=()=>{queueMicrotask(()=>child.emit('spawn'));return child;};
  return {root,store,child,signals,launch,cleanup:()=>fs.rmSync(root,{recursive:true,force:true})};
}
test('manual browser holds the profile lock, preserves state, and closes only its child',async()=>{
  const f=fixture();
  try {
    const state=path.join(f.store.directory('united','one'),'fixture-state');
    fs.writeFileSync(state,'preserved');
    await manualChrome('united','one','https://www.united.com/en/us/',async signal=>{
      assert.equal(signal?.aborted,false);
      await assert.rejects(f.store.withLock('united','one',async()=>{}),{code:'PROFILE_BUSY'});
    },f.store,f.launch);
    assert.deepEqual(f.signals,['SIGTERM']);
    assert.equal(fs.readFileSync(state,'utf8'),'preserved');
    await f.store.withLock('united','one',async()=>{});
  }finally{f.cleanup();}
});
test('reported login failure closes the child and leaves profile reusable',async()=>{
  const f=fixture();
  try {
    await assert.rejects(manualChrome('united','one','https://www.united.com/en/us/',async()=>{
      throw new FlightError('LOGIN_FLOW_FAILED');
    },f.store,f.launch),{code:'LOGIN_FLOW_FAILED'});
    assert.deepEqual(f.signals,['SIGTERM']);
    await f.store.withLock('united','one',async()=>{});
  }finally{f.cleanup();}
});
test('closing the browser aborts the login prompt without claiming success',async()=>{
  const f=fixture();
  try {
    await assert.rejects(manualChrome('united','one','https://www.united.com/en/us/',async signal=>{
      const aborted=new Promise<void>(resolve=>signal!.addEventListener('abort',()=>resolve(),{once:true}));
      f.child.emit('exit',0,null);await aborted;
    },f.store,f.launch),{code:'BROWSER_CLOSED'});
    assert.deepEqual(f.signals,[]);
  }finally{f.cleanup();}
});
test('native login rejects another source, another origin, and an already-open Chrome profile',async()=>{
  const f=fixture();
  try {
    await assert.rejects(manualChrome('delta','one','https://www.united.com',async()=>{},f.store,f.launch),{code:'INVALID_INPUT'});
    await assert.rejects(manualChrome('united','one','https://example.com',async()=>{},f.store,f.launch),{code:'INVALID_INPUT'});
    fs.symlinkSync('fixture-running-process',path.join(f.store.directory('united','one'),'SingletonLock'));
    await assert.rejects(manualChrome('united','one','https://www.united.com',async()=>{},f.store,f.launch),{code:'PROFILE_BUSY'});
  }finally{f.cleanup();}
});
