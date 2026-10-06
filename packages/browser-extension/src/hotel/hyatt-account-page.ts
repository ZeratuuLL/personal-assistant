// Finite reasons for a non-recognized (`context-changed`) account document.
// Diagnostics only. The DOM-label reasons before `profile-*` are kept for older
// recorded stages; the v8 member-profile reader emits only `pin-invalid`,
// `traversal-limit`, `identity-read-failed` and the `profile-*` reasons.
export const hyattAccountPageReasons=['pin-invalid','traversal-limit','account-controls-missing','account-signin-unanchored','account-state-conflict','account-banner-signin-ambiguous','account-banner-signin-disabled','account-menu-collapsed','account-menu-expanded','account-menu-ambiguous','account-menu-disabled','identity-label-ambiguous','identity-value-invalid','identity-read-failed',
 'profile-request-failed','profile-timeout','profile-http-4xx','profile-http-5xx','profile-http-other','profile-redirected','profile-not-json','profile-too-large','profile-shape-invalid','profile-identity-missing','profile-identity-invalid','profile-identity-conflict','profile-route-conflict',
 // v9: the former `profile-not-json` split into fixed response-shape reasons.
 // `profile-html-*` names only a fixed response heading class; it is evidence
 // about the response, never a challenge, denial, sign-in state or cause.
 'profile-mime-missing','profile-mime-html','profile-mime-other','profile-body-missing','profile-body-empty','profile-utf8-invalid','profile-json-invalid','profile-html-challenge','profile-html-denied',
 // v10: an untyped response whose strict JSON is `profile:null` (unconfirmed negative).
 'profile-mime-missing-null',
 // v12: HTTP 429 split from `profile-http-4xx`.
 'profile-http-429'] as const;
export type HyattAccountPageReason=typeof hyattAccountPageReasons[number];
export interface HyattAccountPageResult {state:'ready'|'signed-out'|'challenge'|'access-denied'|'context-changed';candidates:string[];reason?:HyattAccountPageReason}
// Fixed account-check stages for each reason; a missing reason keeps the
// original `account-document-unrecognized`. Not serialized into the page.
const reasonStages={'pin-invalid':'account-pin-invalid','traversal-limit':'account-traversal-limit','account-controls-missing':'account-controls-missing','account-signin-unanchored':'account-signin-unanchored','account-state-conflict':'account-state-conflict','account-banner-signin-ambiguous':'account-banner-signin-ambiguous','account-banner-signin-disabled':'account-banner-signin-disabled','account-menu-collapsed':'account-menu-collapsed','account-menu-expanded':'account-menu-expanded','account-menu-ambiguous':'account-menu-ambiguous','account-menu-disabled':'account-menu-disabled','identity-label-ambiguous':'account-identity-label-ambiguous','identity-value-invalid':'account-identity-value-invalid','identity-read-failed':'account-identity-read-failed',
 'profile-request-failed':'account-profile-request-failed','profile-timeout':'account-profile-timeout','profile-http-4xx':'account-profile-http-4xx','profile-http-5xx':'account-profile-http-5xx','profile-http-other':'account-profile-http-other','profile-redirected':'account-profile-redirected','profile-not-json':'account-profile-not-json','profile-too-large':'account-profile-too-large','profile-shape-invalid':'account-profile-shape-invalid','profile-identity-missing':'account-profile-identity-missing','profile-identity-invalid':'account-profile-identity-invalid','profile-identity-conflict':'account-profile-identity-conflict','profile-route-conflict':'account-profile-route-conflict',
 'profile-mime-missing':'account-profile-mime-missing','profile-mime-html':'account-profile-mime-html','profile-mime-other':'account-profile-mime-other','profile-body-missing':'account-profile-body-missing','profile-body-empty':'account-profile-body-empty','profile-utf8-invalid':'account-profile-utf8-invalid','profile-json-invalid':'account-profile-json-invalid','profile-html-challenge':'account-profile-html-challenge','profile-html-denied':'account-profile-html-denied','profile-mime-missing-null':'account-profile-mime-missing-null','profile-http-429':'account-profile-http-429'} as const;
