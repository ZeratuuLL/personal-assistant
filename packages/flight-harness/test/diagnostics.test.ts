import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {projectRoot} from '../src/config.js';
import { withDiagnostics, diagnosticStep, reportFailure } from '../src/diagnostics.js';
import { FlightError } from '../src/errors.js';
// Test scratch stays in the checkout's ignored .dev folder, never the system temp folder.
const scratch=(name:string)=>{const dir=path.join(projectRoot,'.dev','flight-diagnostics-tests',name+randomBytes(4).toString('hex'));fs.mkdirSync(dir,{recursive:true});return dir;};
test('safe diagnostic file preserves operation, code and steps',async()=>{
 const dir=scratch('flight-log-test-');
 try{await withDiagnostics(async()=>{
  diagnosticStep('operation-started');diagnosticStep('session-check');
  const result=reportFailure(new FlightError('AUTH_INTERACTION_REQUIRED'),{source:'alaska',profile:'lifeng_wei',operation:'search'},dir);
  assert.equal(result.exitCode,7);assert.match(result.text,/lifeng_wei.*search.*alaska/);assert.ok(result.logPath);
  const log=JSON.parse(fs.readFileSync(result.logPath!,'utf8'));assert.equal(log.code,'AUTH_INTERACTION_REQUIRED');assert.deepEqual(log.events.map((e:any)=>e.step),['operation-started','session-check']);
 });}finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('public failures include concise login/setup guidance without opening their diagnostic',()=>{
 const dir=scratch('flight-guidance-test-');
 try {
  for(const [code,reason] of [
    ['SEARCH_NOT_IMPLEMENTED','Flight search is not implemented'],
    ['FARE_DATA_UNAVAILABLE','did not finish loading fares'],
    ['UNEXPECTED_RESPONSE','response could not be interpreted'],
    ['KEYCHAIN_SETUP_REQUIRED','Credential setup is required'],
    ['VERIFICATION_REQUIRED','Login needs provider verification'],
    ['CREDENTIAL_REJECTED','Saved credentials were rejected'],
    ['RECOVERY_FAILED','Login could not be restored automatically'],
  ] as const){
    const result=reportFailure(new FlightError(code),{operation:'search',source:'alaska',profile:'fixture'},dir);
    assert.ok(result.text.includes(reason));assert.ok(result.text.includes('Logs saved at'));
  }
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
