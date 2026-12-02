import test from 'node:test';
import assert from 'node:assert/strict';
import {AccessorOutput,parseAccessorResult} from '../src/credential-accessor.js';
import {FlightError} from '../src/errors.js';
import {parseArgs} from '../src/args.js';

test('helper protocol accepts only a single allowlisted result and successful auth exit',()=>{
  assert.equal(parseAccessorResult('authenticated\n',0),'authenticated');
  assert.equal(parseAccessorResult('not-enrolled\n',1),'not-enrolled');
  for(const output of ['authenticated\nsecret\n','{"password":"fixture"}\n','anything\n','authenticated']) {
    assert.throws(()=>parseAccessorResult(output,0),(error:unknown)=>error instanceof FlightError&&error.code==='UNEXPECTED_RESPONSE');
  }
  assert.throws(()=>parseAccessorResult('authenticated\n',1),{code:'UNEXPECTED_RESPONSE'});
  assert.throws(()=>parseArgs(['auth','enroll','--source','alaska','--profile','fixture','--password','fixture']));
  assert.equal(parseArgs(['auth','enroll','--source','alaska','--profile','fixture']).kind,'auth-enroll');
});

test('helper progress permits one genuine verification prompt followed by one final result',()=>{
  let prompts=0;
  const output=new AccessorOutput(true,()=>prompts++);
  output.push(Buffer.from('verification-'));
  assert.equal(prompts,0);
  output.push(Buffer.from('ready\nauthenticated\n'));
  assert.equal(prompts,1);
  assert.equal(output.finish(0),'authenticated');
  for(const text of ['verification-ready\nverification-ready\n','authenticated\nverification-ready\n','verification-ready\nSECRET\n']){
    const invalid=new AccessorOutput(true);
    assert.throws(()=>invalid.push(Buffer.from(text)),{code:'UNEXPECTED_RESPONSE'});
  }
  assert.throws(()=>new AccessorOutput(false).push(Buffer.from('verification-ready\n')),{code:'UNEXPECTED_RESPONSE'});
  assert.throws(()=>new AccessorOutput().push(Buffer.alloc(257)),(error:unknown)=>error instanceof FlightError&&error.code==='UNEXPECTED_RESPONSE');
  const callbackError=new Error('verification callback failed');
  assert.throws(()=>new AccessorOutput(true,()=>{throw callbackError;}).push(Buffer.from('verification-ready\n')),error=>error===callbackError);
});

