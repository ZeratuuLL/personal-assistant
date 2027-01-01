// Which extension enters a saved airline password, and what the flow does with each answer.
import {isolatedHome} from './isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {profiles} from '../src/profile.js';
import {performPrimitiveAccount,type PasswordExtensionRoute} from '../src/account/flow.js';
import {CredentialEntries,type CredentialEntryRequest,type CredentialEntryResult} from '../src/account/credential-entry.js';
import type {AirlineAccountAdapter,CredentialStep,SignInTargets} from '../src/account/sign-in.js';
import {laneEntry} from '../../credential-worker/src/extension-host.js';
import {frontTurns} from '../../domain_api/front-turn.js';
import {fencedRelay} from '../../password-extension/src/local/entry.js';
import type {PasswordSide,SignInStep} from '../../password-extension/src/local/index.js';

assert.ok(process.env.HOME===isolatedHome);
const signal=new AbortController().signal,salt='a'.repeat(64),digest='b'.repeat(64);
const done:CredentialEntryResult={filled:true,submitted:'dispatched',stage:'done'};
const facts={form:{present:true,method:'post'},submitTarget:{sameForm:true}};
const prepared=(n:number)=>({document:'d',facts,submitMethod:'post',entry:{grant:`session-${n}`,document:`their-document-${n}`,prepared:{document:`their-document-${n}`,targets:`their-targets-${n}`,facts,factsDigest:'f'}}});
type Answer=Awaited<ReturnType<PasswordSide['prepare']>>;
/** The password extension's side: runs the step's own POST action, notes what was named and answers in turn. */
const side=(calls:string[],...answers:unknown[])=>({prepare:async(step:SignInStep)=>{await step.post?.();calls.push(`prepare ${Object.keys(step.targets).join('+')}`);return answers.shift() as Answer;},close:async()=>{calls.push('side closed');}}) as unknown as PasswordSide;
const named:Record<CredentialStep,SignInTargets['targets']>={identifier:{username:'u',submit:'s'},password:{password:'p',submit:'s'},credentials:{username:'u',password:'p',submit:'s'}};
const targets=async(_page:unknown,step:CredentialStep):Promise<SignInTargets>=>({targets:named[step],mode:'native-set',submit:'click',world:'ISOLATED'});
/** A grant that notes every acting or credential command; its form has no method and a React submit handler. */
const answer=(calls:string[],command:string,params:any):unknown=>{
 if(command==='dom.read')return {rows:[{node:params.path[0].closest,attributes:[{name:params.attributes[0],value:null}]}]};
 if(command==='props.probe')return {result:'function'};
 if(command==='tab.state')return {status:'complete',pending:false,page:'policy',href:'https://auth0.alaskaair.com/'};
 if(command==='document.bind')return {document:'d',origin:'https://auth0.alaskaair.com',readyState:'complete'};
 calls.push(command);
 return command==='tab.create'?{tab:'t'}:command==='tab.close'?{confirmed:true}:{performed:true};
};

test('two steps in one document go through the password extension, under its own names',async()=>{
 const calls:string[]=[],requests:CredentialEntryRequest[]=[],opened=side(calls,prepared(1),prepared(2));
 const entries=new CredentialEntries({ready:async()=>({side:opened,channel:{enter:async request=>{calls.push('enter');requests.push(request);return done;}}})},{source:'delta',profile:'p',operation:'o'});
 const page={document:'d',grant:{id:'g',call:async(command:string,params:unknown)=>answer(calls,command,params)}} as unknown as Parameters<CredentialEntries['enter']>[0];
 for(const step of ['identifier','password'] as const)assert.equal(await entries.enter(page,{targets},step,signal,Date.now()+1000),'dispatched');
 assert.deepEqual(calls,['dom.act','prepare username+submit','enter','dom.act','prepare password+submit','enter']);
 assert.deepEqual(requests.map(r=>[r.step,r.grant,r.document,r.prepared.targets]),[['identifier','session-1','their-document-1','their-targets-1'],['password','session-2','their-document-2','their-targets-2']]);
});

test('an answer other than a prepared step enters nothing, and a later entry is still allowed',async()=>{
 const opened=side([],{refused:'stale-handle',changed:true},{refused:'wrong-field-type',changed:false},{unavailable:'not-connected'},prepared(1));
 const entries=new CredentialEntries({ready:async()=>({side:opened,channel:{enter:async()=>done}})},{source:'delta',profile:'p',operation:'o'});
 const page={document:'d',grant:{id:'g',call:async(command:string,params:unknown)=>answer([],command,params)}} as unknown as Parameters<CredentialEntries['enter']>[0];
 const outcomes:string[]=[];
 for(let i=0;i<4;i++)outcomes.push(await entries.enter(page,{targets},'credentials',signal,Date.now()+1000));
 assert.deepEqual(outcomes,['changed','unusable','unusable','dispatched']);
});

