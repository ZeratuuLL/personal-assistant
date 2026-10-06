import {exactKeys} from '../protocol.js';
import {hiltonSignOutControls,hiltonSignOutMenus,type HiltonSignOutControl,type HiltonSignOutMenu} from './hilton-prepare-protocol.js';

export type HiltonSignOutPageMode='inspect'|'expand'|'click';
// `classified`: read only. `expanded`: the one linked menu opener was clicked once.
// `clicked`: the one visible sign-out control was clicked once.
export interface HiltonSignOutPageResult {state:'classified'|'expanded'|'clicked'|'site-changed';control:HiltonSignOutControl|null;menu:HiltonSignOutMenu|null}
export function validHiltonSignOutPageResult(value:unknown,mode:HiltonSignOutPageMode):value is HiltonSignOutPageResult {
 if(!exactKeys(value,['state','control','menu']))return false;
 if(value.state==='site-changed')return value.control===null&&value.menu===null;
 if(!hiltonSignOutControls.includes(value.control as HiltonSignOutControl)||!hiltonSignOutMenus.includes(value.menu as HiltonSignOutMenu))return false;
 if(value.state==='classified')return true;
 if(value.state==='expanded')return mode==='expand';
 return value.state==='clicked'&&mode==='click'&&value.control==='one';
}

// Serialized alone into the pinned Hilton document (ISOLATED world): no imports,
// no closure. It reads only element roles, names and state, never returns them,
// and clicks at most one element per injection.
// - A sign-out control is an `a`, `button`, `[role=button]` or `[role=link]` whose
//   present names (aria-label, text, title) are all exactly "Sign out"/"Log out".
// - It is `unsafe` when that exact text disagrees with its aria-label or title,
//   when it uses aria-labelledby, is form-associated or disabled, or is an anchor
//   without a credential-free https://www.hilton.com URL, with a non-self target
//   or with `download`.
// - `menu` counts visible buttons (`button` or `[role=button]`, not an anchor with
//   an href, not form-associated or disabled) with aria-expanded="false" whose
//   single aria-controls token names the element containing the one hidden
//   control. Nothing else (hover, CSS, siblings, wording) counts as a menu.
// `expand` clicks only that one opener and then reads for up to 2 s; `click`
// clicks only the one visible control.
export async function hiltonSignOutPage(href:string,mode:HiltonSignOutPageMode):Promise<HiltonSignOutPageResult> {
 const changed:HiltonSignOutPageResult={state:'site-changed',control:null,menu:null};
 if(location.origin!=='https://www.hilton.com'||location.href!==href||!['inspect','expand','click'].includes(mode))return changed;
 const words=(value:string|null)=>value===null?null:value.replace(/\s+/g,' ').trim().toLowerCase();
 const exact=(value:string|null)=>value==='sign out'||value==='log out';
 const visible=(element:Element)=>{
  if(element.closest('[hidden],[inert],[aria-hidden="true"]')||element.getClientRects().length===0)return false;
  for(let node:Element|null=element;node;node=node.parentElement){const style=getComputedStyle(node);if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse')return false;}
  return true;
 };
 const classify=()=>{
  const eligible:Element[]=[];let unsafe=false;
  for(const element of document.querySelectorAll('a,button,[role="button"],[role="link"]')){
   const text=words(element.textContent),label=words(element.getAttribute('aria-label')),title=words(element.getAttribute('title'));
   const names=[label,text,title].filter((name):name is string=>name!==null&&name!=='');
   if(!names.some(exact))continue;
   let safe=names.every(exact)&&!element.hasAttribute('aria-labelledby')&&!element.closest('form')&&!(element as HTMLButtonElement).form&&!element.hasAttribute('disabled')&&element.getAttribute('aria-disabled')!=='true';
   if(safe&&element.tagName==='A'){
    const base=document.querySelector('base[target]')?.getAttribute('target')??null,target=element.getAttribute('target')??base;
    let url:URL|undefined;try{url=new URL(element.getAttribute('href')??'',location.href);}catch{}
    safe=element.hasAttribute('href')&&!!url&&url.origin==='https://www.hilton.com'&&!url.username&&!url.password&&(target===null||target===''||target==='_self')&&!element.hasAttribute('download');
   }
   if(!safe){unsafe=true;continue;}
   eligible.push(element);
  }
  const shown=eligible.filter(visible),hidden=eligible.filter(element=>!visible(element));
  const control:HiltonSignOutControl=unsafe?'unsafe':shown.length===1?'one':shown.length>1?'many':hidden.length?'hidden-only':'none';
  const openers:Element[]=[];
  if(control==='hidden-only'&&hidden.length===1){
   for(const element of document.querySelectorAll('button,[role="button"]')){
    const tokens=(element.getAttribute('aria-controls')??'').trim().split(/\s+/).filter(Boolean);
    if(tokens.length!==1||element.getAttribute('aria-expanded')!=='false'||!visible(element)||element.tagName==='A'&&element.hasAttribute('href')||element.closest('form')||element.hasAttribute('disabled')||element.getAttribute('aria-disabled')==='true')continue;
    const container=document.getElementById(tokens[0]!);
    if(container&&container!==element&&container.contains(hidden[0]!))openers.push(element);
   }
  }
  const menu:HiltonSignOutMenu=openers.length===1?'one':openers.length>1?'many':'none';
  return {control,menu,target:control==='one'?shown[0]:undefined,opener:menu==='one'?openers[0]:undefined};
 };
 const first=classify();
 if(mode==='inspect')return {state:'classified',control:first.control,menu:first.menu};
 if(mode==='click'){
  if(first.control!=='one'||!first.target)return {state:'classified',control:first.control,menu:first.menu};
  (first.target as HTMLElement).click();
  return {state:'clicked',control:'one',menu:first.menu};
 }
 if(first.control!=='hidden-only'||first.menu!=='one'||!first.opener)return {state:'classified',control:first.control,menu:first.menu};
 (first.opener as HTMLElement).click();
 // Read only (never click again) until exactly one visible control appears.
 let next=classify();
 for(let waited=0;next.control!=='one'&&waited<2000;waited+=100){await new Promise(resolve=>setTimeout(resolve,100));if(location.href!==href)return changed;next=classify();}
 return {state:'expanded',control:next.control,menu:first.menu};
}
