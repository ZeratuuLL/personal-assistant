import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Sessions } from '../session.js';
import type { HotelSource } from '../sources.js';
import type { LayerRequest } from './request.js';

/** Plan §1.4: the one cache. A saved output answers exactly the same request for 60 minutes from its
 * oldest observation; reads never renew it. */
export const layerCacheMs=60*60*1000;
/** The signed-out fallback: whether the saved prices were read with the requested profile proven signed in.
 * Part of every key: a signed-out entry never answers a signed-in request, nor the reverse. */
export type CacheState='signed_in'|'signed_out';
export interface CacheEntry {request:LayerRequest;state:CacheState;observedAt:string;result:unknown}
/** Version 2 keys every entry by its state; an earlier file is not read (its entries had none). */
const version=2;
/** A profile's signed-in results in its own directory; signed-out results (`profile` undefined) per source,
 * outside every saved-profile directory. */
export const layerCacheFile=(sessions:Sessions,source:HotelSource,profile:string|undefined)=>path.join(profile===undefined?sessions.signedOutDirectory(source,false):sessions.directory(source,profile),'.hotel-cache',...(source!=='expedia'&&sessions.target.kind==='joint'?['joint',sessions.target.extensionId]:[]),'requests.json');
/** One state's file. A signed-out file keys its requests without the profile: whichever request read
 * them signed out, the prices are a visitor's. */
export class LayerCache {
 constructor(readonly file:string,private readonly now:()=>number=Date.now,readonly state:CacheState='signed_in'){}
 private key(request:LayerRequest):LayerRequest {if(this.state==='signed_in')return request;const {profile:_profile,...rest}=request;return rest;}
 /** Every fresh entry of the file, of either state. */
 private all():CacheEntry[]{
  if(!fs.existsSync(this.file))return [];
  const saved=JSON.parse(fs.readFileSync(this.file,'utf8'));
  if(saved.version!==version)return [];
  return (saved.entries as CacheEntry[]).filter(entry=>this.now()-Date.parse(entry.observedAt)<layerCacheMs);
 }
 private fresh():CacheEntry[]{return this.all().filter(entry=>entry.state===this.state);}
 /** The newest fresh entry whose request matches. */
 find(match:(request:LayerRequest)=>boolean):CacheEntry|undefined {return this.fresh().filter(entry=>match(entry.request)).at(-1);}
 get(request:LayerRequest):CacheEntry|undefined {const key=JSON.stringify(this.key(request));return this.find(saved=>JSON.stringify(saved)===key);}
 put(entry:Omit<CacheEntry,'state'>):void {
  const saved:CacheEntry={...entry,request:this.key(entry.request),state:this.state},key=JSON.stringify(saved.request),entries=[...this.all().filter(other=>other.state!==this.state||JSON.stringify(other.request)!==key),saved];
  fs.mkdirSync(path.dirname(this.file),{recursive:true,mode:0o700});
  const temporary=this.file+'.'+randomUUID();
  try{fs.writeFileSync(temporary,JSON.stringify({version,entries}),{flag:'wx',mode:0o600});fs.renameSync(temporary,this.file);}finally{fs.rmSync(temporary,{force:true});}
 }
}
/** A section's caches. `own` answers its requests: the profile's signed-in file, or the signed-out file
 * when no profile was named. `signedOut` (a named profile only) keeps what a sign-in that did not
 * complete read signed out. Parent selections (a saved search for `open`, a saved hotel for `rooms`)
 * are found in either: across a state change only the selection carries over, the prices are re-read. */
export class LayerCaches {
 constructor(readonly own:LayerCache,readonly signedOut?:LayerCache){}
 get(request:LayerRequest):CacheEntry|undefined {return this.own.get(request);}
 find(match:(request:LayerRequest)=>boolean):CacheEntry|undefined {return this.own.find(match)??this.signedOut?.find(match);}
 parent(request:LayerRequest):CacheEntry|undefined {return this.own.get(request)??this.signedOut?.get(request);}
 /** The same state only: a verify read builds on these exact listed rates. */
 findSame(match:(request:LayerRequest)=>boolean):CacheEntry|undefined {return this.own.find(match);}
 put(entry:Omit<CacheEntry,'state'>,state:CacheState):void {(state===this.own.state?this.own:this.signedOut)?.put(entry);}
}
