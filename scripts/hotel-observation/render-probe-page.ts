export type RenderProbeVisibility='visible'|'hidden'|'unknown';
export type RenderProbeReadiness='loading'|'interactive'|'complete'|'unknown';
export interface RenderProbeSnapshot {
 present:boolean;rafFired:boolean;rafFirstMs:number|null;timerFired:boolean;timerFirstMs:number|null;
 visibilityState:RenderProbeVisibility;readyState:RenderProbeReadiness;
}
export interface RenderProbePageResult extends RenderProbeSnapshot {state:'armed'|'sampled'|'state-absent'|'context-changed'|'state-conflict'}

// Serialized alone in ISOLATED. No traversal, page text, field reads or network.
export function renderProbePage(href:string,nonce:string,action:'arm'|'sample'|'final'):RenderProbePageResult {
 const visibilityState=document.visibilityState==='visible'?'visible':document.visibilityState==='hidden'?'hidden':'unknown';
 const readyState=['loading','interactive','complete'].includes(document.readyState)?document.readyState:'unknown';
 const empty=(state:RenderProbePageResult['state']):RenderProbePageResult=>({state,present:false,rafFired:false,rafFirstMs:null,timerFired:false,timerFirstMs:null,visibilityState,readyState});
 if(typeof nonce!=='string'||!/^[a-f0-9]{32}$/.test(nonce)||!['arm','sample','final'].includes(action))return empty('context-changed');
 const key='__hotel_render_probe_'+nonce,scope=globalThis as unknown as Record<string,unknown>;
 type State={document:Document;href:string;started:number;rafFired:boolean;rafFirstMs:number|null;timerFired:boolean;timerFirstMs:number|null;raf:number|null;timer:ReturnType<typeof setTimeout>|null};
 const descriptor=Object.getOwnPropertyDescriptor(scope,key);
 let state=descriptor&&Object.hasOwn(descriptor,'value')?descriptor.value as State:undefined;
 const remove=()=>{if(!state||Object.getOwnPropertyDescriptor(scope,key)?.value!==state)return;if(state.raf!==null)cancelAnimationFrame(state.raf);if(state.timer!==null)clearTimeout(state.timer);delete scope[key];};
 try{
  if(typeof href!=='string'||href.length>16384||location.origin!=='https://www.hyatt.com'||location.href!==href||visibilityState==='unknown'||!['interactive','complete'].includes(readyState))return empty('context-changed');
  if(action==='arm'){
   if(descriptor)return empty('state-conflict');
   state={document,href,started:performance.now(),rafFired:false,rafFirstMs:null,timerFired:false,timerFirstMs:null,raf:null,timer:null};
   Object.defineProperty(scope,key,{value:state,configurable:true});
   const saved=state,elapsed=()=>Math.min(60000,Math.max(0,Math.round(performance.now()-saved.started)));
   const current=()=>Object.getOwnPropertyDescriptor(scope,key)?.value===saved&&document===saved.document&&location.href===saved.href;
   try{
    saved.raf=requestAnimationFrame(()=>{if(current()&&!saved.rafFired){saved.rafFired=true;saved.rafFirstMs=elapsed();}});
    saved.timer=setTimeout(()=>{if(current()&&!saved.timerFired){saved.timerFired=true;saved.timerFirstMs=elapsed();}},0);
   }catch{remove();return empty('context-changed');}
  }else if(!state)return empty('state-absent');
  if(!state||state.document!==document||state.href!==href)return empty('context-changed');
  return {state:action==='arm'?'armed':'sampled',present:true,rafFired:state.rafFired,rafFirstMs:state.rafFirstMs,timerFired:state.timerFired,timerFirstMs:state.timerFirstMs,visibilityState,readyState};
 }finally{if(action==='final')remove();}
}
