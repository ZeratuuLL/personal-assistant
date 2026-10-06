import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {Page,BrowserContext} from 'playwright-core';
import {hotelSourceCatalog,isHotelSource,type HotelSource} from '../src/sources.js';
import {hotelProvider,hotelProviderAvailable} from '../src/providers/registry.js';
import {Sessions} from '../src/session.js';
import {hotelBinding,hotelBrowser} from '../src/account.js';
import {newAccountCandidate,establishAccountBinding,isAccountSource} from '../../flight-harness/src/account-binding.js';
import {cacheKey,roomCacheKey,renderHotels,validateHotelResult} from '../src/search.js';
import {validateCashQuote,validateRooms,renderCashQuote} from '../src/quotes.js';
import {hotelRecoveryInstalled,assertHotelRecoveryInstalled} from '../src/credentials.js';
import {withHotelRecovery} from '../src/recovery.js';
import {withObservedHotelPage,waitForSessionState} from '../src/provider-session.js';
import {HotelError} from '../src/errors.js';
import type {CashQuote,HotelQuery,HotelResult} from '../src/types.js';
import {hotelProtocolVersion} from '../../browser-extension/src/hotel/protocol-version.js';
import {hyattWorkerExtensionMarker} from '../../browser-extension/src/hotel/hyatt-worker-marker.js';
import {ihgWorkerExtensionMarker} from '../../browser-extension/src/hotel/ihg-worker-marker.js';

const query:HotelQuery={source:'ihg',profile:'fixture',destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-25',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']};
const partial:CashQuote={currency:'USD',rateCode:'FLEX',rateName:'Flexible',averageNightly:180,refundable:true,taxesIncluded:'unverified',feesIncluded:'unverified',charges:[],feeInformation:[]};

