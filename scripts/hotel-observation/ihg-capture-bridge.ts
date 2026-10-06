// Serialized alone into ISOLATED. Keep runtime helpers inside this function.
// MAIN events are untrusted even when their visible correlation nonce matches.
// Validate and reconstruct the complete fixed projection before runtime receives
// any message; the worker must still independently pin and validate the sender.
export function ihgCaptureBridge(action:'install'|'stop',nonce:string):boolean {
 if(window!==window.top||location.origin!=='https://www.ihg.com'||typeof nonce!=='string'||!/^[a-f0-9]{32}$/.test(nonce))return false;
 const scope=globalThis as unknown as {chrome?:{runtime?:{sendMessage:(value:unknown)=>Promise<unknown>}};__ihgNativeProbeBridge?:{nonce:string;listener:EventListener}};
 const descriptor=Object.getOwnPropertyDescriptor(scope,'__ihgNativeProbeBridge'),current=descriptor&&Object.hasOwn(descriptor,'value')?descriptor.value as {nonce:string;listener:EventListener}|undefined:undefined;
 if(action==='stop'){
  if(current?.nonce!==nonce||typeof current.listener!=='function')return false;
  window.removeEventListener('hotel-ihg-capture-observation-v1',current.listener);delete scope.__ihgNativeProbeBridge;return true;
 }
 if(action!=='install'||descriptor||!scope.chrome?.runtime?.sendMessage)return false;
 const object=(v:unknown):Record<string,unknown>|null=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;
 const keys=(v:Record<string,unknown>,expected:string)=>Object.keys(v).sort().join(',')===expected.split(',').sort().join(',');
 const choice=(v:unknown,allowed:string[])=>typeof v==='string'&&allowed.includes(v);
 const integer=(v:unknown,max:number)=>typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=max;
 const nullable=(v:unknown,max:number)=>v===null||integer(v,max);
 const origin=(v:unknown)=>typeof v==='string'&&v.length<=261&&/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ihg\.com$/.test(v);
 const date=(v:unknown)=>{if(v===null)return true;if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;const n=Date.parse(v+'T00:00:00Z');return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===v;};
 // Deliberately duplicated self-contained validator. A parity regression test
 // binds this boundary to the independently executed worker validator.
 const reduce=(value:unknown)=>{
  const root=object(value);
  if(!root||!keys(root,'state,installedMs,observations,truncated')||!choice(root.state,['watching','stopped'])||!integer(root.installedMs,600000)||typeof root.truncated!=='boolean'||!Array.isArray(root.observations)||root.observations.length>24)return null;
  const observations:Record<string,unknown>[]=[];
  for(const [index,raw] of root.observations.entries()){
   const v=object(raw);
   if(!v||!keys(v,'id,transport,endpoint,origin,method,state,status,startedMs,durationMs,startDate,endDate,hotelCount,hotelCodes,productCount')||v.id!==index+1||!choice(v.transport,['fetch','xhr'])||!choice(v.endpoint,['hotel-info','offers'])||!origin(v.origin)||!choice(v.method,['GET','POST','OTHER'])||!choice(v.state,['pending','projected','unrecognized','http-error','unreadable','oversize','timed-out','stopped'])||!nullable(v.status,599)||!integer(v.startedMs,600000)||!nullable(v.durationMs,600000)||!date(v.startDate)||!date(v.endDate)||!nullable(v.hotelCount,5000)||!nullable(v.productCount,100000)||!Array.isArray(v.hotelCodes)||v.hotelCodes.length>12||!v.hotelCodes.every(code=>typeof code==='string'&&/^[A-Z0-9]{5}$/.test(code))||new Set(v.hotelCodes).size!==v.hotelCodes.length)return null;
   observations.push({id:v.id,transport:v.transport,endpoint:v.endpoint,origin:v.origin,method:v.method,state:v.state,status:v.status,startedMs:v.startedMs,durationMs:v.durationMs,startDate:v.startDate,endDate:v.endDate,hotelCount:v.hotelCount,hotelCodes:[...v.hotelCodes],productCount:v.productCount});
  }
  return {state:root.state,installedMs:root.installedMs,observations,truncated:root.truncated};
 };
 let forwarded=0;
 const listener:EventListener=event=>{
  try{
   // A legitimate capped observer emits at most 51 updates. Bound even a hostile
   // MAIN event stream; invalid events never consume this forwarding allowance.
   if(forwarded>=64)return;
   const raw=(event as CustomEvent<unknown>).detail;if(typeof raw!=='string'||raw.length>32768)return;
   const envelope=object(JSON.parse(raw));if(!envelope||!keys(envelope,'nonce,snapshot')||envelope.nonce!==nonce)return;
   const snapshot=reduce(envelope.snapshot);if(!snapshot)return;
   forwarded++;void scope.chrome!.runtime!.sendMessage({type:'hotel-ihg-native-probe-capture',nonce,snapshot}).catch(()=>{});
  }catch{}
 };
 Object.defineProperty(scope,'__ihgNativeProbeBridge',{value:{nonce,listener},configurable:true});
 window.addEventListener('hotel-ihg-capture-observation-v1',listener);return true;
}
