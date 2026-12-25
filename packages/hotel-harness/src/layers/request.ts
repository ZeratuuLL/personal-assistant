import { maxPageTimeoutS } from '../connector/page-budget.js';
import { visitorValue } from '../../../flight-harness/src/default-profile.js';
import { HotelError } from '../errors.js';
import { boundedInteger,comparisonTargets,expandStays,parseMaxDistance,parsePayments,validateNames } from '../request.js';
import { hotelCapabilities,type HotelSource } from '../sources.js';
import type { PaymentKind,StaySelection } from '../types.js';

export type LayerCommand='search'|'open'|'rooms'|'points';
/** Requested: `profile` absent means none was named; `visitor` asks for a visitor's read. As dispatch
 * settles it, `profile` is the account the source is read with, and absent means signed out. */
export type LayerTarget={source:HotelSource;profile?:string;visitor?:true};
export const targetOf=({source,profile,visitor}:LayerTarget):LayerTarget=>({source,...profile===undefined?{}:{profile},...visitor?{visitor}:{}});
/** The concrete query `search` prints (defaults and filters filled in) and `open`/`rooms` take back as `--query`. */
export interface LayerQuery {destination:string;checkIn:string;checkOut:string;adults:number;currency:string;payments:PaymentKind[];maxDistance?:number;distanceUnit?:'mi'|'km';name?:string;brand?:string}
export interface HotelEntry {source:HotelSource;hotel:string}
export interface RoomEntry {source:HotelSource;hotel:string;room:string;verify?:string[]}
/** One provider's part of a command: the complete normalized request, which is also its cache key. */
export interface LayerRequest {command:Exclude<LayerCommand,'points'>;source:HotelSource;profile?:string;query:LayerQuery;payments:PaymentKind[];hotels?:string[];rooms?:{hotel:string;room:string;verify:string[]}[]}
/** Everything a command names, validated; names are resolved later against saved results. */
/** `pageTimeout`: the command's page step in seconds (`--page-timeout`, default 20); never part of a cache key. */
export interface LayerArgs {command:LayerCommand;targets:LayerTarget[];queries:LayerQuery[];hotels?:HotelEntry[];rooms?:RoomEntry[];refresh?:boolean;pageTimeout?:number}

const queryKeys=['destination','checkIn','checkOut','adults','currency','payments','maxDistance','distanceUnit','name','brand'];
const record=(value:unknown):value is Record<string,any>=>!!value&&typeof value==='object'&&!Array.isArray(value);
/** Validated, in one key order, so equal queries are equal JSON. */
function concreteQuery(value:Record<string,any>):LayerQuery {
 const {destination,checkIn,checkOut,adults,currency,payments,maxDistance,distanceUnit,name,brand}=value;
 if(typeof destination!=='string'||!destination.trim()||destination.length>75||/[\x00-\x1f\x7f]/.test(destination)||typeof currency!=='string'||!/^[A-Z]{3}$/.test(currency))throw new HotelError('INVALID_SEARCH');
 expandStays({checkIn,checkOut});
 if(checkIn<new Date().toISOString().slice(0,10))throw new HotelError('INVALID_SEARCH');
 if(adults===undefined)throw new HotelError('INVALID_OCCUPANCY');
 parseMaxDistance(maxDistance===undefined?undefined:String(maxDistance),distanceUnit);
 validateNames({name,brand});
 if(!Array.isArray(payments))throw new HotelError('INVALID_PAYMENT');
 const query:LayerQuery={destination,checkIn,checkOut,adults:boundedInteger(String(adults),1,3,'INVALID_OCCUPANCY'),currency,payments:parsePayments(payments.join(','))};
 if(maxDistance!==undefined)Object.assign(query,{maxDistance:Number(maxDistance),distanceUnit});
 if(name!==undefined)query.name=name;
 if(brand!==undefined)query.brand=brand;
 return query;
}
/** `search` flags → one concrete query per stay; flexible dates expand to one per arrival date. */
export function searchQueries(flags:{destination?:string;adults?:string;currency?:string;payments?:string;maxDistance?:string;distanceUnit?:string;name?:string;brand?:string}&StaySelection):LayerQuery[]{
 const {destination,adults,currency='USD',payments,maxDistance,distanceUnit,name,brand,...stays}=flags;
 return expandStays(stays).map(stay=>concreteQuery({destination,...stay,adults,currency,payments:parsePayments(payments),maxDistance,distanceUnit,name,brand}));
}
export function parseQuery(text:string|undefined):LayerQuery {
 const value=json(text);
 if(!record(value)||Object.keys(value).some(key=>!queryKeys.includes(key)))throw new HotelError('INVALID_SEARCH');
 return concreteQuery(value);
}
function json(text:string|undefined):unknown {
 if(text===undefined)throw new HotelError('INVALID_INPUT');
 try{return JSON.parse(text);}catch{throw new HotelError('INVALID_INPUT');}
}
/** `--hotels`/`--rooms`: every entry names one of the command's providers, and every provider that has
 * the command has an entry. A provider without it needs none: its section reports that it has no such
 * command, and the others run. */
