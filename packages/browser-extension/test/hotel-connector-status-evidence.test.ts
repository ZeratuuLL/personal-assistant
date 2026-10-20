import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture,salt} from './fixtures/hotel-primitives.js';
import {fixtureDeclarations} from './fixtures/hotel-provider-compatibility.js';
import {ihgOfferInput} from './fixtures/hotel-connector-wire.js';
import {endpoints,type EndpointId} from '../src/hotel/connector/security-registry.js';

// Native readers: Hilton account-page:381–383, search-page:118–119,447–454;
// IHG search-page:325–327,425–427,650–651,698–699,875–883;
// Marriott account-page:136–142. These statuses are not body evidence.
const ihg=fixtureDeclarations(new URL('./fixtures/provider-page-declarations/hotel-connector-provider-compatibility.ts',import.meta.url),['ihgInputs'],{ihgOfferInput}).ihgInputs;
const shop={ctyhocn:'MIAAA',arrivalDate:'2026-11-23',departureDate:'2026-11-26',language:'en'};
const inputs:Partial<Record<EndpointId,any>>={...ihg,'hilton.guest':{language:'en'},'hilton.catalog':{address:'Miami',language:'en',placeId:null,queryLimit:150},'hilton.availability':shop,'hilton.rooms':shop,'hilton.payment':shop,'marriott.session':{},'marriott.session-plain':{},'marriott.identity':{}};
function fixture(endpoint:EndpointId){
 const provider=endpoints[endpoint].provider;
 const f=primitiveFixture({provider,html:'',href:provider==='hilton'?'https://www.hilton.com/en/search/?query=Miami':provider==='ihg'?'https://www.ihg.com/hotels/us/en/reservation':'https://www.marriott.com/'});
 if(provider==='hilton'){
  f.win.eval("window.__ENV={APP_NAME:'dx_shop_search_app',DX_GRAPHQL_CLIENT_URI:'/graphql/customer',BROWSER_DX_GQL_URI:'/graphql/customer',DX_AUTH_API_CUSTOMER_APP_ID:'fixture-app'}");
  f.win.document.cookie='webGuestMetadata='+encodeURIComponent(JSON.stringify({guestId:'12345678',webGuestTokenType:'user',userRealm:'guest'}));
 }
 if(provider==='ihg')f.win.eval("window.APIGEE_ENDPOINT='https://apis.ihg.com/';window.APIGEE_APIKEY_VALUE='PRIVATE_KEY';window.IHG_Page={Data:{brand:'6c',language:'en',country:'us',locale:'us/en'}}");
 return f;
}
for(const endpoint of Object.keys(inputs) as EndpointId[])test('R2 fixed HTTP status evidence never opens an unconsumed body: '+endpoint,async()=>{
 const f=fixture(endpoint);try{
  const document=await f.pin();let calls=0;
  for(const status of [201,204,299,400,401,403,429,500]){
   // N1c/N1d: an endpoint registering response.mime reads only the content-type header, never the body.
   const skip=endpoints[endpoint].provider!=='ihg'||status>=400,mime=(endpoints[endpoint].facts as readonly string[]).includes('response.mime');let bodyReads=0,headerReads=0;
   f.win.fetch=async()=>{calls++;return {status,url:'',redirected:false,type:'basic',get headers(){headerReads++;if(skip&&!mime)throw Error('PRIVATE_HEADER');return new Headers({'content-type':'application/json'})},get body(){bodyReads++;if(skip)throw Error('PRIVATE_BODY');return new Response('{}').body}} as Response};
   const result=await f.execute('fetch.read',{document,endpoint,input:structuredClone(inputs[endpoint]),salt});
   assert.equal(result.facts.find((f:any)=>f.id==='http.status').value,status);
   assert.equal(result.facts.find((f:any)=>f.id==='response.json').value,skip?'absent':'true');
   assert.equal(result.facts.find((f:any)=>f.id==='response.mime')?.value,mime?'json':undefined);
   if(skip){assert.equal(bodyReads,0);assert.equal(headerReads,mime?1:0);assert.deepEqual(result.public,[]);assert.ok(result.identities.every((id:any)=>id.shape==='absent'&&id.digest===null));assert.ok(!result.facts.some((f:any)=>/^(graphql\.|session\.|identity\.|metadata\.)/.test(f.id)));}
   else assert.ok(bodyReads>0&&headerReads>0);
  }
  assert.equal(calls,8);assert.equal(f.throttles,1);
 }finally{f.close();}
});

test('R2 status-only responses retain redirect document and expiry refusal before any body read',async()=>{
 for(const kind of ['302','redirected','opaque','foreign','document','expired']){
  const f=fixture('marriott.session');try{
   const document=await f.pin();let reads=0,headerReads=0,calls=0;
   // N1c/N1d: marriott.session registers response.mime, so a status-only 403 reads the
   // content-type header (never the body); a refused redirect reads neither.
   f.win.fetch=async()=>{calls++;if(kind==='document')f.dom.reconfigure({url:'https://other.example/'});if(kind==='expired')Object.defineProperty(f.win.Date,'now',{value:()=>f.context.deadline+1});return {status:kind==='302'?302:403,redirected:kind==='redirected',type:kind==='opaque'?'opaqueredirect':'basic',url:kind==='foreign'?'https://other.example/':'',get body(){reads++;throw Error('PRIVATE')},get headers(){headerReads++;return new Headers({'content-type':'text/html'})}} as unknown as Response};
   await assert.rejects(f.execute('fetch.read',{document,endpoint:'marriott.session',input:{},salt}),(e:any)=>e.code===(kind==='document'?'document-changed':kind==='expired'?'timeout':'redirect-refused'));
   assert.equal(calls,1);assert.equal(reads,0);assert.equal(headerReads,['document','expired'].includes(kind)?1:0,kind);
  }finally{f.close();}
 }
});

