import type {Page} from 'playwright-core';
import {FlightError} from '../errors.js';

// Fixed server contract, independent of cookies or personalized DOM strings.
// Raw account identity is private runtime data; callers only report match/failure.
export function parseAlaskaIdentity(text:string):string|null {
  try {
    if(text.length>2_000_000)throw Error();
    const data:unknown=JSON.parse(text.split('\n')[0]!);
    if(!data||typeof data!=='object'||!('nodes' in data)||!Array.isArray(data.nodes))throw Error();
    const tables=data.nodes.map(n=>n?.data).filter(t=>Array.isArray(t)&&t[0]&&typeof t[0]==='object'&&Object.hasOwn(t[0],'user'));
    if(tables.length!==1)throw Error();
    const table=tables[0] as unknown[];
    const read=(ref:unknown):unknown=>{
      if(!Number.isInteger(ref)||typeof ref!=='number'||ref<0||ref>=table.length)throw Error();
      return table[ref];
    };
    const user=read((table[0] as {user:unknown}).user);
    if(user===null)return null;
    if(!user||typeof user!=='object'||Array.isArray(user)||!('personId' in user))throw Error();
    const id=read(user.personId);
    if(typeof id!=='string'||!id.trim()||id.length>256)throw Error();
    return id;
  } catch {throw new FlightError('SITE_CHANGED');}
}
export async function readAlaskaIdentity(page:Page):Promise<string|null> {
  if(new URL(page.url()).origin!=='https://www.alaskaair.com')throw new FlightError('SITE_CHANGED');
  const response=await page.evaluate(async()=>{
    const res=await fetch('/search/__data.json',{credentials:'include',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15_000)});
    if(res.status!==200)return {status:res.status,text:''};
    const text=await res.text();
    return {status:res.status,text:text.length<=2_000_000?text:''};
  }).catch(()=>{throw new FlightError('NETWORK_ERROR');});
  if(response.status===429)throw new FlightError('RATE_LIMITED');
  if(response.status===403)throw new FlightError('AUTH_INTERACTION_REQUIRED');
  if(response.status===444||response.status>=500)throw new FlightError('NETWORK_ERROR');
  if(response.status!==200)throw new FlightError('UNEXPECTED_RESPONSE');
  return parseAlaskaIdentity(response.text);
}
