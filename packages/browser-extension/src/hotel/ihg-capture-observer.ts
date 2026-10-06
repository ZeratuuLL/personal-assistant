export type IhgCaptureEndpoint='hotel-info'|'offers';
export type IhgCaptureState='pending'|'projected'|'unrecognized'|'http-error'|'unreadable'|'oversize'|'timed-out'|'stopped';
export interface IhgCaptureObservation {
 id:number;transport:'fetch'|'xhr';endpoint:IhgCaptureEndpoint;origin:string;method:'GET'|'POST'|'OTHER';
 state:IhgCaptureState;status:number|null;startedMs:number;durationMs:number|null;
 startDate:string|null;endDate:string|null;hotelCount:number|null;hotelCodes:string[];productCount:number|null;
}
export interface IhgCaptureSnapshot {state:'watching'|'stopped';installedMs:number;observations:IhgCaptureObservation[];truncated:boolean}
export interface IhgResourceSummary {state:'available'|'unavailable';observedAtMs:number;truncated:boolean;resources:{endpoint:IhgCaptureEndpoint;origin:string;initiator:'fetch'|'xmlhttprequest'|'other';startedMs:number;durationMs:number}[]}

// MAIN-world diagnostic only. Serialized with executeScript; all runtime helpers
// must remain inside this function. The ISOLATED receiver independently validates
// this projection and pins sender tab/frame/document. An event is never a quote.
// pinnedHref guards THIS invocation; a same-document navigation may supply the
// newly pinned href to read/stop the same nonce. No href is retained or returned.
export function ihgCaptureObserver(action:'begin'|'read'|'stop',nonce:string,pinnedHref:string):IhgCaptureSnapshot|null {
 try {
  if(window!==window.top||typeof nonce!=='string'||!/^[a-f0-9]{32}$/.test(nonce)||typeof pinnedHref!=='string'||pinnedHref.length>8192||location.href!==pinnedHref||location.origin!=='https://www.ihg.com')return null;
  const pin=new URL(pinnedHref);if(pin.username||pin.password||pin.origin!=='https://www.ihg.com')return null;
  type Slot={nonce:string;read:()=>IhgCaptureSnapshot;stop:()=>void};
  const key='__personalAssistantIhgCaptureV1',scope=globalThis as unknown as Record<string,unknown>;
  const descriptor=Object.getOwnPropertyDescriptor(scope,key),current=descriptor&&Object.hasOwn(descriptor,'value')?descriptor.value as Slot|undefined:undefined;
  if(action==='read'||action==='stop'){
   if(!current||current.nonce!==nonce||typeof current.read!=='function'||typeof current.stop!=='function')return null;
   if(action==='stop')current.stop();return current.read();
  }
  if(action!=='begin')return null;
  if(descriptor){
   if(!current||typeof current.read!=='function'||typeof current.stop!=='function')return null;
   const previous=current.read();
   if(previous.state==='watching')return current.nonce===nonce?previous:null;
   if(!descriptor.configurable)return null;
  }
  const ms=(value:number)=>Number.isFinite(value)?Math.max(0,Math.min(600000,Math.floor(value))):0;
  const now=()=>ms(performance.now());
  const snapshot:IhgCaptureSnapshot={state:'watching',installedMs:now(),observations:[],truncated:false};
  let stopped=false,lifetime:ReturnType<typeof setTimeout>|undefined;
  const originalFetch=window.fetch,xhr=XMLHttpRequest.prototype,originalOpen=xhr.open,originalSend=xhr.send;
  const requests=new WeakMap<XMLHttpRequest,{endpoint:IhgCaptureEndpoint;origin:string;method:IhgCaptureObservation['method']}>();
  const listeners=new Map<XMLHttpRequest,EventListener>(),cancellations=new Set<()=>void>();
  const projectCopy=()=>JSON.parse(JSON.stringify(snapshot)) as IhgCaptureSnapshot;
  const report=()=>{try{const detail=JSON.stringify({nonce,snapshot});if(detail.length<=32768)window.dispatchEvent(new CustomEvent('hotel-ihg-capture-observation-v1',{detail}));}catch{}};
  const selected=(value:unknown):{endpoint:IhgCaptureEndpoint;origin:string}|null=>{
   try{
    if(typeof value!=='string'||value.length>16384)return null;
    const u=new URL(value,location.href);
    if(u.protocol!=='https:'||u.port||u.username||u.password||u.hostname.length>253||!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ihg\.com$/.test(u.hostname))return null;
    const endpoint=u.pathname==='/graphql/v1/hotels'?'hotel-info':u.pathname==='/availability/v3/hotels/offers'?'offers':null;
    return endpoint?{endpoint,origin:u.origin}:null;
   }catch{return null;}
  };
  const method=(value:unknown):IhgCaptureObservation['method']=>typeof value==='string'&&value.toUpperCase()==='POST'?'POST':typeof value==='string'&&value.toUpperCase()==='GET'?'GET':'OTHER';
  const begin=(target:{endpoint:IhgCaptureEndpoint;origin:string;method:IhgCaptureObservation['method']},transport:'fetch'|'xhr')=>{
   if(stopped)return null;
   if(snapshot.observations.length===24){if(!snapshot.truncated){snapshot.truncated=true;report();}return null;}
   const entry:IhgCaptureObservation={id:snapshot.observations.length+1,transport,...target,state:'pending',status:null,startedMs:now(),durationMs:null,startDate:null,endDate:null,hotelCount:null,hotelCodes:[],productCount:null};
   snapshot.observations.push(entry);report();return entry;
  };
  const finish=(entry:IhgCaptureObservation,state:IhgCaptureState)=>{
   if(stopped||entry.state!=='pending')return;
   entry.state=state;entry.durationMs=ms(now()-entry.startedMs);report();
  };
  const object=(v:unknown):Record<string,unknown>|null=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;
  const date=(v:unknown):string|null=>{
   if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return null;
   const value=Date.parse(v+'T00:00:00Z');return Number.isFinite(value)&&new Date(value).toISOString().slice(0,10)===v?v:null;
  };
  const project=(entry:IhgCaptureObservation,body:unknown)=>{
   if(stopped||entry.state!=='pending')return;
   const root=object(body),hotels=entry.endpoint==='offers'?root?.hotels:object(object(root?.data)?.getHotels)?.hotelInfo;
   if(!Array.isArray(hotels)||hotels.length>5000){finish(entry,'unrecognized');return;}
   let products:number|null=entry.endpoint==='offers'?0:null;
   const codes:string[]=[];
   for(const item of hotels){
    const hotel=object(item);if(!hotel){finish(entry,'unrecognized');return;}
    const code=entry.endpoint==='offers'?hotel.hotelMnemonic:hotel.hotelCode;
    if(typeof code==='string'&&/^[A-Z0-9]{5}$/.test(code)&&codes.length<12&&!codes.includes(code))codes.push(code);
    if(products!==null){const definitions=hotel.productDefinitions;if(!Array.isArray(definitions)||definitions.length>10000||products+definitions.length>100000)products=null;else products+=definitions.length;}
   }
   entry.startDate=entry.endpoint==='offers'?date(root?.startDate):null;
   entry.endDate=entry.endpoint==='offers'?date(root?.endDate):null;
   entry.hotelCount=hotels.length;entry.hotelCodes=codes;entry.productCount=products;
   finish(entry,'projected');
  };
  const status=(entry:IhgCaptureObservation,value:number)=>{entry.status=Number.isInteger(value)&&value>=0&&value<=599?value:null;};
  const matchesResponse=(entry:IhgCaptureObservation,url:string)=>{const target=selected(url);return target?.endpoint===entry.endpoint&&target.origin===entry.origin;};
  async function response(entry:IhgCaptureObservation,value:Response):Promise<void>{
   if(stopped||entry.state!=='pending')return;
   let reader:ReadableStreamDefaultReader<Uint8Array>|undefined,timer:ReturnType<typeof setTimeout>|undefined,cancel:()=>void=()=>{};
   try{
    status(entry,value.status);
    if(value.status===0){finish(entry,'unreadable');return;}
    if(value.status<200||value.status>=300){finish(entry,'http-error');return;}
    if(value.redirected||!matchesResponse(entry,value.url)||!/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(value.headers.get('content-type')??'')){finish(entry,'unreadable');return;}
    const copy=value.clone();reader=copy.body?.getReader();if(!reader){finish(entry,'unreadable');return;}
    cancel=()=>{void reader!.cancel().catch(()=>{});};cancellations.add(cancel);
    const parsed=(async()=>{
     const chunks:Uint8Array[]=[];let length=0;
     for(;;){const part=await reader!.read();if(part.done)break;if(stopped||entry.state!=='pending')return null;
      length+=part.value.byteLength;if(length>2097152){finish(entry,'oversize');cancel();return null;}chunks.push(part.value);
     }
     if(stopped||entry.state!=='pending')return null;
     const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
     return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) as unknown;
    })();
    const body=await Promise.race([parsed,new Promise<null>(resolve=>{timer=setTimeout(()=>{finish(entry,'timed-out');cancel();resolve(null);},3000);})]);
    if(!stopped&&entry.state==='pending')project(entry,body);
   }catch{finish(entry,'unreadable');}
   finally{if(timer!==undefined)clearTimeout(timer);cancellations.delete(cancel);cancel();}
  }
  const fetchWrapped:typeof fetch=function(this:unknown,input,init){
   let entry:IhgCaptureObservation|null=null;
   try{
    const target=selected(typeof input==='string'?input:input instanceof URL?input.href:input instanceof Request?input.url:null);
    if(target)entry=begin({...target,method:method(init?.method??(input instanceof Request?input.method:'GET'))},'fetch');
   }catch{}
   let pending:Promise<Response>;
   try{pending=Reflect.apply(originalFetch,this,[input,init]);}catch(error){if(entry)finish(entry,'unreadable');throw error;}
   // Preserve the site's exact promise. Never await body classification before
   // delivering a response, and never consume/clone the site's Request body.
   if(entry){const observed=entry;void pending.then(value=>{void response(observed,value);},()=>{finish(observed,'unreadable');}).catch(()=>{});}
   return pending;
  };
  const openWrapped=function(this:XMLHttpRequest,verb:string,url:string|URL,...rest:unknown[]){
   const previous=listeners.get(this);if(previous){this.removeEventListener('loadend',previous);listeners.delete(this);}
   requests.delete(this);
   const result=Reflect.apply(originalOpen,this,[verb,url,...rest]);
   try{const target=selected(typeof url==='string'?url:url instanceof URL?url.href:null);if(target)requests.set(this,{...target,method:method(verb)});}catch{}
   return result;
  } as typeof xhr.open;
  const sendWrapped=function(this:XMLHttpRequest,...args:unknown[]){
   const target=requests.get(this),entry=target?begin(target,'xhr'):null;
   if(entry){
    const request=this;
    const listener:EventListener=()=>{
     listeners.delete(request);request.removeEventListener('loadend',listener);
     if(stopped||entry.state!=='pending')return;
     try{
      status(entry,request.status);
      if(request.status===0){finish(entry,'unreadable');return;}
      if(request.status<200||request.status>=300){finish(entry,'http-error');return;}
      if(!matchesResponse(entry,request.responseURL)||!['','text'].includes(request.responseType)||!/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(request.getResponseHeader('content-type')??'')){finish(entry,'unreadable');return;}
      // Already-decoded XHR JSON is deliberately unreadable here: proving its
      // raw byte bound would require broad serialization of unrelated fields.
      const text=request.responseText;
      if(text.length>2097152||new TextEncoder().encode(text).byteLength>2097152){finish(entry,'oversize');return;}
      // Parsing in a microtask leaves the native event delivery uninterrupted.
      queueMicrotask(()=>{try{if(!stopped&&entry.state==='pending')project(entry,JSON.parse(text));}catch{finish(entry,'unreadable');}});
     }catch{finish(entry,'unreadable');}
    };
    const previous=listeners.get(this);if(previous)this.removeEventListener('loadend',previous);
    listeners.set(this,listener);this.addEventListener('loadend',listener,{once:true});
   }
   try{return Reflect.apply(originalSend,this,args);}catch(error){
    const listener=listeners.get(this);if(listener){this.removeEventListener('loadend',listener);listeners.delete(this);}
    if(entry)finish(entry,'unreadable');throw error;
   }
  } as typeof xhr.send;
  const stop=()=>{
   if(stopped)return;stopped=true;snapshot.state='stopped';
   if(lifetime!==undefined)clearTimeout(lifetime);
   for(const entry of snapshot.observations)if(entry.state==='pending'){entry.state='stopped';entry.durationMs=ms(now()-entry.startedMs);}
   if(window.fetch===fetchWrapped)window.fetch=originalFetch;
   if(xhr.open===openWrapped)xhr.open=originalOpen;if(xhr.send===sendWrapped)xhr.send=originalSend;
   window.removeEventListener('pagehide',stop);
   for(const [request,listener] of listeners)request.removeEventListener('loadend',listener);listeners.clear();
   for(const cancel of cancellations)cancel();cancellations.clear();
   // Keep the reduced snapshot available through bridge delivery and later read.
   report();
  };
  try{
   window.fetch=fetchWrapped;xhr.open=openWrapped;xhr.send=sendWrapped;
   if(window.fetch!==fetchWrapped||xhr.open!==openWrapped||xhr.send!==sendWrapped)throw Error();
   Object.defineProperty(scope,key,{value:{nonce,read:projectCopy,stop},configurable:true});
   window.addEventListener('pagehide',stop,{once:true});lifetime=setTimeout(stop,60000);
   report();return projectCopy();
  }catch{stop();return null;}
 }catch{return null;}
}

