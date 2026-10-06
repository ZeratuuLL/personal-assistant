import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {hyattPublicResultsUrl} from '../src/hotel/hyatt-public-query.js';
import {validFlightPropsPage,type FlightPropsPageResult} from '../src/hotel/hyatt-initial-data-protocol.js';
import type {HyattPublicPriceRequest} from '../src/hotel/hyatt-public-price-protocol.js';
export const initialRequest:HyattPublicPriceRequest={source:'hyatt',profile:'initial_test',action:'search-hyatt-public-prices-v1',query:{destination:'Miami, FL, USA',checkIn:'2099-11-23',checkOut:'2099-11-26',adults:2},scanLimit:40};
export const pointsRequest:HyattPublicPriceRequest={...initialRequest,query:{...initialRequest.query,payment:'points'}};
export const initialHref=hyattPublicResultsUrl(initialRequest.query)!;
const built=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/hyatt-initial-data-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'reader',logLevel:'silent'});
const context=vm.createContext({});vm.runInContext(built.outputFiles[0]!.text,context);const serialized=vm.runInContext('reader.flightPropsPage.toString()',context) as string;assert.doesNotMatch(serialized,/__name|reader\./);
export function initialModel():any {return {hotelData:{hotelSummaries:[{hotelDetail:{spiritCode:'miarm',name:'Synthetic Miami Hotel',country:'United States',region:'North America',brand:'hyatt_regency'},bookabilityStatus:'BOOKABLE',leadingRate:{rate:'198.94',currencyCode:'USD',points:8000,status:'BOOKABLE',rateAfterTax:'224.82',rateIncludingFeesBeforeTaxes:198.94,ratePlanCode:'MYHIAP',rateFee:null,taxes:null}}],responseInfo:null},searchParams:{checkinDate:initialRequest.query.checkIn,checkoutDate:initialRequest.query.checkOut,rooms:'1',adults:'2',kids:null,currency:null,usePoints:null,rateFilter:null},quickbookModel:{searchQuery:'Miami, FL, USA',fromDateString:initialRequest.query.checkIn,toDateString:initialRequest.query.checkOut,adultsPerRoom:2,rooms:1,children:0,isUsingPoints:false,isAccessible:false,spiritCode:''},destination:'Miami%2C%20FL%2C%20USA',locale:'en-US',lengthOfStay:3,isDatedSearch:true,aiDefaults:{currencyCode:'USD',defaultCostRateType:'PER_NIGHT',isSearchingWithPoints:false},userProfile:{account:'PRIVATE-SYNTHETIC'},envVars:{secret:'PRIVATE-SYNTHETIC'}};}
export function pointsModel():any {const m=initialModel();m.quickbookModel.isUsingPoints=true;m.aiDefaults.isSearchingWithPoints=true;m.searchParams.rateFilter='woh';return m;}
export function parsedInitial(model=initialModel(),tail='',href=initialHref):FlightPropsPageResult {
 const dom=new JSDOM('',{url:href,runScripts:'outside-only'}),w=dom.window,d=w.document;Object.assign(w,{TextEncoder,TextDecoder});Object.defineProperty(d,'readyState',{value:'complete'});
 const script=d.createElement('script');script.textContent='self.__next_f.push('+JSON.stringify([1,'0:'+JSON.stringify(['$','$L1',null,model])+'\n'+tail])+');';d.head.append(script);
 for(const name of ['fetch','localStorage','sessionStorage','XMLHttpRequest'])Object.defineProperty(w,name,{get(){throw Error('No network/private state');}});
 try{const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext()),value=JSON.parse(JSON.stringify(fn(href)));assert.ok(validFlightPropsPage(value));return value;}finally{w.close();}
}
