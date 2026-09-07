import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { withDiagnostics, diagnosticStep, reportFailure } from '../src/diagnostics.js';
import { FlightError } from '../src/errors.js';
test('safe diagnostic file preserves operation, code, steps and private permissions',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'flight-log-test-'));
 try{await withDiagnostics(async()=>{
  diagnosticStep('operation-started');diagnosticStep('session-check');
  const result=reportFailure(new FlightError('AUTH_INTERACTION_REQUIRED'),{source:'alaska',profile:'lifeng_wei',operation:'search'},dir);
  assert.equal(result.exitCode,7);assert.match(result.text,/lifeng_wei.*search.*alaska/);assert.ok(result.logPath);
  const log=JSON.parse(fs.readFileSync(result.logPath!,'utf8'));assert.equal(log.code,'AUTH_INTERACTION_REQUIRED');assert.deepEqual(log.events.map((e:any)=>e.step),['operation-started','session-check']);
  assert.equal(fs.statSync(result.logPath!).mode&0o777,0o600);assert.equal(fs.statSync(path.dirname(result.logPath!)).mode&0o777,0o700);
 });}finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('unknown exceptions, causes and invalid context cannot leak into logs',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'flight-log-test-'));
 try{
  const error=new Error('password=SECRET https://example.com?token=SECRET',{cause:new Error('cookie=SECRET')});
  const result=reportFailure(error,{profile:'secret\nSECRET',source:'https://SECRET',operation:'search'},dir);
  assert.equal(result.exitCode,12);assert.doesNotMatch(result.text,/SECRET/);assert.doesNotMatch(fs.readFileSync(result.logPath!,'utf8'),/SECRET|example\.com/);
  const failed=reportFailure(error,{},path.join(dir,'missing','nested'));assert.equal(failed.logPath,undefined);assert.match(failed.text,/could not be saved/);assert.equal(failed.exitCode,12);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('concurrent operation traces stay isolated',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'flight-log-test-'));
 try{const outputs=await Promise.all(['cache-hit','session-check'].map(step=>withDiagnostics(async()=>{
  diagnosticStep(step as 'cache-hit'|'session-check');await Promise.resolve();return reportFailure(new FlightError('NETWORK_ERROR'),{},dir);
 })));assert.notEqual(outputs[0]!.logPath,outputs[1]!.logPath);
 assert.deepEqual(outputs.map(o=>JSON.parse(fs.readFileSync(o.logPath!,'utf8')).events.map((e:any)=>e.step)),[['cache-hit'],['session-check']]);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
