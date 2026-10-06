import test from 'node:test';
import assert from 'node:assert/strict';
import {validateOffer,renderOffer,offerEligibility} from '../src/offers.js';
import {validateUnattestedHotelResult} from '../src/search.js';
import type {HotelOffer,HotelQuery,HotelResult} from '../src/types.js';
const query:HotelQuery={source:'hyatt',profile:'synthetic',destination:'Miami, FL, USA',checkIn:'2099-11-23',checkOut:'2099-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points']};
function points():HotelOffer{return {id:'hyatt-example:points',payment:'points',rateCode:'public-leading-points',rateName:'Provider leading nightly points',productLabel:'Public nightly points',rooms:[],scope:{unit:'per_room_night',occupancy:query.occupancy,checkIn:query.checkIn,checkOut:query.checkOut},cancellation:{},capturedAt:'2099-10-01T00:00:00Z',publicPrice:{source:'hyatt',payment:'points',paymentModeProof:'verified',unitSource:'initial-props',modifier:'from'},points:{program:'World of Hyatt',amount:18000},eligibility:'eligible'};}
function cash():HotelOffer{return {...points(),id:'hyatt-example:cash',payment:'cash',productLabel:'Public nightly cash',rateCode:'public-leading-rate',points:undefined,publicPrice:{source:'hyatt',payment:'cash',currencyProof:'verified',unitSource:'initial-props',modifier:'from-average'},cash:{currency:'USD',amount:180,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]}};}
function combined():HotelResult{return {version:6,query,accountContext:'identity-unverified',rateAudience:'unverified',capturedAt:'2099-10-01T00:00:01Z',cached:false,coverage:'Two sequential captures; deduplicated candidate union unknown.',hotels:[{code:'hyatt-example',name:'Example',brand:'',address:'',currency:'USD',availability:'Leading rates',priceBasis:'unverified',offers:[cash(),points()]}],scan:{candidateHotels:null,scannedHotels:null,pricedHotels:1,eligibleHotels:1,scanLimit:40,truncated:false,ranking:'native payment alternatives; no price ranking',budgetUnverifiedOffers:0,captures:[{payment:'cash',candidateHotels:3,scannedHotels:3,truncated:false,capturedAt:'2099-10-01T00:00:00Z'},{payment:'points',candidateHotels:2,scannedHotels:2,truncated:false,capturedAt:'2099-10-01T00:00:01Z'}]}};}

test('public points need their own proof and show nightly units without cash denomination or invented total',()=>{
 const offer=points();validateOffer(offer,query);
 const text=renderOffer(offer);
 assert.match(text,/18,000 World of Hyatt points per room\/night, from/);
 assert.match(text,/stay total and additional cash fees unverified/);
 assert.match(text,/cancellation unverified/);
 assert.doesNotMatch(text,/USD|54,000|refundable/);
 assert.equal(offerEligibility(offer,{budgets:{points:{program:'World of Hyatt',max:60000}}}),'budget-unverified');
 assert.equal(offerEligibility(offer,{budgets:{cash:{max:1000}}}),'budget-unverified');
});
test('public points reject zero, unsafe integers, cash/mixed payloads, wrong units and invented award proof',()=>{
 const changes:((offer:any)=>void)[]=[
  ...[0,-1,1.1,Number.MAX_SAFE_INTEGER+1,Infinity,'18000'].map(amount=>(offer:any)=>{offer.points.amount=amount;}),
  offer=>{offer.points.program='Other points';},offer=>{offer.publicPrice.paymentModeProof='unverified';},
  offer=>{offer.publicPrice.currencyProof='verified';},offer=>{offer.publicPrice.nightlyAfterTax=200;},
  offer=>{offer.publicPrice.unitSource='card';},offer=>{offer.scope.unit='all_rooms_stay';},
  offer=>{offer.cash={currency:'USD',amount:0};},offer=>{offer.mixed={};},offer=>{offer.cash=null;},
  offer=>{offer.cancellation=null;},offer=>{offer.cancellation.refundable=true;},
  offer=>{offer.rooms=[{code:'x',name:'Room',quantity:1}];},offer=>{offer.publicPrice=undefined;}
 ];
 for(const change of changes){const offer=points();change(offer);assert.throws(()=>validateOffer(offer,query),{code:'SITE_CHANGED'});}
 const cashOffer=cash();validateOffer(cashOffer,query);
 assert.throws(()=>validateOffer({...cashOffer,points:{program:'World of Hyatt',amount:18000}},query),{code:'SITE_CHANGED'});
});
test('combined results retain separate offers and paired unknown inventory counts with per-capture evidence',()=>{
 const result=combined();validateUnattestedHotelResult(result,query);
 const changes:((result:any)=>void)[]=[
  result=>{result.scan.candidateHotels=3;},result=>{result.scan.scannedHotels=3;},
  result=>{delete result.scan.captures;},result=>{result.scan.captures.pop();},
  result=>{result.scan.captures[0]=null;},result=>{result.hotels[0].offers[0]=null;},result=>{result.scan.captures[1].payment='cash';},result=>{result.scan.captures[0].scannedHotels=4;},
  result=>{result.scan.pricedHotels=2;},result=>{result.scan.eligibleHotels=0;},
  result=>{result.scan.budgetUnverifiedOffers=1;},result=>{result.hotels[0].offers.push(points());},
  result=>{result.hotels[0].offers[1].payment='cash';}
 ];
 for(const change of changes){const value=combined();change(value);assert.throws(()=>validateUnattestedHotelResult(value,query),{code:'SITE_CHANGED'});}
 assert.throws(()=>validateUnattestedHotelResult(combined(),{...query,payments:['cash']}),{code:'SITE_CHANGED'});
});
