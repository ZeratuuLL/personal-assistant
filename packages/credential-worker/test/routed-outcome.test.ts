import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validOutcome,writeRecoveryOutcome,readRecoveryOutcome,type RoutedRecoveryOutcome} from '../src/outcome.js';

const receipt=():RoutedRecoveryOutcome=>({version:2,helperPid:12345,startedAt:1000,result:'failed',events:['worker-started'],
 source:'delta',route:{browser:'chrome',humanPolicy:'after-password'},passwordSubmission:false,cleanup:'confirmed',human:'none',disposition:'provider-failure'});
test('routed outcome is strict and does not infer absent submission evidence',()=>{
 const value=receipt();assert.equal(validOutcome(value),true);
 for(const submission of [false,true,'unknown'])assert.equal(validOutcome({...value,passwordSubmission:submission}),true);
 const {passwordSubmission,...missing}=value;
 for(const bad of [missing,{...value,passwordSubmission:null},{...value,cleanup:null},{...value,human:['none']},
  {...value,route:{browser:'chrome'}},{...value,route:{browser:'chrome',humanPolicy:'allow',secret:'PRIVATE'}},{...value,route:{browser:'firefox',humanPolicy:'allow'}},
  {...value,source:'alaska'},{...value,source:'united',route:{browser:'firefox',humanPolicy:'allow'}},{...value,disposition:'invented'},{...value,password:'PRIVATE'},
  {...value,human:'completed'},{...value,human:'incomplete'},
  {...value,result:'authenticated',events:['worker-started','session-authenticated']},
  {...value,result:'credential-rejected'},
  {...value,result:'verification-required'},
  {...value,events:['worker-started','verification-ready']},
  {...value,events:['worker-started','password-form-action']},
  {...value,events:['worker-started','password-submitted']},
 ])assert.equal(validOutcome(bad),false);
 assert.equal(validOutcome({...value,passwordSubmission:'unknown',human:'incomplete',disposition:'human-incomplete'}),true);
 assert.equal(validOutcome({...value,result:'authenticated',events:['worker-started','session-authenticated'],disposition:'authenticated',passwordSubmission:true,human:'completed'}),true);
 assert.equal(validOutcome({...value,result:'authenticated',events:['worker-started','session-authenticated'],disposition:'authenticated',cleanup:'unknown'}),false);
});
test('an Alaska receipt is routed too, on its one implied route only',()=>{
 const value={...receipt(),source:'alaska' as const,route:{browser:'chrome' as const,humanPolicy:'allow' as const}};
 assert.equal(validOutcome(value),true);
 assert.equal(validOutcome({...value,passwordSubmission:'unknown',human:'incomplete',disposition:'human-incomplete'}),true);
 for(const bad of [{...value,route:{browser:'chrome',humanPolicy:'after-password'}},{...value,route:{browser:'firefox',humanPolicy:'allow'}}])assert.equal(validOutcome(bad),false);
 // A scratch folder under the checkout's ignored .dev folder.
 const root=path.join(import.meta.dirname,'..','..','..','.dev','test-scratch',`routed-outcome-alaska-${process.pid}`);
 fs.mkdirSync(root,{recursive:true,mode:0o700});
 try{
  writeRecoveryOutcome(root,value);
  assert.deepEqual(readRecoveryOutcome(root,{helperPid:12345,startedAfter:1000,result:'failed',source:'alaska',route:value.route},1100),value);
  // The record of a worker that still used its own browser is never a routed one.
  writeRecoveryOutcome(root,{version:1,helperPid:12345,startedAt:1000,result:'failed',events:['worker-started']});
  assert.equal(readRecoveryOutcome(root,{helperPid:12345,startedAfter:1000,result:'failed',source:'alaska',route:value.route},1100),undefined);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('routed receipt binds exact invocation and route; legacy never authorizes secondary password',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'routed-outcome-'));
 const value=receipt(),expected={helperPid:12345,startedAfter:1000,result:'failed',source:'delta' as const,route:value.route};
 const read=()=>readRecoveryOutcome(root,expected,1100);
 try{
  writeRecoveryOutcome(root,value);assert.deepEqual(read(),value);
  for(const change of [{helperPid:12346},{startedAt:999},{startedAt:1101},{route:{browser:'chrome' as const,humanPolicy:'allow' as const}}]){
   writeRecoveryOutcome(root,{...value,...change});assert.equal(read(),undefined);
  }
  writeRecoveryOutcome(root,{version:1,helperPid:12345,startedAt:1000,result:'failed',events:['worker-started']});
  assert.equal(read(),undefined);assert.equal(readRecoveryOutcome(root,{helperPid:12345,startedAfter:1000,result:'failed'},1100)?.version,1);
  writeRecoveryOutcome(root,value);fs.chmodSync(path.join(root,'.recovery-outcome.json'),0o644);assert.equal(read(),undefined);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
