import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {transform} from 'esbuild';
import type {DeltaObservation} from '../src/delta-search-page.js';
import type {DeltaOffersCapture,DeltaSearchQuery} from '../src/delta-search-protocol.js';
import type {DeltaDomRow} from '../src/delta-dom-search-protocol.js';
import {deltaResponseSegments} from '../src/delta-response-segments.js';
import {normalizeAirportLocalLeg} from '../../flight-harness/src/providers/airport-local.js';

const query:DeltaSearchQuery={origin:'ORD',destination:'SEA',depart:'2027-01-12',returnDate:null,adults:1};
const endpoint='https://offer-api-prd.delta.com/prd/rm-offer-gql';
// Compile and then re-serialize the real MAIN-world function into an isolated
// context: direct TS imports would hide accidental module-closure dependencies.
const serialized=(async()=>{
 const source=await readFile(new URL('../src/delta-search-page.ts',import.meta.url),'utf8');
 const body=source.slice(source.indexOf('export function deltaSearchObserver('),source.indexOf('\n// Chrome scripting omits null object properties;'));
 const compiled=await transform(body,{loader:'ts',format:'cjs',target:'firefox140'});
 return vm.runInNewContext('(()=>{const module={exports:{}};'+compiled.code+';return module.exports.deltaSearchObserver.toString();})()') as string;
})();
function fixture(over24=false){
 const segment=(origin:string,destination:string,departure:string,arrival:string,number:string,duration:Record<string,unknown>)=>({originAirportCode:origin,destinationAirportCode:destination,scheduledDepartureLocalTs:departure,scheduledArrivalLocalTs:arrival,marketingCarrier:{carrierCode:'DL',carrierNum:number},flightLeg:[{originAirportCode:origin,destinationAirportCode:destination,scheduledDepartureLocalTs:departure,scheduledArrivalLocalTs:arrival,carrierCode:'DL',duration}]});
 const end=over24?'2027-01-13T18:09:00':'2027-01-13T00:09:00';
 const overnight={originAirportCode:'ORD',destinationAirportCode:'SEA',scheduledDepartureLocalTs:'2027-01-12T15:00:00',scheduledArrivalLocalTs:end,stopCnt:1,totalTripTime:{dayCnt:1,hourCnt:over24?29:11,minuteCnt:9} as Record<string,unknown>,flightSegment:[segment('ORD','ATL','2027-01-12T15:00:00','2027-01-12T18:07:00','1477',{dayCnt:0,hourCnt:2,minuteCnt:7}),segment('ATL','SEA',over24?'2027-01-13T15:35:00':'2027-01-12T21:35:00',end,'903',{dayCnt:over24?0:1,hourCnt:5,minuteCnt:34})]};
 const direct={originAirportCode:'ORD',destinationAirportCode:'SEA',scheduledDepartureLocalTs:'2027-01-12T07:00:00',scheduledArrivalLocalTs:'2027-01-12T09:45:00',stopCnt:0,totalTripTime:{hourCnt:'4',minuteCnt:'45'} as Record<string,unknown>,flightSegment:[segment('ORD','SEA','2027-01-12T07:00:00','2027-01-12T09:45:00','2041',{dayCnt:'0',hourCnt:'4',minuteCnt:'45'})]};
 const trips=[overnight,direct];
 const rows:DeltaDomRow[]=trips.map((t,i)=>({key:'row-'+i,origin:'ORD',destination:'SEA',departureTime:t.scheduledDepartureLocalTs.slice(11,16),arrivalTime:t.scheduledArrivalLocalTs.slice(11,16),arrivalDate:t.scheduledArrivalLocalTs.slice(0,10),durationMinutes:i?285:over24?1749:669,stops:t.stopCnt,flightNumbers:t.flightSegment.map(s=>'DL'+s.marketingCarrier.carrierNum),cabins:['BMAIN']}));
 const request={query:'query gqlSearchOffers { synthetic }',variables:{offerSearchCriteria:{offersCriteria:{flightRequestCriteria:{searchOriginDestination:[{origins:[{airportCode:'ORD'}],destinations:[{airportCode:'SEA'}],departureLocalTs:query.depart+'T00:00:00'}],currentTripIndexId:0},pricingCriteria:{priceableIn:['CURRENCY']},resultsPageNum:1,resultsPerRequestNum:50},customers:[{passengerTypeCode:'ADT'}]}}};
 const body={data:{gqlSearchOffers:{privateAccount:'DO_NOT_COPY',offerDataList:{responseProperties:{tripTypeText:'ONE_WAY',resultsPageNum:1,pageResultCnt:2,resultsPerRequestNum:50},pricingOptions:[{pricingOptionDetail:{currencyCode:'USD'}}]},gqlOffersSets:trips.map(t=>({opaqueToken:'DO_NOT_COPY',trips:[t],offers:[]}))}}};
 return {body,request,trips,rows};
}
async function capture(f:ReturnType<typeof fixture>){
 let fetches=0;const response=new Response(JSON.stringify(f.body),{status:200});
 const originalFetch=async()=>{fetches++;return response;};
 class XHR{open(){}send(){throw Error('No additional request expected');}}
 const sandbox={URL,Request,Response,TextDecoder,Uint8Array,XMLHttpRequest:XHR,fetch:originalFetch,location:{origin:'https://www.delta.com',href:'https://www.delta.com/flightsearch/search-results'}} as any;
 sandbox.window=sandbox;vm.createContext(sandbox);
 const observer=vm.runInContext('('+await serialized+')',sandbox) as (source:string,action:string)=>DeltaObservation;
 observer('delta','install');assert.equal(fetches,0);
 assert.equal(await sandbox.fetch(endpoint,{method:'POST',body:JSON.stringify(f.request)}),response);
 let result=observer('delta','read');
 for(let i=0;i<100&&result.state==='watching';i++){await new Promise(r=>setImmediate(r));result=observer('delta','read');}
 assert.equal(fetches,1);assert.deepEqual(await response.json(),f.body,'Website retains the original response body');
 assert.doesNotMatch(JSON.stringify(result),/DO_NOT_COPY|opaqueToken|privateAccount/);
 observer('delta','remove');assert.equal(sandbox.fetch,originalFetch);assert.equal('__personalAssistantDeltaFlights' in sandbox,false);
 return JSON.parse(JSON.stringify(result)) as DeltaObservation;
}
test('compiled observer decodes observed overnight trip and leg, matching response details without a DOM read',async()=>{
 const f=fixture(),result=await capture(f);assert.equal(result.state,'captured');if(result.state!=='captured')throw Error('Missing capture');
 const [overnight,direct]=result.data.offers.map(o=>o.trips[0]!);
 assert.equal(overnight!.durationMinutes,669);assert.deepEqual(overnight!.segments.map(s=>s.durationMinutes),[null,null]);assert.deepEqual(overnight!.segments.map(s=>s.legs[0]!.durationMinutes),[127,334]);assert.equal(direct!.durationMinutes,285);
 const details=deltaResponseSegments(result.data,query,'outbound',f.rows);assert.equal(details?.size,2);
 const segments=details!.get(f.rows[0]!.key)!;assert.deepEqual(segments.map(s=>s.connectionMinutes),[null,208]);
 assert.equal(normalizeAirportLocalLeg(f.rows[0]!,segments,query.depart,query.origin,query.destination,[]).durationMinutes,669);
 for(const change of [(d:typeof result.data)=>{d.offers[0]!.trips[0]!.durationMinutes!++;},(d:typeof result.data)=>{d.offers[0]!.trips[0]!.segments[1]!.legs[0]!.durationMinutes!++;},(d:typeof result.data)=>{d.offers[0]!.trips[0]!.segments[0]!.durationMinutes=128;},(d:typeof result.data)=>{d.offers[0]!.trips[0]!.segments[1]!.legs[0]!.origin='LAX';}]){
  const changed:DeltaOffersCapture=structuredClone(result.data);change(changed);assert.equal(deltaResponseSegments(changed,query,'outbound',f.rows)?.has(f.rows[0]!.key),false);
 }
});
test('compiled observer preserves elapsed hours above 24; remainder-style totals still fail the full row match',async()=>{
 const f=fixture(true),result=await capture(f);if(result.state!=='captured')throw Error('Missing capture');
 assert.equal(result.data.offers[0]!.trips[0]!.durationMinutes,1749);const details=deltaResponseSegments(result.data,query,'outbound',f.rows)!;
 assert.equal(details.get('row-0')![1]!.connectionMinutes,1288);assert.equal(normalizeAirportLocalLeg(f.rows[0]!,details.get('row-0')!,query.depart,'ORD','SEA',[]).durationMinutes,1749);
 f.trips[0]!.totalTripTime.hourCnt=5;const remainder=await capture(f);if(remainder.state!=='captured')throw Error('Missing capture');
 assert.equal(deltaResponseSegments(remainder.data,query,'outbound',f.rows)?.has('row-0'),false);
});
test('compiled duration decoder refuses invalid components and calendar offsets without losing valid control rows',async()=>{
 const invalid=[{dayCnt:0,hourCnt:11,minuteCnt:9},{dayCnt:8,hourCnt:11,minuteCnt:9},{dayCnt:1,hourCnt:169,minuteCnt:9},{dayCnt:1,hourCnt:11,minuteCnt:60},{dayCnt:1,hourCnt:-1,minuteCnt:9},{dayCnt:1,hourCnt:11.5,minuteCnt:9},{dayCnt:1,hourCnt:null,minuteCnt:9},{dayCnt:1,hourCnt:'private-value',minuteCnt:9},{dayCnt:1,hourCnt:true,minuteCnt:9}];
 for(const duration of invalid){const f=fixture();f.trips[0]!.totalTripTime=duration;const r=await capture(f);if(r.state!=='captured')throw Error('Missing capture');assert.equal(r.data.offers[0]!.trips[0]!.durationMinutes,null);assert.equal(deltaResponseSegments(r.data,query,'outbound',f.rows)?.has('row-0'),false);assert.equal(r.data.offers[1]!.trips[0]!.durationMinutes,285);}
 for(const stamp of ['2027-02-30T00:09:00','2027-01-14T00:09:00','bad','']){const f=fixture();f.trips[0]!.scheduledArrivalLocalTs=stamp;const r=await capture(f);if(r.state==='captured')assert.equal(r.data.offers[0]!.trips[0]!.durationMinutes,null);else assert.equal(r.state,'invalid-response');}
 const f=fixture();f.trips[0]!.totalTripTime={dayCnt:1,hourCnt:168,minuteCnt:0};assert.equal((await capture(f)).state,'invalid-response','Existing final minute bound still applies');
});

test('a supplied invalid parent duration cannot be mistaken for an absent duration',async()=>{
 for(const duration of [{dayCnt:1,hourCnt:2,minuteCnt:7},{dayCnt:0,hourCnt:2,minuteCnt:60},null,[],{hourCnt:'invalid'}]){
  const f=fixture();Object.assign(f.trips[0]!.flightSegment[0]!,{duration});assert.equal((await capture(f)).state,'invalid-response');
 }
 const f=fixture();Object.assign(f.trips[0]!.flightSegment[0]!,{duration:{dayCnt:'0',hourCnt:'2',minuteCnt:'7'}});
 const result=await capture(f);if(result.state!=='captured')throw Error('Missing capture');
 assert.equal(result.data.offers[0]!.trips[0]!.segments[0]!.durationMinutes,127);assert.ok(deltaResponseSegments(result.data,query,'outbound',f.rows)?.has('row-0'));
});
