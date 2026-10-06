import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {probeHyattLoginForm} from '../src/hyatt-form-probe.js';
import {hyattFixture} from './fixtures/hyatt-public.js';
import type {HyattFormProbeRequest} from '../../browser-extension/src/hotel/hyatt-bootstrap-protocol.js';

// Synthetic host only: no browser, provider, Keychain or real device state.
const field=(type:'text'|'password')=>({labelExact:'one',labelPrefix:'one',ariaExact:'none',autocomplete:'none',control:'nested',type,matchedBy:'label-exact'}) as const;
const shape={trusted:true,notice:'none',username:field('text'),lastName:field('text'),password:field('password'),passwordInputs:'one',
 submit:{typeAttr:'one',effective:'one',textExact:'one',ariaExact:'none',matched:'one',disabled:true},passwordInForm:true,sameForm:true,fieldsDisabled:false,ready:false} as const;
async function setup(t:TestContext){
 const f=hyattFixture(t);fs.writeFileSync(path.join(f.bridge,'hotel.json'),JSON.stringify({version:2,source:'hilton',profile:'transport'}),{mode:0o600});await f.route();
 const prior=process.env.HOTEL_DEV_OBSERVATION;t.after(()=>{if(prior===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=prior;});
 return f;
}
const entries=(f:Awaited<ReturnType<typeof setup>>)=>fs.readdirSync(f.sessions.directory('hyatt','personal')).sort();

test('Hyatt form probe is developer-gated and touches nothing without HOTEL_DEV_OBSERVATION=1',async t=>{
 const f=await setup(t);delete process.env.HOTEL_DEV_OBSERVATION;let hosts=0;
 await assert.rejects(probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:async()=>{hosts++;return f.host;}}),{code:'DEVELOPER_OBSERVATION_DISABLED'});assert.equal(hosts,0);
});

test('Hyatt form probe holds both locks, sends no credential and changes no account state',async t=>{
 const f=await setup(t);process.env.HOTEL_DEV_OBSERVATION='1';const before=entries(f),requests:HyattFormProbeRequest[]=[];let closed=0;
 const close=f.host.close;f.host.close=async()=>{closed++;await close.call(f.host);};
 f.host.probeHyattForm=async request=>{
  requests.push(structuredClone(request));
  await assert.rejects(f.sessions.locked('hyatt','personal',async()=>{}),{code:'PROFILE_BUSY'});
  await assert.rejects(f.sessions.locked('hilton','transport',async()=>{}),{code:'PROFILE_BUSY'});
  return {status:'form-unrecognized',shape};
 };
 assert.deepEqual(await probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:f.accountHostFactory}),{status:'form-unrecognized',shape});
 assert.deepEqual(requests,[{source:'hyatt',profile:'personal',action:'probe-form',automaticTimeoutMs:60000}]);
 assert.equal(closed,1);assert.deepEqual(entries(f),before,'no binding, marker or outcome is written');
});

test('Hyatt form probe refuses old hosts and malformed results',async t=>{
 const f=await setup(t);process.env.HOTEL_DEV_OBSERVATION='1';
 const old={...f.host,probeHyattForm:undefined};
 await assert.rejects(probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:async()=>old}),{code:'HOTEL_BROWSER_UPDATE_REQUIRED'});
 f.host.probeHyattForm=async()=>({status:'form-ready',shape:{...shape,label:'Password'}} as never);
 await assert.rejects(probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:f.accountHostFactory}),{code:'UNEXPECTED_RESPONSE'});
 // An arbitrary stage never reaches CLI output.
 f.host.probeHyattForm=async()=>({status:'unknown-page',phase:'form',stage:'member-12345'} as never);
 await assert.rejects(probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:f.accountHostFactory}),(error:unknown)=>(error as {code?:unknown}).code==='UNEXPECTED_RESPONSE'&&!JSON.stringify(error).includes('member-12345'));
 f.host.probeHyattForm=async()=>({status:'unknown-page',phase:'form',stage:'login-form-unpinned'});
 assert.deepEqual(await probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:f.accountHostFactory}),{status:'unknown-page',phase:'form',stage:'login-form-unpinned'});
});

