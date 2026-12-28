import {compare,inWindow,type Comparison,type Window} from './capture-scope.js';
export {compare,inWindow};
export type {Comparison,Window};
import { FlightError } from './errors.js';
import type { Fare, FlightOption, FlightSegment, SearchResult } from './types.js';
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
function legMatches(segments:FlightSegment[],f:Filters,dep?:Window,arr?:Window,local=false,suppliedDuration?:number,layovers?:number[]):boolean {
  if(!segments.length)return false;
  if(f.stops&&!compare(segments.length-1,f.stops))return false;
  for(const [value,w]of [[segments[0]!.departure,dep],[segments.at(-1)!.arrival,arr]] as const){if(w){const m=minute(value);if(m===undefined||!inWindow(m,w))return false;}}
  const duration=local?suppliedDuration:(Date.parse(segments.at(-1)!.arrival)-Date.parse(segments[0]!.departure))/60000;
  if(f.maxDuration!==undefined&&(duration===undefined||!Number.isFinite(duration)||duration<0||duration>f.maxDuration))return false;
  if(f.airlines&&segments.some(s=>!s.operatingCarrier||!f.airlines!.includes(s.operatingCarrier)))return false;
  for(let i=1;i<segments.length;i++){
    if(f.excludeConnections&&(!segments[i]!.origin||f.excludeConnections.includes(segments[i]!.origin)))return false;
    const layover=local?layovers?.[i-1]:(Date.parse(segments[i]!.departure)-Date.parse(segments[i-1]!.arrival))/60000;
    if(f.minLayover!==undefined&&(layover===undefined||!Number.isFinite(layover)||layover<f.minLayover))return false;
    if(f.maxLayover!==undefined&&(layover===undefined||!Number.isFinite(layover)||layover<0||layover>f.maxLayover))return false;
  }
  return true;
}
export function perPerson(fare:Fare,points=false):number|undefined {
  if(fare.priceBasis!=='per-person'&&fare.priceBasis!=='average-per-person')return undefined;
  return points?fare.points:fare.cash;
}
export function applyFilters(result:SearchResult,f:Filters={}):SearchResult {
  if((f.returnDeparture||f.returnArrival)&&!result.query.returnDate)bad();
  let provisionalPriceOrder=false;
  // Under "Main or lower" a flight's price is its standard main fare, so a cheaper Basic or
  // Saver fare never decides the order. Flights without one follow, by departure.
  const standardOrder=f.product?.op==='<='&&f.product.value==='Main'&&(f.sort??'price')==='price';
  const filter=(flights:FlightOption[],inbound=false)=>{
    const kept=flights.flatMap(option=>{
      if(!legMatches(option.segments,f,inbound?f.returnDeparture:f.outboundDeparture,inbound?f.returnArrival:f.outboundArrival,option.timeBasis==='airport-local',option.durationMinutes,option.layoverMinutes))return [];
      if(option.returnSegments&&!legMatches(option.returnSegments,f,f.returnDeparture,f.returnArrival,option.timeBasis==='airport-local',option.returnDurationMinutes,option.returnLayoverMinutes))return [];
      if(!inbound&&!option.returnSegments&&!result.inbound&&(f.returnDeparture||f.returnArrival))return [];
      const fares=option.fares.filter(fare=>{
        if(!fare.available)return false;
        if(f.product){
          const comparison={op:f.product.op,value:rank[f.product.value]};
          if(fare.tiers!==undefined){if(!fare.tiers.length||!fare.tiers.every(tier=>Object.hasOwn(rank,tier)&&compare(rank[tier],comparison)))return false;}
          else if(!fare.tier||!compare(rank[fare.tier],comparison))return false;
        }
        if(f.maxCash!==undefined){const n=perPerson(fare);if(n===undefined||fare.currency!==(f.currency??'USD')||n>f.maxCash)return false;}
        if(f.maxPoints!==undefined){const n=perPerson(fare,true);if(n===undefined||n>f.maxPoints)return false;}
        return true;
      });
      // A fare that was not read may match, so its flight stays, whatever the price limit: it says so below.
      const {faresNotRead,...rest}=option,wanted=f.product&&{op:f.product.op,value:rank[f.product.value]};
      const notRead=(faresNotRead??[]).filter(cell=>!wanted||cell.tiers.some(tiers=>tiers.length&&tiers.every(tier=>compare(rank[tier],wanted))));
      return fares.length||notRead.length?[{...rest,fares,...(notRead.length?{faresNotRead:notRead}:{})}]:[];
    });
    // Merge duplicate itineraries without discarding distinct fare products/prices.
    const unique=new Map<string,FlightOption>();
    for(const o of kept){const key=JSON.stringify([o.segments,o.returnSegments]);const prior=unique.get(key);if(!prior)unique.set(key,o);else{const seen=new Set(prior.fares.map(x=>JSON.stringify(x)));prior.fares.push(...o.fares.filter(x=>!seen.has(JSON.stringify(x))));if(o.faresNotRead){const known=new Set((prior.faresNotRead??[]).map(x=>JSON.stringify(x)));prior.faresNotRead=[...(prior.faresNotRead??[]),...o.faresNotRead.filter(x=>!known.has(JSON.stringify(x)))];}}}
    const out=[...unique.values()];
    const cashFares=out.flatMap(o=>o.fares).filter(fare=>perPerson(fare)!==undefined);
    const displayedAmountsOnly=!result.query.points&&!f.currency&&cashFares.length>0&&cashFares.every(fare=>!fare.currency);
    if(displayedAmountsOnly&&(f.sort??'price')==='price')provisionalPriceOrder=true;
    const price=(o:FlightOption)=>Math.min(...o.fares.filter(x=>!standardOrder||x.standard).map(x=>{
      if(!result.query.points&&!displayedAmountsOnly&&x.currency!==(f.currency??'USD'))return Infinity;
      return perPerson(x,result.query.points)??Infinity;
    }));
    const duration=(o:FlightOption)=>(result.query.outboundFlight?o.returnDurationMinutes:o.durationMinutes)??Infinity;
    const departure=(o:FlightOption)=>{
      const stamp=(result.query.outboundFlight?o.returnSegments?.[0]:o.segments[0])?.departure??'';
      // Expedia keeps the source's ISO text, with optional seconds and numeric offset.
      // Its leading date and minutes are the airport-local clock; nothing is converted.
      if(result.query.provider==='expedia'){const civil=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.exec(stamp)?.[0];return civil?Date.parse(civil+':00Z'):Infinity;}
      // UTC here is a civil-calendar sorting key, never an asserted flight offset.
      return o.timeBasis==='airport-local'?(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(stamp)?Date.parse(stamp+'Z'):Infinity):Date.parse(stamp);
    };
    // Flights known only by a fare that was not read come after every confirmed match, in any order.
    out.sort((a,b)=>{const fn=f.sort==='duration'?duration:f.sort==='departure'?departure:price;return Number(!a.fares.length)-Number(!b.fares.length)||(fn(a)-fn(b))||departure(a)-departure(b);});
    return out;
  };
  const outbound=filter(result.outbound),inbound=result.inbound?filter(result.inbound,true):undefined;
  const noMatch=result.query.provider==='expedia'?'No options Expedia returned match these local filters. This does not mean Expedia has no flights.':'No captured options match these local filters. This does not mean the airline has no flights.';
  const unread=[...outbound,...(inbound??[])].filter(o=>o.faresNotRead),cabins=[...new Set(unread.flatMap(o=>o.faresNotRead!.map(c=>c.cabin)))];
  const unreadNote=!unread.length?[]:[`${cabins.join(', ')} fares could not be read, or not all of them, on ${unread.length} flight${unread.length===1?'':'s'} (marked "not read"). That does not mean they are sold out or not offered; check them on ${result.query.provider[0]!.toUpperCase()+result.query.provider.slice(1)}'s site.${f.maxCash!==undefined||f.maxPoints!==undefined?' Their prices could not be checked against the price limit.':''}`];
  return {...result,outbound,inbound,displayLimit:f.limit??10,warnings:[...result.warnings,...unreadNote,...(provisionalPriceOrder?['Sorted by displayed per-person amounts; currency is unverified, so this price order is provisional.']:[]),...(standardOrder&&outbound.length?["Ordered by each flight's standard fare; lower Basic or Saver fares are listed with it."]:[]),...(!outbound.length?[noMatch]:[])]};
}
