import { diagnosticStep } from './diagnostics.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { FlightSearch, SearchResult } from './types.js';
import { applyFilters, type SearchOptions } from './filters.js';
export const RETENTION_MS=7*24*60*60*1000;
const VERSION=3;
// Local filter/sort/limit settings never constrain the upstream query or enter the key.
export function cacheKey(q:FlightSearch):string {
  return createHash('sha256').update(JSON.stringify([VERSION,q.provider,q.profile,q.origin,q.destination,q.depart,q.returnDate??null,q.adults,q.children,q.points,q.outboundFlight??null,q.outboundFare??null])).digest('hex');
}
export class SearchCache {
  constructor(readonly directory:string,readonly now:()=>number=Date.now){}
  read(q:FlightSearch):SearchResult|undefined {
    const filename=path.join(this.directory,cacheKey(q)+'.json');
    try {
      const stat=fs.lstatSync(filename);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>20_000_000)return;
      const e=JSON.parse(fs.readFileSync(filename,'utf8'));
      if(e.version!==VERSION||e.unfiltered!==true||!e.result||cacheKey(e.result.query)!==cacheKey(q))return;
      const r=e.result as SearchResult;const age=this.now()-Date.parse(r.searchedAt);
      if(!Number.isFinite(age)||age<0||age>=RETENTION_MS){fs.unlinkSync(filename);return;}
      if(!['complete','initial-results','return-results'].includes(r.coverage??'')||!Array.isArray(r.outbound)||!Array.isArray(r.warnings))return;
      if(!r.outbound.every(o=>Array.isArray(o.segments)&&o.segments.length&&Array.isArray(o.fares)))return;
      return {...r,cache:{source:'cache',expiresAt:new Date(Date.parse(r.searchedAt)+RETENTION_MS).toISOString()}};
    }catch{return;}
  }
  write(result:SearchResult):void {
    if(result.cache||result.displayLimit!==undefined||!result.coverage)throw Error('Only unfiltered provider results may be cached');
    fs.mkdirSync(this.directory,{recursive:true,mode:0o700});
    if(fs.lstatSync(this.directory).isSymbolicLink())throw Error('Invalid cache directory');
    fs.chmodSync(this.directory,0o700);
    const filename=path.join(this.directory,cacheKey(result.query)+'.json');
    const temp=filename+'.'+randomUUID()+'.tmp';
    try{fs.writeFileSync(temp,JSON.stringify({version:VERSION,unfiltered:true,result}),{mode:0o600,flag:'wx'});fs.renameSync(temp,filename);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
    // Retention is enforced at read time and old entries are pruned on writes.
    for(const name of fs.readdirSync(this.directory)){
      if(!/^[a-f0-9]{64}\.json$/.test(name))continue;
      const file=path.join(this.directory,name);
      try{const e=JSON.parse(fs.readFileSync(file,'utf8'));if(this.now()-Date.parse(e.result.searchedAt)>=RETENTION_MS)fs.unlinkSync(file);}catch{/* A malformed entry is treated as a miss when read. */}
    }
  }
}
export async function cachedSearch(query:FlightSearch,options:SearchOptions,cache:SearchCache,fetch:(q:FlightSearch)=>Promise<SearchResult>):Promise<SearchResult>{
  if(!options.refresh){const hit=cache.read(query);if(hit){diagnosticStep("cache-hit");return applyFilters(hit,options.filters);}}
  // A failed forced refresh never falls back silently to an old entry.
  diagnosticStep(options.refresh?"forced-refresh":"cache-miss");
  const result=await fetch(query);cache.write(result);
  return applyFilters({...result,cache:{source:'live',expiresAt:new Date(Date.parse(result.searchedAt)+RETENTION_MS).toISOString()}},options.filters);
}
