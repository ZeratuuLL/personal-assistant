import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import type {TestContext} from 'node:test';
import {extensionId} from '../../../browser-extension/src/install.js';
import {createHotelHost,type HotelHost} from '../../../browser-extension/src/hotel/host.js';
import {emptyHyattPublicStructure,type HyattPublicPriceRequest,type HyattPublicPriceResult} from '../../../browser-extension/src/hotel/hyatt-public-price-protocol.js';
import {hyattPublicResultsUrl} from '../../../browser-extension/src/hotel/hyatt-public-query.js';
import type {HyattInitialPriceData} from '../../../browser-extension/src/hotel/hyatt-initial-price.js';
import {setupHyattPublicRoute} from '../../src/hyatt-public-route.js';
import {searchHyattOrdinary} from '../../src/hyatt-public-search.js';
import {Sessions} from '../../src/session.js';
import type {HotelQuery,SearchCriteria} from '../../src/types.js';
export const hyattQuery:HotelQuery={source:'hyatt',profile:'personal',destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']};
export function readyHyattResponse(request:HyattPublicPriceRequest):HyattPublicPriceResult {
 return {kind:'hyatt-public-prices-v1',source:'hyatt',profile:request.profile,inspection:request.tabId===undefined?'owned-tab':'existing-tab',accountContext:'identity-unverified',rateAudience:'unverified',query:request.query,status:'ready',diagnostic:null,bindingEvidence:null,operations:{currency:{outcome:'already-usd',reason:null,displayed:'USD',options:[],preferenceMayPersist:false,opened:false,selected:false},guests:{outcome:'verified',reason:null,opened:true,rooms:1,adults:request.query.adults,children:0,rows:[{label:'Rooms',value:1,source:'number-input'},{label:'Adults',value:request.query.adults,source:'number-input'},{label:'Children',value:0,source:'number-input'}]}},
  page:{occupancyCounters:{rooms:1,adults:request.query.adults,children:0},priceBindings:[{name:'Hyatt Regency Miami',amount:179,unit:'per_room_night',unitSource:'card',modifier:'none',reference:'https://www.hyatt.com/shop/rooms/miarm'}],structure:{...emptyHyattPublicStructure(),occupancy:{header:'verified',kids:'zero'}},status:'ready',proof:{destination:'verified',dates:'verified',occupancy:'verified',cashMode:'verified',currency:'verified'},currencyLabel:'USD',pointsState:'off',properties:[{name:'Hyatt Regency Miami',amount:179,currency:'USD',unit:'per_room_night',unitSource:'card',modifier:'none',reference:'https://www.hyatt.com/shop/rooms/miarm'}],failures:[{reason:'unit-missing',count:1}],cardProofs:[{name:'Hyatt Regency Miami',card:'verified',unit:'verified',unitSource:'card',nameLevel:1,amountLevel:1,unitLevel:1},{name:'Hyatt Centric, Miami',card:'verified',unit:'missing',unitSource:null,nameLevel:1,amountLevel:1,unitLevel:null}],cardEvidence:['Hyatt Centric, Miami $205'],candidateCount:2,unavailableCount:1,ratesLinkCount:3,propertyCount:2,truncated:false,observedAt:Date.now()}};
}
export function readyHyattInitialResponse(request:HyattPublicPriceRequest):HyattPublicPriceResult {
 const payment=request.query.payment??'cash';
 const common={code:'hyatt-miads',name:'Example Hyatt South Beach',unit:(request.query.rooms??1)===1?'per_room_night' as const:'unverified' as const,unitSource:'initial-props' as const,reference:hyattPublicResultsUrl(request.query)!};
 const data:HyattInitialPriceData={kind:'initial-props',payment,status:'ready',proof:{destination:'verified',dates:'verified',occupancy:'verified',paymentMode:'verified',denomination:'verified'},
  properties:[payment==='cash'?{...common,payment,amount:155.17,currency:'USD',modifier:'from-average',nightlyIncludingFeesBeforeTaxes:200.17,nightlyAfterTax:228.2}:{...common,payment,amount:21000,program:'World of Hyatt',modifier:'from'}],
  candidateCount:2,scannedCount:2,rejections:[{reason:'status',count:1}],observedAt:Date.now(),parserTruncated:false,scanTruncated:false};
 return {kind:'hyatt-public-prices-v1',source:'hyatt',profile:request.profile,inspection:'owned-tab',accountContext:'identity-unverified',rateAudience:'unverified',query:request.query,status:'ready',diagnostic:null,page:null,bindingEvidence:null,operations:{currency:null,guests:null},initialData:data};
}
export function hyattFixture(t:TestContext){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'hyatt-public-service-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const sessions=new Sessions(path.join(root,'profiles')),directory=sessions.ensure('hilton','transport'),bridge=path.join(directory,'.hotel-browser-bridge');
 fs.mkdirSync(bridge,{mode:0o700});fs.mkdirSync(path.join(directory,'.hotel-browser-chrome'),{mode:0o700});fs.mkdirSync(path.join(bridge,'extension'),{mode:0o700});
 const publicKey=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64'),connection={version:2 as const,token:'a'.repeat(64),port:23456,publicKey,extensionId:extensionId(publicKey),extensionDirectory:'extension'};
 fs.writeFileSync(path.join(bridge,'connection.json'),JSON.stringify(connection),{mode:0o600});fs.writeFileSync(path.join(bridge,'hotel.json'),JSON.stringify({version:1,source:'hilton',profile:'transport',browserSubdir:'.hotel-browser-chrome'}),{mode:0o600});fs.writeFileSync(path.join(bridge,'account.json'),'not-an-account',{mode:0o600});
 const events:string[]=[],hooks:{response:(request:HyattPublicPriceRequest)=>HyattPublicPriceResult|Promise<HyattPublicPriceResult>}={response:readyHyattResponse},forbidden=async()=>{assert.fail('No credentials, account, cache, discovery or another provider action is allowed');};
 const host:HotelHost={wait:async()=>{events.push('wait');},close:async()=>{events.push('close');},hyattPublicPrices:async request=>{events.push('public');return hooks.response(request);},run:forbidden,recover:forbidden,search:forbidden,observe:forbidden,discover:forbidden,cacheAssets:forbidden,marriottDestination:forbidden,marriottNativeSearch:forbidden,marriottPublicPrices:forbidden};
 // Account proofs run through the real connector and local binding store.
 // Separate price instrumentation keeps reader-failure hooks scoped to reads.
 const accountEvents:string[]=[];
 host.checkHyatt=async request=>{assert.equal(request.source,'hyatt');assert.equal(request.profile,'personal');accountEvents.push('proof');return {status:'authenticated',proof:{salt:request.action==='attach'||request.action==='manual-attach'?request.salt:request.expected.salt,identityDigest:'b'.repeat(64)}};};
 const hostFactory:typeof createHotelHost=async c=>{
  assert.deepEqual(c,connection);let proof=false,waitIndex=-1;
  return {...host,wait:async(...args)=>{waitIndex=events.length;await host.wait(...args);},checkHyatt:async(...args)=>{proof=true;if(events[waitIndex]==='wait')events.splice(waitIndex,1);accountEvents.push('wait');return host.checkHyatt!(...args);},close:async()=>{if(proof)accountEvents.push('close');else await host.close();}};
 };
 const accountHostFactory:typeof createHotelHost=async c=>{assert.deepEqual(c,connection);return host;};
 return {root,sessions,bridge,hooks,host,events,accountEvents,hostFactory,accountHostFactory,route:()=>setupHyattPublicRoute('personal','hilton','transport',sessions),search:(query=hyattQuery,criteria:SearchCriteria={})=>searchHyattOrdinary(query,criteria,{sessions,hostFactory,credentials:forbidden,recover:forbidden,signal:new AbortController().signal})};
}
