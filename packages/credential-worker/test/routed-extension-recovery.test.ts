import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {recoverRoutedExtensionAccount} from '../src/routed-extension-recovery.js';
import {AccountHostError,type AccountHost} from '../src/extension-host.js';
import {BridgeError} from '../../browser-extension/src/errors.js';
import type {RoutedAccountResult} from '../../browser-extension/src/account-protocol.js';
import type {ExtensionBinding} from '../../flight-harness/src/extension-binding.js';
import type {RecoveryEvent} from '../src/outcome.js';
const identity='SYNTHETIC_ID',salt='a'.repeat(64),extensionId='b'.repeat(32);
const proof={salt,identityDigest:createHash('sha256').update(salt+'\0'+identity).digest('hex')};
const saved:ExtensionBinding={...proof,version:2,transport:'extension',source:'delta',profile:'fixture',extensionId,establishedAt:1};
const route={browser:'chrome',humanPolicy:'allow'} as const;
const response=(changes:Partial<RoutedAccountResult>={}):RoutedAccountResult=>({status:'site-error',stage:'session',passwordAttempted:false,lastPageState:'site-error',passwordSubmission:false,cleanup:'confirmed',human:'none',...changes} as RoutedAccountResult);
// The anchor and second proof exist only for Alaska: its managed-browser proof.
async function run(options:{response?:unknown;error?:Error;ready?:boolean;anchor?:boolean;secondary?:boolean;preflight?:Error;closeError?:boolean}={}){
 const source=options.anchor||options.secondary?'alaska' as const:'delta' as const;
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'routed-worker-'));let calls=0;const events:RecoveryEvent[]=[];
 const host={wait:async()=>{},close:async()=>{if(options.closeError)throw Error('PRIVATE');},run:async(request:unknown,_signal:AbortSignal,_timeout:unknown,ready?:()=>void)=>{
  calls++;assert.equal((request as {humanPolicy:string}).humanPolicy,'allow');
  if(options.secondary)assert.deepEqual((request as {secondaryExpected:unknown}).secondaryExpected,proof);
  if(options.ready)ready?.();if(options.error)throw options.error;return options.response??response();
 }} as unknown as AccountHost;
 try{
  const result=await recoverRoutedExtensionAccount(root,source,'fixture',{username:'SYNTHETIC',password:'SYNTHETIC'},new AbortController().signal,route,event=>events.push(event),undefined,{
   connection:()=>{if(options.preflight)throw options.preflight;return {version:2,port:19211,extensionId,token:'c'.repeat(64),publicKey:'synthetic',extensionDirectory:'/synthetic'};},
   proofs:()=>options.anchor?{anchor:saved,expected:proof}:{binding:saved,expected:proof,...(options.secondary?{anchor:saved,secondaryExpected:proof}:{})},host:async()=>host,
  });
  const file=path.join(root,'.extension-account-binding.json'),created=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')) as ExtensionBinding:undefined;
  return {...result,calls,events,bindingCreated:!!created,created};
 }finally{fs.rmSync(root,{recursive:true,force:true});}
}
test('validated pre-password failure can advance only with explicit cleanup',async()=>{
 const r=await run();assert.equal(r.result,'unknown-page');assert.equal(r.calls,1);
 assert.deepEqual(r.evidence,{source:'delta',route,passwordSubmission:false,cleanup:'confirmed',human:'none',disposition:'provider-failure'});
});
test('lost command reply and unknown cleanup never become a false submission',async()=>{
 for(const error of [new AccountHostError('connection-required'),new Error('PRIVATE')]){
  const r=await run({error});assert.equal(r.calls,1);assert.equal(r.evidence.passwordSubmission,'unknown');assert.equal(r.evidence.cleanup,'unknown');assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);
 }
 const r=await run({response:response({passwordSubmission:true,passwordAttempted:true}),closeError:true});
 assert.equal(r.evidence.passwordSubmission,true);assert.equal(r.evidence.cleanup,'unknown');
});
test('observed human readiness cannot be erased by a contradictory final response',async()=>{
 const r=await run({ready:true});assert.equal(r.result,'failed');assert.equal(r.evidence.human,'incomplete');
 assert.equal(r.evidence.passwordSubmission,'unknown');assert.equal(r.evidence.cleanup,'unknown');
});
test('terminal cancellation and rejection survive incomplete human status',async()=>{
 for(const status of ['cancelled','credential-rejected'] as const){
  const r=await run({ready:true,response:response({status,passwordSubmission:true,passwordAttempted:true,human:'incomplete'})});
  assert.equal(r.evidence.disposition,status);assert.equal(r.evidence.human,'incomplete');
 }
});
test('pre-dispatch bridge failure preserves reason and positive no-command evidence',async()=>{
 for(const [code,disposition] of [['BRIDGE_SETUP_REQUIRED','setup-missing'],['BRIDGE_STATE_INVALID','trust-failure'],['PROFILE_BUSY','busy']] as const){
  const r=await run({preflight:new BridgeError(code)});assert.equal(r.calls,0);assert.equal(r.evidence.disposition,disposition);
  assert.equal(r.evidence.passwordSubmission,false);assert.equal(r.evidence.cleanup,'confirmed');
 }
});
test('Alaska anchor-backed recovery uses strict proof projection when establishing own binding',async()=>{
 const r=await run({anchor:true,response:{status:'authenticated',identity,passwordAttempted:false,passwordSubmission:false,cleanup:'confirmed',human:'none'}});
 assert.equal(r.result,'authenticated');assert.equal(r.bindingCreated,true);assert.equal(r.evidence.disposition,'authenticated');
 // The new Chrome binding records the identity the anchor proof vouched for.
 assert.equal(r.created!.identityDigest,createHash('sha256').update(r.created!.salt+'\0'+identity).digest('hex'));assert.equal(r.created!.extensionId,extensionId);
 assert.ok(r.events.includes('account-bound'));
 const other=await run({anchor:true,response:{status:'authenticated',identity:'SYNTHETIC_OTHER',passwordAttempted:true,passwordSubmission:true,cleanup:'confirmed',human:'none'}});
 assert.equal(other.result,'failed');assert.equal(other.bindingCreated,false);assert.ok(other.events.includes('account-mismatch'));
});
test('missing or partial routed metadata cannot authorize a secondary password',async()=>{
 for(const r of [{status:'site-error',stage:'session',passwordAttempted:false,lastPageState:'site-error'}, {...response(),human:undefined}]){
  const result=await run({response:r});assert.equal(result.evidence.passwordSubmission,'unknown');assert.equal(result.evidence.cleanup,'unknown');
 }
});
test('Alaska worker forwards secondary proof and preserves binding conflict before incomplete human status',async()=>{
 for(const human of ['none','incomplete']as const){
  const r=await run({secondary:true,ready:human==='incomplete',response:response({status:'binding-conflict',stage:'identity',human,passwordSubmission:human==='incomplete',passwordAttempted:human==='incomplete'})});
  assert.equal(r.evidence.disposition,'identity-conflict');assert.equal(r.evidence.human,human);assert.equal(r.calls,1);
 }
});