// Read-only fixed-path evidence for requests completed before injection into a
// replacement document. ResourceTiming is not a response or proof of query/price.
export function ihgCaptureResources(pinnedHref:string):IhgResourceSummary|null {
 try{
  if(window!==window.top||typeof pinnedHref!=='string'||pinnedHref.length>8192||location.href!==pinnedHref||location.origin!=='https://www.ihg.com')return null;
  const pin=new URL(pinnedHref);if(pin.username||pin.password||pin.origin!=='https://www.ihg.com')return null;
  const ms=(value:number)=>Number.isFinite(value)?Math.max(0,Math.min(600000,Math.floor(value))):0;
  const result:IhgResourceSummary={state:'available',observedAtMs:ms(performance.now()),truncated:false,resources:[]};
  try{
   for(const entry of performance.getEntriesByType('resource')){
    if(typeof entry.name!=='string'||entry.name.length>16384)continue;
    let u:URL;try{u=new URL(entry.name);}catch{continue;}
    if(u.protocol!=='https:'||u.port||u.username||u.password||u.hostname.length>253||!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ihg\.com$/.test(u.hostname))continue;
    const endpoint=u.pathname==='/graphql/v1/hotels'?'hotel-info':u.pathname==='/availability/v3/hotels/offers'?'offers':null;if(!endpoint)continue;
    if(result.resources.length===24){result.truncated=true;break;}
    const raw=(entry as PerformanceResourceTiming).initiatorType,initiator=raw==='fetch'||raw==='xmlhttprequest'?raw:'other';
    result.resources.push({endpoint,origin:u.origin,initiator,startedMs:ms(entry.startTime),durationMs:ms(entry.duration)});
   }
  }catch{result.state='unavailable';result.resources=[];result.truncated=false;}
  return result;
 }catch{return null;}
}