test('catalog validation and account bindings isolate the same profile across hotel sources',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-sources-'));
 try{
  const sessions=new Sessions(root),directories:string[]=[];
  for(const source of Object.keys(hotelSourceCatalog) as HotelSource[]){
   assert.equal(isHotelSource(source),true);assert.equal(isAccountSource(source),true);
   const directory=sessions.ensure(source,'fixture');directories.push(directory);
   const subdir=newAccountCandidate(directory);
   establishAccountBinding(directory,source,'fixture',subdir,'synthetic-member',{passwordSubmitted:true,browserClosed:true});
   assert.equal(hotelBinding(directory,'fixture',source).source,source);
   assert.equal(hotelBrowser(directory,'fixture',undefined,source),path.join(directory,subdir));
   assert.deepEqual(sessions.list(source),['fixture']);
   const other=source==='ihg'?'hilton':'ihg';
   assert.throws(()=>hotelBinding(directory,'fixture',other),{code:'PROFILE_MISMATCH'});
   assert.notEqual(cacheKey({...query,source}),cacheKey({...query,source:other}));
  }
  assert.equal(new Set(directories).size,Object.keys(hotelSourceCatalog).length);
  for(const source of ['__proto__','constructor','bogus','../ihg']){assert.equal(isHotelSource(source),false);assert.equal(isAccountSource(source),false);assert.throws(()=>sessions.ensure(source,'fixture'));}
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('provider registry distinguishes a known pending adapter from invalid input',()=>{
 assert.equal(hotelProvider('ihg').id,'ihg');
 for(const source of ['hilton','marriott'] as const)if(!hotelProviderAvailable(source))assert.throws(()=>hotelProvider(source),{code:'PROVIDER_UNAVAILABLE'});
 assert.throws(()=>hotelProvider('other'),{code:'INVALID_INPUT'});
});

test('hotel IDs cannot become room-cache path components and provenance remains part of the key',()=>{
 const key=roomCacheKey(query,'account-a','../../provider/hotel?x=1');
 assert.match(key,/^[a-f0-9]{64}-[a-f0-9]{64}$/);
 assert.notEqual(key,roomCacheKey(query,'account-b','../../provider/hotel?x=1'));
 assert.notEqual(key,roomCacheKey({...query,source:'hilton'},'account-a','../../provider/hotel?x=1'));
});

test('unknown price components remain unverified; missing amounts, currency and cancellation evidence fail',()=>{
 validateCashQuote(partial,'USD',true);
 const text=renderCashQuote(partial);
 assert.match(text,/USD 180.00\/night as displayed/);assert.match(text,/taxes unverified; fees unverified/);assert.match(text,/final total with taxes\/fees unverified/);
 assert.doesNotMatch(text,/\b0\.00\b|including fees/);
 assert.match(renderCashQuote({...partial,averageNightly:undefined,stayTotalWithTaxes:400,taxesIncluded:'included',feesIncluded:'included'}),/^USD 400.00 total/);
 for(const quote of [{...partial,averageNightly:undefined},{...partial,averageNightly:NaN},{...partial,currency:'EUR'},{...partial,refundable:undefined},{...partial,taxesIncluded:undefined}])assert.throws(()=>validateCashQuote(quote as CashQuote,'USD',true),{code:'SITE_CHANGED'});
 assert.throws(()=>validateRooms([{code:'KING',name:'King',description:'',currency:'USD',cashNonRefundable:partial}]),{code:'SITE_CHANGED'});
});

test('named all-in amounts require complete inclusion evidence while IHG complete quotes remain unchanged',()=>{
 for(const field of ['stayTotalWithTaxes','averageNightlyWithTaxes'] as const){
  for(const taxesIncluded of ['included','excluded','unverified'] as const){
   for(const feesIncluded of ['included','excluded','unverified'] as const){
    const quote:CashQuote={...partial,averageNightly:undefined,[field]:360,taxesIncluded,feesIncluded};
    if(taxesIncluded==='included'&&feesIncluded==='included')validateCashQuote(quote,'USD',true);
    else assert.throws(()=>validateCashQuote(quote,'USD',true),{code:'SITE_CHANGED',step:'cash-inclusion'});
   }
  }
 }
 for(const feesIncluded of ['excluded','unverified'] as const)assert.throws(()=>validateCashQuote({...partial,averageNightly:undefined,averageNightlyWithFees:170,feesIncluded},'USD',true),{code:'SITE_CHANGED',step:'cash-inclusion'});
 validateCashQuote({...partial,averageNightly:undefined,averageNightlyWithFees:170,feesIncluded:'included'},'USD',true);
 const complete:CashQuote={...partial,averageNightly:undefined,averageNightlyBase:150,averageNightlyWithFees:170,averageNightlyWithTaxes:180,stayTotalWithTaxes:360,taxesIncluded:'included',feesIncluded:'included'};
 validateCashQuote(complete,'USD',true);
 assert.equal(renderCashQuote(complete),'USD 170.00/night including fees before taxes; 360.00 total with taxes/fees.');
});

test('generic stay totals are verified only when both taxes and fees are included',()=>{
 const verified:CashQuote={...partial,averageNightly:undefined,stayTotal:360,taxesIncluded:'included',feesIncluded:'included'};
 validateCashQuote(verified,'USD',true);
 assert.match(renderCashQuote(verified),/USD 360.00 total with taxes\/fees/);
 assert.doesNotMatch(renderCashQuote(verified),/unverified/);
 for(const taxesIncluded of ['included','excluded','unverified'] as const){
  for(const feesIncluded of ['included','excluded','unverified'] as const){
   if(taxesIncluded==='included'&&feesIncluded==='included')continue;
   const quote={...verified,taxesIncluded,feesIncluded};
   validateCashQuote(quote,'USD',true);
   const text=renderCashQuote(quote);
   assert.match(text,/USD 360.00 per stay as displayed/);
   assert.match(text,/final total with taxes\/fees unverified/);
  }
 }
 assert.match(renderCashQuote({...verified,stayTotal:undefined,averageNightly:180}),/final total with taxes\/fees unverified/);
});

test('rendering keeps provider coverage and fee inclusion separate from unknown amounts',()=>{
 const quote:CashQuote={...partial,charges:[{name:'Resort fee',kind:'FEE',includedInStayTotal:'unverified',rules:[]}],feeInformation:[{name:'Resort fee',description:'Resort fee paid at hotel',values:[]}]};
 const result:HotelResult={version:5,query:{...query,source:'hilton'},capturedAt:'2026-09-12T00:00:00Z',cached:false,coverage:'Listing limited to the first page.',hotels:[{code:'FL/MIAMI',name:'Example',address:'Miami',brand:'Hilton',currency:'USD',availability:'OPEN',priceBasis:'unverified',rooms:[{code:'KING',name:'King',description:'',currency:'USD',cashRefundable:quote,coverage:'Offers with unknown cancellation were omitted.'}],roomsCoverage:'Some rates were unavailable.',pointsChecked:false}]};
 const text=renderHotels(result,{});
 assert.match(text,/^Hilton \|/);assert.match(text,/Listing limited to the first page/);assert.match(text,/Offers with unknown cancellation were omitted/);assert.match(text,/Resort fee: amount unverified, total inclusion unverified/);assert.match(text,/Points: availability unverified/);assert.doesNotMatch(text,/IHG|already included/);
 validateHotelResult(result,result.query);
 assert.throws(()=>validateHotelResult(result,{...result.query,occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points']}),{code:'SITE_CHANGED'});
 assert.throws(()=>validateHotelResult(result,{...result.query,source:'marriott'}),{code:'SITE_CHANGED'});
});

test('recovery support uses the installed manifest independently for each enrolled source',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-manifest-')),file=path.join(root,'manifest.json');
 try{
  fs.writeFileSync(file,JSON.stringify({sources:['ihg','hilton','marriott'],recovery:['ihg']}));
  assert.equal(hotelRecoveryInstalled('ihg',file),false);assert.equal(hotelRecoveryInstalled('hilton',file),false);assert.equal(hotelRecoveryInstalled('marriott',file),false);
  // v2 carries the required IHG success evidence; an older IHG worker is not installed recovery.
  fs.writeFileSync(file,JSON.stringify({recovery:['ihg'],hotelProtocol:hotelProtocolVersion,hotelIhgRecovery:'ordinary-extension-v1'}));
  assert.equal(hotelRecoveryInstalled('ihg',file),false);
  fs.writeFileSync(file,JSON.stringify({recovery:['ihg'],hotelProtocol:hotelProtocolVersion,hotelIhgRecovery:'ordinary-extension-v2',hotelIhgAccount:ihgWorkerExtensionMarker}));
  assert.equal(hotelRecoveryInstalled('ihg',file),true);assert.doesNotThrow(()=>assertHotelRecoveryInstalled('ihg',file));
  // v12: a worker built for an older IHG account protocol is stale before any Keychain read.
  for(const marker of [undefined,'ihg-account-11','ihg-account-12','ihg-account-13','PRIVATE']){
   fs.writeFileSync(file,JSON.stringify({recovery:['ihg'],hotelProtocol:hotelProtocolVersion,hotelIhgRecovery:'ordinary-extension-v2',...(marker===undefined?{}:{hotelIhgAccount:marker})}));
   assert.equal(hotelRecoveryInstalled('ihg',file),false,String(marker));assert.throws(()=>assertHotelRecoveryInstalled('ihg',file),{code:'IHG_WORKER_UPDATE_REQUIRED'});
  }
  fs.writeFileSync(file,JSON.stringify({recovery:['hilton','marriott']}));
  assert.equal(hotelRecoveryInstalled('hilton',file),false);assert.equal(hotelRecoveryInstalled('marriott',file),false);
  assert.throws(()=>assertHotelRecoveryInstalled('hilton',file),{code:'CREDENTIAL_WORKER_UPDATE_REQUIRED'});
  fs.writeFileSync(file,JSON.stringify({recovery:['hilton','marriott'],hotelProtocol:hotelProtocolVersion,hotelHiltonRecovery:'ordinary-extension-v14'}));
  assert.equal(hotelRecoveryInstalled('hilton',file),true);assert.doesNotThrow(()=>assertHotelRecoveryInstalled('hilton',file));
  fs.writeFileSync(file,JSON.stringify({recovery:['hyatt'],hotelProtocol:hotelProtocolVersion,hotelHyattRecovery:'ordinary-extension-v2',hotelHyattExtension:hyattWorkerExtensionMarker}));
  assert.equal(hotelRecoveryInstalled('hyatt',file),true);assert.doesNotThrow(()=>assertHotelRecoveryInstalled('hyatt',file));
  // Bound Hyatt recovery stays compatible with both worker markers.
  fs.writeFileSync(file,JSON.stringify({recovery:['hyatt'],hotelProtocol:hotelProtocolVersion,hotelHyattRecovery:'ordinary-extension-v3',hotelHyattExtension:hyattWorkerExtensionMarker}));
  assert.equal(hotelRecoveryInstalled('hyatt',file),true);
  // A worker built for older Hyatt extension versions is stale: a worker update, never an extension reload.
  for(const marker of [undefined,'hyatt-account-11-recovery-5-bootstrap-18','PRIVATE']){
   fs.writeFileSync(file,JSON.stringify({recovery:['hyatt'],hotelProtocol:hotelProtocolVersion,hotelHyattRecovery:'ordinary-extension-v3',...(marker===undefined?{}:{hotelHyattExtension:marker})}));
   assert.equal(hotelRecoveryInstalled('hyatt',file),false,String(marker));
   assert.throws(()=>assertHotelRecoveryInstalled('hyatt',file),{code:'HYATT_WORKER_UPDATE_REQUIRED'});
   assert.throws(()=>assertHotelRecoveryInstalled('hyatt',file,'bootstrap'),{code:'HYATT_BOOTSTRAP_WORKER_UPDATE_REQUIRED'});
  }
  fs.writeFileSync(file,JSON.stringify({recovery:['hyatt'],hotelHyattRecovery:'ordinary-extension-v0'}));
  assert.equal(hotelRecoveryInstalled('hyatt',file),false);
  fs.writeFileSync(file,JSON.stringify({recovery:['marriott'],hotelProtocol:hotelProtocolVersion,hotelMarriottRecovery:'ordinary-extension-v6'}));
  assert.equal(hotelRecoveryInstalled('marriott',file),true);assert.doesNotThrow(()=>assertHotelRecoveryInstalled('marriott',file));
  // Workers paired with Marriott capability below 10 are stale.
  for(const stale of ['ordinary-extension-v0','ordinary-extension-v1','ordinary-extension-v2','ordinary-extension-v3','ordinary-extension-v4','ordinary-extension-v5']){
   fs.writeFileSync(file,JSON.stringify({recovery:['marriott'],hotelProtocol:hotelProtocolVersion,hotelMarriottRecovery:stale}));
   assert.equal(hotelRecoveryInstalled('marriott',file),false,stale);
  }
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('IHG retries once after saved-credential recovery while successful Marriott work does not recover',async()=>{
 let calls=0,recoveries=0;
 assert.equal(await withHotelRecovery('ihg','fixture',async()=>{calls++;if(calls===1)throw new HotelError('SIGNED_OUT');return 'ihg';},async()=>{recoveries++;}),'ihg');
 assert.equal(calls,2);assert.equal(recoveries,1);
 assert.equal(await withHotelRecovery('marriott','fixture',async()=>{calls++;return 'marriott';},async()=>{recoveries++;}),'marriott');
 assert.equal(calls,3);assert.equal(recoveries,1);
});

test('response observer starts before navigation and always cleans up; body access denial propagates',async()=>{
 const events:string[]=[],page={} as Page;
 const provider={observePage:()=>{events.push('observe');return()=>{events.push('cleanup');};}};
 await assert.rejects(withObservedHotelPage(provider,page,async()=>{events.push('navigate');throw new HotelError('ACCESS_DENIED');}),{code:'ACCESS_DENIED'});
 assert.deepEqual(events,['observe','navigate','cleanup']);
 const context={on(){},off(){},pages:()=>[{isClosed:()=>false}]} as unknown as BrowserContext;
 await assert.rejects(waitForSessionState(async()=>{throw new HotelError('ACCESS_DENIED');},context,false,100,1),{code:'ACCESS_DENIED'});
});