const structure={version:1,limit:'complete',stable:true,visibleSignIn:'one',accountMenu:'none',signedInControl:'none',truncated:false,
 samples:[{readyState:'complete',elements:'1000+',undefinedCustom:'none',customWithoutOpenRoot:'10-99',iframes:'1-9',bodyText:'long',route:'account-page',notice:'none',visibleSignIn:'one',accountMenu:'none',signedInControl:'none',bannerSignIn:'one'}],
 signatures:[{count:'one',phrase:'sign-in',tag:'anchor',visible:true,header:false,banner:false,nav:false,footer:true,main:false,shadow:false,target:'traditional-login',yourAccountLabel:false,haspopup:'absent',expanded:'absent',disabled:false}]} as const;
test('Hyatt account-structure target sends only the new target under the same locks and binds results to it',async t=>{
 const f=await setup(t);process.env.HOTEL_DEV_OBSERVATION='1';const before=entries(f),requests:HyattFormProbeRequest[]=[];
 f.host.probeHyattForm=async request=>{
  requests.push(structuredClone(request));
  await assert.rejects(f.sessions.locked('hyatt','personal',async()=>{}),{code:'PROFILE_BUSY'});await assert.rejects(f.sessions.locked('hilton','transport',async()=>{}),{code:'PROFILE_BUSY'});
  return {status:'account-structure',structure} as never;
 };
 assert.deepEqual(await probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:f.accountHostFactory,target:'account-structure'}),{status:'account-structure',structure});
 assert.deepEqual(requests,[{source:'hyatt',profile:'personal',action:'probe-form',automaticTimeoutMs:60000,target:'account-structure'}]);assert.deepEqual(entries(f),before);
 // Explicit login-form keeps the legacy request bytes; a structure result is not accepted for it.
 assert.deepEqual(await probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:f.accountHostFactory,target:'login-form'}).catch((error:{code?:string})=>error.code),'UNEXPECTED_RESPONSE');
 assert.deepEqual(requests[1],{source:'hyatt',profile:'personal',action:'probe-form',automaticTimeoutMs:60000});
 // Form results are refused for the structure target, and unknown targets never reach the host.
 f.host.probeHyattForm=async()=>({status:'form-ready',shape} as never);
 await assert.rejects(probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:f.accountHostFactory,target:'account-structure'}),{code:'UNEXPECTED_RESPONSE'});
 await assert.rejects(probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:f.accountHostFactory,target:'menu' as never}),{code:'INVALID_INPUT'});
});

const navigation={state:'matched',status:200,type:'navigate',transfer:'1-1023',encoded:'zero',decoded:'zero',worker:false,redirects:'none'} as const;
const pairing={count:'none',valid:false} as const,label={labels:'none',tags:[],shadow:false,labelControl:pairing,dtDd:pairing,ariaLabelledby:pairing,adjacentSibling:pairing} as const;
const overview={memberId:label,worldOfHyattNumber:{...label,labels:'one',tags:['dt'],dtDd:{count:'one',valid:true}},myAccountHeading:'one',myAccountControl:'none',signOut:'none'} as const;
test('Hyatt account-overview-structure target sends only its fixed target under the same locks and binds results to it',async t=>{
 const f=await setup(t);process.env.HOTEL_DEV_OBSERVATION='1';const before=entries(f),requests:HyattFormProbeRequest[]=[];let closed=0;
 const close=f.host.close;f.host.close=async()=>{closed++;await close.call(f.host);};
 const resources={version:3,components:{tags:[{name:'hds-header',count:'1-9',undefined:'1-9',openRoot:'none'}],invalidNames:'none',truncated:false,limit:'complete'},
  scripts:{paths:['/profile/_next/static/chunks/pages/account-overview-0a1b2c.js','/hds/static/app.js'],hosts:[],redacted:'none',nextRedacted:'none',truncated:false},timeline:'available',entries:'10-99',possiblyTruncated:false,
  requests:[{initiator:'fetch',scope:'same-origin',path:'profile',status:401,duration:'100-499',count:'1-9'}],requestsTruncated:false,navigation};
 const answer={status:'account-overview-structure',structure,overviews:[overview],resources};
 f.host.probeHyattForm=async request=>{
  requests.push(structuredClone(request));
  await assert.rejects(f.sessions.locked('hyatt','personal',async()=>{}),{code:'PROFILE_BUSY'});await assert.rejects(f.sessions.locked('hilton','transport',async()=>{}),{code:'PROFILE_BUSY'});
  return answer as never;
 };
 assert.deepEqual(await probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:f.accountHostFactory,target:'account-overview-structure'}),answer);
 assert.deepEqual(requests,[{source:'hyatt',profile:'personal',action:'probe-form',automaticTimeoutMs:60000,target:'account-overview-structure'}]);
 assert.equal(closed,1);assert.deepEqual(entries(f),before,'no binding, marker or outcome is written');
 // Loyalty structure, extra values and a mismatched evidence count are refused.
 for(const bad of [{status:'account-structure',structure},{...answer,overviews:[]},{...answer,overviews:[{...overview,value:'PRIVATE'}]},{status:answer.status,structure,overviews:[overview]},
  {...answer,resources:{...resources,requests:[{...resources.requests[0],path:'/profile/PRIVATE'}]}},{...answer,resources:{...resources,scripts:{...resources.scripts,paths:['/u/PRIVATE123/a.js']}}}]){
  f.host.probeHyattForm=async()=>bad as never;
  await assert.rejects(probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:f.accountHostFactory,target:'account-overview-structure'}),(error:unknown)=>(error as {code?:unknown}).code==='UNEXPECTED_RESPONSE'&&!JSON.stringify(error).includes('PRIVATE'));
 }
 // A finite route reason is the only redirect outcome.
 f.host.probeHyattForm=async()=>({status:'site-changed',phase:'initial-account',stage:'overview-route-login-path'});
 assert.deepEqual(await probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:f.accountHostFactory,target:'account-overview-structure'}),{status:'site-changed',phase:'initial-account',stage:'overview-route-login-path'});
});

