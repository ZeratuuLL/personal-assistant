import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {Page,BrowserContext} from 'playwright-core';
import {hotelSourceCatalog,isHotelSource,type HotelSource} from '../src/sources.js';
import {Sessions} from '../src/session.js';
import {newAccountCandidate,establishAccountBinding,isAccountSource} from '../../flight-harness/src/account-binding.js';
import {renderHotels,validateHotelResult} from '../src/search.js';
import {validateCashQuote,validateRooms,renderCashQuote} from '../src/quotes.js';
import {hotelRecoveryInstalled,assertHotelRecoveryInstalled} from '../src/credentials.js';
import {withHotelRecovery} from '../src/recovery.js';
import {HotelError} from '../src/errors.js';
import type {CashQuote,HotelQuery,HotelResult} from '../src/types.js';
import {hotelProtocolVersion} from '../../browser-extension/src/hotel/protocol-version.js';
import {ihgWorkerExtensionMarker} from '../../browser-extension/src/hotel/ihg-worker-marker.js';

const query:HotelQuery={source:'ihg',profile:'fixture',destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-25',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']};
const partial:CashQuote={currency:'USD',rateCode:'FLEX',rateName:'Flexible',averageNightly:180,refundable:true,taxesIncluded:'unverified',feesIncluded:'unverified',charges:[],feeInformation:[]};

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

test('IHG retries once after saved-credential recovery while successful Marriott work does not recover',async()=>{
 let calls=0,recoveries=0;
 assert.equal(await withHotelRecovery('ihg','fixture',async()=>{calls++;if(calls===1)throw new HotelError('SIGNED_OUT');return 'ihg';},async()=>{recoveries++;}),'ihg');
 assert.equal(calls,2);assert.equal(recoveries,1);
 assert.equal(await withHotelRecovery('marriott','fixture',async()=>{calls++;return 'marriott';},async()=>{recoveries++;}),'marriott');
 assert.equal(calls,3);assert.equal(recoveries,1);
});
