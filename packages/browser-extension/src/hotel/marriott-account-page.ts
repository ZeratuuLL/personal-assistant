// `timeout`: the caller's page budget ran out before the fixed reads finished.
// A signed-out result also names which fixed read produced it (diagnostic only;
// every one of these remains signed-out exactly as before).
export const marriottSignedOutReasons=['session-1-false','session-1-401','identity-401','session-2-false','session-2-401'] as const;
export type MarriottSignedOutReason=typeof marriottSignedOutReasons[number];
// v8: an `unavailable` result also names the fixed read in progress and one fixed
// failure class (diagnostic only; it stays unavailable exactly as before). No
// value, URL, header, identifier or body is carried.
export const marriottUnavailableReads=['session-1','identity','session-2','digest'] as const;
// v10 adds the consumerID identity checks; `member-number` stays valid for older
// receipts but is no longer produced.
export const marriottUnavailableFailures=['pin','response-url','http-4xx','http-5xx','http-other','mime','body-absent','declared-length','oversize','body-empty','json','shape','fetch-timeout','fetch-failed','authenticated-field','member-number','exception',
 'consumer-id','consumer-conflict','consumer-changed','identity-status','mem-state-unauthenticated'] as const;
export type MarriottUnavailableRead=typeof marriottUnavailableReads[number];
export type MarriottUnavailableFailure=typeof marriottUnavailableFailures[number];
// v9: the detail also carries the finite shape of the JSON bodies already read
// before the failure (`unobserved` for a read not reached or not JSON). The
// session classes follow the site's own session-data paths
// (`cacheData.data`/`data` `consumerID` and `AriesCommon.memState`); the identity
// class follows the site's own `status` check. No value, key name or length.
export const marriottConsumerClasses=['absent','null','empty','string','number','other'] as const;
// The site's own memState values (`authenticated`, REMEMBERED_STATE, UNAUTHENTICATED).
export const marriottMemStateClasses=['authenticated','remembered','unauthenticated','other','absent'] as const;
export const marriottIdentityStatusClasses=['success','other','absent','unobserved'] as const;
export type MarriottConsumerClass=typeof marriottConsumerClasses[number];
export type MarriottMemStateClass=typeof marriottMemStateClasses[number];
export interface MarriottSessionShape {cacheConsumer:MarriottConsumerClass;dataConsumer:MarriottConsumerClass;cacheMemState:MarriottMemStateClass;dataMemState:MarriottMemStateClass}
export interface MarriottReadShape {session1:MarriottSessionShape|'unobserved';identityStatus:typeof marriottIdentityStatusClasses[number];session2:MarriottSessionShape|'unobserved'}
export interface MarriottUnavailableDetail {read:MarriottUnavailableRead;failure:MarriottUnavailableFailure;shape:MarriottReadShape}
export interface MarriottAccountPageResult {state:'ready'|'signed-out'|'access-denied'|'unavailable'|'context-changed'|'timeout';candidate:string|null;reason?:MarriottSignedOutReason;failure?:MarriottUnavailableDetail}
const plain=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
function validSessionShape(value:unknown):boolean {
 if(value==='unobserved')return true;
 return plain(value)&&Object.keys(value).sort().join(',')==='cacheConsumer,cacheMemState,dataConsumer,dataMemState'&&[value.cacheConsumer,value.dataConsumer].every(entry=>marriottConsumerClasses.includes(entry as MarriottConsumerClass))&&[value.cacheMemState,value.dataMemState].every(entry=>marriottMemStateClasses.includes(entry as MarriottMemStateClass));
}
export function validMarriottReadShape(value:unknown):value is MarriottReadShape {
 return plain(value)&&Object.keys(value).sort().join(',')==='identityStatus,session1,session2'&&validSessionShape(value.session1)&&validSessionShape(value.session2)&&marriottIdentityStatusClasses.includes(value.identityStatus as typeof marriottIdentityStatusClasses[number]);
}
export function validMarriottUnavailableDetail(value:unknown):value is MarriottUnavailableDetail {
 if(!plain(value))return false;
 return Object.keys(value).sort().join(',')==='failure,read,shape'&&marriottUnavailableReads.includes(value.read as MarriottUnavailableRead)&&marriottUnavailableFailures.includes(value.failure as MarriottUnavailableFailure)&&validMarriottReadShape(value.shape);
}

export function validMarriottAccountPageResult(value:unknown):value is MarriottAccountPageResult {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const record=value as Record<string,unknown>,reason=Object.hasOwn(record,'reason'),failure=Object.hasOwn(record,'failure');
 if(Object.keys(record).sort().join(',')!==['candidate',...(failure?['failure']:[]),...(reason?['reason']:[]),'state'].join(',')||!['ready','signed-out','access-denied','unavailable','context-changed','timeout'].includes(String(record.state)))return false;
 if(reason&&(record.state!=='signed-out'||!marriottSignedOutReasons.includes(record.reason as MarriottSignedOutReason)))return false;
 if(failure&&(record.state!=='unavailable'||!validMarriottUnavailableDetail(record.failure)))return false;
 return record.state==='ready'?typeof record.candidate==='string'&&/^[a-f0-9]{64}$/.test(record.candidate):record.candidate===null;
}

