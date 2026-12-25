// The readable record of a failed sign-in: what the page said is kept, personal values are not.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {callId,trace,traceDirectory} from '../../domain_api/request-trace.js';
import {redactPageText,redactPageUrl,writeSignInEvidence} from '../../domain_api/sign-in-evidence.js';

const store=()=>path.join(traceDirectory(),`${callId()}.sign-in.jsonl`);

test('page texts keep what the site says and lose who the account belongs to',()=>{
 const rows:[string,string][]=[
  ['We\'re sorry, the information you entered does not match our records. Please try again.','We\'re sorry, the information you entered does not match our records. Please try again.'],
  ['Your account is locked. Try again in 15 minutes.','Your account is locked. Try again in 15 minutes.'],
  ['Something went wrong (error SFAF1234)','Something went wrong (error SFAF1234)'],
  ['Forgot Password?','Forgot Password?'],
  ['Welcome back, Robin','Welcome back, [word]'],
  ['welcome back, robin','welcome back, [word]'],
  ['ROBIN EXAMPLE','[word] [word]'],
  ['李小明，请登录','[word]，[word]'],
  ['Not Robin?','Not [word]?'],
  ['Continue as robin','Continue as [word]'],
  ['We sent a code to r***n@e***.com','We sent a code to [email]'],
  ['Code sent to (***) ***-1234','Code sent to [masked] [masked]'],
  ['MileagePlus number AB123456','MileagePlus number [number]'],
  ['Call 1 (800) 555-0100','Call [number]'],
  ['You have 350 miles','You have [number] miles'],
  ['Card ending in 42','Card ending in [number]'],
 ];
 for(const [given,expected] of rows)assert.equal(redactPageText(given),expected);
});

test('a page address keeps its path and query names, never a query value, fragment or number',()=>{
 assert.equal(redactPageUrl('https://signin.example.com/u/login?state=abc&error=denied#token=x'),'https://signin.example.com/u/login?state=&error=');
 assert.equal(redactPageUrl('https://www.example.com/en/us/member/123456789'),'https://www.example.com/en/us/member/[redacted]');
 assert.equal(redactPageUrl('not an address'),undefined);
});

test('a record is private, redacted by the writer, joined to the call and carries the traced steps once',()=>{
 trace({source:'delta',operation:'search',stage:'sign-in',step:'credential-entry',phase:'point',cause:'credentials.dispatched.done',counts:{filled:1}});
 const event={source:'delta',step:'after-password',reason:'next-step',state:'credentials',httpStatus:200,
  page:{url:'https://www.delta.com/?x=1',alerts:['Hi Robin, please try again','Hi Robin, please try again'],headings:['Log in'],buttons:['Log In']}};
 writeSignInEvidence(event);writeSignInEvidence(event);
 const lines=fs.readFileSync(store(),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.equal(lines.length,1);
 const {at,steps,...rest}=lines[0];
 assert.match(at,/^\d{4}-.*Z$/);
 assert.deepEqual(rest,{call:callId(),source:'delta',step:'after-password',reason:'next-step',state:'credentials',url:'https://www.delta.com/?x=',httpStatus:200,
  alerts:['Hi [word], please try again'],headings:['Log in'],buttons:['Log In']});
 assert.equal(steps.length,1);assert.match(steps[0],/^\d\d:\d\d:\d\d\.\d{3}Z credential-entry credentials\.dispatched\.done filled=1$/);
 assert.equal(fs.statSync(store()).mode&0o777,0o600);
});

test('one record is bounded however much the page shows',()=>{
 writeSignInEvidence({source:'united',step:'sign-in-end',reason:'flow-timeout',page:{alerts:Array.from({length:50},(_,i)=>`problem ${i} `.repeat(300)),buttons:Array.from({length:500},(_,i)=>`button ${i}`)}});
 const last=fs.readFileSync(store(),'utf8').trim().split('\n').at(-1)!;
 assert.ok(Buffer.byteLength(last)<=16_384);
 assert.equal(JSON.parse(last).alerts.length,8);
});