/** One recovery on a combined form that is signed in once its tab was shown. */
const recover=async(password:(calls:string[])=>PasswordExtensionRoute)=>{
 const calls:string[]=[],signedIn=()=>calls.includes('tab.present');
 const adapter={source:'alaska',urls:{entry:'https://www.alaskaair.com/search/',login:'https://www.alaskaair.com/account/login'},targets,
  recognize:async()=>signedIn()?'signed-in':'credentials',classifySubmission:async()=>'pending',
  identity:async()=>signedIn()?{state:'authenticated',digests:[digest]}:{state:'signed-out'}} as unknown as AirlineAccountAdapter;
 const grant={id:'g',deadline:0,epoch:'e',onEvent:()=>()=>{},call:async(command:string,params:unknown)=>answer(calls,command,params),close:async()=>{calls.push('grant closed');return {cleanup:'confirmed'};}};
 const client={source:'alaska',open:async({classes}:{classes:string[]})=>{calls.push(`open ${classes.join('+')}`);return grant;}} as unknown as Parameters<typeof performPrimitiveAccount>[1];
 const result=await performPrimitiveAccount({action:'recover',source:'alaska',profile:'p',expected:{salt,identityDigest:digest},humanPolicy:'allow'},client,adapter,undefined,signal,
  {operation:'login',password:password(calls),onVerificationReady:()=>calls.push('person asked')});
 return {result:result as {status:string;passwordSubmission?:unknown},calls};
};
test('the person is asked when the password extension is unavailable or a receipt got lost; after a fill of unknown outcome nothing acts on the tab',async t=>{
 fs.mkdirSync(profiles.directory('alaska','p'),{recursive:true,mode:0o700});
 t.mock.method(frontTurns,'take',async()=>({got:true,release:async()=>{}}));
 t.mock.method(frontTurns,'signIn',async(_turn:unknown,present:()=>Promise<void>)=>{await present();return {protected:true,release:async()=>{}};});
 const missing=await recover(()=>({open:async()=>({unavailable:'not-paired'}),channel:()=>assert.fail('no channel without a side')}));
 assert.deepEqual([missing.result.status,missing.result.passwordSubmission],['authenticated',false]);
 assert.deepEqual(missing.calls,['open tab+read+act','tab.create','person asked','tab.present','tab.close','grant closed']);

 /** The worker leaves no receipt; `submitted` is what the extension answered to the envelope. */
 const noReceipt=(submitted:string)=>recover(calls=>({open:async()=>side(calls,prepared(1)),channel:(_side,fence)=>({enter:async()=>{
  calls.push('enter');await fencedRelay(fence,async()=>({type:'prepared-ack',result:{submitted}}))({type:'prepared-envelope'},signal);
  return {filled:false,submitted:'unknown' as const,stage:'no-receipt'};}})}));
 const entered=['open tab+read+act','tab.create','dom.act','prepare username+password+submit','enter','person asked'],closed=['tab.close','grant closed','side closed'];
 const lost=await noReceipt('dispatched');
 assert.deepEqual([lost.result.status,lost.result.passwordSubmission],['authenticated','unknown']);
 assert.deepEqual(lost.calls,[...entered,'tab.present',...closed]);
 const unknown=await noReceipt('unknown');
 assert.deepEqual([unknown.result.status,unknown.result.passwordSubmission],['injection-failed','unknown']);
 assert.deepEqual(unknown.calls,[...entered,...closed]);
});

test('a switched-on site never builds the other channel; a site that is off builds only that one',()=>{
 let built=0;
 const channel={enter:async()=>done},build=()=>{built++;return channel;};
 const request={action:'recover',source:'delta',profile:'p',credential:{username:'',password:''},expected:null,humanPolicy:'after-password'} as Parameters<typeof laneEntry>[0];
 const on=laneEntry(request,build,()=>'password-extension');
 assert.deepEqual([built,on.channel,typeof on.password?.open],[0,undefined,'function']);
 assert.deepEqual([laneEntry(request,build,()=>'browser-extension'),built],[{channel},1]);
});
