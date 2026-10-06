import type {HotelStaticCacheFile} from './static-cache-protocol.js';
export interface HotelStaticCachePageResult {state:'ready'|'site-changed'|'timeout';files:HotelStaticCacheFile[]}

// Chrome serializes this function alone into its native ISOLATED world. Do not
// replace native fetch or run it in MAIN: isolated Fetch skips service workers.
// The cache policy prevents a cache miss from falling back to the network.
// Arguments come only from source-owned constants in HotelTabs, never a request.
export async function hotelStaticCachePage(urls:readonly string[],origin:string,pageTimeoutMs:number|null,limits?:{fileLimit:number;totalLimit:number;fileTimeoutMs:number}):Promise<HotelStaticCachePageResult> {
 const fileLimit=limits===undefined?1024*1024:8*1024*1024,totalLimit=limits===undefined?4*fileLimit:fileLimit,fileTimeoutMs=limits===undefined?8000:20000;
 const scriptMimes=['application/javascript','text/javascript','application/ecmascript','text/ecmascript','application/x-javascript'];
 // Navigation still starts at the fixed entry. Pin the settled same-origin
 // document locally; a legitimate initial redirect is not a changed document.
 const initialDocument=document,initialURL=location.href;
 const correctDocument=()=>document===initialDocument&&location.origin===origin&&location.href===initialURL&&['interactive','complete'].includes(document.readyState);
 const empty=(state:'site-changed'|'timeout'):HotelStaticCachePageResult=>({state,files:[]});
 const failed=(url:string,status:'unavailable'|'rejected'|'too-large'):HotelStaticCacheFile=>({url,status,mime:null,bytes:0,body:null});
 const changed=Symbol('document-changed'),expired=Symbol('file-timeout');
 const files:HotelStaticCacheFile[]=[];
 const deadline=pageTimeoutMs===null?Infinity:Date.now()+pageTimeoutMs;
 let total=0;
 try{
  if(limits!==undefined&&(!limits||typeof limits!=='object'||Array.isArray(limits)||Reflect.ownKeys(limits).length!==3||!['fileLimit','totalLimit','fileTimeoutMs'].every(key=>Object.hasOwn(limits,key))||!Number.isSafeInteger(limits.fileLimit)||limits.fileLimit!==8*1024*1024||!Number.isSafeInteger(limits.totalLimit)||limits.totalLimit!==8*1024*1024||!Number.isSafeInteger(limits.fileTimeoutMs)||limits.fileTimeoutMs!==20000||urls.length!==1))return empty('site-changed');
  if(!correctDocument())return empty('site-changed');
  for(const url of urls){
   if(!correctDocument())return empty('site-changed');
   const remaining=deadline-Date.now();
   if(remaining<=0)return empty('timeout');
   if(total===totalLimit){files.push(failed(url,'too-large'));continue;}
   const fileDeadline=Math.min(deadline,Date.now()+fileTimeoutMs);
   const controller=new AbortController();
   let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
   let timer:ReturnType<typeof setTimeout>|undefined;
   let timedOut=false;
   const cancel=()=>{
    controller.abort();
    // Native abort cancels the transport; cancel also releases an acquired stream.
    // Do not extend the deadline by waiting for a cancellation promise.
    if(reader){try{void reader.cancel().catch(()=>{});}catch{}}
   };
   const guard=()=>{if(timedOut||Date.now()>=fileDeadline)throw expired;if(!correctDocument())throw changed;};
   const read=async():Promise<HotelStaticCacheFile>=>{
    let response:Response;
    try{if(new URL(url).origin!==location.origin)throw changed;response=await fetch(url,{cache:'only-if-cached',mode:'same-origin',credentials:'omit',redirect:'error',signal:controller.signal});}
    catch(error){if(error===changed)throw error;guard();return failed(url,'unavailable');}
    // Even a late fetch completion must surrender its body without reading it.
    try{guard();}catch(error){try{void response.body?.cancel().catch(()=>{});}catch{}throw error;}
    const mimeRaw=response.headers.get('content-type'),cacheControl=response.headers.get('cache-control');
    const mime=mimeRaw&&mimeRaw.length<=256?mimeRaw.split(';',1)[0]!.trim().toLowerCase():null;
    if(response.status!==200||response.url!==url||response.redirected||!mime||!scriptMimes.includes(mime)||cacheControl!==null&&(cacheControl.length>4096||/\b(?:private|no-store)\b/i.test(cacheControl))){
     try{void response.body?.cancel().catch(()=>{});}catch{}
     return failed(url,'rejected');
    }
    if(!response.body)return failed(url,'unavailable');
    reader=response.body.getReader();
    const chunks:Uint8Array[]=[];
    let bytes=0;
    try{
     while(true){
      const chunk=await reader.read();guard();
      if(chunk.done)break;
      if(!(chunk.value instanceof Uint8Array))return failed(url,'rejected');
      if(chunk.value.byteLength>fileLimit-bytes||chunk.value.byteLength>totalLimit-total-bytes)return failed(url,'too-large');
      bytes+=chunk.value.byteLength;chunks.push(chunk.value);
     }
    }catch(error){guard();return failed(url,'unavailable');}
    if(bytes===0)return failed(url,'unavailable');
    const data=new Uint8Array(bytes);let offset=0;
    for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.byteLength;}
    try{new TextDecoder('utf-8',{fatal:true}).decode(data);}catch{return failed(url,'rejected');}
    const segments:string[]=[];
    for(let start=0;start<data.length;start+=8192)segments.push(String.fromCharCode(...data.subarray(start,start+8192)));
    guard();const body=btoa(segments.join(''));guard();total+=bytes;
    return {url,status:'cached',mime,bytes,body};
   };
   try{
    const timeout=new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>{timedOut=true;cancel();reject(expired);},Math.max(1,fileDeadline-Date.now()));});
    files.push(await Promise.race([read(),timeout]));
   }catch(error){
    return empty(error===expired?'timeout':'site-changed');
   }finally{
    if(timer!==undefined)clearTimeout(timer);
    cancel();
    try{reader?.releaseLock();}catch{}
   }
  }
  if(Date.now()>=deadline)return empty('timeout');
  return correctDocument()?{state:'ready',files}:empty('site-changed');
 }catch{return empty('site-changed');}
}
