import { FlightError } from './errors.js';
import type { Fare, FlightOption, FlightSegment, SearchResult } from './types.js';
export type Comparison = { op: '=' | '>=' | '<=' | '>' | '<'; value: number };
export type Window = { start: number; end: number };
export interface Filters {
  stops?: Comparison;
  product?: { op: Comparison['op']; value: 'Saver' | 'Main' | 'First' };
  outboundDeparture?: Window; outboundArrival?: Window;
  returnDeparture?: Window; returnArrival?: Window;
  maxCash?: number; maxPoints?: number; currency?: string;
  maxDuration?: number; minLayover?: number; maxLayover?: number;
  excludeConnections?: string[]; airlines?: string[];
  sort?: 'price' | 'departure' | 'duration'; limit?: number;
}
export interface SearchOptions { filters?: Filters; refresh?: boolean }
const bad = (): never => { throw new FlightError('INVALID_INPUT'); };
export function comparison(text: string): Comparison {
  const m = /^(<=|>=|=|<|>)?(\d+)$/.exec(text); if (!m) return bad();
  const value=Number(m[2]); if(!Number.isSafeInteger(value))return bad();
  return { op: (m[1] ?? '=') as Comparison['op'], value };
}
export function clockMinutes(text: string): number {
  if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(text))return bad();
  return Number(text.slice(0,2))*60+Number(text.slice(3));
}
export function timeWindow(text: string): Window {
  const parts=text.split('-');if(parts.length!==2)return bad();
  return {start:clockMinutes(parts[0]!),end:clockMinutes(parts[1]!)};
}
export function inWindow(minute: number, window: Window): boolean {
  return window.start<=window.end ? minute>=window.start&&minute<=window.end : minute>=window.start||minute<=window.end;
}
export function compare(value: number, c: Comparison): boolean {
  switch(c.op){case '=':return value===c.value;case '>':return value>c.value;case '<':return value<c.value;case '>=':return value>=c.value;case '<=':return value<=c.value;}
}
const rank={Saver:0,Main:1,First:2};
export function productFilter(text:string): NonNullable<Filters['product']> {
  const m=/^(<=|>=|=|<|>)?(Saver|Main|First)$/i.exec(text);if(!m)return bad();
  const value=(m[2]![0]!.toUpperCase()+m[2]!.slice(1).toLowerCase()) as keyof typeof rank;
  return {op:(m[1]??'=') as Comparison['op'],value};
}
export const filterFlags=['stops','cabin','outbound-departure','outbound-arrival','return-departure','return-arrival','max-price','max-points','currency','max-duration','min-layover','max-layover','exclude-connections','airlines','sort','limit'];
export function parseFilters(options: Map<string,string>): Filters {
  const f:Filters={};
  if(options.has('stops'))f.stops=comparison(options.get('stops')!);
  if(options.has('cabin'))f.product=productFilter(options.get('cabin')!);
  for(const [flag,key]of [['outbound-departure','outboundDeparture'],['outbound-arrival','outboundArrival'],['return-departure','returnDeparture'],['return-arrival','returnArrival']] as const)if(options.has(flag))f[key]=timeWindow(options.get(flag)!);
  for(const [flag,key]of [['max-price','maxCash'],['max-points','maxPoints'],['max-duration','maxDuration'],['min-layover','minLayover'],['max-layover','maxLayover'],['limit','limit']] as const){
    if(!options.has(flag))continue; const raw=options.get(flag)!;
    if(!/^\d+(?:\.\d{1,2})?$/.test(raw))bad();const n=Number(raw);
    if(!Number.isFinite(n)||n<0||(key!=='maxCash'&&!Number.isSafeInteger(n))||(key==='limit'&&(n<1||n>100)))bad();f[key]=n;
  }
  if(f.minLayover!==undefined&&f.maxLayover!==undefined&&f.minLayover>f.maxLayover)bad();
  if(options.has('currency')) {const c=options.get('currency')!;if(!/^[A-Z]{3}$/.test(c))bad();f.currency=c;}
  if(options.has('sort')){const s=options.get('sort')!;if(!['price','departure','duration'].includes(s))bad();f.sort=s as Filters['sort'];}
  for(const [flag,key,pattern]of [['exclude-connections','excludeConnections',/^[A-Z]{3}$/],['airlines','airlines',/^[A-Z0-9]{2}$/]] as const){
    if(options.has(flag)){const values=options.get(flag)!.split(',').map(s=>s.toUpperCase());if(values.some(v=>!pattern.test(v)))bad();f[key]=values;}
  }
  return f;
}
function minute(iso:string):number|undefined { const m=/T(\d{2}:\d{2})/.exec(iso);return m?clockMinutes(m[1]!):undefined; }
function legMatches(segments:FlightSegment[],f:Filters,dep?:Window,arr?:Window):boolean {
  if(!segments.length)return false;
  if(f.stops&&!compare(segments.length-1,f.stops))return false;
  for(const [value,w]of [[segments[0]!.departure,dep],[segments.at(-1)!.arrival,arr]] as const){if(w){const m=minute(value);if(m===undefined||!inWindow(m,w))return false;}}
  const duration=(Date.parse(segments.at(-1)!.arrival)-Date.parse(segments[0]!.departure))/60000;
  if(f.maxDuration!==undefined&&(!Number.isFinite(duration)||duration>f.maxDuration))return false;
  if(f.airlines&&segments.some(s=>!s.operatingCarrier||!f.airlines!.includes(s.operatingCarrier)))return false;
  for(let i=1;i<segments.length;i++){
    if(f.excludeConnections?.includes(segments[i]!.origin))return false;
    const layover=(Date.parse(segments[i]!.departure)-Date.parse(segments[i-1]!.arrival))/60000;
    if(f.minLayover!==undefined&&(!Number.isFinite(layover)||layover<f.minLayover))return false;
    if(f.maxLayover!==undefined&&(!Number.isFinite(layover)||layover>f.maxLayover))return false;
  }
  return true;
}
export function perPerson(fare:Fare,points=false):number|undefined {
  if(fare.priceBasis!=='per-person'&&fare.priceBasis!=='average-per-person')return undefined;
  return points?fare.points:fare.cash;
}
export function applyFilters(result:SearchResult,f:Filters={}):SearchResult {
  if((f.returnDeparture||f.returnArrival)&&!result.query.returnDate)bad();
  const filter=(flights:FlightOption[],inbound=false)=>{
    const kept=flights.flatMap(option=>{
      if(!legMatches(option.segments,f,inbound?f.returnDeparture:f.outboundDeparture,inbound?f.returnArrival:f.outboundArrival))return [];
      if(option.returnSegments&&!legMatches(option.returnSegments,f,f.returnDeparture,f.returnArrival))return [];
      if(!inbound&&!option.returnSegments&&!result.inbound&&(f.returnDeparture||f.returnArrival))return [];
      const fares=option.fares.filter(fare=>{
        if(!fare.available)return false;
        if(f.product){if(!fare.tier||!compare(rank[fare.tier],{op:f.product.op,value:rank[f.product.value]}))return false;}
        if(f.maxCash!==undefined){const n=perPerson(fare);if(n===undefined||fare.currency!==(f.currency??'USD')||n>f.maxCash)return false;}
        if(f.maxPoints!==undefined){const n=perPerson(fare,true);if(n===undefined||n>f.maxPoints)return false;}
        return true;
      });
      return fares.length?[{...option,fares}]:[];
    });
    // Merge duplicate itineraries without discarding distinct fare products/prices.
    const unique=new Map<string,FlightOption>();
    for(const o of kept){const key=JSON.stringify([o.segments,o.returnSegments]);const prior=unique.get(key);if(!prior)unique.set(key,o);else{const seen=new Set(prior.fares.map(x=>JSON.stringify(x)));prior.fares.push(...o.fares.filter(x=>!seen.has(JSON.stringify(x))))}}
    const out=[...unique.values()];
    const price=(o:FlightOption)=>Math.min(...o.fares.map(x=>{
      if(!result.query.points&&x.currency!==(f.currency??'USD'))return Infinity;
      return perPerson(x,result.query.points)??Infinity;
    }));
    const duration=(o:FlightOption)=>(result.query.outboundFlight?o.returnDurationMinutes:o.durationMinutes)??Infinity;
    const departure=(o:FlightOption)=>Date.parse((result.query.outboundFlight?o.returnSegments?.[0]:o.segments[0])?.departure??'');
    out.sort((a,b)=>{const fn=f.sort==='duration'?duration:f.sort==='departure'?departure:price;return (fn(a)-fn(b))||departure(a)-departure(b);});
    return out;
  };
  const outbound=filter(result.outbound),inbound=result.inbound?filter(result.inbound,true):undefined;
  return {...result,outbound,inbound,displayLimit:f.limit??10,warnings:[...result.warnings,...(!outbound.length?['No captured options match these local filters. This does not mean the airline has no flights.']:[])]};
}
