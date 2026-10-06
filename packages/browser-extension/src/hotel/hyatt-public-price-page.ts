import type {HyattPublicQuery} from './hyatt-public-query.js';
import type {HyattPublicPricePage,HyattPublicProofState,HyattUnitSource,HyattPublicControlStructure,HyattPublicStructureSample,HyattPublicPriceReadiness} from './hyatt-public-price-protocol.js';
// Serialized alone: only guarded public result controls and bounded property cards.
export function hyattPublicPricePage(href:string,q:HyattPublicQuery,limit:number,mode:'capture'|'readiness'='capture'):HyattPublicPricePage|HyattPublicPriceReadiness {
 const out:HyattPublicPricePage={status:'site-changed',proof:{destination:'missing',dates:'missing',occupancy:'missing',cashMode:'missing',currency:'missing'},currencyLabel:null,pointsState:'missing',properties:[],priceBindings:[],occupancyCounters:null,failures:[],cardProofs:[],cardEvidence:[],candidateCount:0,unavailableCount:0,ratesLinkCount:0,propertyCount:0,truncated:false,observedAt:Date.now(),structure:{occupancy:{header:'missing',kids:'missing'},currency:null,guests:null,samples:[],work:{candidateChecks:0,renderCalls:0,fragmentNodes:0,levels:0,truncated:false}}};
 const changed=():HyattPublicPriceReadiness=>({state:'context-changed',pricedMapLabel:false,ratesLink:false});
 const ready=()=>location.origin==='https://www.hyatt.com'&&location.href===href&&['interactive','complete'].includes(document.readyState);
 const privateText=/[\p{Cc}<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|register|enroll|member|loyalty|worldofhyatt|confirmation|reservation|payment|receipt|checkout|recent|history|saved/iu;
 const safe=(value:unknown,max=160):value is string=>typeof value==='string'&&value.trim().length>0&&value.length<=max&&!privateText.test(value);
 const normalize=(value:string)=>value.normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
 const place=(value:string)=>value.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
 const excluded=new Set(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','IFRAME','INPUT','SELECT','TEXTAREA']);
 const parent=(element:Element):Element|null=>element.assignedSlot??element.parentElement??(element.parentNode instanceof ShadowRoot?element.parentNode.host:null);
 const visibility=new Map<Element,boolean>(),contexts=new Map<Element,boolean>(),authForms=new Set<Element>();
 const under=(child:Element,ancestor:Element)=>{let current:Element|null=child;for(let steps=0;current&&steps<64;steps++,current=parent(current))if(current===ancestor)return true;return false;};
 function visible(element:Element):boolean {
  if(visibility.has(element))return visibility.get(element)!;let current:Element|null=element,steps=0,ok=element.getClientRects().length>0;
  while(ok&&current){if(++steps>64)throw Error('bound');const style=getComputedStyle(current);if(current.hasAttribute('hidden')||current.getAttribute('aria-hidden')==='true'||style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0')ok=false;current=parent(current);}visibility.set(element,ok);return ok;
 }
 function context(element:Element):boolean {
  if(contexts.has(element))return contexts.get(element)!;let current:Element|null=element,steps=0,ok=true;
  while(current){if(++steps>64)throw Error('bound');const classes=current.getAttribute('class')??'';if(classes.length>2048||/(?:^|[\s_-])(?:account|profile|auth|password|credential|login|signin|member|loyalty|payment|recent|history|saved)(?:$|[\s_-])/i.test(classes)||current.tagName.includes('-')&&privateText.test(current.tagName)||authForms.has(current)||['NAV','FOOTER'].includes(current.tagName)){ok=false;break;}
   for(const key of ['id','name','role','data-testid','aria-label','autocomplete',...(current.tagName==='FORM'?['action']:[])]){const value=current.getAttribute(key);if(value&&(value.length>512||privateText.test(value))){ok=false;break;}}
   if(!ok)break;current=parent(current);
  }contexts.set(element,ok);return ok;
 }
 let renderFailure:HyattPublicStructureSample['reason']|null=null;
 function rendered(element:Element,max=160,selectedOption=false):string|null {
  renderFailure=null;if(!context(element)){renderFailure='private-context';return null;}if(!selectedOption&&!visible(element)){renderFailure='hidden';return null;}
  const pending:Node[]=[element],seen=new Set<Node>();let raw='',steps=0;
  while(pending.length){const node=pending.pop()!;if(++steps>256||seen.has(node)){renderFailure='render-bound';return null;}seen.add(node);
   if(node.nodeType===1){const child=node as Element;if(excluded.has(child.tagName)||!context(child)||!selectedOption&&!visible(child))continue;if(child.shadowRoot){if(child.shadowRoot.host!==child)return null;pending.push(child.shadowRoot);}}
   if(node.nodeType===3){raw+=(node.nodeValue??'')+' ';if(raw.length>2048){renderFailure='render-bound';return null;}}
   let child=node.lastChild;while(child){if(pending.length>256){renderFailure='render-bound';return null;}pending.push(child);child=child.previousSibling;}
  }const text=raw.replace(/\s+/g,' ').trim();if(text.length>max){renderFailure='render-bound';return null;}if(!safe(text,max)){renderFailure='unsafe-text';return null;}return text;
 }
 function label(element:Element,max=160):string|null {if(!visible(element)||!context(element))return null;for(const key of ['aria-label','title']){const value=element.getAttribute(key);if(value?.trim())return safe(value,max)?value.replace(/\s+/g,' ').trim():null;}return rendered(element,max);}
 const failures=new Map<HyattPublicPricePage['failures'][number]['reason'],number>();
 const reject=(reason:HyattPublicPricePage['failures'][number]['reason'])=>failures.set(reason,(failures.get(reason)??0)+1);
 try{
  if(location.origin!=='https://www.hyatt.com'||location.href!==href||mode==='readiness'&&!ready()||!safe(q.destination,120)||!Number.isInteger(limit)||limit<1||limit>40)return mode==='readiness'?changed():out;
  const url=new URL(href),prefix='/search/hotels/en-US/';let managed=false,kids=false;
  try{const decoded=decodeURIComponent(url.pathname.slice(prefix.length));managed=!url.username&&!url.password&&url.pathname.startsWith(prefix)&&safe(decoded,120)&&!/[\/\\%]/.test(decoded)&&place(decoded)===place(q.destination)&&[...url.searchParams].length<=256&&Object.entries({checkinDate:q.checkIn,checkoutDate:q.checkOut,rooms:'1',adults:String(q.adults)}).every(([key,value])=>url.searchParams.getAll(key).length===1&&url.searchParams.get(key)===value);kids=url.searchParams.getAll('kids').length===1&&url.searchParams.get('kids')==='0';}catch{/* No malformed path can prove a query. */}
  if(mode==='readiness'&&!managed)return changed();
  const elements:Element[]=[],pending:{node:Node;depth:number}[]=[{node:document.documentElement,depth:0}],seen=new Set<Node>();let steps=0;
  while(pending.length){const {node,depth}=pending.pop()!;if(!node||++steps>24000||seen.has(node))throw Error('bound');seen.add(node);
   if(node.nodeType===1){const element=node as Element;elements.push(element);if(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','IFRAME','TEXTAREA'].includes(element.tagName))continue;if(element.shadowRoot){if(depth>=32||element.shadowRoot.host!==element)throw Error('bound');pending.push({node:element.shadowRoot,depth:depth+1});}}
   let child=node.lastChild;while(child){if(pending.length>24000)throw Error('bound');pending.push({node:child,depth});child=child.previousSibling;}
  }
  for(const element of elements){if(!['INPUT','SELECT','TEXTAREA','BUTTON'].includes(element.tagName))continue;const type=element.getAttribute('type')??'',auto=element.getAttribute('autocomplete')??'';
   if(['password','email'].includes(type.toLowerCase())||auto.length>256||auto.split(/\s+/).some(token=>/^(?:cc-.*|current-password|new-password|one-time-code|username|email)$/i.test(token))){const form=(element as HTMLInputElement).form;if(form)authForms.add(form);const tree=element.getRootNode();if(tree instanceof ShadowRoot)authForms.add(tree.host);}
  }
  const publicElements=elements.filter(element=>visible(element)&&context(element));
  const cards=()=>{
  const mapRows:{element:Element;name:string;amount:number|null}[]=[],amountPattern='(?:[1-9]\\d{0,5}|[1-9]\\d{0,2}(?:,\\d{3})+)(?:\\.\\d{2})?';
  const rowPattern=new RegExp('^Select hotel, (.+), (Unavailable|\\$('+amountPattern+')), (\\d+(?:\\.\\d+)?) mi(?:, [0-5](?:\\.\\d+)? stars?(?:, (?:\\d{1,3}(?:,\\d{3})*|\\d+) reviews?)?)?$');
  for(const element of publicElements){if(element.tagName!=='BUTTON'&&element.getAttribute('role')!=='button'&&!element.hasAttribute('aria-label')&&!element.hasAttribute('title'))continue;const text=label(element,512);if(!text?.startsWith('Select hotel, '))continue;const anchors=[...text.matchAll(new RegExp(', (?:Unavailable|\\$'+amountPattern+'), \\d+(?:\\.\\d+)? mi(?=,|$)','g'))];const match=text.match(rowPattern);
   if(!match||anchors.length!==1||!safe(match[1],256)){reject('label-invalid');continue;}const amount=match[2]==='Unavailable'?null:Number(match[3]!.replace(/,/g,''));if(amount!==null&&(!Number.isFinite(amount)||amount<=0||amount>100000)){reject('label-invalid');continue;}mapRows.push({element,name:match[1]!,amount});if(mapRows.length>2048)throw Error('bound');
  }
  out.candidateCount=mapRows.filter(row=>row.amount!==null).length;out.unavailableCount=mapRows.length-out.candidateCount;
  const rates=publicElements.filter(e=>e.tagName==='A'&&label(e)==='View Rates').map(element=>{try{const link=new URL(element.getAttribute('href')??'',href);return link.origin==='https://www.hyatt.com'&&!link.username&&!link.password&&/^\/shop\/rooms\/[A-Za-z0-9_-]{1,64}$/.test(link.pathname)?{element,reference:link.origin+link.pathname}:null;}catch{return null;}}).filter((row):row is {element:Element;reference:string}=>row!==null);out.ratesLinkCount=rates.length;if(rates.length>2048)throw Error('bound');
   return {mapRows,rates,amountPattern};
  };
  if(mode==='readiness'){const {mapRows,rates}=cards();return ready()?{state:'sampled',pricedMapLabel:mapRows.some(row=>row.amount!==null),ratesLink:rates.length>0}:changed();}
  for(const element of publicElements.filter(e=>/^H[1-6]$/.test(e.tagName)||e.getAttribute('role')==='alert')){const text=label(element,240)??'';if(/^(?:access denied|request blocked|forbidden)/i.test(text)){out.status='access-denied';return out;}if(/^(?:verify you are human|security check|checking your browser)/i.test(text)){out.status='challenge';return out;}if(/^(?:too many requests|rate limit)/i.test(text)){out.status='rate-limited';return out;}}
  const controls=publicElements.filter(e=>e.tagName==='BUTTON'||e.getAttribute('role')==='button');
  let guestControls:Element[]=[];
  function header(prefix:RegExp,match:(value:string)=>boolean,capture=false):HyattPublicProofState {const matches=controls.map(element=>({element,text:label(element,256)})).filter((row):row is {element:Element;text:string}=>row.text!==null&&prefix.test(row.text));if(capture)guestControls=matches.map(row=>row.element);return !matches.length?'missing':matches.length>1?'ambiguous':match(matches[0]!.text)?'verified':'mismatch';}
  out.proof.destination=header(/^Destination\s*:/i,text=>place(text.replace(/^Destination\s*:\s*/i,''))===place(q.destination));
  const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'],days=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  const dateText=(value:string)=>{const date=new Date(value+'T00:00:00Z');return days[date.getUTCDay()]+',?\\s*'+months[date.getUTCMonth()]+'\\s*'+date.getUTCDate()+',?\\s*'+date.getUTCFullYear();};
  const dates=new RegExp('^Dates\\s*'+dateText(q.checkIn)+'\\s*(?:-|–|to)\\s*'+dateText(q.checkOut)+'$','i');
  out.proof.dates=header(/^Dates/i,text=>dates.test(text));
  out.proof.occupancy=header(/^Rooms\s*&\s*Guests/i,text=>new RegExp('^Rooms\\s*&\\s*Guests\\s*1 Room,?\\s*'+q.adults+' Guest'+(q.adults===1?'':'s')+'$','i').test(text),true);
  out.structure.occupancy={header:out.proof.occupancy,kids:url.searchParams.getAll('kids').length>1?'duplicate':!url.searchParams.has('kids')?'missing':kids?'zero':'nonzero'};
  if(!managed){if(out.proof.destination==='verified')out.proof.destination='mismatch';if(out.proof.dates==='verified')out.proof.dates='mismatch';}
  if(!kids||!managed)out.proof.occupancy=out.proof.occupancy==='verified'?(url.searchParams.getAll('kids').length>1?'ambiguous':url.searchParams.has('kids')?'mismatch':'missing'):out.proof.occupancy;
  const points=publicElements.filter(e=>e.getAttribute('role')==='switch'&&label(e)==='Points');
  if(points.length===1){const values=['aria-checked','aria-pressed'].map(key=>points[0]!.getAttribute(key)).filter(value=>value!==null);out.pointsState=!values.length?'missing':values.some(value=>value!=='true'&&value!=='false')?'unsafe':new Set(values).size>1?'ambiguous':values[0]==='false'?'off':'on';}else out.pointsState=points.length?'ambiguous':'missing';
  out.proof.cashMode=out.pointsState==='off'?'verified':out.pointsState==='on'?'mismatch':out.pointsState;
  const currencies=publicElements.filter(e=>(e.getAttribute('role')==='combobox'||e.tagName==='SELECT')&&label(e)==='Currency');
  if(currencies.length===1){const control=currencies[0]!;let selected:string|null=null;
   if(control instanceof HTMLSelectElement){const options=[...control.selectedOptions];if(options.length===1)selected=rendered(options[0]!,160,true);else out.proof.currency='ambiguous';}
   else selected=rendered(control,160)?.replace(/^Currency\s*/,'').trim()??null;
   if(selected&&safe(selected,160)){out.currencyLabel=selected;out.proof.currency=['USD','US Dollar','US Dollars','U.S. Dollar','U.S. Dollars','United States Dollar'].includes(selected)?'verified':'mismatch';}else if(out.proof.currency!=='ambiguous')out.proof.currency=selected?'unsafe':'missing';
  }else out.proof.currency=currencies.length?'ambiguous':'missing';
  const {mapRows,rates,amountPattern}=cards();
  const knownNames=new Set(mapRows.map(row=>normalize(row.name)));
  const nameNodes=publicElements.filter(e=>/^H[1-6]$/.test(e.tagName)||e.getAttribute('role')==='heading'||e.tagName==='A').map(element=>({element,text:label(element,256)})).filter((row):row is {element:Element;text:string}=>row.text!==null&&knownNames.has(normalize(row.text)));
  const money=(text:string)=>[...text.matchAll(new RegExp('(?:\\$|USD\\s*)\\s*('+amountPattern+')(?=\\s|$|[,.])','g'))].map(match=>Number(match[1]!.replace(/,/g,'')));
  const bindingLevels=new Map<string,{nameLevel:number|null;amountLevel:number|null;unitLevel:number|null}>();
  const candidates=new Map<string,{row:typeof mapRows[number];card:Element|null;text:string|null;state:HyattPublicProofState}>();
  for(const row of mapRows.filter(row=>row.amount!==null)){
   const key=normalize(row.name);if(candidates.has(key)){candidates.get(key)!.state='ambiguous';continue;}if(candidates.size>=limit){out.truncated=true;continue;}
   candidates.set(key,{row,card:null,text:null,state:'missing'});
  }
  // Evidence only. Cheap exact leaf/metadata comparisons precede bounded rendering.
  const structure=out.structure,work=structure.work;
  const takeCheck=()=>{if(work.candidateChecks>=4096){work.truncated=true;return false;}work.candidateChecks++;return true;};
  const takeNode=()=>{if(work.fragmentNodes>=256){work.truncated=true;return false;}work.fragmentNodes++;return true;};
  const diagRender=(element:Element,max=256)=>{if(work.renderCalls>=96){work.truncated=true;renderFailure='budget';return null;}work.renderCalls++;return rendered(element,max);};
  const role=(element:Element):HyattPublicControlStructure['role']=>{const value=element.getAttribute('role')??(element.tagName==='A'?'link':'none');return ['none','button','combobox','switch','listbox','option','heading','list','listitem','note','dialog','link'].includes(value)?value as HyattPublicControlStructure['role']:'other';};
  const tag=(element:Element)=>{const value=element.tagName.toLowerCase();return /^[a-z][a-z0-9-]{0,47}$/.test(value)&&safe(value,48)?value:'other';};
  const explicit=(element:Element,max=256)=>{for(const key of ['aria-label','title']){const value=element.getAttribute(key);if(value?.trim())return safe(value,max)?value.replace(/\s+/g,' ').trim():null;}return null;};
  const direct=(element:Element):string|null=>{if(excluded.has(element.tagName)||element.childElementCount||element.shadowRoot)return null;let text='',child=element.firstChild,count=0;while(child){if(++count>8||child.nodeType!==3)return null;text+=(child.nodeValue??'')+' ';if(text.length>256)return null;child=child.nextSibling;}text=text.replace(/\s+/g,' ').trim();return safe(text,256)?text:null;};
  const children=(element:Element):Element[]=>{if(element.tagName==='SLOT'){const assigned=(element as HTMLSlotElement).assignedNodes({flatten:true});return assigned.length?assigned.filter((node):node is Element=>node instanceof Element):[...element.children];}return element.shadowRoot?[...element.shadowRoot.children]:[...element.children];};
  const reference=(control:Element,value:string|null):{state:HyattPublicControlStructure['activeDescendant'];element:Element|null}=>{
   if(!value)return {state:'absent',element:null};if(value.length>128||/\s/.test(value)||!takeCheck())return {state:'invalid',element:null};
   const root=control.getRootNode(),target=root instanceof Document||root instanceof ShadowRoot?root.getElementById(value):null;
   if(!target)return {state:'missing',element:null};if(['HTML','BODY'].includes(target.tagName))return {state:'invalid',element:null};if(!context(target))return {state:'private',element:null};if(!visible(target))return {state:'hidden',element:null};
   let ancestor:Element|null=control,shared=false;for(let depth=0;ancestor&&depth<12;depth++,ancestor=parent(ancestor)){if(['HTML','BODY'].includes(ancestor.tagName))break;if(context(ancestor)&&under(target,ancestor)){shared=true;break;}}
   return shared?{state:'visible',element:target}:{state:'invalid',element:null};
  };
  const controlEvidence=(control:Element):HyattPublicControlStructure=>{
   const aria=control.getAttribute('aria-expanded'),popup=control.getAttribute('aria-haspopup'),active=reference(control,control.getAttribute('aria-activedescendant'));
   const evidence:HyattPublicControlStructure={tag:tag(control),role:role(control),accessibleName:explicit(control)??diagRender(control),renderedText:diagRender(control),nativeSelect:control instanceof HTMLSelectElement,expanded:aria==='true'?true:aria==='false'?false:null,hasPopup:popup===null?null:['false','true','menu','listbox','tree','grid','dialog'].includes(popup)?popup as HyattPublicControlStructure['hasPopup']:'other',activeDescendant:active.state,activeText:active.element?explicit(active.element)??diagRender(active.element):null,listbox:{state:'absent',optionCount:0,hasUsd:false,truncated:false}};
   const raw=[control.getAttribute('aria-controls'),control.getAttribute('aria-owns')].filter((value):value is string=>value!==null);const ids=[...new Set(raw.flatMap(value=>value.length<=512?value.trim().split(/\s+/).filter(Boolean):[' ']))];
   if(ids.length>8){evidence.listbox.state='invalid';return evidence;}
   const refs=ids.map(id=>reference(control,id)),lists=refs.filter(ref=>ref.element?.getAttribute('role')==='listbox');
   if(lists.length>1)evidence.listbox.state='ambiguous';else if(lists.length===1){evidence.listbox.state='visible';const root=lists[0]!.element!;
    const pending=children(root),seen=new Set<Element>();let checked=0;while(pending.length){const option=pending.shift()!;if(seen.has(option))continue;seen.add(option);if(++checked>256||!takeCheck()){evidence.listbox.truncated=true;work.truncated=true;break;}if(!context(option)||!visible(option))continue;if(option.getAttribute('role')==='option'){evidence.listbox.optionCount++;const text=explicit(option)??diagRender(option);if(text&&['USD','US Dollar','US Dollars','U.S. Dollar','U.S. Dollars','United States Dollar'].includes(text))evidence.listbox.hasUsd=true;if(work.renderCalls>=96){work.truncated=true;evidence.listbox.truncated=true;break;}}if(!excluded.has(option.tagName))for(const child of children(option)){if(pending.length>=256){evidence.listbox.truncated=true;work.truncated=true;break;}pending.push(child);}}
   }else if(refs.length)evidence.listbox.state=refs.some(ref=>ref.state==='visible')?'invalid':refs.some(ref=>ref.state==='private')?'private':refs.some(ref=>ref.state==='hidden')?'hidden':refs.some(ref=>ref.state==='invalid')?'invalid':'missing';
   return evidence;
  };
  if(currencies.length===1)structure.currency=controlEvidence(currencies[0]!);
  if(guestControls.length===1)structure.guests=controlEvidence(guestControls[0]!);
  const pricedNames=new Map(mapRows.map(row=>[normalize(row.name),row.name]));
  type FoundName={element:Element;name:string;kind:HyattPublicStructureSample['nameKind']};
  const splitWrappers=new Map<Element,string|null>();
  const localCache=new Map<Element,{names:FoundName[];amounts:number[];texts:string[];truncated:boolean}>();
  const localIndex=(scope:Element)=>{
   if(localCache.has(scope))return localCache.get(scope)!;const result:{names:FoundName[];amounts:number[];texts:string[];truncated:boolean}={names:[],amounts:[],texts:[],truncated:false},queue:Element[]=[scope],visited=new Set<Element>();let examined=0;
   while(queue.length){const element=queue.shift()!;if(visited.has(element))continue;visited.add(element);if(++examined>512||!takeCheck()){result.truncated=true;work.truncated=true;break;}if(!context(element)||!visible(element))continue;
    const metadata=explicit(element),text=direct(element),name=metadata&&pricedNames.has(normalize(metadata))?metadata:text&&pricedNames.has(normalize(text))?text:null;
    if(name){const original=nameNodes.some(named=>named.element===element);result.names.push({element,name:pricedNames.get(normalize(name))!,kind:original?'heading-anchor':metadata===name?'metadata':'alternate'});}for(const named of nameNodes){if(named.element===element&&pricedNames.has(normalize(named.text))&&!result.names.some(found=>found.element===element))result.names.push({element,name:pricedNames.get(normalize(named.text))!,kind:'heading-anchor'});}if(text){result.texts.push(text);result.amounts.push(...money(text));if((/^(?:\$|USD|[A-Z]{3})$/.test(text)||new RegExp('^'+amountPattern+'$').test(text))&&parent(element)){const wrapper=parent(element)!;const split=splitWrappers.has(wrapper)?splitWrappers.get(wrapper):diagRender(wrapper,160);if(!splitWrappers.has(wrapper))splitWrappers.set(wrapper,split??null);if(split&&/^(?:from\s*)?(?:USD\s*)?\$?\s*[\d,.]+(?:\s*[A-Z]{3})?(?:\s*(?:\/night|per night))?$/i.test(split)){result.texts.push(split);result.amounts.push(...money(split));}}}
    if(excluded.has(element.tagName))continue;for(const child of children(element)){if(queue.length>=512){result.truncated=true;work.truncated=true;break;}queue.push(child);}
   }localCache.set(scope,result);return result;
  };
  const unitFragments=(text:string)=>[...text.matchAll(/\b(?:per\s+(?:room\s*(?:per\s+|[/,]\s*)?)?night|average\s+nightly(?:\s+rate)?|nightly\s+(?:rate|price)|average\s+(?:per\s+)?night)\b|\/\s*night\b/ig)].slice(0,4).map(match=>match[0]);
  if(out.proof.occupancy==='verified')out.proof.occupancy='missing';
  // Bind every price by actual Rates ancestry; never by map/link position.
  const bindingBudgetEnd=3500;
  for(const rate of rates){
   if(work.candidateChecks>=bindingBudgetEnd){work.truncated=true;out.truncated=true;break;}
   let ancestor=parent(rate.element),nameLevel:number|null=null,amountLevel:number|null=null,unitLevel:number|null=null;
   for(let depth=1;ancestor&&depth<=12;depth++,ancestor=parent(ancestor)){
    if(['HTML','BODY'].includes(ancestor.tagName)||!context(ancestor)||!visible(ancestor))break;
    if((['UL','OL'].includes(ancestor.tagName)||ancestor.getAttribute('role')==='list')&&[...candidates.values()].some(candidate=>candidate.card&&under(rate.element,candidate.card)&&under(candidate.card,ancestor!)))break;
    const indexed=localIndex(ancestor),names=new Set(indexed.names.map(found=>found.name));let scopedRates=0;
    for(const other of rates){if(!takeCheck())break;if(under(other.element,ancestor))scopedRates++;}
    if(names.size>1||scopedRates>1||indexed.truncated||work.candidateChecks>=bindingBudgetEnd){if(indexed.truncated||work.candidateChecks>=bindingBudgetEnd){work.truncated=true;out.truncated=true;}break;}
    if(names.size===1&&nameLevel===null)nameLevel=depth;if(indexed.amounts.length&&amountLevel===null)amountLevel=depth;
    const allText=indexed.texts.join(' '),own=unit(allText);if(own.night&&unitLevel===null)unitLevel=depth;
    if(names.size!==1)continue;const name=[...names][0]!,key=normalize(name),candidate=candidates.get(key);
    if(!candidate||candidate.state==='ambiguous'||!indexed.amounts.includes(candidate.row.amount!))continue;
    const semantic=['ARTICLE','LI'].includes(ancestor.tagName)||ancestor.getAttribute('role')==='listitem'||scopedRates===1&&!['UL','OL'].includes(ancestor.tagName)&&ancestor.getAttribute('role')!=='list';if(!semantic)continue;
    const amounts=[...new Set(indexed.amounts)],tokens=amounts.map(amount=>'$'+amount),phrases=indexed.texts.flatMap(unitFragments);
    const conflicts=indexed.texts.filter(text=>unit(text).conflict),codes=indexed.texts.filter(text=>/[€£¥]|\b[A-Z]{3}\s*\$?\s*\d|\d\s+[A-Z]{3}\b/.test(text));
    const from=indexed.texts.some(text=>/\bfrom\s*(?:USD\s*)?\$?\s*[\d,.]+/i.test(text))?'From ':'';
    if(candidate.card&&candidate.card!==ancestor&&!under(candidate.card,ancestor)&&!under(ancestor,candidate.card)){candidate.state='ambiguous';candidate.card=null;candidate.text=null;break;}
    candidate.card=ancestor;candidate.text=[name,from+tokens.join(' '),...phrases,...conflicts,...codes].join(' ').replace(/\s+/g,' ').trim();candidate.state='verified';bindingLevels.set(key,{nameLevel,amountLevel,unitLevel});
    if(own.night||own.conflict)break;
   }
  }
  const allCards=[...candidates.values()].map(candidate=>candidate.card).filter((card):card is Element=>card!==null);
  function unit(text:string):{night:boolean;conflict:boolean;average:boolean} {return {night:/\b(?:per\s+(?:room\s*(?:per\s+|[/,]\s*)?)?night|average\s+nightly(?:\s+rate)?|nightly\s+(?:rate|price)|average\s+(?:per\s+)?night)\b|\/\s*night\b/i.test(text),conflict:/\b(?:per\s+(?:stay|person)|stay\s+total|total\s+(?:price|for)|points\s*(?:per|\/)|per\s+week)\b|\/\s*(?:stay|person|week|points)\b/i.test(text),average:/\baverage\s+(?:(?:per\s+)?night|nightly)/i.test(text)};}
  const gate=Object.values(out.proof).every(proof=>proof==='verified');
  for(const {row,card,text,state} of candidates.values()){
   const cardProof={name:row.name,card:state,unit:'missing' as HyattPublicProofState,unitSource:null as HyattUnitSource|null,...(bindingLevels.get(normalize(row.name))??{nameLevel:null,amountLevel:null,unitLevel:null})};out.cardProofs.push(cardProof);
   if(state!=='verified'||!card||!text){reject(state==='ambiguous'?'card-ambiguous':'card-missing');continue;}
   if(safe(text,512)&&out.cardEvidence.length<3&&out.cardEvidence.reduce((sum,value)=>sum+value.length,0)+text.length<=2048)out.cardEvidence.push(text);
   const codes=[...text.matchAll(new RegExp('(?:([A-Z]{3})\\s*\\$?\\s*'+amountPattern+'|\\$?'+amountPattern+'\\s+([A-Z]{3})\\b)','g'))].map(match=>match[1]??match[2]);if(/[€£¥]/.test(text)||codes.some(code=>code!=='USD')){cardProof.card='mismatch';reject('currency-mismatch');continue;}if(new Set(money(text)).size>1){cardProof.card='ambiguous';reject('amount-mismatch');continue;}
   const own=unit(text);let unitText=text,proof=own;
   let list:Element|null=parent(card),listDepth=0;while(list&&!['HTML','BODY'].includes(list.tagName)&&list.tagName!=='UL'&&list.tagName!=='OL'&&list.getAttribute('role')!=='list'&&listDepth++<12)list=parent(list);if(listDepth>12||list&&['HTML','BODY'].includes(list.tagName))list=null;
   const legends=list&&context(list)?publicElements.filter(e=>['P','SPAN'].includes(e.tagName)||e.getAttribute('role')==='note').filter(e=>under(e,list!)&&!allCards.some(card=>under(e,card))).map(e=>rendered(e,240)).filter((value):value is string=>value!==null&&/^(?:prices|rates)\b/i.test(value)&&(unit(value).night||unit(value).conflict)):[];
   if(own.conflict||legends.some(legend=>unit(legend).conflict)){cardProof.unit='mismatch';reject('unit-mismatch');continue;}
   if(!own.night){if(legends.length>1){cardProof.unit='ambiguous';reject('unit-ambiguous');continue;}if(legends.length!==1){reject('unit-missing');continue;}unitText=legends[0]!;proof=unit(unitText);cardProof.unitSource='list-legend';}else cardProof.unitSource='card';
   if(!proof.night){reject('unit-missing');continue;}cardProof.unit='verified';out.propertyCount++;
   {const links=rates.filter(rate=>under(rate.element,card));const from=[...text.matchAll(new RegExp('\\bfrom\\s*(?:USD\\s*)?\\$?\\s*('+amountPattern+')','ig'))].some(match=>Number(match[1]!.replace(/,/g,''))===row.amount);const average=proof.average;
    out.priceBindings.push({name:row.name,amount:row.amount!,unit:'per_room_night',unitSource:cardProof.unitSource!,modifier:from?(average?'from-average':'from'):(average?'average':'none'),reference:links.length===1?links[0]!.reference:'https://www.hyatt.com/search/hotels/en-US/'+encodeURIComponent(q.destination)+'?'+new URLSearchParams({checkinDate:q.checkIn,checkoutDate:q.checkOut,rooms:'1',adults:String(q.adults)}).toString()});
   }
  }
  const chosen:{element:Element;name:string|null;seed:HyattPublicStructureSample['seed'];kind:HyattPublicStructureSample['nameKind']}[]=[],sampledNames=new Set<string>();
  for(const named of nameNodes){if(chosen.length===3)break;if(!takeCheck())break;const key=normalize(named.text);if(!candidates.has(key)||sampledNames.has(key))continue;sampledNames.add(key);chosen.push({element:named.element,name:pricedNames.get(key)!,seed:named.element.tagName==='A'?'name-anchor':'name-heading',kind:'heading-anchor'});}
  if(!chosen.length)for(const rate of rates.slice(0,3))chosen.push({element:rate.element,name:null,seed:'rates-link',kind:'absent'});

  for(const seed of chosen){
   const sample:HyattPublicStructureSample={seed:seed.seed,propertyName:seed.name,nameKind:seed.kind,reason:seed.kind==='heading-anchor'?'semantic-scope':'no-name-seed',levels:[],tree:[],excerpt:null,nameLevel:null,amountLevel:null,unitLevel:null};structure.samples.push(sample);let scope:Element|null=null,fallbackScope:Element|null=null,ancestor=parent(seed.element);
   for(let depth=1;ancestor&&depth<=12;depth++,ancestor=parent(ancestor)){
    if(['HTML','BODY'].includes(ancestor.tagName)){sample.reason='boundary';break;}if(!context(ancestor)){sample.reason='private-context';break;}if(!visible(ancestor)){sample.reason='hidden';break;}if(work.candidateChecks>=4096){sample.reason='budget';break;}
    const indexed=localIndex(ancestor),names=new Set(indexed.names.map(found=>found.name));if(names.size===1&&sample.nameLevel===null)sample.nameLevel=depth;if(indexed.amounts.length&&sample.amountLevel===null)sample.amountLevel=depth;if(unit(indexed.texts.join(' ')).night&&sample.unitLevel===null)sample.unitLevel=depth;let ratesCount=0,amountMatchCount=0;
    for(const rate of rates){if(!takeCheck())break;if(under(rate.element,ancestor))ratesCount++;}
    const name=names.size===1?[...names][0]!:seed.name,expected=name?candidates.get(normalize(name))?.row.amount:null;
    amountMatchCount=Math.min(4096,expected!==null&&expected!==undefined?indexed.amounts.filter(amount=>amount===expected).length:indexed.amounts.length);
    const semantic=['ARTICLE','LI'].includes(ancestor.tagName)||ancestor.getAttribute('role')==='listitem'||ratesCount===1&&!['UL','OL'].includes(ancestor.tagName)&&ancestor.getAttribute('role')!=='list';
    let rejection:HyattPublicStructureSample['reason']=work.candidateChecks>=4096?'budget':names.size>1||ratesCount>1?'multiple-properties':indexed.truncated?'render-bound':!semantic?'semantic-scope':!amountMatchCount?'amount-missing':!names.size?'no-name-seed':'associated';
    const level:HyattPublicStructureSample['levels'][number]={tag:tag(ancestor),role:role(ancestor),depth,nameCount:Math.min(40,names.size),ratesCount,amountMatchCount,semantic,reason:rejection};sample.levels.push(level);work.levels++;sample.reason=rejection;
    if(rejection==='multiple-properties'||rejection==='budget'||indexed.truncated)break;
    if(semantic&&names.size===0&&ratesCount===1&&amountMatchCount&&!indexed.truncated)fallbackScope??=ancestor;
    if(semantic&&names.size===1&&amountMatchCount&&!indexed.truncated){scope=ancestor;if(names.size===1&&name&&candidates.has(normalize(name))){sample.propertyName=name;sample.nameKind=indexed.names.some(s=>s.name===name&&s.kind==='heading-anchor')?'heading-anchor':indexed.names.some(s=>s.name===name&&s.kind==='metadata')?'metadata':'alternate';}
     if(!unit(indexed.texts.join(' ')).night){scope=ancestor;sample.reason='unit-missing';level.reason=sample.reason;continue;}
     const text=diagRender(ancestor,512);if(!text){sample.reason=renderFailure??'render-bound';level.reason=sample.reason;}else if(amountMatchCount&&sample.nameKind!=='heading-anchor'){sample.reason='no-name-seed';level.reason=sample.reason;}break;}
    if(depth===12)sample.reason='depth-bound';
   }
   if(!scope&&fallbackScope){scope=fallbackScope;sample.reason='no-name-seed';}if(!scope)continue;
   const queue:{element:Element;depth:number}[]=[{element:scope,depth:0}],visited=new Set<Element>(),fragments:string[]=[];
   while(queue.length){const {element,depth}=queue.shift()!;if(visited.has(element))continue;visited.add(element);if(!takeNode()){sample.reason='budget';break;}if(depth>12||!context(element))continue;
    const isSlot=element.tagName==='SLOT';if(!visible(element)&&!isSlot)continue;if(isSlot){const style=getComputedStyle(element);if(element.hasAttribute('hidden')||element.getAttribute('aria-hidden')==='true'||style.display==='none'||['hidden','collapse'].includes(style.visibility)||style.opacity==='0')continue;}
    const metadata=explicit(element),text=direct(element),parts:{kind:HyattPublicStructureSample['tree'][number]['kind'];fragment:string}[]=[];
    for(const value of [metadata,text]){if(!value)continue;if(candidates.has(normalize(value)))parts.push({kind:'name',fragment:pricedNames.get(normalize(value))!});else if(value==='View Rates')parts.push({kind:'rates',fragment:value});else if(value===text){if(sample.propertyName&&new RegExp('^'+amountPattern+'$').test(value)&&Number(value.replace(/,/g,''))===candidates.get(normalize(sample.propertyName))?.row.amount)parts.push({kind:'amount-number',fragment:value});if(['$','USD','€','£','¥'].includes(value))parts.push({kind:'currency-symbol',fragment:value});for(const match of value.matchAll(new RegExp('(?:\\$|USD\\s*)\\s*'+amountPattern+'(?=\\s|$|[,.])','g')))parts.push({kind:'amount',fragment:match[0]});for(const phrase of unitFragments(value))parts.push({kind:'unit',fragment:phrase});}}
    if(!parts.length)sample.tree.push({tag:tag(element),role:role(element),depth,kind:'structure',fragment:null});else for(let index=0;index<parts.length;index++){const part=parts[index]!;if(index&&!takeNode())break;if(!safe(part.fragment,256))continue;sample.tree.push({tag:tag(element),role:role(element),depth,...part});if(!fragments.includes(part.fragment))fragments.push(part.fragment);}
    if(excluded.has(element.tagName))continue;
    for(const child of children(element)){if(queue.length+work.fragmentNodes>=256){work.truncated=true;break;}queue.push({element:child,depth:depth+1});}
   }
   const excerpt=fragments.join(' | ');const prior=out.cardEvidence.length+structure.samples.filter(s=>s.excerpt!==null).length,total=out.cardEvidence.reduce((sum,text)=>sum+text.length,0)+structure.samples.reduce((sum,s)=>sum+(s.excerpt?.length??0),0);
   if(excerpt&&excerpt.length<=512&&safe(excerpt,512)&&prior<3&&total+excerpt.length<=2048)sample.excerpt=excerpt;
  }
  out.failures=[...failures].map(([reason,count])=>({reason,count}));out.status=!gate?'query-unverified':out.properties.length?'ready':'pricing-unavailable';
  if(location.href!==href||new TextEncoder().encode(JSON.stringify(out)).length>128*1024)throw Error('pin');return out;
 }catch{return mode==='readiness'?changed():{...out,status:'site-changed',properties:[]};}
}
