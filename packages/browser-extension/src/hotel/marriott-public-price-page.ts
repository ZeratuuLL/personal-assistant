import type {MarriottPublicQuery} from './marriott-public-query.js';
import type {MarriottDestinationProof,MarriottPublicPricePage,MarriottPublicProperty} from './marriott-public-price-protocol.js';
// Serialized alone. No source href, field value or account evidence is exported.
export function marriottPublicPricePage(href:string,q:MarriottPublicQuery,label:string,limit:number):MarriottPublicPricePage {
 let destinationProof:MarriottDestinationProof|null=null;
 const observedAt=Date.now(),empty=(status:MarriottPublicPricePage['status']):MarriottPublicPricePage=>({status,destinationProof,properties:[],failures:[],candidateCount:0,propertyCount:0,truncated:false,observedAt});
 const privateText=/[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|member|loyalty|bonvoy|confirmation|payment|receipt|recent|history|saved/i;
 const accountContext=/[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|register|enroll|member|loyalty|confirmation|payment|receipt|checkout/i;
 const safe=(s:string,max:number)=>s.trim().length>0&&s.length<=max&&!privateText.test(s)&&!/[<>]|https?:\/\//i.test(s);
 const normalize=(s:string)=>s.normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
 const place=(s:string)=>s.normalize('NFKC').replace(/(?:,|\s)\s*(?:United States|USA|US)\s*$/i,', USA').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
 const skipped=new Set(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','IFRAME','INPUT','SELECT','TEXTAREA']);
 try{
  if(location.href!==href||location.origin!=='https://www.marriott.com'||!Number.isInteger(limit)||limit<1||limit>40)return empty('site-changed');
  const url=new URL(href);if(url.username||url.password||url.pathname!=='/search/findHotels.mi')return empty('query-unverified');
  const display=(v:string)=>v.slice(5,7)+'/'+v.slice(8,10)+'/'+v.slice(0,4);
  const managed:Record<string,string>={fromDate:display(q.checkIn),fromDateDefaultFormat:display(q.checkIn),'t-start':display(q.checkIn),toDate:display(q.checkOut),toDateDefaultFormat:display(q.checkOut),fromToDate_submit:display(q.checkOut),'t-end':display(q.checkOut),lengthOfStay:String((Date.parse(q.checkOut)-Date.parse(q.checkIn))/86400000),roomCount:'1',numAdultsPerRoom:String(q.adults),childrenCount:'0',useRewardsPoints:'false'};
  if(Object.entries(managed).some(([k,v])=>url.searchParams.getAll(k).length!==1||url.searchParams.get(k)!==v)||url.searchParams.getAll('destinationAddress.destination').length!==1||place(url.searchParams.get('destinationAddress.destination')??'')!==place(label))return empty('query-unverified');
  const all=[...document.querySelectorAll('*')];if(all.length>6000)return empty('site-changed');
  const visibleCache=new Map<Element,boolean>(),contextCache=new Map<Element,boolean>(),authForms=new Set<Element>();
  const visible=(e:Element):boolean=>{
   if(visibleCache.has(e))return visibleCache.get(e)!;let current:Element|null=e,n=0,ok=true;
   while(current){if(++n>64){ok=false;break;}const style=getComputedStyle(current);if(current.hasAttribute('hidden')||current.getAttribute('aria-hidden')==='true'||style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'){ok=false;break;}current=current.parentElement;}
   if(ok&&e.getClientRects().length===0)ok=false;visibleCache.set(e,ok);return ok;
  };
  const publicContext=(e:Element):boolean=>{
   if(contextCache.has(e))return contextCache.get(e)!;let current:Element|null=e,n=0,ok=true;
   while(current){
    if(++n>64||authForms.has(current)||['FOOTER'].includes(current.tagName)){ok=false;break;}
    for(const attr of ['id','name','role','aria-label','data-testid','autocomplete',...(current.tagName==='FORM'?['action']:[])]){const v=current.getAttribute(attr);if(v!==null&&(v.length>512||accountContext.test(v)||/recent|history|saved/i.test(v))){ok=false;break;}}
    const classes=current.getAttribute('class')??'';
    if(classes.length<=2048&&/(?:^|[\s_-])(?:account|profile|password|credential|login|signin|member|loyalty|payment|recent|history|saved)(?:$|[\s_-])/i.test(classes))ok=false;
    if(!ok)break;current=current.parentElement;
   }contextCache.set(e,ok);return ok;
  };
  const sensitive=(e:Element)=>{
   if(!['INPUT','SELECT','TEXTAREA','BUTTON'].includes(e.tagName))return false;
   const type=(e.getAttribute('type')??'').toLowerCase(),autocomplete=e.getAttribute('autocomplete')??'';
   return ['password','email'].includes(type)||autocomplete.length>256||autocomplete.split(/\s+/).some(token=>/^(?:cc-.*|current-password|new-password|one-time-code|username|email)$/i.test(token));
  };
  const sensitiveControls=all.filter(sensitive);
  for(const e of sensitiveControls){const form=(e as HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement|HTMLButtonElement).form;if(form)authForms.add(form);}
  const text=(e:Element,max:number):string|null=>{
   if(!visible(e)||!publicContext(e))return null;
   for(const name of ['aria-label','title']){const v=e.getAttribute(name);if(v!==null){if(v.length<=128&&!privateText.test(v)&&/^\s*$/.test(v))continue;const normalized=v.replace(/\s+/g,' ').trim();return safe(normalized,max)?normalized:null;}}
   const queue:Node[]=[e];let raw='',nodes=0;
   while(queue.length){const node=queue.pop()!;if(++nodes>256)return null;
    if(node.nodeType===1){const child=node as Element;if(skipped.has(child.tagName)||!visible(child)||!publicContext(child))continue;for(let i=child.childNodes.length-1;i>=0;i--)queue.push(child.childNodes[i]!);}
    else if(node.nodeType===3){raw+=node.nodeValue??'';if(raw.length>1024)return null;}
   }const s=raw.replace(/\s+/g,' ').trim();return safe(s,max)?s:null;
  };
  for(const e of all.filter(e=>['H1','H2','H3'].includes(e.tagName)||e.getAttribute('role')==='alert')){
   const s=text(e,240);if(!s)continue;
   if(/^(?:access denied|forbidden|request (?:was )?(?:blocked|rejected))[.!]?$/i.test(s))return empty('access-denied');
   if(/^(?:verify (?:that )?you are (?:a )?human|security (?:check|verification)|checking your browser)[.!]?$/i.test(s))return empty('challenge');
   if(/^(?:too many requests|rate limit(?:ed| exceeded)?)[.!]?$/i.test(s))return empty('rate-limited');
  }
  // Grounded in the actual results-page control, not the homepage autocomplete.
  const destinations=all.filter(e=>e instanceof HTMLInputElement&&e.id==='search-destination'&&e.getAttribute('name')==='destinationAddress.destination'&&(e.getAttribute('type')??'text').toLowerCase()==='text'&&visible(e)&&publicContext(e));
  if(destinations.length!==1){destinationProof=destinations.length?'ambiguous':'missing';return empty('query-unverified');}
  const destination=destinations[0] as HTMLInputElement;
  const publicLabel=()=>{
   for(const name of ['aria-label','placeholder','title']){const value=destination.getAttribute(name);if(value!==null&&value.trim()!=='')return safe(value,160)?value.trim():null;}
   const labels=destination.labels;if(!labels||labels.length<1||labels.length>4)return null;
   const values=[...labels].map(e=>text(e,160)).filter(s=>s!==null);return values.length===1?values[0]:null;
  };
  if(publicLabel()!=='Destination'||sensitive(destination)){destinationProof='unsafe';return empty('query-unverified');}
  const getter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.get;
  if(!getter){destinationProof='unsafe';return empty('query-unverified');}
  const value=getter.call(destination) as string;
  destinationProof=value.trim()===''?'missing':!safe(value,160)?'unsafe':place(value)!==place(q.destination)?'mismatch':'verified';
  if(destinationProof!=='verified')return empty('query-unverified');
  const buttons=all.filter(e=>e.tagName==='BUTTON'&&visible(e)&&publicContext(e));
  const dateHeader=(kind:string,v:string)=>{
   const month=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(v.slice(5,7))-1],day=String(Number(v.slice(8,10)));
   const wanted=new RegExp('^CHECK '+kind+'\\s*(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\\s*'+month+'\\s+'+day+'$','i');
   return buttons.map(e=>text(e,160)).filter(s=>s!==null&&wanted.test(s)).length===1;
  };
  const guests=buttons.filter(e=>e.id==='rooms_and_guests_section');
  if(!dateHeader('IN',q.checkIn)||!dateHeader('OUT',q.checkOut)||guests.length!==1||!new RegExp('^1 Room, '+q.adults+' Guest'+(q.adults===1?'':'s')+'$','i').test(text(guests[0]!,160)??''))return empty('query-unverified');
  const named=buttons.filter(e=>!e.hasAttribute('type')).map(e=>({element:e,label:text(e,256)})).filter((x):x is {element:Element;label:string}=>x.label!==null);
  const counts=new Map<string,number>();for(const x of named)counts.set(normalize(x.label),(counts.get(normalize(x.label))??0)+1);
  const names=named.filter(x=>counts.get(normalize(x.label))===1&&x.label!=='Go To Details opens in New window');
  const amount=(s:string):number|null=>{const m=s.match(/^((?:[1-9]\d{0,5}|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d{2})?)\s*USD\s*\/\s*Night$/i);if(!m)return null;const v=Number(m[1]!.replace(/,/g,''));return v>0&&v<=100000?v:null;};
  const rates:{element:Element;label:string;href:string;amount:number}[]=[],failures=new Map<string,number>();
  const reject=(reason:string)=>failures.set(reason,(failures.get(reason)??0)+1);
  for(const e of all){
   if(e.tagName!=='A'||!visible(e)||!publicContext(e))continue;const s=text(e,160);if(!s)continue;
   let link:URL;try{link=new URL(e.getAttribute('href')??'',href);}catch{continue;}
   if(link.origin!=='https://www.marriott.com'||link.username||link.password||link.pathname!=='/search/availabilityCalendar.mi')continue;
   const v=amount(s);if(v===null){if(/USD|\/\s*Night/i.test(s))reject('invalid-rate');continue;}
   rates.push({element:e,label:s,href:link.href,amount:v});if(rates.length>2048)return empty('site-changed');
  }
  const properties:MarriottPublicProperty[]=[],seen=new Set<string>();let truncated=false;
  for(const rate of rates){
   let container=rate.element.parentElement,paired=false,reason='ancestor-limit';
   for(let depth=0;container&&depth<12;depth++,container=container.parentElement){
    if(!publicContext(container)||sensitiveControls.some(e=>container!.contains(e))){reason='private-context';break;}
    const eligible=names.filter(n=>container!.contains(n.element)),products=rates.filter(r=>container!.contains(r.element));
    const distinctNames=new Map(eligible.map(n=>[normalize(n.label),n.label])),distinctRates=new Set(products.map(r=>JSON.stringify([normalize(r.label),r.href])));
    if(distinctNames.size>1){reason='name-ambiguous';break;}
    if(distinctRates.size>1){reason='rate-ambiguous';break;}
    if(distinctNames.size===1&&distinctRates.size===1){
     const name=[...distinctNames.values()][0]!,key=normalize(name);
     if(!seen.has(key)){seen.add(key);if(properties.length<limit)properties.push({name,amount:rate.amount,reference:linkReference(rate.href)});else truncated=true;}
     paired=true;break;
    }reason='name-missing';
   }
   if(!paired)reject(reason);
  }
  function linkReference(value:string):string{const u=new URL(value);return u.origin+u.pathname;}
  const result:MarriottPublicPricePage={destinationProof,status:properties.length?'ready':'pricing-unavailable',properties,failures:[...failures].map(([reason,count])=>({reason:reason as any,count})),candidateCount:rates.length,propertyCount:seen.size,truncated,observedAt};
  return new TextEncoder().encode(JSON.stringify(result)).length<=128*1024?result:empty('site-changed');
 }catch{return empty('site-changed');}
}
