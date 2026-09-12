import test from 'node:test';
import assert from 'node:assert/strict';
import {probeSession} from '../src/session-probe.js';
import {sessionProbe, commandPolicy, type SessionProbe} from '../src/protocol.js';
import {renderProbe,parseArgs} from '../src/cli.js';
import {commonConfigFixture,flightConfigFixture} from './session-fixtures.js';

const json=(value:unknown)=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
function flow(response:()=>Response, calls:string[]=[]):typeof fetch {
  return (async (url:unknown)=>{
    calls.push(String(url));
    if(calls.length===1)return json(commonConfigFixture);
    if(calls.length===2)return json(flightConfigFixture);
    assert.equal(calls.length,3,'no retries, follow-up actions or code exchange');
    return response();
  }) as typeof fetch;
}
test('fixed shopping authorization preserves RBA learning with no prompt or secret output',async()=>{
  const calls:{url:string;options:RequestInit|undefined}[]=[];
  const result=await probeSession((async(url,options)=>{
    calls.push({url:String(url),options});
    return json(calls.length===1?commonConfigFixture:calls.length===2?flightConfigFixture:
      {status:'COMPLETED',authorizeResponse:{code:'SECRET_SENTINEL'},id:'SECRET_SENTINEL',member:'SECRET_SENTINEL'});
  }) as typeof fetch);
  assert.equal(calls.length,3);
  assert.equal(calls[0]!.url,'https://www.delta.com/content/dam/delta-applications/login/auth-config.json');
  assert.equal(calls[1]!.url,'https://www.delta.com/content/www/en_US/config/sfaf-config-v4.commonconfig.json');
  const url=new URL(calls[2]!.url);
  assert.equal(url.origin+url.pathname,'https://signin.delta.com/as/authorization.oauth2');
  assert.match(url.searchParams.get('code_challenge')!,/^[A-Za-z0-9_-]{43}$/);
  url.searchParams.delete('code_challenge');
  assert.deepEqual(Object.fromEntries(url.searchParams),{client_id:'xz3hnwb67dvpC42ysjma8ulR',response_type:'code',
    scope:'openid',response_mode:'pi.flow',code_challenge_method:'S256',v:'4L'});
  for(const {options} of calls){
    assert.equal(options?.method,'GET');assert.equal(options?.credentials,'include');assert.equal(options?.redirect,'manual');
    assert.equal(options?.cache,'no-store');assert.ok(options?.signal);assert.equal(options?.body,undefined);
  }
  assert.equal(calls[0]!.options?.headers,undefined);assert.equal(calls[1]!.options?.headers,undefined);
  assert.deepEqual(calls[2]!.options?.headers,{'Content-Type':'application/vnd.pingidentity.initiateOAuthAuthorization+json','X-XSRF-Header':'PingFederate'});
  assert.equal(result.outcome,'authorization-completed');assert.equal(result.authentication,'unverified');
  const text=renderProbe('delta','fixture',result);
  assert.match(text,/issued and discarded/);assert.match(text,/account identity, cookie transmission and future search access remain unverified/);
  assert.match(text,/active probe may create/);assert.ok(!JSON.stringify({result,text}).includes('SECRET_SENTINEL'));
});
test('changed, mistyped or oversized configuration fields stop before authorization',async()=>{
  for(const changes of [{enableRBA:false},{enableRBALearning:false},{RBA_APPS:['homepage']},{RBA_APPS:[42]},
    {PING_DOMAIN:'https://example.invalid'}, {SCOPE_VALUE:{toString:'openid'}},{CLIENT_ID_VALUE:'x'.repeat(129)},
    {VERSION_PARAMETER_RBA_LEARNING_VALUE:'4'}]) {
    let calls=0;
    const result=await probeSession((async()=>{calls++;return json({...commonConfigFixture,...changes});}) as typeof fetch);
    assert.equal(calls,1);assert.equal(result.outcome,'configuration-changed');assert.equal(result.stage,'common-config');
  }
  let calls=0;
  const bad=await probeSession((async()=>json(++calls===1?commonConfigFixture:
    {SFAF:{APP_CONFIGURATIONS:{authConfig:{CLIENT_ID_VALUE:'different',SCOPE_VALUE:'openid',SCOPE_VALUE_RM:'openid'}}}})) as typeof fetch);
  assert.equal(calls,2);assert.equal(bad.stage,'flight-config');assert.equal(bad.outcome,'configuration-changed');
});
test('every recognized state remains unverified and no follow-up is made',async()=>{
  const outcomes = {
    IDENTIFIER_REQUIRED:'credentials-requested',USERNAME_PASSWORD_REQUIRED:'credentials-requested',
    DEVICE_PROFILE_REQUIRED:'device-step-required',REMEMBERED_DEVICE_DETAILS:'device-step-required',
    AUTHENTICATION_REQUIRED:'verification-required',ONE_TIME_DEVICE_OTP_INPUT_REQUIRED:'verification-required',
    ONE_TIME_DEVICE_OTP_METHOD_TYPE_INPUT_REQUIRED:'verification-required',FAILED:'authorization-unavailable',
  };
  for(const [state,outcome] of Object.entries(outcomes)){
    const calls:string[]=[];
    const result=await probeSession(flow(()=>json({status:state,id:'SECRET',_links:{self:{href:'https://example.invalid/SECRET'}}}),calls));
    assert.equal(result.providerState,state);assert.equal(result.outcome,outcome);assert.equal(result.authentication,'unverified');
    assert.equal(calls.length,3);assert.ok(!JSON.stringify(result).includes('SECRET'));
  }
  for(const data of [{status:'SECRET'},{status:'toString'},{status:'COMPLETED'},{status:'COMPLETED',authorizeResponse:{code:''}},
    {status:'COMPLETED',authorizeResponse:{code:'x'.repeat(4097)}},[{}]]) {
    const result=await probeSession(flow(()=>json(data)));
    assert.equal(result.outcome,'provider-changed');assert.equal(result.providerState,null);
  }
});
test('HTTP, JSON, content and redirect failures never establish sign-out or expose a body',async()=>{
  for(const status of [401,403,429,444,500]){
    const result=await probeSession(flow(()=>new Response('SECRET',{status})));
    assert.equal(result.outcome,'http-error');assert.equal(result.providerState,null);assert.equal(result.status,status);
  }
  const html=await probeSession(flow(()=>new Response('SECRET',{headers:{'Content-Type':'text/html'}})));
  assert.equal(html.outcome,'unexpected-content');
  const malformed=await probeSession(flow(()=>new Response('SECRET',{headers:{'Content-Type':'application/json'}})));
  assert.equal(malformed.outcome,'provider-changed');
  const redirect=await probeSession(flow(()=>new Response(null,{status:302,headers:{Location:'https://example.invalid/SECRET'}})));
  assert.equal(redirect.outcome,'redirect-required');assert.ok(!JSON.stringify(redirect).includes('SECRET'));
  const opaque=await probeSession(flow(()=>({type:'opaqueredirect',status:0,get body(){throw Error('read');},get headers(){throw Error('read');}} as unknown as Response)));
  assert.equal(opaque.outcome,'redirect-required');
  const failed=await probeSession((async()=>{throw Error('SECRET');}) as typeof fetch);
  assert.equal(failed.outcome,'network-error');assert.ok(!JSON.stringify(failed).includes('SECRET'));
});
test('body streaming is capped at each stage regardless of Content-Length',async()=>{
  for(const [stage,limit] of [[1,256*1024],[2,1024*1024],[3,64*1024]]){
    let calls=0,cancelled=false;
    const result=await probeSession((async()=>{
      calls++;if(calls<stage!)return json(calls===1?commonConfigFixture:flightConfigFixture);
      return new Response(new ReadableStream({pull(c){c.enqueue(new Uint8Array(limit!+1));},cancel(){cancelled=true;}}),
        {headers:{'Content-Type':'application/json','Content-Length':'1'}});
    }) as typeof fetch);
    assert.equal(result.outcome,'too-large');assert.equal(calls,stage);assert.equal(cancelled,true);
  }
});
test('disconnect cancels a stalled body and never sends the next request',async()=>{
  const abort=new AbortController();let calls=0,cancelled=false;
  const pending=probeSession((async()=>{
    calls++;return new Response(new ReadableStream({start(){setTimeout(()=>abort.abort(),5);},cancel(){cancelled=true;}}),
      {headers:{'Content-Type':'application/json'}});
  }) as typeof fetch,abort.signal);
  await assert.rejects(pending);assert.equal(cancelled,true);assert.equal(calls,1);
  const before=new AbortController();before.abort();
  await assert.rejects(probeSession((async()=>{throw Error('must not request');}) as typeof fetch,before.signal));
});
test('request and body share a deadline; total budget and per-hop budget are fixed',async(t)=>{
  const original=AbortSignal.timeout.bind(AbortSignal);const durations:number[]=[];
  t.mock.method(AbortSignal,'timeout',(ms:number)=>{durations.push(ms);return original(ms===20000?5:ms);});
  // Keep this isolated mock-response test alive while native AbortSignal's timer is unref'ed.
  const keepAlive=setTimeout(()=>{},1000);
  try {
    let cancelled=false;
    const result=await probeSession((async()=>new Response(new ReadableStream({cancel(){cancelled=true;}}),
      {headers:{'Content-Type':'application/json'}})) as typeof fetch);
    assert.equal(result.outcome,'timeout');assert.equal(cancelled,true);assert.deepEqual(durations,[65000,20000]);
  } finally {clearTimeout(keepAlive);}
});
test('strict wire contract and public command reject sensitive additions and wrong-operation results',()=>{
  const value:SessionProbe={authentication:'unverified',stage:'authorization',status:200,providerState:'COMPLETED',outcome:'authorization-completed',durationMs:1};
  for(const changed of [{...value,code:'SECRET'}, {...value,providerState:'SECRET'}, {...value,authentication:'authenticated'},
    {...value,status:401},{...value,stage:'common-config'},{...value,providerState:null},{...value,durationMs:65001}])
    assert.throws(()=>sessionProbe(changed),{code:'UNEXPECTED_RESPONSE'});
  const probe=commandPolicy('probe-session'),resources=commandPolicy('check');
  assert.equal(probe.timeoutMs,75000);assert.equal(resources.timeoutMs,55000);
  assert.equal(probe.require('delta-session-probe'),'delta-session-probe');
  assert.throws(()=>probe.require('delta-resources'),{code:'INVALID_INPUT'});
  assert.throws(()=>resources.result(value),{code:'UNEXPECTED_RESPONSE'});
  assert.equal(parseArgs(['probe-session','--source','delta','--profile','lifeng_wei']).kind,'probe-session');
  assert.throws(()=>parseArgs(['probe-session','--source','delta']),{code:'INVALID_INPUT'});
});
