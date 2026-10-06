import type {HyattLoginFetch,HyattLoginFetchPair} from './hyatt-bootstrap-protocol.js';

// Developer-only (bootstrap v18), serialized alone into the pinned `login-route`
// document (ISOLATED) after its shape and resource reads. Two same-origin GETs of
// the same fixed traditional-login URL: cookie-free (`omit`) first, then
// credentialed (`include`), otherwise identical. Each is bounded to 5 s and a
// 64 KiB streamed read, then cancelled. Only finite classes leave: status, MIME
// class, size bucket, truncation and a fixed heading notice read from detached
// template contents. No body, header value, cookie or URL is returned, and no
// storage, cookie, form, click or focus is touched. The credentialed request is
// skipped after an explicit 403, 429 or refusal notice on the first; nothing is
// retried. null means the pin was lost.
export async function hyattLoginFetchPair(href:string):Promise<HyattLoginFetchPair|null> {
 const original=document,current=()=>document===original&&location.origin==='https://www.hyatt.com'&&location.href===href;
 try{
  if(!current())return null;
  const limit=64*1024,deadline=5000;
  const bucket=(bytes:number)=>bytes===0?'zero' as const:bytes<1024?'1-1023' as const:bytes<16384?'1024-16383' as const:'16384-plus' as const;
  const failed=(status:'network-error'|'timeout'|'opaque-redirect'):HyattLoginFetch=>({status,mime:'none',body:'unavailable',truncated:false,notice:'unavailable'});
  // The same fixed heading patterns as the account profile reader and the
  // initial-data public-page reader.
  const normalize=(value:string)=>value.replace(/\s+/g,' ').trim();
  const classify=(text:string):HyattLoginFetch['notice']=>{
   let headings:string[];
   try{const template=document.createElement('template');template.innerHTML=text;headings=[...template.content.querySelectorAll('h1,h2,[role="alert"]')].slice(0,64).map(element=>normalize(element.textContent??''));}catch{return 'unavailable';}
   if(headings.some(value=>/^(?:Access Denied|Forbidden|Request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i.test(value)))return 'denied';
   if(headings.some(value=>/^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are human)(?:[.!:]|$)/i.test(value)))return 'challenge';
   if(headings.some(value=>/^(?:too many requests|rate limit)[.!:]?$/i.test(value)))return 'rate-limited';
   return 'none';
  };
  const one=async(credentials:'omit'|'include'):Promise<HyattLoginFetch>=>{
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),deadline);
   try{
    let response:Response;
    try{response=await fetch(href,{method:'GET',credentials,cache:'no-store',redirect:'manual',signal:controller.signal});}
    catch{return failed(controller.signal.aborted?'timeout':'network-error');}
    if(response.type==='opaqueredirect'){void response.body?.cancel().catch(()=>{});return failed('opaque-redirect');}
    const status=response.status;
    if(!Number.isInteger(status)||status<100||status>599){void response.body?.cancel().catch(()=>{});return failed('network-error');}
    const type=(response.headers.get('content-type')??'').toLowerCase();
    const mime=!type.trim()?'none' as const:/^\s*(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/.test(type)?'html' as const:/^\s*application\/(?:[\w.-]+\+)?json\s*(?:;|$)/.test(type)?'json' as const:'other' as const;
    const reader=response.body?.getReader();
    const chunks:Uint8Array[]=[];let bytes=0,truncated=false;
    if(reader){
     try{
      for(;;){
       const {done,value}=await reader.read();if(done)break;
       const room=limit-bytes;
       if(value.byteLength>=room){chunks.push(value.subarray(0,room));bytes=limit;truncated=true;break;}
       chunks.push(value);bytes+=value.byteLength;
      }
     }catch{return {status,mime,body:'unavailable',truncated:false,notice:'unavailable'};}
     finally{void reader.cancel().catch(()=>{});}
    }
    if(mime!=='html')return {status,mime,body:bucket(bytes),truncated,notice:'not-html'};
    const joined=new Uint8Array(bytes);let offset=0;for(const chunk of chunks){joined.set(chunk,offset);offset+=chunk.byteLength;}
    return {status,mime,body:bucket(bytes),truncated,notice:bytes?classify(new TextDecoder('utf-8').decode(joined)):'none'};
   }finally{clearTimeout(timer);}
  };
  const omit=await one('omit');
  if(!current())return null;
  const stop=omit.status===403||omit.status===429||omit.notice==='denied'||omit.notice==='challenge'||omit.notice==='rate-limited';
  const include=stop?'skipped' as const:await one('include');
  return current()?{version:1,omit,include}:null;
 }catch{return null;}
}