test('R2 Hilton incomplete response metadata preserves status without opening a body or minting a proof',async()=>{
 for(const endpoint of ['hilton.guest','hilton.catalog','hilton.availability','hilton.rooms','hilton.payment'] as const){
  const f=fixture(endpoint);try{
   let bodies=0;f.win.fetch=async()=>({status:200,url:'',redirected:false,type:'basic',headers:{get(name:string){if(name==='content-length')return null;if(name==='dx-completeness')return '0';throw Error('MIME is not consumed after the completeness gate')}},get body(){bodies++;throw Error('PRIVATE_BODY')}} as unknown as Response);
   const r=await f.execute('fetch.read',{document:await f.pin(),endpoint,input:inputs[endpoint],salt});
   assert.deepEqual(r.facts.filter((f:any)=>['http.status','response.complete','response.json'].includes(f.id)),[{id:'http.status',value:200},{id:'response.complete',value:'false'},{id:'response.json',value:'absent'}]);
   assert.equal(bodies,0);assert.deepEqual(r.public,[]);assert.ok(r.identities.every((id:any)=>id.shape==='absent'&&id.digest===null));
  }finally{f.close();}
 }
});

test('R2 Marriott source session literals retain exact contradiction and remembered facts on both paths',async()=>{
 // marriott-account-page.test.ts:190–192. The second session may contradict
 // the first; a valid digest does not erase its independently observed fact.
 const f=fixture('marriott.session');try{
  const document=await f.pin();
  for(const path of ['data','cacheData'])for(const value of ['authenticated','remembered','unauthenticated','REMEMBERED_STATE','UNAUTHENTICATED','Remembered','Unauthenticated','PRIVATE',null]){
   for(const current of ['authenticated',value]){
    const data={consumerID:'synthetic-consumer',AriesCommon:{memState:current}};
    f.win.fetch=async()=>new Response(JSON.stringify({authenticated:true,...(path==='data'?{data}:{cacheData:{data}})}),{headers:{'content-type':'application/json'}});
    const r=await f.execute('fetch.read',{document,endpoint:'marriott.session',input:{},salt});
    const expected=current==='authenticated'?'authenticated':['remembered','REMEMBERED_STATE'].includes(current as any)?'remembered':['unauthenticated','UNAUTHENTICATED'].includes(current as any)?'unauthenticated':'other';
    assert.equal(r.facts.find((fact:any)=>fact.id===(path==='data'?'session.data-mem-state':'session.cache-mem-state')).value,expected);
    assert.equal(r.identities[0].shape,'valid');assert.deepEqual(r.public,[]);
   }
  }
 }finally{f.close();}
});

test('R2 Marriott native diagnostic classes distinguish empty invalid and exact literals without changing identity proofs',async()=>{
 const f=fixture('marriott.session');try{
  const document=await f.pin();
  for(const prefix of ['data','cache'])for(const [value,kind]of [[undefined,'absent'],[null,'null'],['','empty'],[' ','string'],['x'.repeat(64),'string'],['x'.repeat(65),'other'],['PRIVATE\nVALUE','other'],[12345,'number'],[{},'other'],[[],'other'],[false,'other']] as const){
   const data={consumerID:value};f.win.fetch=async()=>new Response(JSON.stringify(prefix==='data'?{data}:{cacheData:{data}}),{headers:{'content-type':'application/json'}});
   const r=await f.execute('fetch.read',{document,endpoint:'marriott.session',input:{},salt});
   assert.equal(r.facts.find((v:any)=>v.id===`session.${prefix}-consumer-class`).value,kind);
   assert.equal(r.identities[0].shape,kind==='absent'?'absent':kind==='string'?'valid':'invalid');assert.deepEqual(r.public,[]);assert.doesNotMatch(JSON.stringify(r),/PRIVATE|12345|xxxxxxxx/);
  }
  for(const prefix of ['data','cache'])for(const value of [undefined,null,'authenticated','remembered','unauthenticated','REMEMBERED_STATE','UNAUTHENTICATED','Authenticated','PRIVATE',1,{}]){
   const data={AriesCommon:{memState:value}};f.win.fetch=async()=>new Response(JSON.stringify(prefix==='data'?{data}:{cacheData:{data}}),{headers:{'content-type':'application/json'}});
   const r=await f.execute('fetch.read',{document,endpoint:'marriott.session',input:{},salt});assert.equal(r.facts.find((v:any)=>v.id===`session.${prefix}-mem-state-exact`).value,value===undefined?'absent':['authenticated','remembered','unauthenticated'].includes(value as any)?value:'other');assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);assert.deepEqual(r.public,[]);
  }
 }finally{f.close();}
});
