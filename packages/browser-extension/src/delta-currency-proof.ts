import {validDeltaCapture,deltaCaptureMatches,type DeltaOffersCapture,type DeltaSearchQuery} from './delta-search-protocol.js';
// Flight-only proof from this document's own observed response. Never infer USD
// from a dollar sign, default locale, account balance or request preference.
export function deltaCurrencyRows(value:unknown,query:DeltaSearchQuery,phase:'outbound'|'return'):string[]|undefined {return flightProof(value,query,phase,true);}
export function deltaCurrencyIdentities(value:unknown,query:DeltaSearchQuery,phase:'outbound'|'return'):string[]|undefined {return flightProof(value,query,phase,false);}
function flightProof(value:unknown,query:DeltaSearchQuery,phase:'outbound'|'return',withDuration:boolean):string[]|undefined {
 if(!validDeltaCapture(value)||!deltaCaptureMatches(value,query,phase==='outbound'?0:1)||!value.currencyCodes.length||value.currencyCodes.some(c=>c!=='USD'))return;
 const origin=phase==='outbound'?query.origin:query.destination,destination=phase==='outbound'?query.destination:query.origin,date=phase==='outbound'?query.depart:query.returnDate!;
 const keys:string[]=[];
 for(const offer of value.offers){
  const candidates=offer.trips.filter(t=>t.origin===origin&&t.destination===destination&&t.departure.slice(0,10)===date);
  if(candidates.length!==1)return;const t=candidates[0]!;
  if(withDuration&&t.durationMinutes===null||t.stops===null||t.stops!==t.segments.length-1||t.segments.some(s=>!s.marketingCarrier||!s.flightNumber))return;
  keys.push(JSON.stringify([origin,destination,date,t.departure.slice(11,16),t.arrival.slice(0,10),t.arrival.slice(11,16),...(withDuration?[t.durationMinutes]:[]),t.stops,t.segments.map(s=>s.marketingCarrier!+s.flightNumber!)]));
 }
 const unique=[...new Set(keys)].sort();return unique.length>0&&unique.length<=50?unique:undefined;
}