export const hyattAccountReasonStages=Object.values(reasonStages);
export function hyattAccountReasonStage(reason:HyattAccountPageReason|undefined):string {
 return reason?reasonStages[reason]:'account-document-unrecognized';
}
// v12 request discipline for one pinned document, shared by the account check and
// `inspectHyatt`. Every member-profile read is one GET:
// - `stop`: an explicit HTTP refusal or a definite response; no further GET.
// - `once`: a response anomaly; at most one more GET, at least 3 s later.
// - `retry`: no GET was made or the document is still moving; unchanged.
// None of these is signed-out, a credential failure or a reason to fall back.
export type HyattAccountReasonRetry='stop'|'once'|'retry';
const reasonRetry:Record<HyattAccountPageReason,HyattAccountReasonRetry>={
 'pin-invalid':'retry','traversal-limit':'retry','account-controls-missing':'retry','account-signin-unanchored':'retry','account-state-conflict':'retry','account-banner-signin-ambiguous':'retry','account-banner-signin-disabled':'retry','account-menu-collapsed':'retry','account-menu-expanded':'retry','account-menu-ambiguous':'retry','account-menu-disabled':'retry','identity-label-ambiguous':'retry','identity-value-invalid':'retry','identity-read-failed':'retry',
 'profile-http-4xx':'stop','profile-http-429':'stop','profile-http-5xx':'stop','profile-http-other':'stop','profile-redirected':'stop','profile-too-large':'stop','profile-identity-missing':'stop','profile-identity-invalid':'stop','profile-identity-conflict':'stop','profile-route-conflict':'stop','profile-html-denied':'stop','profile-html-challenge':'stop',
 'profile-request-failed':'once','profile-timeout':'once','profile-not-json':'once','profile-shape-invalid':'once','profile-mime-missing':'once','profile-mime-html':'once','profile-mime-other':'once','profile-body-missing':'once','profile-body-empty':'once','profile-utf8-invalid':'once','profile-json-invalid':'once','profile-mime-missing-null':'once',
};
export function hyattAccountReasonRetry(reason:HyattAccountPageReason|undefined):HyattAccountReasonRetry {
 return reason?reasonRetry[reason]:'retry';
}
export const hyattAccountAnomalyDelayMs=3000;

export function validHyattAccountPageResult(value:unknown):value is HyattAccountPageResult {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const record=value as Record<string,unknown>,reason=Object.hasOwn(record,'reason');
 if(Object.keys(record).sort().join(',')!==(reason?'candidates,reason,state':'candidates,state')||!['ready','signed-out','challenge','access-denied','context-changed'].includes(String(record.state))||!Array.isArray(record.candidates)||record.candidates.length>8||record.candidates.some(candidate=>typeof candidate!=='string'||!/^[a-f0-9]{64}$/.test(candidate))||new Set(record.candidates).size!==record.candidates.length)return false;
 // A reason is only valid on context-changed and only from the fixed enum.
 if(reason&&(record.state!=='context-changed'||!hyattAccountPageReasons.includes(record.reason as HyattAccountPageReason)))return false;
 return record.state==='ready'||record.candidates.length===0;
}