function entries<T extends HotelEntry>(command:LayerCommand,text:string|undefined,targets:LayerTarget[],keys:string[],valid:(entry:Record<string,any>)=>boolean):T[]{
 const value=json(text);
 const name=(item:unknown)=>typeof item==='string'&&!!item.trim();
 if(!Array.isArray(value)||value.some(entry=>!record(entry)||Object.keys(entry).some(key=>!keys.includes(key))||!targets.some(target=>target.source===entry.source)||!name(entry.hotel)||!valid(entry))||targets.some(target=>hotelCapabilities[target.source].views.includes(command)&&!value.some(entry=>entry.source===target.source)))throw new HotelError('INVALID_INPUT');
 return value as T[];
}
export const hotelEntries=(text:string|undefined,targets:LayerTarget[])=>entries<HotelEntry>('open',text,targets,['source','hotel'],()=>true);
export const roomEntries=(text:string|undefined,targets:LayerTarget[])=>entries<RoomEntry>('rooms',text,targets,['source','hotel','room','verify'],entry=>typeof entry.room==='string'&&!!entry.room.trim()&&(entry.verify===undefined||Array.isArray(entry.verify)&&entry.verify.length>0&&entry.verify.every((label:unknown)=>typeof label==='string'&&!!label.trim())));
/** The query's payments this provider supports (`cash_points` is IHG/Hilton only). */
export const providerPayments=(source:HotelSource,query:LayerQuery):PaymentKind[]=>query.payments.filter(kind=>hotelCapabilities[source].payments.includes(kind));

const commonFlags=['source','profile','json','refresh','page-timeout'];
const commandFlags:Record<LayerCommand,string[]>={search:['destination','check-in','check-out','arrival-from','arrival-through','nights','weekdays-only','adults','currency','payments','max-distance','distance-unit','name','brand'],open:['query','hotels'],rooms:['query','rooms'],points:[]};
/** `search|open|rooms|points` flags (parsed, `--source`/`--profile` repeated) → validated arguments. */
export function layerArgs(command:string,flags:Record<string,any>):LayerArgs {
 if(!Object.hasOwn(commandFlags,command)||Object.keys(flags).some(flag=>!commonFlags.includes(flag)&&!commandFlags[command as LayerCommand].includes(flag)))throw new HotelError('INVALID_INPUT');
 const level=command as LayerCommand,targets=comparisonTargets(flags.source??[],flags.profile??[]);
 const queries=level==='search'?searchQueries({destination:flags.destination,adults:flags.adults,currency:flags.currency,payments:flags.payments,maxDistance:flags['max-distance'],distanceUnit:flags['distance-unit'],name:flags.name,brand:flags.brand,
  checkIn:flags['check-in'],checkOut:flags['check-out'],arrivalFrom:flags['arrival-from'],arrivalThrough:flags['arrival-through'],nights:flags.nights===undefined?undefined:boundedInteger(flags.nights,1,365),weekdaysOnly:flags['weekdays-only']}):level==='points'?[]:[parseQuery(flags.query)];
 return {command:level,targets,queries,hotels:level==='open'?hotelEntries(flags.hotels,targets):undefined,rooms:level==='rooms'?roomEntries(flags.rooms,targets):undefined,refresh:flags.refresh,...flags['page-timeout']===undefined?{}:{pageTimeout:boundedInteger(flags['page-timeout'],1,maxPageTimeoutS,'INVALID_INPUT')}};
}

const shell=(text:string)=>`'${text.replaceAll("'",`'\\''`)}'`;
// A target with neither a profile nor `visitor` prints none; in a list that names one for another source it prints an empty one, so the pairs stay aligned.
const targetFlags=(targets:LayerTarget[])=>{const values=targets.map(target=>target.visitor?visitorValue:target.profile),named=values.some(value=>value!==undefined);return targets.map((target,i)=>`--source ${target.source}${values[i]!==undefined?` --profile ${values[i]}`:named?` --profile ''`:''}`).join(' ');};
/** The exact command line for a level, as `Next:` lines and `*_FIRST` errors print it. */
export function commandLine(command:LayerCommand,targets:LayerTarget[],rest:{query?:LayerQuery;hotels?:HotelEntry[];rooms?:RoomEntry[];pageTimeout?:number}={}):string {
 const parts=[`npm run hotel -- ${command}`,targetFlags(targets),...rest.pageTimeout?[`--page-timeout ${rest.pageTimeout}`]:[]];
 const query=rest.query;
 if(command==='search'&&query){
  parts.push(`--destination ${shell(query.destination)} --check-in ${query.checkIn} --check-out ${query.checkOut} --adults ${query.adults} --currency ${query.currency} --payments ${query.payments.join(',')}`);
  if(query.maxDistance!==undefined)parts.push(`--max-distance ${query.maxDistance} --distance-unit ${query.distanceUnit}`);
  if(query.name!==undefined)parts.push(`--name ${shell(query.name)}`);
  if(query.brand!==undefined)parts.push(`--brand ${shell(query.brand)}`);
 }else if(query)parts.push(`--query ${shell(JSON.stringify(query))}`);
 if(rest.hotels)parts.push(`--hotels ${shell(JSON.stringify(rest.hotels))}`);
 if(rest.rooms)parts.push(`--rooms ${shell(JSON.stringify(rest.rooms))}`);
 return parts.join(' ');
}
