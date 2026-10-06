// Fixed bounded refusal markers only; raw page text is never exported.
export function ihgDirectRefusalPage(href:string):'none'|'access-denied'|'rate-limited'|'challenge'|'login-context'|'untrusted'|'limit'{
 if(window!==window.top||location.origin!=='https://www.ihg.com'||location.href!==href)return 'untrusted';
 const root=document.documentElement;
 const visible=(e:Element)=>{if(!e.isConnected||!e.getClientRects().length)return false;let p:Element|null=e,depth=0;while(p){if(++depth>64)throw Error('limit');if(p.hasAttribute('hidden')||p.getAttribute('aria-hidden')==='true')return false;const s=getComputedStyle(p);if(s.display==='none'||s.visibility==='hidden'||s.visibility==='collapse'||s.opacity==='0')return false;p=p.parentElement;}return true;};
 try{
  const walker=document.createTreeWalker(root,1);let node:Node|null=walker.currentNode,visited=0,markers=0;
  while(node){if(++visited>4096)return 'limit';const e=node as Element;
   if(e.matches('h1,h2,[role="alert"],iframe[title*="captcha" i],iframe[title*="challenge" i],input[autocomplete="one-time-code"],input[type="password"],input[autocomplete="current-password"],input[autocomplete="new-password"]')){
    if(++markers>512)return 'limit';if(visible(e)){
     if(e.matches('iframe,input[autocomplete="one-time-code"]'))return 'challenge';
     if(e.matches('input'))return 'login-context';
     const text=e.textContent??'';if(text.length<=512){const label=text.trim();if(/^(?:access denied|forbidden|request (?:was )?(?:blocked|rejected))\b/i.test(label))return 'access-denied';if(/^(?:too many requests|rate limit(?:ed| exceeded)?|429\b)/i.test(label))return 'rate-limited';if(/^(?:verify (?:your identity|you are human|that you are human)|verification required|security (?:check|verification)|enter (?:the )?(?:verification|security) code)\b/i.test(label))return 'challenge';}
    }
   }node=walker.nextNode();
  }
  return location.href===href&&document.documentElement===root?'none':'untrusted';
 }catch{return 'limit';}
}