// v8 member-profile reader, serialized alone into one pinned, owned Hyatt
// document: the account overview (`route` 'account') or the exact sign-in route
// the overview redirects to ('sign-in'). After the existing challenge/denial
// notice checks it makes one GET of the site's own read-only profile endpoint
// (no cache, same-origin credentials, no redirects) and reads at most 256 KiB
// within one 5 s deadline that also covers streaming, parsing and hashing.
// - `profile: null` (own key) is signed-out;
// - a valid `profile.full.accountNumber` is one salted digest on the overview
//   route only; on the sign-in route it is a route conflict;
// - an absent `profile` key, an `error`/`errors` key (even beside `profile`) or
//   any other shape is shape-invalid;
// - HTTP errors and non-`application/json` media types are finite reasons, never
//   signed-out or access-denied;
// - anything resolved after the deadline is a timeout, checked again before any
//   signed-out or ready answer.
// `profile.extended.loyaltyAccountNumber`, when present, and every present
// member-card/ecom-header props script (at most 8) must equal the account number.
// The reader refuses any `href` other than the exact route it is told it is on.
// The body and raw identifier never leave this function.
// Since account v11 it runs in the page's MAIN world, so its GET goes through the
// site's ordinary fetch context; it adds no header beyond its existing `Accept`
// and touches no site or security script. Trust: page script can observe or replace the globals it uses
// (`fetch`, `crypto.subtle`, `TextDecoder`) and see the salt, so the result is
// only as trustworthy as the owned Hyatt document, which already holds the
// session. The salt is a per-binding random value, never a secret; the proof
// still needs the exact salted digest, and every document pin around this read
// stays an independent ISOLATED read of the same exact document.
export async function hyattAccountPage(href:string,salt:string,route:'account'|'sign-in'):Promise<HyattAccountPageResult> {
 const endpoint='https://www.hyatt.com/profile/api/member/profile',deadline=Date.now()+5000,limit=262144;
 // The only two documents this reader may run in (repeated literally: serialized).
 const routes={account:'https://www.hyatt.com/profile/en-US/account-overview','sign-in':'https://www.hyatt.com/en-US/member/sign-in?returnUrl=https%3A%2F%2Fwww.hyatt.com%2Fprofile%2Fen-US%2Faccount-overview'};
 const empty=(state:HyattAccountPageResult['state']):HyattAccountPageResult=>({state,candidates:[]});
 const changed=(reason:HyattAccountPageReason):HyattAccountPageResult=>({state:'context-changed',candidates:[],reason});
 const pinned=()=>location.origin==='https://www.hyatt.com'&&location.href===href;
 const visible=(element:Element)=>element.isConnected&&element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden';
 const normalize=(value:string)=>value.replace(/\s+/g,' ').trim();
 const own=(value:object,key:string)=>Object.prototype.hasOwnProperty.call(value,key);
 const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
 const expired={};const controller=new AbortController();let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
 const late=()=>Date.now()>=deadline;
 // Every await is bounded by the one deadline; a value that arrives after it
 // (before an overdue timer fires) is still a timeout.
 const within=<T>(operation:Promise<T>)=>new Promise<T>((resolve,reject)=>{
  const ms=deadline-Date.now();if(ms<=0){reject(expired);return;}
  const timer=setTimeout(()=>reject(expired),ms);operation.then(value=>{clearTimeout(timer);if(late())reject(expired);else resolve(value);},error=>{clearTimeout(timer);reject(late()?expired:error);});
 });
 try{
  if(route!=='account'&&route!=='sign-in'||href!==routes[route]||!pinned()||!/^[a-f0-9]{64}$/.test(salt))return changed('pin-invalid');
  const roots:(Document|ShadowRoot)[]=[document];let nodes=0;
  for(let index=0;index<roots.length;index++){
   if(roots.length>128)return changed('traversal-limit');
   for(const element of roots[index]!.querySelectorAll('*')){
    if(++nodes>24000)return changed('traversal-limit');
    if(element.shadowRoot)roots.push(element.shadowRoot);
   }
  }
  const query=(selector:string):Element[]=>roots.flatMap(root=>[...root.querySelectorAll(selector)]);
  const notices=query('h1,h2,[role="alert"]').filter(visible).map(element=>normalize(element.textContent??''));
  if(notices.some(value=>/^(?:Access Denied|Forbidden|Request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i.test(value)))return empty('access-denied');
  if(query('input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]').some(visible)||notices.some(value=>/^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are human)(?:[.!:]|$)/i.test(value)))return empty('challenge');
  let response:Response;
  try{response=await within(fetch(endpoint,{method:'GET',headers:{Accept:'application/json'},credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal}));}
  catch(error){return changed(error===expired?'profile-timeout':'profile-request-failed');}
  if(!pinned())return changed('pin-invalid');
  if(response.redirected||response.url!==endpoint)return changed('profile-redirected');
  if(response.status!==200)return changed(response.status===429?'profile-http-429':response.status>=400&&response.status<500?'profile-http-4xx':response.status>=500&&response.status<600?'profile-http-5xx':'profile-http-other');
  // Media type: exact JSON is read as the profile; HTML is read (same limits) only
  // to classify a fixed response heading; any other explicit type is not read.
  // A missing type (v10) is read under the same strict checks: only a body that
  // passes them can yield the account digest, and its `profile:null` is never
  // signed-out (`profile-mime-missing-null`).
  const declared=response.headers.get('content-type'),essence=(declared??'').split(';')[0]!.trim().toLowerCase();
  const untyped=!essence;
  const html=essence==='text/html'||essence==='application/xhtml+xml';
  if(!untyped&&essence!=='application/json'&&!html)return changed('profile-mime-other');
  if(!response.body)return changed('profile-body-missing');
  reader=response.body.getReader();const chunks:Uint8Array[]=[];let total=0;
  for(;;){
   const part=await within(reader.read());if(part.done)break;
   total+=part.value.byteLength;if(total>limit)return changed('profile-too-large');chunks.push(part.value);
  }
  reader=undefined;
  if(total===0)return changed('profile-body-empty');
  const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  let text:string;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{return changed('profile-utf8-invalid');}
  if(late())return changed('profile-timeout');
  if(html){
   // Detached template contents remain inert and are never inserted, so only the fixed
   // h1/h2/role=alert heading text is matched (no visibility test). Nothing from
   // it is returned; it is never a challenge, denial or sign-in state.
   let headings:string[]=[];
   try{const template=document.createElement('template');template.innerHTML=text;headings=[...template.content.querySelectorAll('h1,h2,[role="alert"]')].slice(0,64).map(element=>normalize(element.textContent??''));}catch{return changed('profile-mime-html');}
   if(late())return changed('profile-timeout');
   if(headings.some(value=>/^(?:Access Denied|Forbidden|Request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i.test(value)))return changed('profile-html-denied');
   if(headings.some(value=>/^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are human)(?:[.!:]|$)/i.test(value)))return changed('profile-html-challenge');
   return changed('profile-mime-html');
  }
  let body:unknown;try{body=JSON.parse(text);}catch{return changed('profile-json-invalid');}
  if(late())return changed('profile-timeout');
  // An error envelope is never classified, even beside a profile key.
  if(!record(body)||!own(body,'profile')||own(body,'error')||own(body,'errors'))return changed('profile-shape-invalid');
  const profile=body.profile;
  if(profile===null)return late()?changed('profile-timeout'):!pinned()?changed('pin-invalid'):untyped?changed('profile-mime-missing-null'):empty('signed-out');
  if(!record(profile)||!own(profile,'full')||!record(profile.full))return changed('profile-shape-invalid');
  const full=profile.full,raw=own(full,'accountNumber')?full.accountNumber:undefined;
  // A profile without an account number (the site's "Semi" sign-in) is never proof.
  if(raw===undefined||raw===null||raw==='')return changed('profile-identity-missing');
  if(typeof raw!=='string')return changed('profile-identity-invalid');
  const value=normalize(raw);if(!/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(value))return changed('profile-identity-invalid');
  if(route!=='account')return changed('profile-route-conflict');
  if(own(profile,'extended')&&profile.extended!==null&&profile.extended!==undefined){
   const extended=profile.extended;if(!record(extended))return changed('profile-shape-invalid');
   const other=own(extended,'loyaltyAccountNumber')?extended.loyaltyAccountNumber:undefined;
   if(other!==undefined&&other!==null&&(typeof other!=='string'||normalize(other)!==value))return changed('profile-identity-conflict');
  }
  // Cross-check against the page's own rendered member props. Absence is fine:
  // they render only after the layout's own profile load. Every present props
  // script must carry the same account as `auth.profile.goldpassportId`; a
  // malformed, oversized or differing script, or more than 8, is a conflict.
  const props=[...document.querySelectorAll('[data-bookends="member-card"]>script[type="text/props"],[data-bookends="ecom-header"]>script[type="text/props"]')];
  if(props.length>8)return changed('profile-identity-conflict');
  for(const script of props){
   const text=script.textContent??'';if(text.length>65536)return changed('profile-identity-conflict');
   let parsed:unknown;try{parsed=JSON.parse(text);}catch{return changed('profile-identity-conflict');}
   const auth=record(parsed)?parsed.auth:undefined,member=record(auth)?auth.profile:undefined,id=record(member)?member.goldpassportId:undefined;
   if(typeof id!=='string'||normalize(id)!==value)return changed('profile-identity-conflict');
  }
  if(!pinned())return changed('pin-invalid');
  const hashed=await within(crypto.subtle.digest('SHA-256',new TextEncoder().encode(salt+'\0'+value)));
  const digest=[...new Uint8Array(hashed)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  if(late())return changed('profile-timeout');
  return pinned()?{state:'ready',candidates:[digest]}:changed('pin-invalid');
 }catch(error){return changed(error===expired?'profile-timeout':'identity-read-failed');}
 finally{
  controller.abort();
  if(reader){try{void reader.cancel().catch(()=>{});}catch{}}
 }
}
