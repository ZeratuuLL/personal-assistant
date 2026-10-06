import type {MarriottPublicQuery} from './marriott-public-query.js';
// Rendered points evidence (shared by the ordinary Marriott points step and the
// developer observation): finite checks, public names and tokenized rate labels.
type MarriottPointsObservationQuery=MarriottPublicQuery;
export const marriottPointsRenderedChecks=['equal','not-equal','unavailable'] as const;
export const marriottPointsLabelWords=['points','pts','point','night','nightly','per','avg','from','cash','plus','+','USD','$','/','total','stay','W'] as const;
export interface MarriottPointsRenderedEvidence {
 destination:typeof marriottPointsRenderedChecks[number];checkIn:typeof marriottPointsRenderedChecks[number];checkOut:typeof marriottPointsRenderedChecks[number];guests:typeof marriottPointsRenderedChecks[number];
 candidateCount:number;noNumberCount:number;truncated:boolean;candidates:{name:string|null;tokens:(number|typeof marriottPointsLabelWords[number])[]}[];
 // Layout evidence inside one concrete <main> results region (`absent` means none was
 // found and every count is zero, unverified): anchors by fixed path family, tokenized
 // non-anchor rate-like labels, and counts of explicit no-results/unavailable wording.
 region:'main'|'absent';anchorFamilies:{availabilityCalendar:number;property:number;search:number;other:number};
 unanchored:{count:number;truncated:boolean;labels:(number|typeof marriottPointsLabelWords[number])[][]};messages:{noResults:number;unavailable:number};
}
export type MarriottPointsRenderedHints={state:'sampled';destinationHint:boolean;rateHint:boolean}|{state:'context-changed'};
export type MarriottPointsRenderedRead={state:'read';evidence:MarriottPointsRenderedEvidence}|{state:'context-changed'};
export type MarriottPointsRenderedPageResult=MarriottPointsRenderedHints|MarriottPointsRenderedRead;
// Serialized alone in ISOLATED, read-only, on the pinned points document. It repeats
// the ordinary cash reader's guards, rendered header/guest checks, rate-anchor and
// naming rules (marriott-public-price-page.ts) without its cash-URL requirement.
// Continuity: the original document and the pinned href up to the cash reader's
// presentation pairs and literal #/0/ only (every other key and value, including
// useRewardsPoints and each date field, stays exact). `hints` exports only two booleans; `evidence` exports
// only finite checks, public property names and tokenized rate labels; the
// destination field's value is read through the native getter only to compare it.
export function marriottPointsRenderedPage(href:string,q:MarriottPointsObservationQuery,mode:'hints'):MarriottPointsRenderedHints;
export function marriottPointsRenderedPage(href:string,q:MarriottPointsObservationQuery,mode:'evidence'):MarriottPointsRenderedRead;
export function marriottPointsRenderedPage(href:string,q:MarriottPointsObservationQuery,mode:'hints'|'evidence'):MarriottPointsRenderedPageResult {
 // Self-contained copy of marriottPublicPriceUrlsEquivalent (marriott-price-url-change.ts).
 function marriottPublicPriceUrlsEquivalent(expected:unknown,current:unknown):boolean {
  const parse=(value:unknown)=>{
   if(typeof value!=='string'||value.length===0||value.length>8192||/[\x00-\x20\x7f]/.test(value))return null;
   const fragment=value.indexOf('#');if(fragment!==-1&&value.slice(fragment)!=='#/0/')return null;
   try{
    decodeURIComponent(value);const url=new URL(value);
    if(url.origin!=='https://www.marriott.com'||url.pathname!=='/search/findHotels.mi'||url.username||url.password||url.hash!==(fragment===-1?'':'#/0/'))return null;
    const query=new Map<string,string[]>();let entries=0;
    for(const [key,value] of url.searchParams){if(++entries>128)return null;const values=query.get(key)??[];values.push(value);query.set(key,values);}
    for(const [key,value] of [['deviceType','desktop-web'],['view','list']] as const){
     const values=query.get(key);if(values&&(values.length!==1||values[0]!==value))return null;query.delete(key);
    }
    return query;
   }catch{return null;}
  };
  const before=parse(expected),after=parse(current);if(!before||!after||before.size!==after.size)return false;
  for(const [key,values] of before){const other=after.get(key);if(!other||values.length!==other.length||values.some((value,index)=>value!==other[index]))return false;}
  return true;
 }
 const exact=()=>{try{const url=new URL(href);return typeof href==='string'&&location.href===href&&url.origin==='https://www.marriott.com'&&url.pathname==='/search/findHotels.mi';}catch{return false;}};
 const original=document,same=()=>document===original&&['interactive','complete'].includes(document.readyState)&&(exact()||marriottPublicPriceUrlsEquivalent(href,location.href));
 const changed:{state:'context-changed'}={state:'context-changed'};
 if(mode!=='hints'&&mode!=='evidence')return changed;
 const accountContext=/[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|register|enroll|member|loyalty|confirmation|payment|receipt|checkout/i;
 const privateText=/[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|member|loyalty|bonvoy|confirmation|payment|receipt|recent|history|saved/i;
 const sensitive=(e:Element)=>{
  if(!['INPUT','SELECT','TEXTAREA','BUTTON'].includes(e.tagName))return false;
  const type=(e.getAttribute('type')??'').toLowerCase(),autocomplete=e.getAttribute('autocomplete')??'';
  return ['password','email'].includes(type)||autocomplete.length>256||autocomplete.split(/\s+/).some(token=>/^(?:cc-.*|current-password|new-password|one-time-code|username|email)$/i.test(token));
 };
 const safe=(s:string,max:number)=>s.trim().length>0&&s.length<=max&&!privateText.test(s)&&!/[<>]|https?:\/\//i.test(s);
 const normalize=(s:string)=>s.normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
 const place=(s:string)=>s.normalize('NFKC').replace(/(?:,|\s)\s*(?:United States|USA|US)\s*$/i,', USA').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
 const skipped=new Set(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','IFRAME','INPUT','SELECT','TEXTAREA']);
 const evidence:MarriottPointsRenderedEvidence={destination:'unavailable',checkIn:'unavailable',checkOut:'unavailable',guests:'unavailable',candidateCount:0,noNumberCount:0,truncated:false,candidates:[],
  region:'absent',anchorFamilies:{availabilityCalendar:0,property:0,search:0,other:0},unanchored:{count:0,truncated:false,labels:[]},messages:{noResults:0,unavailable:0}};
 const words=['points','pts','point','night','nightly','per','avg','from','cash','plus','+','USD','$','/','total','stay'];
 // Tokens: numbers (commas allowed), fixed words, `W` for any other word.
 const tokens=(label:string)=>{
  const out:MarriottPointsRenderedEvidence['candidates'][number]['tokens']=[];
  for(const match of label.matchAll(/(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)|([A-Za-z]+)|([+$/])/g)){
   if(out.length>=24)break;
   if(match[1]!==undefined){const value=Number(match[1].replace(/,/g,''));if(Number.isFinite(value)&&value>=0&&value<=10_000_000)out.push(value);else out.push('W');continue;}
   const word=match[2]??match[3]!,known=words.find(item=>item.toLowerCase()===word.toLowerCase());
   out.push((known??'W') as MarriottPointsRenderedEvidence['candidates'][number]['tokens'][number]);
  }
  return out;
 };
 try{
  if(!same())return changed;
  const all=[...document.querySelectorAll('*')];
  if(all.length>6000)return !same()?changed:mode==='hints'?{state:'sampled',destinationHint:false,rateHint:false}:{state:'read',evidence};
  const sensitiveControls=all.filter(sensitive),authForms=new Set<Element>();
  for(const e of sensitiveControls){const form=(e as HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement|HTMLButtonElement).form;if(form)authForms.add(form);}
  const visibleCache=new Map<Element,boolean>(),contextCache=new Map<Element,boolean>();
  const visible=(e:Element):boolean=>{
   if(visibleCache.has(e))return visibleCache.get(e)!;let current:Element|null=e,n=0,ok=true;
   while(current){if(++n>64){ok=false;break;}const style=getComputedStyle(current);if(current.hasAttribute('hidden')||current.getAttribute('aria-hidden')==='true'||style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'){ok=false;break;}current=current.parentElement;}
   if(ok&&e.getClientRects().length===0)ok=false;visibleCache.set(e,ok);return ok;
  };
  const publicContext=(e:Element):boolean=>{
   if(contextCache.has(e))return contextCache.get(e)!;let current:Element|null=e,n=0,ok=true;
   while(current){
    if(++n>64||authForms.has(current)||current.tagName==='FOOTER'){ok=false;break;}
    for(const attr of ['id','name','role','aria-label','data-testid','autocomplete',...(current.tagName==='FORM'?['action']:[])]){const v=current.getAttribute(attr);if(v!==null&&(v.length>512||accountContext.test(v)||/recent|history|saved/i.test(v))){ok=false;break;}}
    const classes=current.getAttribute('class')??'';
    if(classes.length<=2048&&/(?:^|[\s_-])(?:account|profile|password|credential|login|signin|member|loyalty|payment|recent|history|saved)(?:$|[\s_-])/i.test(classes))ok=false;
    if(!ok)break;current=current.parentElement;
   }contextCache.set(e,ok);return ok;
  };
  const text=(e:Element,max:number):string|null=>{
   if(!visible(e)||!publicContext(e))return null;
   for(const name of ['aria-label','title']){const v=e.getAttribute(name);if(v!==null){if(v.length<=128&&!privateText.test(v)&&/^\s*$/.test(v))continue;const s=v.replace(/\s+/g,' ').trim();return safe(s,max)?s:null;}}
   const queue:Node[]=[e];let raw='',nodes=0;
   while(queue.length){const node=queue.pop()!;if(++nodes>256)return null;
    if(node.nodeType===1){const child=node as Element;if(skipped.has(child.tagName)||!visible(child)||!publicContext(child))continue;for(let i=child.childNodes.length-1;i>=0;i--)queue.push(child.childNodes[i]!);}
    else if(node.nodeType===3){raw+=node.nodeValue??'';if(raw.length>1024)return null;}
   }const s=raw.replace(/\s+/g,' ').trim();return safe(s,max)?s:null;
  };
  // Destination: the same results-page field and label rule as the cash reader.
  const fields=all.filter(e=>e.id==='search-destination');
  const fieldShape=fields.length===1&&fields[0] instanceof HTMLInputElement&&fields[0].getAttribute('name')==='destinationAddress.destination'&&(fields[0].getAttribute('type')??'text').toLowerCase()==='text'&&visible(fields[0])&&publicContext(fields[0])&&!sensitive(fields[0]);
  const rateAnchor=(e:Element)=>{
   if(e.tagName!=='A'||!visible(e)||!publicContext(e))return null;
   try{const link=new URL(e.getAttribute('href')??'',href);return link.origin==='https://www.marriott.com'&&!link.username&&!link.password&&link.pathname==='/search/availabilityCalendar.mi'?link:null;}catch{return null;}
  };
  // Hints: field shape and any public rate anchor only; no value, label or name is read.
  if(mode==='hints'){const rateHint=all.some(e=>rateAnchor(e)!==null);return same()?{state:'sampled',destinationHint:fieldShape,rateHint}:changed;}
  if(fieldShape&&fields[0] instanceof HTMLInputElement){
   const field=fields[0],getter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.get;
   const label=['aria-label','placeholder','title'].map(name=>field.getAttribute(name)).find(value=>value!==null&&value.trim()!=='')??null;
   if(getter&&label!==null&&label.trim()==='Destination'){const value=getter.call(field) as string;if(value.trim()!==''&&safe(value,160))evidence.destination=place(value)===place(q.destination)?'equal':'not-equal';}
  }
  const buttons=all.filter(e=>e.tagName==='BUTTON'&&visible(e)&&publicContext(e)),labels=buttons.map(e=>text(e,160));
  const header=(kind:string,v:string):MarriottPointsRenderedEvidence['checkIn']=>{
   const shown=labels.filter((s):s is string=>s!==null&&new RegExp('^CHECK '+kind+'\\s*(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\\s*[A-Z][a-z]{2}\\s+\\d{1,2}$','i').test(s));
   if(shown.length!==1)return 'unavailable';
   const month=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(v.slice(5,7))-1],day=String(Number(v.slice(8,10)));
   return new RegExp('^CHECK '+kind+'\\s*(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\\s*'+month+'\\s+'+day+'$','i').test(shown[0]!)?'equal':'not-equal';
  };
  evidence.checkIn=header('IN',q.checkIn);evidence.checkOut=header('OUT',q.checkOut);
  const guests=buttons.filter(e=>e.id==='rooms_and_guests_section');
  if(guests.length===1){const s=text(guests[0]!,160);if(s!==null&&/^\d+ Rooms?, \d+ Guests?$/i.test(s))evidence.guests=new RegExp('^1 Room, '+q.adults+' Guest'+(q.adults===1?'':'s')+'$','i').test(s)?'equal':'not-equal';}
  // Rate candidates and names: the cash reader's anchor and pairing rules.
  const named=buttons.filter(e=>!e.hasAttribute('type')).map(e=>({element:e,label:text(e,256)})).filter((x):x is {element:Element;label:string}=>x.label!==null);
  const counts=new Map<string,number>();for(const x of named)counts.set(normalize(x.label),(counts.get(normalize(x.label))??0)+1);
  const names=named.filter(x=>counts.get(normalize(x.label))===1&&x.label!=='Go To Details opens in New window');
  const rates:{element:Element;label:string;href:string}[]=[];
  for(const e of all){
   const link=rateAnchor(e);if(!link)continue;const s=text(e,160);if(!s)continue;
   rates.push({element:e,label:s,href:link.href});if(rates.length>2048)break;
  }
  evidence.candidateCount=Math.min(rates.length,2048);
  for(const rate of rates.slice(0,2048)){
   const labelTokens=tokens(rate.label);
   if(!labelTokens.some(token=>typeof token==='number'))evidence.noNumberCount++;
   if(evidence.candidates.length>=10){evidence.truncated=true;continue;}
   let container=rate.element.parentElement,name:string|null=null;
   for(let depth=0;container&&depth<12;depth++,container=container.parentElement){
    if(!publicContext(container)||sensitiveControls.some(e=>container!.contains(e)))break;
    const eligible=names.filter(n=>container!.contains(n.element)),products=rates.filter(r=>container!.contains(r.element));
    const distinctNames=new Map(eligible.map(n=>[normalize(n.label),n.label])),distinctRates=new Set(products.map(r=>JSON.stringify([normalize(r.label),r.href])));
    if(distinctNames.size>1||distinctRates.size>1)break;
    if(distinctNames.size===1&&distinctRates.size===1){const value=[...distinctNames.values()][0]!;name=value.length<=160&&safe(value,160)?value:null;break;}
   }
   evidence.candidates.push({name,tokens:labelTokens});
  }
  // Layout evidence only inside one concrete visible public <main> results region;
  // without it everything stays zero and the region is reported `absent` (unverified).
  // Navigation, header, footer and account contexts never count as results.
  const mains=all.filter(e=>e.tagName==='MAIN'),region=mains.length===1&&visible(mains[0]!)&&publicContext(mains[0]!)?mains[0]!:null;
  if(region){
   evidence.region='main';
   const chrome=(e:Element)=>{for(let c:Element|null=e,n=0;c&&c!==region;c=c.parentElement){if(++n>64||['NAV','HEADER','FOOTER','ASIDE','FORM','DIALOG'].includes(c.tagName)||['navigation','banner','contentinfo','dialog','search'].includes(c.getAttribute('role')??''))return true;}return false;};
   const inside=all.filter(e=>e!==region&&region.contains(e)&&visible(e)&&publicContext(e)&&!chrome(e));
   const cap=(n:number)=>Math.min(n,2048);
   for(const e of inside){
    if(e.tagName!=='A')continue;
    let link:URL;try{link=new URL(e.getAttribute('href')??'',href);}catch{continue;}
    if(link.origin!=='https://www.marriott.com'||link.username||link.password)continue;
    const family=link.pathname==='/search/availabilityCalendar.mi'?'availabilityCalendar':/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?hotels\//i.test(link.pathname)?'property':link.pathname.startsWith('/search/')?'search':'other';
    evidence.anchorFamilies[family]=cap(evidence.anchorFamilies[family]+1);
   }
   // Minimal non-anchor elements whose public text has a number and a points or
   // currency word: tokens only, never a name. Explicit no-availability wording is
   // counted by fixed class; nothing else about the text leaves.
   const priced=/\d/,rateWord=/(?<![a-z])(?:points?|pts)(?![a-z])|\$|\bUSD\b/i,noResults=/\bno (?:hotels|results|properties)\b|\b0 (?:hotels|results)\b|\bwe (?:couldn'?t|could not|were unable to) find\b/i,unavailable=/\b(?:sold out|not available|unavailable|no availability|no rooms)\b/i;
   const labelOf=new Map<Element,string>(),matches=(e:Element,test:(s:string)=>boolean)=>{if(e.closest('a')||e.querySelector('a,nav,header,footer,aside,form,dialog,[role="navigation"],[role="banner"],[role="contentinfo"],[role="dialog"],[role="search"]'))return false;if(!labelOf.has(e))labelOf.set(e,text(e,160)??'');const s=labelOf.get(e)!;return s!==''&&test(s);};
   const minimal=(test:(s:string)=>boolean)=>{const found=inside.filter(e=>!skipped.has(e.tagName)&&matches(e,test)).slice(0,2048);return found.filter(e=>!found.some(other=>other!==e&&e.contains(other)));};
   const labels=minimal(s=>priced.test(s)&&rateWord.test(s));
   evidence.unanchored.count=cap(labels.length);
   for(const e of labels){if(evidence.unanchored.labels.length>=10){evidence.unanchored.truncated=true;break;}evidence.unanchored.labels.push(tokens(labelOf.get(e)!));}
   evidence.messages.noResults=Math.min(50,minimal(s=>noResults.test(s)).length);evidence.messages.unavailable=Math.min(50,minimal(s=>unavailable.test(s)).length);
  }
  return same()?{state:'read',evidence}:changed;
 }catch{return changed;}
}
// Exact keys per mode: hints only `sampled` with two booleans, evidence only `read`
// (its evidence object is checked separately by the closed evidence validator).
export function validMarriottPointsRenderedPageResult(value:unknown,mode:'hints'):value is MarriottPointsRenderedHints;
export function validMarriottPointsRenderedPageResult(value:unknown,mode:'evidence'):value is MarriottPointsRenderedRead;
export function validMarriottPointsRenderedPageResult(value:unknown,mode:'hints'|'evidence'):boolean {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const keys=Object.keys(value).sort().join(','),record=value as Record<string,unknown>;
 if(record.state==='context-changed')return keys==='state';
 if(mode==='hints')return record.state==='sampled'&&keys==='destinationHint,rateHint,state'&&typeof record.destinationHint==='boolean'&&typeof record.rateHint==='boolean';
 return mode==='evidence'&&record.state==='read'&&keys==='evidence,state';
}
