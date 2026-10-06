import {normalizeHotelOffers} from '../src/providers/ihg/offers.js';
import {renderOffer} from '../src/offers.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CashQuote } from '../src/providers/ihg/types.js';
import {validateCashQuote,validateRooms } from '../src/providers/ihg/quotes.js';
import { renderHotels,validateHotelResult } from '../src/search.js';
import type { HotelQuery } from '../src/types.js';
import { coverageFixture,resultFixture } from './fixtures/result.js';

const query:HotelQuery={source:'ihg',profile:'fixture',destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-25',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']};
const partial:CashQuote={currency:'USD',rateCode:'FLEX',rateName:'Flexible',averageNightly:180,refundable:true,taxesIncluded:'unverified',feesIncluded:'unverified',charges:[],feeInformation:[]};

function renderQuote(quote:CashQuote):string {
 const offers=normalizeHotelOffers(query,{code:'TEST',name:'Test',brand:'IHG',address:'',currency:'USD',availability:'OPEN',priceBasis:'unverified',roomsCapturedAt:'2026-09-12T00:00:00Z',rooms:[{code:'KING',name:'King',description:'',currency:'USD',cashRefundable:quote}]});
 assert.equal(offers.length,1);return renderOffer(offers[0]!);
}

test('unknown price components remain unverified; missing amounts, currency and cancellation evidence fail',()=>{
 validateCashQuote(partial,'USD',true);
 const text=renderQuote(partial);
 assert.match(text,/USD 180.00 price unit unverified/);assert.match(text,/final (?:stay )?total unverified/);
 assert.doesNotMatch(text,/\b0\.00\b|including fees/);
 assert.match(renderQuote({...partial,averageNightly:undefined,stayTotalWithTaxes:400,taxesIncluded:'included',feesIncluded:'included'}),/USD 400.00 total/);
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
 assert.match(renderQuote(complete),/USD 360.00 total with taxes\/fees/);
});

test('generic stay totals are verified only when both taxes and fees are included',()=>{
 const verified:CashQuote={...partial,averageNightly:undefined,stayTotal:360,taxesIncluded:'included',feesIncluded:'included'};
 validateCashQuote(verified,'USD',true);
 assert.match(renderQuote(verified),/USD 360.00 total with taxes\/fees/);
 assert.doesNotMatch(renderQuote(verified),/unverified/);
 for(const taxesIncluded of ['included','excluded','unverified'] as const){
  for(const feesIncluded of ['included','excluded','unverified'] as const){
   if(taxesIncluded==='included'&&feesIncluded==='included')continue;
   const quote={...verified,taxesIncluded,feesIncluded};
   validateCashQuote(quote,'USD',true);
   const text=renderQuote(quote);
   assert.match(text,/USD 360.00 as quoted/);
   assert.match(text,/final (?:stay )?total unverified/);
  }
 }
 assert.match(renderQuote({...verified,stayTotal:undefined,averageNightly:180}),/final (?:stay )?total unverified/);
});

test('rendering keeps provider coverage and fee inclusion separate from unknown amounts',()=>{
 const quote:CashQuote={...partial,charges:[{name:'Resort fee',kind:'FEE',includedInStayTotal:'unverified',rules:[]}],feeInformation:[{name:'Resort fee',description:'Resort fee paid at hotel',values:[]}]};
 const q={...query,source:'hilton' as const},capturedAt='2026-09-12T00:00:00Z';
 const result=resultFixture(q,[{code:'FL/MIAMI',name:'Example',address:'Miami',brand:'Hilton',currency:'USD',availability:'OPEN',priceBasis:'unverified',roomsCoverage:'Some rates were unavailable. Offers with unknown cancellation were omitted.',paymentCoverage:coverageFixture(),offers:[{id:'flex',payment:'cash',rateCode:'FLEX',rateName:'Flexible',productLabel:'Flexible',rooms:[{code:'KING',name:'King',quantity:1}],scope:{unit:'all_rooms_stay',occupancy:q.occupancy,checkIn:q.checkIn,checkOut:q.checkOut},cancellation:{refundable:true},capturedAt,eligibility:'eligible',cash:{currency:'USD',amount:quote.averageNightly,charges:quote.charges,feeInformation:quote.feeInformation,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified'}}]}],capturedAt);
 result.coverage='Listing limited to the first page.';
 const text=renderHotels(result,{});
 assert.match(text,/^Hilton \|/);assert.match(text,/Listing limited to the first page/);assert.match(text,/Offers with unknown cancellation were omitted/);assert.match(text,/Resort fee: amount unverified; total inclusion unverified/);assert.match(text,/points unverified/);assert.doesNotMatch(text,/IHG|already included/);
 validateHotelResult(result,result.query);
 assert.throws(()=>validateHotelResult(result,{...result.query,occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points']}),{code:'SITE_CHANGED'});
 assert.throws(()=>validateHotelResult(result,{...result.query,source:'marriott'}),{code:'SITE_CHANGED'});
});
