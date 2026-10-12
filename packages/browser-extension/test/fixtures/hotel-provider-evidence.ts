import assert from 'node:assert/strict';
import {endpoints, type EndpointId} from '../../src/hotel/connector/security-registry.js';
import {readDocuments,readDocumentPolicies,type GraphOperation} from '../../src/hotel/connector/graphql-registry.js';
import {validateReadDocument} from '../../src/hotel/connector/graphql-policy.js';
import {primitiveFixture,salt} from './hotel-primitives.js';
import type {PageTrace,RequestTrace} from './hotel-provider-replay.js';

export const rawText=(r:RequestTrace)=>r.text??new TextDecoder().decode(Buffer.concat(r.chunks));
export const endpointFor=(r:RequestTrace):EndpointId=>{
 const url=new URL(r.url),body=r.init?.body?JSON.parse(r.init.body):undefined;
 if(url.origin==='https://www.hilton.com'&&url.pathname==='/graphql/customer'){
  if(body.operationName==='guest')return 'hilton.guest';
  if(body.operationName==='geocode_hotelSummaryOptions')return 'hilton.catalog';
  if(url.searchParams.get('originalOpName')==='getShopAvail')return 'hilton.availability';
  if(url.searchParams.get('originalOpName')==='getRoomRates')return 'hilton.rooms';
  if(url.searchParams.get('originalOpName')==='getShopPaymentOptions')return 'hilton.payment';
  throw Error('Unclassified Hilton operation');
 }
 const fixed=Object.entries(endpoints).find(([,e])=>e.origin===url.origin&&e.path===url.pathname);
 assert.ok(fixed,'original request must have an exact registered endpoint');return fixed[0] as EndpointId;
};
export const publicInput=(id:EndpointId,r:RequestTrace)=>{
 const url=new URL(r.url),body=r.init?.body?JSON.parse(r.init.body):undefined;
 const input=structuredClone(body?.variables??body??Object.fromEntries(url.searchParams));
 if(id.startsWith('hilton.')){delete input.guestId;delete input.cacheId;delete input.rateCategoryTokens;}
 if(id==='ihg.catalog')delete input.detailsInput.destinationsSearchContext;
 return input;
};
// Independent expected representation, from the reviewed provider clean() call
// sites. Raw plan labels are used by its package filter before display cleaning.
export const expectedPublicValue=(id:string,path:(string|number)[],v:unknown)=>{
 const p=path.map(x=>typeof x==='number'?'*':x).join('.');
 const cleaned=id==='ihg.catalog'&&/^data\.getHotels\.hotelInfo\.\*\.(?:profile\.name|brandInfo\.(?:SPBrandName|brandName)|address\.(?:street[123]|city|state\.code|zip|country\.name))$/.test(p)
  ||id==='ihg.offers'&&/^hotels\.\*\.(?:productDefinitions\.\*\.(?:inventoryTypeName|description)|rateDetails\.(?:offers\.\*\.(?:policies\.cancellationNoShow\.(?:description|deadline\.dateTime)|rewardNights\.pointsCash\.(?:nonRefundable|options\.\*\.consent))|feeTaxDefinitions\.\*\.(?:name|formattedDescription|chargeFrequency|chargeUnit|computationType|values\.\*\.value)))$/.test(p);
 return cleaned&&typeof v==='string'?v.normalize('NFKC').replace(/\s+/g,' ').trim():v;
};

/** Every actually issued legacy request is checked independently of its result.
 * The old guest query's extra identity fields remain forbidden: only the fixed
 * minimal guest document can carry its required salted proof. */
export async function assertRequestEvidence(trace:PageTrace,request:RequestTrace) {
 request={...request,url:new URL(request.url,trace.href).href};
 const id=endpointFor(request),rule=endpoints[id],input=publicInput(id,request);
 assert.equal(rule.input.check(input),true,`${trace.name}: ${id} input`);
 assert.equal(request.init.method??'GET',rule.method,id+' original method');
 assert.equal(request.init.credentials,rule.credentials,id+' credentials');assert.equal(request.init.redirect,'error',id+' redirect refusal');
 const body=request.init?.body?JSON.parse(request.init.body):undefined;
 const graph='graph'in rule?rule.graph as GraphOperation:undefined;
 const query=id==='hilton.guest'?readDocuments['hilton.guest']:body?.query;
 const parsed=graph?validateReadDocument(query,readDocumentPolicies(graph)):undefined;
 if(graph)assert.ok(parsed,trace.name+': registered read-only query '+id);
 return {id,requestValidated:true};
}

/** Full original config() input matrix, including inherited fields and accessors.
 * Inputs are captured at the source constructor call, never synthesized from its
 * result. Prefix is its exact initial own-data setup (hotel-native-account:32). */
export async function assertHiltonConfiguration(trace:PageTrace) {
 if(trace.name!=='hiltonNativeConfig')return false;
 assert.equal(trace.fixtureInputs?.binding,'config');
 const [setup='',origin='https://www.hilton.com']=trace.fixtureInputs!.args;
 const f=primitiveFixture({provider:'hilton',href:origin+'/en/hilton-honors/login/',html:''});
 try{
  if(origin!=='https://www.hilton.com'){await assert.rejects(f.pin(),(e:any)=>e.code==='unauthorized-origin');assert.equal(trace.result,'unsupported');return true;}
  f.win.eval(`window.getterCalls=0;window.__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer',APP_NAME:'dx_auth2_app',DX_AUTH_APP_ID_OHW:'PUBLIC_SYNTHETIC_APP_ID'};`+setup);
  const r=await f.execute('sdk.read',{document:await f.pin(),operation:'hilton.configuration',salt});
  assert.equal((f.win as any).getterCalls,0);assert.doesNotMatch(JSON.stringify(r.public),/PRIVATE|PUBLIC_SYNTHETIC_APP_ID/);
  const fact=(id:string)=>r.facts.find((f:any)=>f.id===id)?.value;
  if(trace.result==='pending')assert.equal(fact('config.own-data'),'false');
  else assert.equal(fact('native-config.kind'),trace.result,'source-supported config profile');
  return true;
 }finally{f.close();}
}
