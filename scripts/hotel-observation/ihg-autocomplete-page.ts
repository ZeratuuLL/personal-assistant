import type {IhgAutocompleteResult,AutocompleteSample,AutocompleteReason,AutocompleteCount,AutocompleteAria,AutocompleteReference} from './ihg-autocomplete-protocol.js';

// Serialized alone into ISOLATED. No application globals, text/value getters,
// selectors supplied by the caller, or DOM/event mutations are used here.
export async function ihgAutocompletePage(pinnedHref:string,operationId:string):Promise<IhgAutocompleteResult>{
 const started=Date.now(),end=started+15000;
 const out:IhgAutocompleteResult={kind:'ihg-autocomplete-structure-v1',status:'stopped',reason:'unmapped',samples:[],transitions:[],transitionsTruncated:false,mutations:{records:0,nodes:0,child:0,attribute:0,nearInput:0,liveRegion:0,overflow:false},incomplete:false};
 let observer:MutationObserver|undefined,stopped:AutocompleteReason|null=null,active=true,input:HTMLInputElement|undefined,root:Element|undefined,near:Element|undefined;
 class Stop extends Error{constructor(readonly reason:AutocompleteReason){super('autocomplete-stopped');}}
 const stop=(reason:AutocompleteReason):never=>{throw new Stop(reason);};
 const elapsed=()=>Math.min(15000,Math.max(0,Date.now()-started));
 const freeze=<T>(value:T):T=>{if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;};
 const own=(object:object,key:string)=>{const d=Object.getOwnPropertyDescriptor(object,key);if(!d||!Object.hasOwn(d,'value'))stop('invalid-state');return d!.value;};
 const state=()=>{const d=Object.getOwnPropertyDescriptor(globalThis,'__personalAssistantIhgSearchFormV1');if(!d||!Object.hasOwn(d,'value')||!d.value||typeof d.value!=='object')stop('invalid-state');return d!.value as object;};
 const validate=()=>{
  if(location.href!==pinnedHref||document.documentElement!==root)stop('document-changed');
  const s=state();if(own(s,'operationId')!==operationId||own(s,'href')!==pinnedHref||own(s,'root')!==root||own(s,'filled')!==true||own(s,'destinationInput')!==input)stop('input-changed');
  if(!input?.isConnected||input.parentElement!==near)stop('input-changed');
 };
 const visibility=(element:Element):'visible'|'hidden'|'disconnected'=>{
  if(!element.isConnected)return 'disconnected';if(!element.getClientRects().length)return 'hidden';
  let p:Element|null=element;for(let depth=0;p;p=p.parentElement){if(++depth>64)stop('dom-limit');if(p.hasAttribute('hidden')||p.getAttribute('aria-hidden')==='true')return 'hidden';const style=getComputedStyle(p);if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0')return 'hidden';}return 'visible';
 };
 const finite=(element:Element,name:string,values:readonly string[]):string=>{const v=element.getAttribute(name);return v===null?'absent':values.includes(v)?v:'other';};
 const bit=(name:string)=>finite(input!,name,['true','false']) as 'absent'|'true'|'false'|'other';
 const live=(e:Element)=>e.matches('[role="status"],[role="alert"],[aria-live="polite"],[aria-live="assertive"]');
 const count=():AutocompleteCount=>({total:0,visible:0,hidden:0,disconnected:0,sameForm:0,outsideForm:0,unowned:0,linked:0});
 const emptyCounts=()=>({options:count(),listboxes:count(),datalists:count(),nativeOptions:count(),liveRegions:count()});
 const selectors={options:'[role="option"]',listboxes:'[role="listbox"]',datalists:'datalist',nativeOptions:'option',liveRegions:'[role="status"],[role="alert"],[aria-live="polite"],[aria-live="assertive"]'};
 const scan=()=>{const nodes:Element[]=[];const walker=document.createTreeWalker(document.documentElement,1);let current:Node|null=walker.currentNode;while(current){if(nodes.length===4096)stop('dom-limit');nodes.push(current as Element);current=walker.nextNode();}return nodes;};
 const resolve=(nodes:Element[])=>{
  const linked=new Set<Element>();const refs={} as NonNullable<AutocompleteSample['references']>;
  for(const [key,attribute] of [['controls','aria-controls'],['owns','aria-owns'],['activeDescendant','aria-activedescendant'],['list','list']] as const){
   const raw=input!.getAttribute(attribute);const result:AutocompleteReference={state:'absent',targets:0};refs[key]=result;if(raw===null||!raw.trim())continue;
   if(raw.length>1024){result.state='limit';continue;}const tokens=raw.trim().split(/\s+/);if(tokens.length>4||tokens.some(t=>t.length>256)){result.state='limit';continue;}
   let missing=false,ambiguous=false;for(const token of tokens){const matches=nodes.filter(n=>n.getAttribute('id')===token);if(matches.length!==1){missing||=matches.length===0;ambiguous||=matches.length>1;}else{result.targets++;linked.add(matches[0]!);}}
   result.state=ambiguous?'ambiguous':missing?'missing':'resolved';
  }return {refs,linked};
 };
 const snapshot=(nodes:Element[],refs:NonNullable<AutocompleteSample['references']>,linked:Set<Element>):AutocompleteSample=>{
  const found=nodes.filter(n=>n.matches('#dest-input')),form=input!.form,focused=document.activeElement===input;
  const counts=emptyCounts();let matched=0;
  for(const node of nodes){const groups=(Object.keys(selectors) as (keyof typeof selectors)[]).filter(k=>node.matches(selectors[k]));if(!groups.length)continue;if(++matched>512)stop('dom-limit');const vis=visibility(node),owned=[...linked].some(n=>n===node||n.contains(node)),same=!!form&&form.contains(node);
   for(const key of groups){const c=counts[key];c.total++;c[vis]++;if(same)c.sameForm++;else if(owned)c.outsideForm++;else c.unowned++;if(owned)c.linked++;}
  }
  const aria:AutocompleteAria={role:finite(input!,'role',['combobox','searchbox','textbox']) as AutocompleteAria['role'],autocomplete:finite(input!,'aria-autocomplete',['none','inline','list','both']) as AutocompleteAria['autocomplete'],expanded:bit('aria-expanded'),haspopup:finite(input!,'aria-haspopup',['false','true','listbox','menu','tree','grid','dialog']) as AutocompleteAria['haspopup'],busy:bit('aria-busy'),live:finite(input!,'aria-live',['off','polite','assertive']) as AutocompleteAria['live'],atomic:bit('aria-atomic')};
  return {elapsedMs:elapsed(),input:{count:found.length===0?'zero':found.length===1?'one':'multiple',type:input!.type==='text'||input!.type==='search'?input!.type:'other',connected:input!.isConnected,focused,disabled:input!.matches(':disabled,[disabled],[aria-disabled="true"]')||!!input!.closest('[disabled],[aria-disabled="true"]'),readonly:input!.readOnly,visibility:visibility(input!)},aria,references:refs,counts,documentFocus:document.hasFocus(),documentVisibility:document.visibilityState==='visible'||document.visibilityState==='hidden'?document.visibilityState:'other',activeElement:focused?'input':!document.activeElement?'none':form?.contains(document.activeElement)?'same-form':'outside-form',incomplete:false};
 };
 const inspect=()=>{validate();const nodes=scan(),resolved=resolve(nodes);const sample=snapshot(nodes,resolved.refs,resolved.linked);
  if(out.samples.length===4)out.samples[3]=sample;else out.samples.push(sample);
  const found=nodes.filter(n=>n.matches('#dest-input'));if(found.length!==1||found[0]!==input)stop(found.length>1?'input-ambiguous':found.length===0?'input-missing':'input-changed');
  if(Object.values(resolved.refs).some(r=>r.state==='limit'))stop('reference-limit');
  if(nodes.some(n=>n.matches('iframe[title*="captcha" i],iframe[title*="challenge" i],input[autocomplete="one-time-code"]')&&visibility(n)==='visible')||nodes.some(n=>n.matches('input[type="password"],input[type="email"],input[autocomplete="username"],input[autocomplete="current-password"],input[autocomplete="new-password"]')&&!!input!.form&&input!.form!.contains(n)))stop('unsafe-context');
  if(document.activeElement!==input)stop('focus-lost');return resolved.linked;
 };
 try{
  const url=new URL(pinnedHref);if(!/^[a-f0-9]{32}$/.test(operationId)||window!==window.top||url.origin!=='https://www.ihg.com'||url.username||url.password||!['/hotels/us/en/reservation','/hotels/us/en/find-hotels/hotel-search'].includes(url.pathname)||location.href!==pinnedHref)stop('untrusted-document');
  root=document.documentElement;const s=state(),candidate=own(s,'destinationInput');if(!(candidate instanceof HTMLInputElement))stop('invalid-state');input=candidate;near=input.parentElement??undefined;if(!near)stop('input-changed');
  const linked=inspect();let previous={expanded:bit('aria-expanded'),busy:bit('aria-busy')};
  const transition=(attribute:'expanded'|'busy',raw:string|null)=>{const value=raw===null?'absent':raw==='true'||raw==='false'?raw:'other';if(value===previous[attribute])return;previous[attribute]=value;if(out.transitions.length===4){out.transitionsTruncated=true;out.incomplete=true;stop('mutation-limit');}out.transitions.push({elapsedMs:elapsed(),attribute,value});};
  observer=new MutationObserver(records=>{
   if(!active||stopped)return;
   try{validate();for(let i=0;i<records.length;i++){
    if(out.mutations.records===256){out.mutations.overflow=true;out.incomplete=true;stop('mutation-limit');}
    const record=records[i]!;out.mutations.records++;out.mutations[record.type==='childList'?'child':'attribute']++;
    const target=record.target instanceof Element?record.target:record.target.parentElement;if(target&&near!.contains(target))out.mutations.nearInput++;if(target&&live(target))out.mutations.liveRegion++;
    const size=record.addedNodes.length+record.removedNodes.length;if(size>512-out.mutations.nodes){out.mutations.nodes=512;out.mutations.overflow=true;out.incomplete=true;stop('mutation-limit');}out.mutations.nodes+=size;
    if(record.target===input&&(record.attributeName==='aria-expanded'||record.attributeName==='aria-busy')){
     const key=record.attributeName==='aria-expanded'?'expanded':'busy';transition(key,record.oldValue);
     let next:string|null|undefined;for(let j=i+1;j<records.length&&j<256;j++){if(records[j]!.target===input&&records[j]!.attributeName===record.attributeName){next=records[j]!.oldValue;break;}}transition(key,next===undefined?input!.getAttribute(record.attributeName):next);
    }
   }if(document.activeElement!==input)stop('focus-lost');}
   catch(error){stopped=error instanceof Stop?error.reason:'unmapped';}
  });
  const scopes=[near!,...linked].filter((node,index,all)=>all.indexOf(node)===index&&!all.some(other=>other!==node&&other.contains(node)));
  for(const scope of scopes)observer.observe(scope,{subtree:true,childList:true,attributes:true,attributeOldValue:true,attributeFilter:['role','hidden','aria-hidden','disabled','readonly','aria-disabled','aria-controls','aria-owns','aria-activedescendant','aria-expanded','aria-busy','aria-autocomplete','aria-haspopup','aria-live','aria-atomic','list']});
  for(const offset of [1000,5000,14000]){
   while(Date.now()-started<offset){if(stopped)break;if(Date.now()>=end)stop('deadline');validate();if(document.activeElement!==input){stopped='focus-lost';break;}await new Promise<void>(resolve=>setTimeout(resolve,Math.min(250,Math.max(1,offset-(Date.now()-started)))));}
   if(Date.now()>=end)stop('deadline');if(stopped){try{inspect();}catch{}stop(stopped);}inspect();
  }
  if(Date.now()>=end)stop('deadline');out.status='observed';out.reason='none';
 }catch(error){out.reason=error instanceof Stop?error.reason:'unmapped';if(['dom-limit','reference-limit','mutation-limit'].includes(out.reason))out.incomplete=true;}
 finally{active=false;observer?.disconnect();}
 return freeze(out);
}
