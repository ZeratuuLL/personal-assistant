import type {SessionRequestDiagnostic} from './account-protocol.js';
// One serialized, bounded injection. The bearer never leaves this closure.
export async function unitedProfileDiagnostic():Promise<SessionRequestDiagnostic> {
 const result:SessionRequestDiagnostic={headerObserved:false,endpoint:'none',transport:'unobserved',identityState:'unavailable',travelers:'absent'};
 if(location.origin!=='https://www.united.com')return result;
 const originalFetch=window.fetch,originalOpen=XMLHttpRequest.prototype.open,originalSend=XMLHttpRequest.prototype.send,originalHeader=XMLHttpRequest.prototype.setRequestHeader;
 let observing=true;
 let bearer:string|null=null,notify:()=>void=()=>{},observeTimer:ReturnType<typeof setTimeout>|undefined,requestTimer:ReturnType<typeof setTimeout>|undefined;
 const controller=new AbortController();
 let requests=new WeakMap<XMLHttpRequest,{allowed:boolean;header:string|null}>();
 const allowed=(url:string)=>{if(!observing)return false;try{const u=new URL(url,location.href);return u.origin==='https://www.united.com'&&(u.pathname.startsWith('/api/')||u.pathname.startsWith('/xapi/'));}catch{return false;}};
 const valid=(value:string|null)=>value!==null&&/^bearer [^\s\u0000-\u001f\u007f]{1,8192}$/i.test(value);
 const capture=(value:string|null)=>{if(observing&&bearer===null&&valid(value)){bearer=value;notify();}};
 const wrapper:typeof fetch=function(this:Window,input,init){
  try{const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;
   if(allowed(url)){const headers=init?.headers??(input instanceof Request?input.headers:undefined);if(headers)capture(new Headers(headers).get('X-Authorization-api'));}
  }catch{/* Observation must not change the website's request. */}
  return originalFetch.call(this,input,init);
 };
 const open:typeof XMLHttpRequest.prototype.open=function(this:XMLHttpRequest,method:string,url:string|URL,...rest:any[]){
  const response=(originalOpen as Function).call(this,method,url,...rest);requests.set(this,{allowed:allowed(String(url)),header:null});return response;
 };
 const setHeader:typeof XMLHttpRequest.prototype.setRequestHeader=function(this:XMLHttpRequest,name,value){
  originalHeader.call(this,name,value);const request=requests.get(this);
  if(request?.allowed&&name.toLowerCase()==='x-authorization-api')request.header=request.header===null?value:request.header+', '+value;
 };
 const send:typeof XMLHttpRequest.prototype.send=function(this:XMLHttpRequest,body){
  const response=originalSend.call(this,body);const request=requests.get(this);if(request?.allowed)capture(request.header);requests.delete(this);return response;
 };
 const restore=()=>{observing=false;requests=new WeakMap();if(window.fetch===wrapper)window.fetch=originalFetch;if(XMLHttpRequest.prototype.open===open)XMLHttpRequest.prototype.open=originalOpen;if(XMLHttpRequest.prototype.send===send)XMLHttpRequest.prototype.send=originalSend;if(XMLHttpRequest.prototype.setRequestHeader===setHeader)XMLHttpRequest.prototype.setRequestHeader=originalHeader;};
 try{
  const observed=new Promise<void>(resolve=>{notify=resolve;observeTimer=setTimeout(resolve,2000);});
  window.fetch=wrapper;XMLHttpRequest.prototype.open=open;XMLHttpRequest.prototype.send=send;XMLHttpRequest.prototype.setRequestHeader=setHeader;
  await observed;restore();if(observeTimer)clearTimeout(observeTimer);
  if(!bearer||location.origin!=='https://www.united.com')return result;
  result.headerObserved=true;result.endpoint='profile';requestTimer=setTimeout(()=>controller.abort(),2500);
  const response=await originalFetch.call(window,'https://www.united.com/xapi/myunited/User/profile',{method:'GET',credentials:'include',redirect:'error',headers:{'X-Authorization-api':bearer,Accept:'application/json','Content-Type':'application/json','Accept-Language':'en-US'},signal:controller.signal});
  bearer=null;
  if(!response.ok){result.transport='http-error';await response.body?.cancel().catch(()=>{});return result;}
  const reader=response.body?.getReader();if(!reader){result.transport='parse-error';return result;}
  let total=0;const chunks:Uint8Array[]=[];
  try{while(true){const part=await reader.read();if(part.done)break;total+=part.value.length;if(total>131072){await reader.cancel();result.transport='parse-error';return result;}chunks.push(part.value);}}
  finally{reader.releaseLock();}
  const bytes=new Uint8Array(total);let offset=0;for(const part of chunks){bytes.set(part,offset);offset+=part.length;}
  try{
   const value=JSON.parse(new TextDecoder().decode(bytes));
   const data=value?.data,profile=data&&typeof data==='object'&&!Array.isArray(data)?data.profile:null;
   const travelers=profile&&typeof profile==='object'&&!Array.isArray(profile)?profile.Travelers:null;
   result.transport='ok';result.travelers=!Array.isArray(travelers)?'absent':travelers.length===0?'zero':travelers.length===1?'one':'multiple';
   const id=Array.isArray(travelers)&&travelers.length===1&&travelers[0]&&typeof travelers[0]==='object'&&!Array.isArray(travelers[0])?travelers[0].MileagePlusId:null;
   if(typeof id==='string'&&id.trim()===id&&id.length>0&&id.length<=256&&!/[\u0000-\u001f\u007f]/.test(id))result.identityState='authenticated';
  }catch{result.transport='parse-error';}
  return result;
 }catch{result.transport='network-error';return result;}
 finally{restore();bearer=null;notify=()=>{};if(observeTimer)clearTimeout(observeTimer);if(requestTimer)clearTimeout(requestTimer);controller.abort();}
}