// Serialized alone into one pinned, owned Marriott document. It performs only
// the fixed same-origin reads: session, userDetails, session. The identity is the
// site's own customer identifier, `consumerID`, from both session reads:
// - each session read needs top-level `authenticated === true` (false is
//   signed-out) and must not report memState `unauthenticated` on either path;
// - `data.consumerID` is used, falling back to `cacheData.data.consumerID` only
//   when the first is absent; any present path must be a 1-64 character string
//   without control characters (never coerced or trimmed), and two present paths
//   must be equal;
// - the same identifier must appear in both session reads;
// - userDetails corroborates sign-in only: its `status` must be `success`
//   (case-insensitive), as the site's own signed-in check. Its member number is
//   not used.
// Raw bodies and the identifier remain in this page; only
// SHA-256(salt + NUL + consumerID) may cross the extension boundary.
// Every fetch is also bounded by `budgetMs` from the flow; exhausting that
// budget is `timeout`, while a fetch's own 8s limit stays `unavailable`.
export async function marriottAccountPage(href:string,salt:string,budgetMs:number):Promise<MarriottAccountPageResult> {
 const empty=(state:MarriottAccountPageResult['state']):MarriottAccountPageResult=>({state,candidate:null});
 const allowedHref=(value:string)=>{try{const url=new URL(value);return url.origin==='https://www.marriott.com'&&!url.username&&!url.password&&!url.search&&!url.hash&&(['/','/default.mi'].includes(url.pathname)||/^\/[a-z]{2}[-_][a-z]{2}\/default\.mi$/i.test(url.pathname));}catch{return false;}};
 const pinned=()=>allowedHref(href)&&location.href===href;
 const sessionPath='/mi/phoenix-gateway/session',identityPath='/mi/phoenix-account-auth/v2/userDetails',maximumBytes=65536;
 if(!Number.isSafeInteger(budgetMs)||budgetMs<1000||budgetMs>60000)return empty('context-changed');
 // Checked after every response is processed and after the digest, so a result
 // finishing past the budget is `timeout` (no candidate), never a late answer.
 const pageDeadline=Date.now()+budgetMs,expired=()=>Date.now()>=pageDeadline;
 // An unavailable fixed read carries one fixed failure class (checks and their
 // order unchanged; the class only names which existing check failed).
 type Failure=MarriottUnavailableFailure;
 type FixedResult={kind:'json';body:Record<string,unknown>}|{kind:'unavailable';failure:Failure}|{kind:'signed-out'|'access-denied'|'timeout'};
 const unavailable=(failure:Failure):FixedResult=>({kind:'unavailable',failure});
 const read=async(path:string):Promise<FixedResult>=>{
  if(!pinned())return unavailable('pin');
  const left=pageDeadline-Date.now();if(left<=0)return {kind:'timeout'};
  const budgetLimited=left<8000,controller=new AbortController(),timer=setTimeout(()=>controller.abort(),Math.min(8000,left));
  let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
  try{
   const response=await fetch(path,{credentials:'include',redirect:'error',cache:'no-store',signal:controller.signal});
   if(!pinned())return unavailable('pin');if(response.url!==location.origin+path)return unavailable('response-url');
   if(response.status===401)return {kind:'signed-out'};
   if(response.status===403||response.status===429)return {kind:'access-denied'};
   const mime=(response.headers.get('content-type')??'').split(';',1)[0]!.trim().toLowerCase();
   if(response.status!==200)return unavailable(response.status>=400&&response.status<500?'http-4xx':response.status>=500&&response.status<600?'http-5xx':'http-other');
   if(!(mime==='application/json'||mime.endsWith('+json')))return unavailable('mime');if(!response.body)return unavailable('body-absent');
   const declared=response.headers.get('content-length');if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>maximumBytes))return unavailable('declared-length');
   reader=response.body.getReader();const chunks:Uint8Array[]=[];let length=0;
   while(true){
    const part=await reader.read();if(part.done)break;
    length+=part.value.byteLength;if(length>maximumBytes){controller.abort();void reader.cancel().catch(()=>{});return unavailable('oversize');}chunks.push(part.value);
   }
   if(length===0)return unavailable('body-empty');
   const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
   let body:unknown;try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{return unavailable('json');}
   if(!body||typeof body!=='object'||Array.isArray(body))return unavailable('shape');
   return {kind:'json',body:body as Record<string,unknown>};
  }catch{return budgetLimited&&controller.signal.aborted?{kind:'timeout'}:unavailable(controller.signal.aborted?'fetch-timeout':'fetch-failed');}finally{clearTimeout(timer);}
 };
 // The fixed read in progress, for an unavailable answer (`digest` after the reads).
 let current:MarriottUnavailableRead='session-1';
 // v9 shape of bodies already read (classes only; values never leave this page).
 type Session=MarriottSessionShape;
 const field=(owner:unknown,path:string[]):unknown=>{let value:unknown=owner;for(const key of path){if(!value||typeof value!=='object'||Array.isArray(value)||!Object.hasOwn(value,key))return undefined;value=(value as Record<string,unknown>)[key];}return value;};
 const consumer=(value:unknown):Session['cacheConsumer']=>value===undefined?'absent':value===null?'null':typeof value==='string'?value===''?'empty':value.length<=64&&!/[\x00-\x1f\x7f]/.test(value)?'string':'other':typeof value==='number'?'number':'other';
 const memState=(value:unknown):Session['cacheMemState']=>value===undefined?'absent':value==='authenticated'||value==='remembered'||value==='unauthenticated'?value:'other';
 // v10 identity: one present-path-validated consumerID per session read.
 const validId=(value:unknown):value is string=>typeof value==='string'&&value.length>=1&&value.length<=64&&!/[\x00-\x1f\x7f]/.test(value);
 const contradiction=(body:Record<string,unknown>)=>field(body,['data','AriesCommon','memState'])==='unauthenticated'||field(body,['cacheData','data','AriesCommon','memState'])==='unauthenticated';
 const consumerId=(body:Record<string,unknown>):{id:string}|{failure:'consumer-id'|'consumer-conflict'}=>{
  const primary=field(body,['data','consumerID']),fallback=field(body,['cacheData','data','consumerID']);
  if(primary!==undefined&&!validId(primary)||fallback!==undefined&&!validId(fallback))return {failure:'consumer-id'};
  if(primary!==undefined&&fallback!==undefined&&primary!==fallback)return {failure:'consumer-conflict'};
  const id=primary??fallback;return validId(id)?{id}:{failure:'consumer-id'};
 };
 const session=(body:Record<string,unknown>):Session=>({cacheConsumer:consumer(field(body,['cacheData','data','consumerID'])),dataConsumer:consumer(field(body,['data','consumerID'])),cacheMemState:memState(field(body,['cacheData','data','AriesCommon','memState'])),dataMemState:memState(field(body,['data','AriesCommon','memState']))});
 const shape:MarriottReadShape={session1:'unobserved',identityStatus:'unobserved',session2:'unobserved'};
 const lost=(failure:Failure):MarriottAccountPageResult=>({state:'unavailable',candidate:null,failure:{read:current,failure,shape:{...shape}}});
 const settled=(value:FixedResult):MarriottAccountPageResult=>value.kind==='unavailable'?lost(value.failure):empty(value.kind as 'access-denied'|'timeout');
 try{
  if(!pinned()||!/^[a-f0-9]{64}$/.test(salt))return empty('context-changed');
  // A signed-out answer carries the fixed read that produced it (values repeated
  // literally: this function is serialized alone).
  const out=(reason:'session-1-false'|'session-1-401'|'identity-401'|'session-2-false'|'session-2-401'):MarriottAccountPageResult=>({state:'signed-out',candidate:null,reason});
  const first=await read(sessionPath);if(!pinned())return empty('context-changed');if(expired())return empty('timeout');
  if(first.kind==='signed-out')return out('session-1-401');
  if(first.kind!=='json')return settled(first);
  shape.session1=session(first.body);
  if(first.body.authenticated===false)return out('session-1-false');if(first.body.authenticated!==true)return lost('authenticated-field');
  if(contradiction(first.body))return lost('mem-state-unauthenticated');
  const firstId=consumerId(first.body);if('failure' in firstId)return lost(firstId.failure);
  current='identity';const identity=await read(identityPath);if(!pinned())return empty('context-changed');if(expired())return empty('timeout');
  if(identity.kind==='signed-out')return out('identity-401');
  if(identity.kind!=='json')return settled(identity);
  {const status=field(identity.body,['status']);shape.identityStatus=status===undefined?'absent':typeof status==='string'&&status.toLowerCase()==='success'?'success':'other';}
  if(shape.identityStatus!=='success')return lost('identity-status');
  current='session-2';const second=await read(sessionPath);if(!pinned())return empty('context-changed');if(expired())return empty('timeout');
  if(second.kind==='signed-out')return out('session-2-401');
  if(second.kind!=='json')return settled(second);
  shape.session2=session(second.body);
  if(second.body.authenticated===false)return out('session-2-false');if(second.body.authenticated!==true)return lost('authenticated-field');
  if(contradiction(second.body))return lost('mem-state-unauthenticated');
  const secondId=consumerId(second.body);if('failure' in secondId)return lost(secondId.failure);
  if(secondId.id!==firstId.id)return lost('consumer-changed');
  current='digest';const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(salt+'\0'+firstId.id));
  if(!pinned())return empty('context-changed');if(expired())return empty('timeout');
  return {state:'ready',candidate:[...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('')};
 }catch{return lost('exception');}
}