test('Hyatt login-route target sends only its fixed target under the same locks, writes nothing and binds results to it',async t=>{
 const f=await setup(t);process.env.HOTEL_DEV_OBSERVATION='1';const before=entries(f),requests:HyattFormProbeRequest[]=[];let closed=0;
 const close=f.host.close;f.host.close=async()=>{closed++;await close.call(f.host);};
 const resources={version:3,components:{tags:[],invalidNames:'none',truncated:false,limit:'complete'},scripts:{paths:[],hosts:[],redacted:'none',nextRedacted:'none',truncated:false},
  timeline:'empty',entries:'none',possiblyTruncated:false,requests:[],requestsTruncated:false,navigation:{...navigation,decoded:'16384-plus',encoded:'1024-16383'}};
 // v18: the paired cookie-free/credentialed fetch summary is required.
 const fetches={version:1,omit:{status:200,mime:'html',body:'16384-plus',truncated:false,notice:'none'},include:{status:200,mime:'none',body:'zero',truncated:false,notice:'not-html'}};
 const answer={status:'login-route',shape,resources,fetches};
 f.host.probeHyattForm=async request=>{
  requests.push(structuredClone(request));
  await assert.rejects(f.sessions.locked('hyatt','personal',async()=>{}),{code:'PROFILE_BUSY'});await assert.rejects(f.sessions.locked('hilton','transport',async()=>{}),{code:'PROFILE_BUSY'});
  return answer as never;
 };
 assert.deepEqual(await probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:f.accountHostFactory,target:'login-route'}),answer);
 assert.deepEqual(requests,[{source:'hyatt',profile:'personal',action:'probe-form',automaticTimeoutMs:60000,target:'login-route'}]);
 assert.equal(closed,1);assert.deepEqual(entries(f),before,'no binding, marker or outcome is written');
 // Other targets' results and account stages are refused; its own pin reasons pass.
 for(const bad of [{status:'form-ready',shape},{status:'session-present'},{...answer,extra:'PRIVATE'},{status:'unknown-page',phase:'initial-account',stage:'account-profile-body-empty'}]){
  f.host.probeHyattForm=async()=>bad as never;
  await assert.rejects(probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:f.accountHostFactory,target:'login-route'}),(error:unknown)=>(error as {code?:unknown}).code==='UNEXPECTED_RESPONSE'&&!JSON.stringify(error).includes('PRIVATE'));
 }
 f.host.probeHyattForm=async()=>({status:'unknown-page',phase:'form',stage:'login-pin-path-mismatch'});
 assert.deepEqual(await probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:f.accountHostFactory,target:'login-route'}),{status:'unknown-page',phase:'form',stage:'login-pin-path-mismatch'});
 // The login-route result is never accepted for the legacy login-form target.
 f.host.probeHyattForm=async()=>answer as never;
 await assert.rejects(probeHyattLoginForm('personal',{sessions:f.sessions,hostFactory:f.accountHostFactory}),{code:'UNEXPECTED_RESPONSE'});
});
