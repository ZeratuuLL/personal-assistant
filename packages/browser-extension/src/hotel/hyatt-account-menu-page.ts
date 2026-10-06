// Finite outcomes of the one-time account-menu opener. `clicked` is the only
// outcome that changed the page; `state-changed` and `expanded` clicked nothing.
export const hyattAccountMenuResults=['clicked','pin-invalid','traversal-limit','challenge','access-denied','state-changed','absent','ambiguous','disabled','expanded','unsafe-control','read-failed'] as const;
export type HyattAccountMenuResult=typeof hyattAccountMenuResults[number];
export function validHyattAccountMenuResult(value:unknown):value is HyattAccountMenuResult {
 return typeof value==='string'&&(hyattAccountMenuResults as readonly string[]).includes(value);
}

// Serialized alone into the owned, pinned Hyatt account document. Re-checks the
// route, challenge and denial notices and the exact menu button, then clicks it
// at most once. Never navigates, focuses, types, reads forms or returns text.
export function hyattAccountMenu(href:string):HyattAccountMenuResult {
 const visible=(element:Element)=>element.isConnected&&element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden';
 const normalize=(value:string)=>value.replace(/\s+/g,' ').trim();
 try{
  if(location.origin!=='https://www.hyatt.com'||location.href!==href)return 'pin-invalid';
  const roots:(Document|ShadowRoot)[]=[document];let nodes=0;
  for(let index=0;index<roots.length;index++){
   if(roots.length>128)return 'traversal-limit';
   for(const element of roots[index]!.querySelectorAll('*')){
    if(++nodes>24000)return 'traversal-limit';
    if(element.shadowRoot)roots.push(element.shadowRoot);
   }
  }
  const query=(selector:string):Element[]=>roots.flatMap(root=>[...root.querySelectorAll(selector)]);
  const notices=query('h1,h2,[role="alert"]').filter(visible).map(element=>normalize(element.textContent??''));
  if(notices.some(value=>/^(?:Access Denied|Forbidden|Request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i.test(value)))return 'access-denied';
  if(query('input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]').some(visible)||notices.some(value=>/^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are human)(?:[.!:]|$)/i.test(value)))return 'challenge';
  // Same ordering as the read: exact signed-in controls, then the unique enabled
  // menu, whose canonical signed-out text means there is nothing to open.
  // Generic Sign In links elsewhere never block or authorize anything.
  const links=(pattern:RegExp):boolean=>query('a,button,[role="button"]').filter(visible).some(element=>{
   const label=normalize(element.getAttribute('aria-label')??''),text=normalize(element.textContent??'');
   return [label,text,normalize(label+' '+text)].some(value=>pattern.test(value));
  });
  if(links(/^sign out$/i)||links(/^my account$/i))return 'state-changed';
  const menus=query('button').filter(element=>visible(element)&&/^your account$/i.test(normalize(element.getAttribute('aria-label')??''))&&['menu','true'].includes(element.getAttribute('aria-haspopup')??'')) as HTMLButtonElement[];
  // v7 banner variant, same scope as the read (legacy menu elements excluded,
  // banner + nav ancestry, no footer/main). Its presence means nothing to open,
  // and beside a legacy menu it is a conflict; the sign-in control is never clicked.
  const anchored=(element:Element)=>{
   let banner=false,nav=false,outside=false,node:Element|null=element,steps=0;
   while(node&&steps++<512){
    node=node.parentElement??(node.getRootNode() instanceof ShadowRoot?(node.getRootNode() as ShadowRoot).host:null);if(!node)break;
    const tag=node.tagName,role=node.getAttribute('role');
    if(role==='banner')banner=true;if(tag==='NAV'||role==='navigation')nav=true;if(tag==='FOOTER'||role==='contentinfo'||tag==='MAIN'||role==='main')outside=true;
   }
   return node===null&&banner&&nav&&!outside;
  };
  const bannerSignIn=query('a,button,[role="button"]').filter(element=>{
   if(!visible(element)||menus.includes(element as HTMLButtonElement))return false;
   const label=normalize(element.getAttribute('aria-label')??''),text=normalize(element.textContent??'');
   return [label,text,normalize(label+' '+text)].some(value=>/^(?:your account )?sign in or join$/i.test(value))&&anchored(element);
  });
  if(bannerSignIn.length>0)return menus.length===0?'state-changed':'ambiguous';
  if(menus.length===0)return 'absent';if(menus.length>1)return 'ambiguous';
  const menu=menus[0]!;
  if(menu.disabled||menu.matches(':disabled')||menu.getAttribute('aria-disabled')==='true')return 'disabled';
  const text=normalize(menu.textContent??'');
  if([text,normalize(normalize(menu.getAttribute('aria-label')??'')+' '+text)].some(value=>/^(?:your account )?sign in or join$/i.test(value)))return 'state-changed';
  if(menu.getAttribute('aria-expanded')==='true')return 'expanded';
  // A form-associated submit-capable button could submit; refuse it.
  if(menu.type!=='button'&&menu.form!==null)return 'unsafe-control';
  menu.click();return 'clicked';
 }catch{return 'read-failed';}
}
