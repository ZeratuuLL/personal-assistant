export interface HyattAccountIdentityPageResult {state:'ready'|'signed-out'|'challenge'|'access-denied'|'context-changed';candidates:string[]}

export function validHyattAccountIdentityPageResult(value:unknown):value is HyattAccountIdentityPageResult {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const record=value as Record<string,unknown>;
 if(Object.keys(record).sort().join(',')!=='candidates,state'||!['ready','signed-out','challenge','access-denied','context-changed'].includes(String(record.state))||!Array.isArray(record.candidates)||record.candidates.length>8||record.candidates.some(candidate=>typeof candidate!=='string'||!/^[a-f0-9]{64}$/.test(candidate))||new Set(record.candidates).size!==record.candidates.length)return false;
 return record.state==='ready'||record.candidates.length===0;
}

// Serialized alone in ISOLATED, into one pinned, owned Hyatt loyalty document.
// Only narrow, exact-label member/account fields are read; no raw candidate
// value, page text, HTML, cookie, storage, request/response body or token ever
// leaves this function. Every returned candidate is a salted SHA-256 digest.
export async function hyattAccountIdentityPage(href:string,salt:string):Promise<HyattAccountIdentityPageResult> {
 const empty=(state:HyattAccountIdentityPageResult['state']):HyattAccountIdentityPageResult=>({state,candidates:[]});
 const pinned=()=>location.origin==='https://www.hyatt.com'&&location.href===href;
 const visible=(element:Element)=>element.isConnected&&element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden';
 const normalize=(value:string)=>value.replace(/\s+/g,' ').trim();
 try{
  if(!pinned()||!/^[a-f0-9]{64}$/.test(salt))return empty('context-changed');
  const notices=[...document.querySelectorAll('h1,h2,[role="alert"]')].filter(visible).map(element=>normalize(element.textContent??''));
  if(notices.some(value=>/^(?:Access Denied|Forbidden|Request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i.test(value)))return empty('access-denied');
  if([...document.querySelectorAll('input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]')].some(visible)||notices.some(value=>/^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are human)(?:[.!:]|$)/i.test(value)))return empty('challenge');
  const links=(pattern:RegExp):boolean=>[...document.querySelectorAll('a,button,[role="button"]')].filter(visible).some(element=>pattern.test(normalize(element.getAttribute('aria-label')??element.textContent??'')));
  const signedOut=links(/^sign in$/i)||links(/^join(?: now)?$/i);
  const signedIn=links(/^sign out$/i)||links(/^my account$/i);
  if(!signedIn)return signedOut?empty('signed-out'):empty('context-changed');
  const labeled=(pattern:RegExp):HTMLElement[]=>[...document.querySelectorAll<HTMLLabelElement>('label')].flatMap(label=>{
   if(!visible(label)||!pattern.test(normalize(label.textContent??'')))return [];
   const control=label.control??label.querySelector('input,span,div');
   return control instanceof HTMLElement&&visible(control)?[control]:[];
  });
  const patterns=[/^Member ID$/i,/^World of Hyatt Number$/i];
  const raw:string[]=[];
  for(const pattern of patterns){
   const matches=labeled(pattern);if(matches.length===0)continue;if(matches.length>1)return empty('context-changed');
   const control=matches[0]!,value=normalize(control instanceof HTMLInputElement?control.value:control.textContent??'');
   if(!/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(value))return empty('context-changed');
   raw.push(value);
  }
  if(!pinned())return empty('context-changed');
  if(raw.length===0)return empty('ready');
  const digests:string[]=[];
  for(const value of raw){
   const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(salt+'\0'+value));
   const digest=[...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('');if(!digests.includes(digest))digests.push(digest);
  }
  if(!pinned())return empty('context-changed');
  return {state:'ready',candidates:digests};
 }catch{return empty('context-changed');}
}
