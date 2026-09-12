import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readRecoveryOutcome,writeRecoveryOutcome,validOutcome,type RecoveryOutcome} from '../../credential-worker/src/outcome.js';
import {parseArgs} from '../src/args.js';

test('method evidence rejects old, foreign, malformed, oversized, public and symlinked files',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'flight-outcome-'));
  const file=path.join(root,'.recovery-outcome.json');
  const outcome:RecoveryOutcome={version:1,helperPid:12345,startedAt:1000,result:'authenticated',events:['worker-started','password-submitted','session-authenticated']};
  const expected={helperPid:12345,startedAfter:1000,result:'authenticated'};
  const read=()=>readRecoveryOutcome(root,expected,1100);
  try {
    assert.equal(read(),undefined);
    writeRecoveryOutcome(root,outcome);assert.deepEqual(read(),outcome);
    for(const change of [{helperPid:12346},{startedAt:999},{startedAt:1101},{result:'failed' as const}]){
      writeRecoveryOutcome(root,{...outcome,...change});assert.equal(read(),undefined);
    }
    writeRecoveryOutcome(root,outcome);
    for(const value of [{...outcome,password:'CANARY'},{...outcome,events:['worker-started','CANARY']},{...outcome,events:['worker-started']}, {...outcome,events:[...outcome.events,'password-submitted']}]) {
      assert.equal(validOutcome(value),false);
      fs.writeFileSync(file,JSON.stringify(value));assert.equal(read(),undefined);
    }
    fs.writeFileSync(file,' '.repeat(4097));assert.equal(read(),undefined);
    writeRecoveryOutcome(root,outcome);fs.chmodSync(file,0o644);assert.equal(read(),undefined);
    fs.unlinkSync(file);fs.symlinkSync('target',file);fs.writeFileSync(path.join(root,'target'),JSON.stringify(outcome),{mode:0o600});assert.equal(read(),undefined);
    // Atomic replacement replaces the link; it cannot overwrite the link's target.
    writeRecoveryOutcome(root,outcome);assert.deepEqual(read(),outcome);
    assert.equal(fs.lstatSync(file).isSymbolicLink(),false);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('manual browser login is an explicit flag limited to auth login',()=>{
  assert.equal('interactive' in parseArgs(['auth','login','--source','delta','--profile','fixture']),false);
  const c=parseArgs(['auth','login','--source','delta','--profile','fixture','--interactive']);
  assert.equal(c.kind==='auth-login' && c.interactive,true);
  assert.throws(()=>parseArgs(['auth','check','--source','delta','--profile','fixture','--interactive']),{code:'INVALID_INPUT'});
});