// Independent receiver-side schema checks. Neither trusts MAIN/page events.
export function validIhgCaptureSnapshot(value:unknown):value is IhgCaptureSnapshot {
 const object=(v:unknown):Record<string,unknown>|null=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;
 const keys=(v:Record<string,unknown>,expected:string)=>Object.keys(v).sort().join(',')===expected.split(',').sort().join(',');
 const choice=(v:unknown,allowed:string[])=>typeof v==='string'&&allowed.includes(v);
 const integer=(v:unknown,max:number)=>typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=max;
 const nullable=(v:unknown,max:number)=>v===null||integer(v,max);
 const origin=(v:unknown)=>typeof v==='string'&&v.length<=261&&/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ihg\.com$/.test(v);
 const date=(v:unknown)=>{if(v===null)return true;if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;const n=Date.parse(v+'T00:00:00Z');return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===v;};
 try{
  const root=object(value);if(!root||!keys(root,'state,installedMs,observations,truncated')||!choice(root.state,['watching','stopped'])||!integer(root.installedMs,600000)||typeof root.truncated!=='boolean'||!Array.isArray(root.observations)||root.observations.length>24)return false;
  return root.observations.every((raw,index)=>{
   const v=object(raw);if(!v||!keys(v,'id,transport,endpoint,origin,method,state,status,startedMs,durationMs,startDate,endDate,hotelCount,hotelCodes,productCount'))return false;
   return v.id===index+1&&choice(v.transport,['fetch','xhr'])&&choice(v.endpoint,['hotel-info','offers'])&&origin(v.origin)&&choice(v.method,['GET','POST','OTHER'])&&choice(v.state,['pending','projected','unrecognized','http-error','unreadable','oversize','timed-out','stopped'])&&nullable(v.status,599)&&integer(v.startedMs,600000)&&nullable(v.durationMs,600000)&&date(v.startDate)&&date(v.endDate)&&nullable(v.hotelCount,5000)&&nullable(v.productCount,100000)&&Array.isArray(v.hotelCodes)&&v.hotelCodes.length<=12&&v.hotelCodes.every(code=>typeof code==='string'&&/^[A-Z0-9]{5}$/.test(code))&&new Set(v.hotelCodes).size===v.hotelCodes.length;
  });
 }catch{return false;}
}
export function validIhgResourceSummary(value:unknown):value is IhgResourceSummary {
 const object=(v:unknown):Record<string,unknown>|null=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;
 const keys=(v:Record<string,unknown>,expected:string)=>Object.keys(v).sort().join(',')===expected.split(',').sort().join(',');
 const choice=(v:unknown,allowed:string[])=>typeof v==='string'&&allowed.includes(v);
 const integer=(v:unknown)=>typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=600000;
 try{
  const root=object(value);if(!root||!keys(root,'state,observedAtMs,truncated,resources')||!choice(root.state,['available','unavailable'])||!integer(root.observedAtMs)||typeof root.truncated!=='boolean'||!Array.isArray(root.resources)||root.resources.length>24||root.state==='unavailable'&&(root.resources.length!==0||root.truncated!==false))return false;
  return root.resources.every(raw=>{const v=object(raw);return !!v&&keys(v,'endpoint,origin,initiator,startedMs,durationMs')&&choice(v.endpoint,['hotel-info','offers'])&&typeof v.origin==='string'&&v.origin.length<=261&&/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ihg\.com$/.test(v.origin)&&choice(v.initiator,['fetch','xmlhttprequest','other'])&&integer(v.startedMs)&&integer(v.durationMs);});
 }catch{return false;}
}
