import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {hasCleanSession,forgetCleanSession,recordCleanSession} from '../src/quiet-session.js';
import {requireCleanSession,launchBrowser} from '../src/session.js';

test('previously used profiles require quiet setup until a clean exit is recorded, and external session changes invalidate it',()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-quiet-'));
  try {
    fs.mkdirSync(path.join(directory,'Default'));
    assert.equal(hasCleanSession(directory),false);
    assert.throws(()=>requireCleanSession(directory),{code:'BACKGROUND_SETUP_REQUIRED'});
    assert.throws(()=>requireCleanSession(directory,true),{code:'BACKGROUND_SESSION_DIRTY'});
    const sessions=path.join(directory,'Default','Sessions');
    fs.mkdirSync(sessions,{recursive:true});
    const file=path.join(sessions,'Session_123');
    fs.writeFileSync(file,'synthetic data');
    recordCleanSession(directory);
    assert.equal(hasCleanSession(directory),true);
    assert.equal(fs.statSync(path.join(directory,'.hotel-clean-session.json')).mode & 0o777,0o600);
    fs.appendFileSync(file,'changed');
    assert.equal(hasCleanSession(directory),false);
    recordCleanSession(directory);
    fs.writeFileSync(path.join(sessions,'Session_456'),'new session');
    assert.equal(hasCleanSession(directory),false);
    recordCleanSession(directory);
    forgetCleanSession(directory);
    assert.equal(hasCleanSession(directory),false);
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
});

test('corrupt or redirected quiet-state metadata never counts as ready',()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-quiet-'));
  try {
    const file=path.join(directory,'.hotel-clean-session.json');
    fs.writeFileSync(file,'not JSON');assert.equal(hasCleanSession(directory),false);
    fs.unlinkSync(file);fs.symlinkSync('/dev/null',file);assert.equal(hasCleanSession(directory),false);
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
});

test('launch and tab-reset setup cannot follow a redirected browser profile',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-quiet-'));
  try {
    const browser=path.join(root,'browser');
    fs.symlinkSync(os.tmpdir(),browser);
    await assert.rejects(launchBrowser(browser,true),{code:'HOTEL_ORDINARY_BROWSER_REQUIRED'});
    fs.unlinkSync(browser);fs.mkdirSync(browser);fs.symlinkSync(os.tmpdir(),path.join(browser,'Default'));
    await assert.rejects(launchBrowser(browser,true),{code:'HOTEL_ORDINARY_BROWSER_REQUIRED'});
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
