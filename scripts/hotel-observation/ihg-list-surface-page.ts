import type {IhgListSurfaceEndpoint,IhgListSurfaceResult,IhgListSurfaceSample,IhgListSurfaceReason} from './ihg-list-surface-protocol.js';

// Serialized alone into ISOLATED. It records only closed structural counts.
export async function ihgListSurfacePage(pinnedHref:string):Promise<IhgListSurfaceResult>{
 const started=performance.now(),end=started+32000,allowed=['qDest','qCiD','qCoD','qCiMy','qCoMy','qAdlt','qRms','qChld','qRtP'];
 const out:IhgListSurfaceResult={kind:'ihg-list-surface-v2',status:'stopped',reason:'unmapped',samples:[],transitions:{hrefRewrites:0,rootReplacements:0,rootSwapRecords:0,firstMs:null,lastMs:null},mutations:{records:0,added:0,removed:0,lastAtMs:null},incomplete:false};
 let initialDocument:Document=document,reference:URL,currentHref=pinnedHref,root:Element|null=document.documentElement,observer:MutationObserver|undefined,stopped:IhgListSurfaceReason|null=null,missingRootWakes=0,lastSample={records:0,added:0,removed:0};
 class Stop extends Error{constructor(readonly reason:IhgListSurfaceReason){super(reason);}}
 const stop=(reason:IhgListSurfaceReason):never=>{throw new Stop(reason);};
 const cap=(n:number,max:number)=>Math.max(0,Math.min(max,Math.floor(Number.isFinite(n)?n:0)));
 const elapsed=()=>cap(performance.now()-started,32000);
 const transition=()=>{const at=elapsed();out.transitions.firstMs??=at;out.transitions.lastMs=at;};
 const visible=(element:Element)=>{if(!element.isConnected||!element.getClientRects().length)return false;let node:Element|null=element,depth=0;while(node){if(++depth>64)stop('dom-limit');if(node.hasAttribute('hidden')||node.getAttribute('aria-hidden')==='true')return false;const style=getComputedStyle(node);if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0')return false;node=node.parentElement;}return true;};
 const unsafe=(candidate:Element)=>{const nodes=candidate.querySelectorAll('input[type="password"],iframe[title*="captcha" i],iframe[title*="challenge" i],iframe[src*="captcha" i],iframe[src*="challenge" i]');if(nodes.length>64)stop('dom-limit');for(const node of nodes)if(visible(node))stop('unsafe-context');};
 const canonical=(href:string)=>{if(href.length>8192)return false;let u:URL;try{u=new URL(href);}catch{return false;}if(u.origin!==reference.origin||u.pathname!==reference.pathname||u.username||u.password)return false;const keys=[...u.searchParams.keys()];if(keys.length!==allowed.length||keys.some(key=>!allowed.includes(key)))return false;return allowed.every(key=>u.searchParams.getAll(key).length===1&&reference.searchParams.getAll(key).length===1&&u.searchParams.get(key)===reference.searchParams.get(key));};
 const reconcile=():'ready'|'pending'=>{
  if(window!==window.top||document!==initialDocument||document.defaultView!==window)stop('document-changed');
  const href=location.href;if(href!==currentHref){if(!canonical(href))stop('href-changed');if(out.transitions.hrefRewrites===4)stop('href-limit');out.transitions.hrefRewrites++;currentHref=href;transition();}
  const candidate=document.documentElement;if(!candidate){root=null;return 'pending';}
  if(candidate!==root){if(out.transitions.rootReplacements===4)stop('root-limit');root=candidate;out.transitions.rootReplacements++;transition();unsafe(candidate);}
  return 'ready';
 };
 const endpoint=():IhgListSurfaceEndpoint=>({count:0,firstStartedMs:null,initiators:{fetch:0,xhr:0,other:0}});
 const scan=():IhgListSurfaceSample=>{
  if(reconcile()!=='ready'||!root)stop('root-missing');let elements=0,scanIncomplete=false,jsonScripts=0,property=0,detail=0,total=0;const codes=new Set<string>();let progress=0,live=0,alerts=0,passwordInputs=0,challengeFrames=0,forms=0,main=0;
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT);let current:Node|null=walker.currentNode;
  while(current){if(elements===16384){scanIncomplete=true;out.incomplete=true;break;}elements++;const e=current as Element;
   if(e.matches('script[type="application/json"]'))jsonScripts=cap(jsonScripts+1,64);
   if(e instanceof HTMLAnchorElement){total=cap(total+1,4096);try{const u=new URL(e.href);if(u.origin==='https://www.ihg.com'&&!u.username&&!u.password){if(u.pathname==='/hotels/us/en/find-hotels/select-roomrate'){property=cap(property+1,512);const code=u.searchParams.get('qSlH');if(code&&/^[A-Z0-9]{5}$/.test(code))codes.add(code);}if(u.pathname.endsWith('/hoteldetail'))detail=cap(detail+1,512);}}catch{}}
   const matchesProgress=e.matches('[role="progressbar"],progress,[aria-busy="true"]'),matchesLive=e.matches('[role="status"],[aria-live="polite"],[aria-live="assertive"]'),matchesAlert=e.matches('[role="alert"]'),matchesPassword=e.matches('input[type="password"]'),matchesChallenge=e.matches('iframe[title*="captcha" i],iframe[title*="challenge" i],iframe[src*="captcha" i],iframe[src*="challenge" i]'),matchesForm=e.matches('form'),matchesMain=e.matches('main');
   if((matchesProgress||matchesLive||matchesAlert||matchesPassword||matchesChallenge||matchesForm||matchesMain)&&visible(e)){if(matchesProgress)progress=cap(progress+1,512);if(matchesLive)live=cap(live+1,512);if(matchesAlert)alerts=cap(alerts+1,512);if(matchesPassword)passwordInputs=cap(passwordInputs+1,64);if(matchesChallenge)challengeFrames=cap(challengeFrames+1,64);if(matchesForm)forms=cap(forms+1,64);if(matchesMain)main=cap(main+1,2);}
   current=walker.nextNode();
  }
  if(passwordInputs||challengeFrames)stop('unsafe-context');
  const offers=endpoint(),hotelInfo=endpoint();let entries=0;try{for(const raw of performance.getEntriesByType('resource')){if(entries===256)break;entries++;if(typeof raw.name!=='string'||raw.name.length>16384)continue;let u:URL;try{u=new URL(raw.name);}catch{continue;}if(u.protocol!=='https:'||u.port||u.username||u.password||!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ihg\.com$/.test(u.hostname))continue;const target=u.pathname==='/availability/v3/hotels/offers'?offers:u.pathname==='/graphql/v1/hotels'?hotelInfo:null;if(!target||target.count===24)continue;target.count++;target.firstStartedMs=target.firstStartedMs===null?cap(raw.startTime,600000):target.firstStartedMs;const kind=raw.initiatorType==='fetch'?'fetch':raw.initiatorType==='xmlhttprequest'?'xhr':'other';target.initiators[kind]++;}}catch{}
  const now=performance.now();return {elapsedMs:elapsed(),sinceNavigationMs:cap(now,600000),readyState:document.readyState,documentVisibility:document.visibilityState==='visible'||document.visibilityState==='hidden'?document.visibilityState:'other',documentFocus:document.hasFocus(),rootEpoch:out.transitions.rootReplacements,hrefEpoch:out.transitions.hrefRewrites,elements,scanIncomplete,jsonScripts,links:{property,propertyCodes:codes.size,detail,total},indicators:{progress,live,alerts,passwordInputs,challengeFrames,forms,main:main===0?'none':main===1?'one':'multiple'},resources:{entries,bufferLikelyFull:entries>=250,offers,hotelInfo},mutationsSince:{records:out.mutations.records-lastSample.records,added:out.mutations.added-lastSample.added,removed:out.mutations.removed-lastSample.removed}};
 };
 try{
  reference=new URL(pinnedHref);if(window!==window.top||reference.origin!=='https://www.ihg.com'||reference.pathname!=='/hotels/us/en/find-hotels/hotel-search'||reference.username||reference.password||location.href!==pinnedHref||allowed.some(key=>reference.searchParams.getAll(key).length!==1)||[...reference.searchParams.keys()].length!==allowed.length)stop('untrusted-document');if(!root)stop('root-missing');unsafe(root);
  observer=new MutationObserver(records=>{if(stopped)return;try{reconcile();for(const record of records){out.mutations.records=cap(out.mutations.records+1,65535);out.mutations.added=cap(out.mutations.added+record.addedNodes.length,65535);out.mutations.removed=cap(out.mutations.removed+record.removedNodes.length,65535);out.mutations.lastAtMs=elapsed();if(record.target===initialDocument)out.transitions.rootSwapRecords=cap(out.transitions.rootSwapRecords+1,65535);}}catch(error){stopped=error instanceof Stop?error.reason:'unmapped';}});observer.observe(initialDocument,{subtree:true,childList:true});
  for(const offset of [0,5000,15000,30000]){while(performance.now()-started<offset||reconcile()==='pending'){if(stopped)stop(stopped);const state=reconcile();if(state==='pending'){if(++missingRootWakes>3)stop('root-missing');}else missingRootWakes=0;if(performance.now()>=end)stop('deadline');await new Promise<void>(resolve=>setTimeout(resolve,Math.min(250,Math.max(1,offset-(performance.now()-started)))));}if(performance.now()>=end)stop('deadline');const sample=scan();out.samples.push(sample);lastSample={records:out.mutations.records,added:out.mutations.added,removed:out.mutations.removed};}
  out.status='observed';out.reason='none';
 }catch(error){out.reason=error instanceof Stop?error.reason:'unmapped';if(out.reason==='dom-limit')out.incomplete=true;}
 finally{observer?.disconnect();}
 return out;
}
