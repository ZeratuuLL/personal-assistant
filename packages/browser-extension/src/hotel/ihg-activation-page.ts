// Serialized into one pinned document (ISOLATED world, read-only). It repeats the
// existing `ihgAccountPage` visibility, naming, Sign In / sign-out, password,
// refusal and challenge rules literally (a serialized function cannot import
// them); a test keeps the copies equal. Only fixed booleans leave the page.
export type IhgActivationPageResult={state:'site-changed'}|{state:'read';signIn:boolean;signOut:boolean;password:boolean;challenge:boolean;refusal:boolean};
export function ihgActivationHeader(href:string):IhgActivationPageResult{
 if(location.origin!=='https://www.ihg.com'||location.href!==href)return {state:'site-changed'};
 const visible=(element:Element)=>element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden';
 const name=(element:Element)=>(element.getAttribute('aria-label')??element.textContent??'').replace(/\s+/g,' ').trim();
 // Activation v2 / account v13: only visible hooked anchors inside a visible header.
 const headers=[...document.querySelectorAll('header,[role="banner"]')].filter(visible);
 const inHeader=(element:Element)=>headers.some(root=>root.contains(element));
 const signOut=[...document.querySelectorAll('a.login-signout')].some(element=>inHeader(element)&&visible(element)&&/^(?:sign out|log out)$/i.test(name(element)));
 // Activation v3 / account v14: a strict Sign In, or the rendered fallback anchor
 // (aria-label exactly "Account Home", rendered text exactly the Sign In wording).
 const signIn=[...document.querySelectorAll('a.login-signin')].some(element=>inHeader(element)&&visible(element)&&(/^sign in(?: \/ join for free)?$/i.test(name(element))||
  (element.getAttribute('aria-label')??'').replace(/\s+/g,' ').trim()==='Account Home'&&typeof (element as HTMLElement).innerText==='string'&&
  /^sign in(?: \/ join for free)?$/i.test((element as HTMLElement).innerText.replace(/\s+/g,' ').trim())));
 const password=[...document.querySelectorAll('input[type="password"]')].some(visible);
 const refusal=[...document.querySelectorAll('h1,h2,[role="alert"]')].some(element=>visible(element)&&/^(?:access denied|forbidden)(?:\b|$)/i.test((element.textContent??'').trim()));
 const challenge=[...document.querySelectorAll('h1,h2,[role="alert"]')].some(element=>visible(element)&&/^(?:verify (?:your identity|you are human)|verification required|enter (?:the )?(?:verification|security) code)(?:\b|$)/i.test((element.textContent??'').trim()))||
  [...document.querySelectorAll('iframe[title*="captcha" i],iframe[title*="challenge" i],input[autocomplete="one-time-code"]')].some(visible);
 if(location.origin!=='https://www.ihg.com'||location.href!==href)return {state:'site-changed'};
 return {state:'read',signIn,signOut,password,challenge,refusal};
}
export function validIhgActivationPageResult(value:unknown):value is IhgActivationPageResult{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>,keys=Object.keys(v).sort().join(',');
 if(v.state==='site-changed')return keys==='state';
 return v.state==='read'&&keys==='challenge,password,refusal,signIn,signOut,state'&&['signIn','signOut','password','challenge','refusal'].every(key=>typeof v[key]==='boolean');
}
