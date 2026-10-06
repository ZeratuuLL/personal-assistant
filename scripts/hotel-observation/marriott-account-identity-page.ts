export interface MarriottAccountIdentityPageResult {state:'ready'|'signed-out'|'access-denied'|'unavailable'|'context-changed';candidate:string|null}

export function validMarriottAccountIdentityPageResult(value:unknown):value is MarriottAccountIdentityPageResult {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const record=value as Record<string,unknown>;
 if(Object.keys(record).sort().join(',')!=='candidate,state'||!['ready','signed-out','access-denied','unavailable','context-changed'].includes(String(record.state)))return false;
 return record.state==='ready'?typeof record.candidate==='string'&&/^[a-f0-9]{64}$/.test(record.candidate):record.candidate===null;
}

// Serialized alone into one pinned, owned Marriott document. It makes only the
// three fixed same-origin reads required to prove an authenticated session both
// before and after userDetails. The raw member number and response bodies remain
// inside the page; only a salted digest can cross the extension boundary.
export async function marriottAccountIdentityPage(href:string,salt:string):Promise<MarriottAccountIdentityPageResult> {
 const empty=(state:MarriottAccountIdentityPageResult['state']):MarriottAccountIdentityPageResult=>({state,candidate:null});
 const pinned=()=>location.origin==='https://www.marriott.com'&&location.href===href;
 const sessionPath='/mi/phoenix-gateway/session',identityPath='/mi/phoenix-account-auth/v2/userDetails',maximumBytes=65536;
 type FixedResult={kind:'json';body:Record<string,unknown>}|{kind:'signed-out'|'access-denied'|'unavailable'};
 const read=async(path:string):Promise<FixedResult>=>{
  if(!pinned())return {kind:'unavailable'};
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
  try{
   const response=await fetch(path,{credentials:'include',redirect:'error',cache:'no-store',signal:controller.signal});
   if(!pinned()||response.url!==location.origin+path)return {kind:'unavailable'};
   if(response.status===401)return {kind:'signed-out'};
   if(response.status===403||response.status===429)return {kind:'access-denied'};
   const mime=(response.headers.get('content-type')??'').split(';',1)[0]!.trim().toLowerCase();
   if(response.status!==200||!(mime==='application/json'||mime.endsWith('+json')))return {kind:'unavailable'};
   const declared=response.headers.get('content-length');if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>maximumBytes))return {kind:'unavailable'};
   const bytes=new Uint8Array(await response.arrayBuffer());if(bytes.byteLength===0||bytes.byteLength>maximumBytes)return {kind:'unavailable'};
   let body:unknown;try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{return {kind:'unavailable'};}
   if(!body||typeof body!=='object'||Array.isArray(body))return {kind:'unavailable'};
   return {kind:'json',body:body as Record<string,unknown>};
  }catch{return {kind:'unavailable'};}finally{clearTimeout(timer);}
 };
 try{
  if(!pinned()||!/^[a-f0-9]{64}$/.test(salt))return empty('context-changed');
  const first=await read(sessionPath);if(!pinned())return empty('context-changed');
  if(first.kind!=='json')return empty(first.kind);
  if(first.body.authenticated===false)return empty('signed-out');if(first.body.authenticated!==true)return empty('unavailable');
  const identity=await read(identityPath);if(!pinned())return empty('context-changed');
  if(identity.kind!=='json')return empty(identity.kind);
  const member=identity.body.memberNumber;if(typeof member!=='string'||member.length===0||member.length>64||/[\x00-\x1f\x7f]/.test(member))return empty('unavailable');
  const second=await read(sessionPath);if(!pinned())return empty('context-changed');
  if(second.kind!=='json')return empty(second.kind);
  if(second.body.authenticated===false)return empty('signed-out');if(second.body.authenticated!==true)return empty('unavailable');
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(salt+'\0'+member));
  if(!pinned())return empty('context-changed');
  return {state:'ready',candidate:[...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('')};
 }catch{return empty('unavailable');}
}
