import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture,salt} from './fixtures/hotel-primitives.js';
import {endpoints} from '../src/hotel/connector/security-registry.js';

const payload=JSON.stringify({data:{guest:{guestId:'42',hhonors:{hhonorsNumber:'12345678'}}}});
function fixture(){
 const f=primitiveFixture({provider:'hilton',href:'https://www.hilton.com/en/hilton-honors/login/',html:''});
 f.win.eval("window.__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer',DX_AUTH_APP_ID_OHW:'fixture-app'}");
 f.win.document.cookie='webGuestMetadata='+encodeURIComponent(JSON.stringify({guestId:'42',webGuestTokenType:'user',userRealm:'guest'}));return f;
}
// 27d525f account-page:381–410; hotel-native-account.test.ts:338–346.
// Only guest ignores the advertised length. The actual stream and smaller
// caller bounds, strict decoding, MIME/status and redirect guards still govern.
test('R2 Hilton guest exact streamed-byte boundary ignores only the unconsumed Content-Length header',async()=>{
 for(const size of [262143,262144])for(const length of ['9999999','0','malformed',null,'throws']){
  const f=fixture();try{
   let reads=0;f.win.fetch=async()=>{const response=new Response(payload+' '.repeat(size-payload.length),{headers:{'content-type':'application/json'}});const get=response.headers.get.bind(response.headers);Object.defineProperty(response.headers,'get',{value:(name:string)=>{if(name.toLowerCase()==='content-length'){reads++;if(length==='throws')throw Error('PRIVATE_LENGTH');return length;}return get(name)}});return response;};
   const r=await f.execute('fetch.read',{document:await f.pin(),endpoint:'hilton.guest',input:{language:'en'},salt});
   assert.equal(reads,0);assert.equal(r.facts.find((v:any)=>v.id==='response.json').value,'true');assert.ok(r.identities.every((v:any)=>v.shape==='valid'));assert.doesNotMatch(JSON.stringify(r),/12345678|PRIVATE/);
  }finally{f.close();}
 }
});

test('R2 Hilton guest actual overflow cancels and aborts with no observation for single split and lower-limit streams',async()=>{
 for(const [max,size,split]of [[262144,262145,false],[262144,262145,true],[1024,1025,false],[1024,1025,true]] as const){
  const f=fixture();try{
   let cancelled=0,reads=0,signal:AbortSignal|undefined;const bytes=new TextEncoder().encode(payload+' '.repeat(size-payload.length));
   f.win.fetch=async(_url,init)=>{signal=init?.signal??undefined;return {status:200,redirected:false,type:'basic',url:'',headers:new Headers({'content-type':'application/json','content-length':'1'}),body:{getReader(){return {read:async()=>{reads++;return {done:false,value:split?(reads===1?bytes.slice(0,max):bytes.slice(max)):bytes}},cancel:async()=>{cancelled++}}}}} as unknown as Response;};
   await assert.rejects(f.execute('fetch.read',{document:await f.pin(),endpoint:'hilton.guest',input:{language:'en'},salt,maxBodyBytes:max}),(e:any)=>e.code==='oversized');assert.equal(signal?.aborted,true);assert.ok(cancelled>=1);assert.equal(reads,split?2:1);
  }finally{f.close();}
 }
});

test('R2 streamed-only guest retains malformed data status and redirect refusal while other endpoints enforce declared length',async()=>{
 for(const kind of ['utf8','json','redirect','status']){
  const f=fixture();try{
   let bodies=0;f.win.fetch=async()=>({status:kind==='status'?403:200,redirected:kind==='redirect',type:'basic',url:'',headers:new Headers({'content-type':'application/json','content-length':'9999999'}),get body(){bodies++;return new Response(kind==='utf8'?Uint8Array.of(0xc3,0x28):'{bad').body}} as Response);
   const request=f.execute('fetch.read',{document:await f.pin(),endpoint:'hilton.guest',input:{language:'en'},salt});
   if(kind==='utf8'||kind==='redirect')await assert.rejects(request,(e:any)=>e.code===(kind==='utf8'?'network-error':'redirect-refused'));
   else{const r=await request;assert.equal(r.facts.find((v:any)=>v.id==='response.json').value,kind==='status'?'absent':'false');assert.ok(r.identities.every((v:any)=>v.id!=='hilton.member-native'||v.shape!=='valid'));}
   assert.equal(bodies,kind==='redirect'||kind==='status'?0:1);
  }finally{f.close();}
 }
 assert.deepEqual(Object.entries(endpoints).filter(([,r])=>r.contentLength==='streamed-only').map(([id])=>id),['hilton.guest']);
 for(const endpoint of ['hilton.catalog','hilton.availability','marriott.session'] as const){
  const f=endpoint==='marriott.session'?primitiveFixture({provider:'marriott',href:'https://www.marriott.com/',html:''}):fixture();try{
   let bodies=0;f.win.fetch=async()=>({status:200,redirected:false,type:'basic',url:'',headers:new Headers({'content-type':'application/json','content-length':String(endpoints[endpoint].maxBodyBytes+1)}),get body(){bodies++;throw Error('PRIVATE_BODY')}} as unknown as Response);
   const input=endpoint==='marriott.session'?{}:endpoint==='hilton.catalog'?{address:'Miami',language:'en',placeId:null,queryLimit:150}:{ctyhocn:'MIAAA',arrivalDate:'2026-11-23',departureDate:'2026-11-26',language:'en'};
   if(endpoint!=='marriott.session')f.win.eval("window.__ENV={APP_NAME:'dx_shop_search_app',DX_GRAPHQL_CLIENT_URI:'/graphql/customer',BROWSER_DX_GQL_URI:'/graphql/customer',DX_AUTH_API_CUSTOMER_APP_ID:'fixture-app'}");
   await assert.rejects(f.execute('fetch.read',{document:await f.pin(),endpoint,input,salt}),(e:any)=>e.code==='oversized');assert.equal(bodies,0);
  }finally{f.close();}
 }
});
