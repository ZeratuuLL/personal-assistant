import {diagnosticStep} from './diagnostics.js';
import {flightOperationGuard} from './installation.js';
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import type {FlightSearch,SearchResult} from './types.js';
import {applyFilters,type Filters,type SearchOptions} from './filters.js';
import {captureScope,validCaptureScope,serializeCaptureScope,scopeCovers,type CaptureScope} from './capture-scope.js';
export const RETENTION_MS=7*24*60*60*1000;
// 6: Alaska Premium fares carry the Main tier and standard main fares are marked.
// 7: the pricing state is part of every key (signed-out spec): a signed-out capture never answers a
// signed-in request and the reverse. A signed-out capture belongs to no profile.
const VERSION=7;
export type CacheState='signed_in'|'signed_out';
export function cacheKey(q:FlightSearch,state:CacheState='signed_in'):string {
 return createHash('sha256').update(JSON.stringify([VERSION,state,q.provider,state==='signed_out'?'':q.profile,q.origin,q.destination,q.depart,q.returnDate??null,q.adults,q.children,q.points,q.outboundFlight??null,q.outboundFare??null])).digest('hex');
}
function cacheFilename(q:FlightSearch,state:CacheState,scope?:CaptureScope):string {
 return cacheKey(q,state)+(scope?'.'+createHash('sha256').update(serializeCaptureScope(scope)).digest('hex'):'')+'.json';
}
export class SearchCache {
 constructor(readonly directory:string,readonly now:()=>number=Date.now,readonly provenance:()=>string|undefined=()=>undefined,readonly state:CacheState='signed_in'){}
 expectedWriteProvenance:string|undefined;
 clear():void{fs.rmSync(this.directory,{recursive:true,force:true});}
 read(q:FlightSearch,filters?:Filters):SearchResult|undefined {
  const guard=flightOperationGuard();
  const provenance=this.provenance();if(!provenance)return;
  const required=captureScope(filters),prefix=cacheKey(q,this.state);let best:SearchResult|undefined,bestTime=-Infinity;
  let files:string[];try{if(fs.lstatSync(this.directory).isSymbolicLink())return;files=fs.readdirSync(this.directory);}catch{return;}
  for(const name of files){
   if(name!==prefix+'.json'&&!new RegExp('^'+prefix+'\\.[a-f0-9]{64}\\.json$').test(name))continue;
   const file=path.join(this.directory,name);
   try{
    const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>20_000_000)continue;
    const e=JSON.parse(fs.readFileSync(file,'utf8'));
    if(e.provenance!==provenance||e.version!==VERSION||e.state!==this.state||!e.result||cacheKey(e.result.query,this.state)!==prefix)continue;
    const r=e.result as SearchResult,scope=r.captureFilters;
    if(scope!==undefined&&!validCaptureScope(scope)||e.unfiltered!==(scope===undefined)||name!==cacheFilename(q,this.state,scope)||!scopeCovers(scope,required))continue;
    if(r.pricing_session!==undefined||r.pricing_note!==undefined||r.siteShowsSignedIn!==undefined||r.pricesNotRead!==undefined)continue;
    const stamp=Date.parse(r.searchedAt),age=this.now()-stamp;
    if(!Number.isFinite(age)||age<0||age>=RETENTION_MS){fs.unlinkSync(file);continue;}
    if(!['complete','initial-results','return-results'].includes(r.coverage??'')||!Array.isArray(r.outbound)||!Array.isArray(r.warnings)||r.displayLimit!==undefined||r.cache)continue;
    if(!r.outbound.every(o=>Array.isArray(o.segments)&&o.segments.length&&Array.isArray(o.fares)))continue;
    if(stamp>bestTime){best=r;bestTime=stamp;}
   }catch{/* A malformed or mismatched entry is a miss. */}
  }
  // A signed-out key has no profile: a hit names this request's profile, never the run that stored it.
  guard?.();return best?{...best,query:{...best.query,profile:q.profile},cache:{source:'cache',expiresAt:new Date(bestTime+RETENTION_MS).toISOString()}}:undefined;
 }
 write(result:SearchResult):void {
  const guard=flightOperationGuard();
  const provenance=this.provenance(),scope=result.captureFilters;
  if(!provenance||this.expectedWriteProvenance&&provenance!==this.expectedWriteProvenance)throw Error('Account cache provenance unavailable');
  if(result.cache||result.displayLimit!==undefined||!result.coverage||scope!==undefined&&!validCaptureScope(scope)||result.pricing_session!==undefined)throw Error('Only provider captures with valid coverage may be cached');
  fs.mkdirSync(this.directory,{recursive:true,mode:0o700});
  if(fs.lstatSync(this.directory).isSymbolicLink())throw Error('Invalid cache directory');fs.chmodSync(this.directory,0o700);
  const filename=path.join(this.directory,cacheFilename(result.query,this.state,scope)),temp=filename+'.'+randomUUID()+'.tmp';
  try{fs.writeFileSync(temp,JSON.stringify({version:VERSION,state:this.state,provenance,unfiltered:scope===undefined,result}),{mode:0o600,flag:'wx'});guard?.();fs.renameSync(temp,filename);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
  for(const name of fs.readdirSync(this.directory)){
   guard?.();
   if(!/^[a-f0-9]{64}(?:\.[a-f0-9]{64})?\.json$/.test(name))continue;
   const file=path.join(this.directory,name);
   try{const e=JSON.parse(fs.readFileSync(file,'utf8'));if(this.now()-Date.parse(e.result.searchedAt)>=RETENTION_MS)fs.unlinkSync(file);}catch{/* Read-time validation handles malformed entries. */}
  }
  guard?.();
 }
}
export async function cachedSearch(query:FlightSearch,options:SearchOptions,cache:SearchCache,fetch:(q:FlightSearch,capture?:CaptureScope)=>Promise<SearchResult>):Promise<SearchResult>{
 if(!options.refresh){const hit=cache.read(query,options.filters);if(hit){diagnosticStep('cache-hit');return applyFilters(hit,options.filters);}}
 diagnosticStep(options.refresh?'forced-refresh':'cache-miss');
 const result=await fetch(query,captureScope(options.filters));
 // Only what a run read is kept: prices that were not read are never cached, and a page sample's
 // marker describes that run's page only, so it is neither stored nor replayed.
 // A result with a fare that was not read is not kept either: the gap would be served for a week.
 if(result.pricesNotRead||[...result.outbound,...(result.inbound??[])].some(o=>o.faresNotRead))return {...applyFilters(result,options.filters),...(result.pricesNotRead?{}:{notSaved:true as const})};
 const {siteShowsSignedIn:_shown,...stored}=result;cache.write(stored);
 return applyFilters({...result,cache:{source:'live',expiresAt:new Date(Date.parse(result.searchedAt)+RETENTION_MS).toISOString()}},options.filters);
}
