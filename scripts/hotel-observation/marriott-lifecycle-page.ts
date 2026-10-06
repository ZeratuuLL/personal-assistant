import type {MarriottLifecyclePageResult} from './marriott-lifecycle-protocol.js';

// Serialized alone into an isolated world. It reads structural state only: no
// text, field values, storage, cookies, referrer, headers or resource URLs.
export function marriottLifecyclePage(expectedHref:string):MarriottLifecyclePageResult {
 const empty=(state:'pending'|'context-changed'):MarriottLifecyclePageResult=>({state,visibility:null,focused:null,readyState:null,scriptCount:null,hiddenFrames:null,nextData:null,layout:null});
 try{
  if(location.origin!=='https://www.marriott.com'||location.href!==expectedHref)return empty('context-changed');
  if(!['interactive','complete'].includes(document.readyState))return empty('pending');
  const root=document.documentElement;if(!root)return empty('pending');const elements:Element[]=[],pending:Element[]=[root];
  while(pending.length){const element=pending.pop()!;if(elements.length>=24000)return empty('context-changed');elements.push(element);for(let child=element.lastElementChild;child;child=child.previousElementSibling)pending.push(child);}
  const visible=(element:Element)=>!element.hasAttribute('hidden')&&element.getAttribute('aria-hidden')!=='true'&&(element as HTMLElement).getClientRects().length>0;
  const layout={totalElements:elements.length,nativeControls:0,visibleNativeControls:0,authExcludedControls:0,openShadowHosts:0,frames:0};let hiddenFrames=0,nextData=false;
  for(const element of elements){if(element.shadowRoot)layout.openShadowHosts++;if(element.tagName==='IFRAME'){layout.frames++;if(!visible(element))hiddenFrames++;}if(element.tagName==='SCRIPT'&&element.getAttribute('id')==='__NEXT_DATA__')nextData=true;if(!['INPUT','BUTTON','SELECT'].includes(element.tagName))continue;layout.nativeControls++;if(!visible(element))continue;layout.visibleNativeControls++;const type=(element.getAttribute('type')??'').toLowerCase(),autocomplete=(element.getAttribute('autocomplete')??'').toLowerCase();if(['email','password','hidden'].includes(type)||/(?:^|\s)(?:current-password|new-password|one-time-code|cc-[^\s]+)(?:\s|$)/.test(autocomplete))layout.authExcludedControls++;}
  const visibility=['visible','hidden','prerender'].includes(document.visibilityState)?document.visibilityState as 'visible'|'hidden'|'prerender':'hidden',scriptCount=Math.min(128,document.scripts.length);
  if(location.href!==expectedHref||!['interactive','complete'].includes(document.readyState))return empty('context-changed');
  return {state:'ready',visibility,focused:document.hasFocus(),readyState:document.readyState as 'interactive'|'complete',scriptCount,hiddenFrames:Math.min(512,hiddenFrames),nextData,layout};
 }catch{return empty('context-changed');}
}
export function marriottLifecycleGuard(expectedHref:string):boolean{return location.origin==='https://www.marriott.com'&&location.href===expectedHref&&['interactive','complete'].includes(document.readyState);}
