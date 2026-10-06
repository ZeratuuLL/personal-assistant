// Developer-only native-two-room room link picker. Serialized alone into ISOLATED on
// the pinned landed results document: it returns the site's own select-room-rate
// href for the first property (document order) whose stay parameters equal the
// landed ones, or a finite refusal. The href stays inside the worker; nothing here
// is exported to an artifact. It never clicks, navigates or fetches.
export type IhgNativeRoomAnchor={status:'selected';href:string}|{status:'none'|'ambiguous'|'changed'};
export function ihgNativeRoomAnchor(pinnedHref:string):IhgNativeRoomAnchor {
 try{
  if(window!==window.top||location.href!==pinnedHref||location.origin!=='https://www.ihg.com'||!['interactive','complete'].includes(document.readyState))return {status:'changed'};
  const landed=new URL(pinnedHref),stay=['qCiD','qCoD','qCiMy','qCoMy','qRms','qAdlt','qChld'];
  if(landed.pathname!==('/hotels/us/en/find-hotels/hotel-search')||stay.some(name=>landed.searchParams.getAll(name).length!==1))return {status:'changed'};
  const anchors=[...document.querySelectorAll('a[href]')];if(anchors.length>4000)return {status:'none'};
  const byCode=new Map<string,Set<string>>();let first:string|null=null;
  for(const anchor of anchors){
   let url:URL;try{url=new URL(anchor.getAttribute('href')??'',pinnedHref);}catch{continue;}
   if(url.origin!=='https://www.ihg.com'||url.username||url.password||url.hash||url.pathname!=='/hotels/us/en/find-hotels/select-roomrate'||url.href.length>4096)continue;
   if(stay.some(name=>url.searchParams.getAll(name).length!==1||url.searchParams.get(name)!==landed.searchParams.get(name)))continue;
   const codes=url.searchParams.getAll('qSlH');if(codes.length!==1||!/^[A-Z0-9]{5}$/.test(codes[0]!))continue;
   const code=codes[0]!;first??=code;const hrefs=byCode.get(code)??new Set<string>();hrefs.add(url.href);byCode.set(code,hrefs);
  }
  if(first===null)return {status:'none'};
  const hrefs=[...byCode.get(first)!];if(hrefs.length!==1)return {status:'ambiguous'};
  return location.href===pinnedHref?{status:'selected',href:hrefs[0]!}:{status:'changed'};
 }catch{return {status:'changed'};}
}
