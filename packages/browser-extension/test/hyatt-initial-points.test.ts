import test from 'node:test';
import assert from 'node:assert/strict';
import {hyattPublicResultsUrl,hyattPublicQueryUrl,validHyattPublicQuery} from '../src/hotel/hyatt-public-query.js';
import {normalizeHyattInitialPrices,validHyattInitialPriceData} from '../src/hotel/hyatt-initial-price.js';
import {validFlightPropsPage} from '../src/hotel/hyatt-initial-data-protocol.js';
import {emptyHyattPublicPrices,hyattPublicPricesMatch,validHyattPublicPriceRequest} from '../src/hotel/hyatt-public-price-protocol.js';
import {initialRequest,pointsRequest,initialHref,initialModel,pointsModel,parsedInitial} from './hyatt-initial-price-fixture.js';
const href=hyattPublicResultsUrl(pointsRequest.query)!;
const normalize=(model=pointsModel())=>normalizeHyattInitialPrices(parsedInitial(model,'',href),pointsRequest,10000);

test('points query is explicit and closed, cash omission retains its URL, and managed mode keys cannot contradict or duplicate',()=>{
 assert.equal(hyattPublicResultsUrl({...initialRequest.query,payment:'cash'}),initialHref);assert.equal(href,initialHref+'&rateFilter=woh');assert.ok(validHyattPublicQuery(pointsRequest.query));
 for(const payment of [undefined,null,'cash_points','POINTS',true])assert.equal(validHyattPublicQuery({...initialRequest.query,payment}),false);
 assert.ok(hyattPublicQueryUrl(href,pointsRequest.query));assert.ok(hyattPublicQueryUrl(href+'&usePoints=true',pointsRequest.query));
 for(const url of [initialHref,href+'&rateFilter=woh',href+'&rateFilter=',href+'&usePoints=false',href+'&usePoints=true&usePoints=true'])assert.equal(hyattPublicQueryUrl(url,pointsRequest.query),null);
 for(const suffix of ['&rateFilter=woh','&rateFilter=standard','&rateFilter=&rateFilter=','&usePoints=true','&usePoints=false&usePoints=false'])assert.equal(hyattPublicQueryUrl(initialHref+suffix,initialRequest.query),null);
 assert.ok(hyattPublicQueryUrl(initialHref+'&rateFilter=&usePoints=false',initialRequest.query));assert.equal(validHyattPublicPriceRequest({...pointsRequest,tabId:37}),false);
});
test('serialized reader projects bounded brand and rateFilter without private fields, and validator closes both additions',()=>{
 const m=pointsModel();m.hotelData.hotelSummaries[0].hotelDetail.account='PRIVATE';m.searchParams.token='PRIVATE';const p=parsedInitial(m,'',href);
 assert.equal(p.props!.searchParams.rateFilter,'woh');assert.equal(p.props!.hotelData.hotelSummaries[0]!.hotelDetail!.brand,'hyatt_regency');assert.doesNotMatch(JSON.stringify(p),/PRIVATE|account|token/);
 for(const change of [(x:any)=>{delete x.props.searchParams.rateFilter;},(x:any)=>{delete x.props.hotelData.hotelSummaries[0].hotelDetail.brand;},(x:any)=>{x.props.hotelData.hotelSummaries[0].hotelDetail.brand='x'.repeat(81);},(x:any)=>{x.props.searchParams.rateFilter={value:'woh'};}]){const copy=structuredClone(p);change(copy);assert.equal(validFlightPropsPage(copy),false);}
 delete m.hotelData.hotelSummaries[0].hotelDetail.brand;delete m.searchParams.rateFilter;const missing=parsedInitial(m,'',href);assert.equal(missing.props!.searchParams.rateFilter,null);assert.equal(missing.props!.hotelData.hotelSummaries[0]!.hotelDetail!.brand,null);
});
test('points normalize only raw nightly points with World of Hyatt denomination and no cash/fee/total data',()=>{
 const m=pointsModel();m.searchParams.currency='EUR';m.aiDefaults.currencyCode='EUR';m.hotelData.hotelSummaries[0].leadingRate.currencyCode='EUR';m.hotelData.hotelSummaries[0].leadingRate.points='18000';
 const d=normalize(m);assert.equal(d.payment,'points');assert.equal(d.status,'ready');assert.ok(Object.values(d.proof).every(v=>v==='verified'));assert.deepEqual(d.properties,[{code:'hyatt-miarm',name:'Synthetic Miami Hotel',payment:'points',amount:18000,program:'World of Hyatt',unit:'per_room_night',unitSource:'initial-props',modifier:'from',reference:href}]);assert.ok(validHyattInitialPriceData(d,pointsRequest.query,40));assert.doesNotMatch(JSON.stringify(d),/currency|nightlyAfterTax|nightlyIncludingFees|ratePlanCode|rateFee|totalPoints/);
});
test('coherent same-document mode flags are required; optional parameters never replace them',()=>{
 for(const change of [(m:any)=>{m.quickbookModel.isUsingPoints=null;},(m:any)=>{m.quickbookModel.isUsingPoints=false;},(m:any)=>{m.aiDefaults.isSearchingWithPoints=null;},(m:any)=>{m.aiDefaults.isSearchingWithPoints=false;},(m:any)=>{m.aiDefaults.defaultCostRateType='TOTAL';},(m:any)=>{m.searchParams.usePoints=false;},(m:any)=>{m.searchParams.usePoints='false';},(m:any)=>{m.searchParams.rateFilter='';},(m:any)=>{m.searchParams.rateFilter='standard';}]){const m=pointsModel();change(m);const d=normalize(m);assert.equal(d.status,'query-unverified');assert.notEqual(d.proof.paymentMode,'verified');assert.equal(d.scannedCount,0);assert.deepEqual(d.properties,[]);assert.ok(validHyattInitialPriceData(d,pointsRequest.query,40));}
 for(const usePoints of [null,true,'true'])for(const rateFilter of [null,'woh']){const m=pointsModel();m.searchParams.usePoints=usePoints;m.searchParams.rateFilter=rateFilter;assert.equal(normalize(m).status,'ready');}
 const cash=normalizeHyattInitialPrices(parsedInitial(initialModel()),initialRequest,10000);assert.equal(cash.payment,'cash');assert.equal(cash.properties[0]!.payment,'cash');assert.equal(cash.properties[0]!.amount,198.94);assert.equal(normalize(initialModel()).status,'query-unverified');
 for(const rateFilter of ['woh','standard']){const m=initialModel();m.searchParams.rateFilter=rateFilter;assert.equal(normalizeHyattInitialPrices(parsedInitial(m),initialRequest,10000).status,'query-unverified');}
});
test('points amounts are positive safe integers, not cash fallback, fee alternatives or USD-sized values',()=>{
 for(const raw of [1,8000,'8000','8000.0','8e3',1000000,Number.MAX_SAFE_INTEGER]){const m=pointsModel();m.hotelData.hotelSummaries[0].leadingRate.points=raw;const d=normalize(m);assert.equal(d.status,'ready',String(raw));assert.equal(d.properties[0]!.amount,Number(raw));assert.ok(validHyattInitialPriceData(d,pointsRequest.query,40));}
 for(const raw of [0,'0',null,-1,0.5,'8000.5',' 8000','8,000','0x20','USD 8000','Infinity',Number.MAX_SAFE_INTEGER+1]){const m=pointsModel();m.hotelData.hotelSummaries[0].leadingRate.points=raw;const d=normalize(m);assert.equal(d.status,'pricing-unavailable',String(raw));assert.deepEqual(d.rejections,[{reason:'amount',count:1}]);assert.equal(d.properties.length,0);}
});
test('points require both bookable statuses and a bounded nonempty nonsuppressed brand; cash brand handling is unchanged',()=>{
 for(const brand of [null,'','   ','mr_mrs_smith']){const m=pointsModel();m.hotelData.hotelSummaries[0].hotelDetail.brand=brand;const d=normalize(m);assert.equal(d.status,'pricing-unavailable');assert.deepEqual(d.rejections,[{reason:'brand',count:1}]);const cash=initialModel();cash.hotelData.hotelSummaries[0].hotelDetail.brand=brand;assert.equal(normalizeHyattInitialPrices(parsedInitial(cash),initialRequest,10000).status,'ready');}
 for(const key of ['bookabilityStatus','status']){const m=pointsModel();if(key==='status')m.hotelData.hotelSummaries[0].leadingRate.status='NOT_AVAILABLE_FOR_BOOKING';else m.hotelData.hotelSummaries[0].bookabilityStatus='UNKNOWN';const d=normalize(m);assert.equal(d.status,'pricing-unavailable');assert.deepEqual(d.rejections,[{reason:'status',count:1}]);}
 const m=pointsModel();m.hotelData.hotelSummaries.push(structuredClone(m.hotelData.hotelSummaries[0]));const d=normalize(m);assert.equal(d.properties.length,1);assert.deepEqual(d.rejections,[{reason:'duplicate',count:1}]);
});
test('closed wire separates cash and points, preserves points failure fallback, and rejects malformed requests without throwing',()=>{
 const d=normalize(),result={...emptyHyattPublicPrices(pointsRequest,'ready'),initialData:d,diagnostic:null};assert.ok(hyattPublicPricesMatch(result,pointsRequest));assert.ok(hyattPublicPricesMatch(JSON.parse(JSON.stringify(result)),pointsRequest));assert.equal(hyattPublicPricesMatch(result,initialRequest),false);
 for(const change of [(x:any)=>{x.payment='cash';},(x:any)=>{delete x.payment;},(x:any)=>{x.proof.cashMode=x.proof.paymentMode;delete x.proof.paymentMode;},(x:any)=>{x.properties[0].payment='cash';},(x:any)=>{x.properties[0].currency='USD';},(x:any)=>{x.properties[0].nightlyAfterTax=240;},(x:any)=>{x.properties[0].program='Other';},(x:any)=>{x.properties[0].amount=0;},(x:any)=>{x.properties[0].amount=1.5;},(x:any)=>{x.properties[0].modifier='from-average';},(x:any)=>{x.properties[0].reference=initialHref;}]){const copy=structuredClone(d);change(copy);assert.equal(hyattPublicPricesMatch({...result,initialData:copy},pointsRequest),false);}
 const legacy={...result} as any;delete legacy.initialData;assert.equal(hyattPublicPricesMatch(legacy,pointsRequest),false);
 for(const status of ['site-changed','browser-required','permission-required','timeout','cancelled','cleanup-failed'] as const){const fallback=emptyHyattPublicPrices(pointsRequest,status);assert.equal(JSON.parse(JSON.stringify(fallback)).initialData,null);assert.ok(hyattPublicPricesMatch(fallback,pointsRequest));}
 for(const bad of [null,{}, {...pointsRequest,query:null}])assert.equal(hyattPublicPricesMatch({},bad as any),false);
});
