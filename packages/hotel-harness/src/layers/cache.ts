import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Sessions } from '../session.js';
import type { HotelSource } from '../sources.js';
import type { LayerRequest } from './request.js';

/** Plan §1.4: the one cache. A saved output answers exactly the same request for 60 minutes from its
 * oldest observation; reads never renew it. */
export const layerCacheMs=60*60*1000;
export interface CacheEntry {request:LayerRequest;observedAt:string;result:unknown}
export const layerCacheFile=(sessions:Sessions,source:HotelSource,profile:string)=>path.join(sessions.directory(source,profile),'.hotel-cache','requests.json');
export class LayerCache {
 constructor(readonly file:string,private readonly now:()=>number=Date.now){}
 private fresh():CacheEntry[]{
  if(!fs.existsSync(this.file))return [];
  return (JSON.parse(fs.readFileSync(this.file,'utf8')).entries as CacheEntry[]).filter(entry=>this.now()-Date.parse(entry.observedAt)<layerCacheMs);
 }
 /** The newest fresh entry whose request matches. */
 find(match:(request:LayerRequest)=>boolean):CacheEntry|undefined {return this.fresh().filter(entry=>match(entry.request)).at(-1);}
 get(request:LayerRequest):CacheEntry|undefined {const key=JSON.stringify(request);return this.find(saved=>JSON.stringify(saved)===key);}
 put(entry:CacheEntry):void {
  const key=JSON.stringify(entry.request),entries=[...this.fresh().filter(saved=>JSON.stringify(saved.request)!==key),entry];
  fs.mkdirSync(path.dirname(this.file),{recursive:true,mode:0o700});
  const temporary=this.file+'.'+randomUUID();
  try{fs.writeFileSync(temporary,JSON.stringify({version:1,entries}),{flag:'wx',mode:0o600});fs.renameSync(temporary,this.file);}finally{fs.rmSync(temporary,{force:true});}
 }
}
