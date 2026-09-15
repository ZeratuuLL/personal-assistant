import type {DeltaDomNativeCatalog,DeltaDomPageAction,DeltaDomPageInput,DeltaDomPageResult,DeltaDomSearchFailure,DeltaDomRow,DeltaDomSegment,DeltaDomFare,DeltaDomCabin,DeltaCabinFamily,DeltaDomProduct,DeltaCurrencyDiagnostic,DeltaCurrencyMatch,DeltaCurrencyNode,DeltaFarePanelState,DeltaListDiagnostic,DeltaQueryDiagnostic,DeltaLayoutDiagnostic,DeltaLayoutFamily} from './delta-dom-search-protocol.js';
// Serialized into the isolated world. Helpers are intentionally inside this
// function; callers supply validated criteria, never selectors, URLs or scripts.
export function deltaDomSearchPage(action:DeltaDomPageAction,input:DeltaDomPageInput,nativeCatalog:DeltaDomNativeCatalog):DeltaDomPageResult {
 let currency:DeltaCurrencyDiagnostic|undefined,query:DeltaQueryDiagnostic|undefined,layout:DeltaLayoutDiagnostic|undefined;
 const error=(reason:DeltaDomSearchFailure):DeltaDomPageResult=>({state:'error',reason,...(layout&&((reason==='unsupported-products'&&layout.kind==='products')||(reason==='details-modal-unsupported'&&layout.kind==='details'))?{layout}:{}),...(reason==='query-mismatch'&&query?{query}:{}),...(currency&&reason.startsWith('fare-currency')?{currency}:{})});
 const reject=(reason:DeltaDomSearchFailure):never=>{throw reason;};
 const queryError=(check:DeltaQueryDiagnostic['check'])=>{query={phase:input.phase,action,check};return error('query-mismatch');};
 const rejectQuery=(check:DeltaQueryDiagnostic['check']):never=>{queryError(check);throw 'query-mismatch';};
 const products=Object.fromEntries(Object.entries(nativeCatalog).filter(([,native])=>native.product).map(([code,native])=>[code,native.product])) as Partial<Record<DeltaDomCabin,DeltaDomProduct>>;
 const familyOf=(product:DeltaDomProduct)=>product.slice(0,product.lastIndexOf(' '));
 const families=[...new Set(Object.values(nativeCatalog).map(native=>native.family))];
 const visible=(e:Element)=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';
 const text=(e:Element|null|undefined)=>(e?.textContent??'').replace(/\s+/g,' ').trim();
 const all=(selector:string,root:ParentNode=document)=>[...root.querySelectorAll(selector)].filter(visible);
 const one=(selector:string,root:ParentNode=document):Element|null=>{const a=all(selector,root);return a.length===1?a[0]!:null;};
 const field=(selector:string,root:ParentNode=document)=>text(one(selector,root));
 const click=(e:Element|null)=>{if(!e||!visible(e)||(e as HTMLButtonElement).disabled||e.getAttribute('aria-disabled')==='true')reject('page-unrecognized');(e as HTMLElement).click();};
 const clock=(v:string)=>{const m=/^(\d{1,2}):([0-5]\d)\s*(am|pm)$/i.exec(v);if(!m||+m[1]!<1||+m[1]!>12)reject('date-unrecognized');return String((+m![1]!%12)+(m![3]!.toLowerCase()==='pm'?12:0)).padStart(2,'0')+':'+m![2];};
 const duration=(v:string)=>{const m=/^(?:(\d+)h)?\s*(?:(\d+)m)?$/.exec(v);if(!m||(!m[1]&&!m[2]))reject('date-unrecognized');const n=+(m![1]??0)*60+ +(m![2]??0);if(n<0||n>10080)reject('date-unrecognized');return n;};
 const dateText=(d:string,year=false)=>new Date(d+'T12:00:00Z').toLocaleDateString('en-US',{weekday:'short',month:'short',day:year?'2-digit':'numeric',...(year?{year:'numeric' as const}:{}),timeZone:'UTC'});
 const dateLabel=(d:string)=>new Date(d+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
 const resolveDate=(v:string,base:string)=>{
  const clean=v.replace(/^Arrives on /,'');const matches:string[]=[];
  for(let offset=-7;offset<=7;offset++){const d=new Date(Date.parse(base+'T12:00:00Z')+offset*86400000).toISOString().slice(0,10);if(dateText(d)===clean||dateText(d).replace(/ (\d)(?=,|$)/,' 0$1')===clean)matches.push(d);}
  if(matches.length!==1)reject('date-unrecognized');return matches[0]!;
 };
 const amount=(v:string)=>{if(!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(v))reject('fare-amount-format');const n=Number(v.slice(1).replaceAll(',',''));if(!Number.isFinite(n)||n<0||n>1000000)reject('fare-amount-format');return n;};
 try {
  // Summary keys prove the complete ordered flight list; action/retained keys
  // still prove full rows, including cabins. Never interchange these domains.
  const guarded=Object.hasOwn(input,'expectedSummaryKeys')||Object.hasOwn(input,'cabinSummaryKeys');
  const expected=input.expectedSummaryKeys,allowed=input.cabinSummaryKeys;
  const keys=(value:unknown):value is string[]=>Array.isArray(value)&&value.length<=50&&value.every(k=>typeof k==='string'&&k.length>0&&k.length<=1600)&&new Set(value).size===value.length;
  if(guarded&&(!keys(expected)||!expected.length||!keys(allowed)||!allowed.every(k=>expected.includes(k))))return error('results-changed');
  if(input.summaryOnly!==undefined&&input.summaryOnly!==true)return error('results-changed');
  if(input.summaryOnly&&(action!=='state'&&action!=='show-more-results'||input.key!==undefined||input.retainedKeys!==undefined))return error('selection-unavailable');
  // Chrome scripting drops null object properties after protocol validation.
  const q={...input.query,returnDate:input.query.returnDate??null},phase=input.phase,oneWay=q.returnDate===null;
  if(oneWay&&(phase!=='outbound'||q.outboundFlight!=null||q.outboundFare!=null))return queryError('phase-label');
  if(oneWay&&action==='select')return error('selection-unavailable');
  const base=phase==='outbound'?q.depart:q.returnDate!;
  if(location.origin!=='https://www.delta.com')return error('page-unrecognized');
  if(all('p,span,div').some(e=>e.children.length===0&&/\bSFAF\d{3,12}\b/.test(text(e))))return error('provider-error');
  if(location.pathname!==(phase==='outbound'?'/flightsearch/search-results':'/flightsearch/search-results/return'))return queryError('path');
  const route=phase==='outbound'?[q.origin,q.destination]:[q.destination,q.origin];
  if(!one(`[aria-label="Edit flight destination from ${q.origin} to ${q.destination}"]`))return queryError('search-route-control');
  if(!one(`[aria-label="Edit trip type: ${oneWay?'One Way':'Round Trip'}"]`))return queryError('trip-control');
  if(!one('[aria-label="Edit passenger count: 1 Passenger"]'))return queryError('passenger-control');
  const dates=field('[aria-label^="Edit travel dates:"]');
  const expectedDates=q.returnDate===null?dateLabel(q.depart):dateLabel(q.depart)+' - '+(q.depart.slice(0,7)===q.returnDate.slice(0,7)?String(Number(q.returnDate.slice(-2))):dateLabel(q.returnDate));
  if(dates!==expectedDates)return queryError('travel-dates');
  if(field('[data-testid="flight-context-info-label"]')!==(oneWay?'One Way':phase==='outbound'?'Outbound':'Return'))return queryError('phase-label');
  if(field('[data-testid="flight-context-info-date"]')!==dateText(base,true))return queryError('phase-date');
  const routes=one('[data-testid="flight-context-info-airport-codes"]');
  if(!routes||all('div',routes).map(text).filter(Boolean).join(' ')!==route.join(' '))return queryError('route-codes');
  if(field('[data-testid="flight-context-info-price-disclaimer"]')!==(oneWay?'Fares are per passenger, including taxes and fees.':'Fares are round-trip per passenger, including taxes and fees.'))return error('fare-price-disclaimer');
  const currencyCheck=():DeltaDomPageResult|null=>{
   const widgets=[...document.querySelectorAll('[data-testid="shopping-price-in-tabs"]')];
   if(!widgets.length)return error('fare-currency-widget-absent');
   // Both responsive controls describe the grid's selected price mode. Capture
   // their controls even when a visible placeholder has not mounted its tabs.
   const elements=[...new Set(widgets.slice(0,3).flatMap(w=>[w,...w.querySelectorAll('[role="tab"],button')]))];
   const label=(v:string):DeltaCurrencyNode['text']=>!v?'empty':/^\$?\s*USD$/.test(v)?'usd':/^miles$/i.test(v)?'miles':/USD/.test(v)?/miles/i.test(v)?'usd-and-miles':'usd-decorated':'other';
   currency={flightRows:Math.min(51,all('[id^="flight-results-grid-"]').length),visibility:document.visibilityState==='visible'||document.visibilityState==='hidden'?document.visibilityState:'other',readyState:document.readyState,truncated:widgets.length>3||elements.length>32,nodes:elements.slice(0,32).map((e):DeltaCurrencyNode=>{
    const tag=e.tagName.toLowerCase(),role=e.getAttribute('role'),display=getComputedStyle(e).display;
    const state=(attribute:string):DeltaCurrencyNode['selected']=>{const value=e.getAttribute(attribute);return value===null?'none':value==='true'||value==='false'?value:'other';};
    let ancestor=e.parentElement;while(ancestor&&!elements.includes(ancestor))ancestor=ancestor.parentElement;
    return {parent:ancestor?elements.indexOf(ancestor):-1,tag:['button','span','div','label','input'].includes(tag)?tag as DeltaCurrencyNode['tag']:'other',role:role===null?'none':['tab','tablist','radio','radiogroup','button'].includes(role)?role as DeltaCurrencyNode['role']:'other',ariaLabel:label((e.getAttribute('aria-label')??'').trim()),ariaHidden:state('aria-hidden'),selected:state('aria-selected'),pressed:state('aria-pressed'),checked:state('aria-checked'),inputChecked:e instanceof HTMLInputElement?e.checked:null,disabled:(e as HTMLButtonElement).disabled===true,visible:visible(e),display:display==='none'||display==='contents'?display:'other',text:label(text(e)),selectedClass:[...e.classList].some(c=>/(^|[-_])(selected|active|checked)([-_]|$)/i.test(c))};
   })};
   const shown=widgets.filter(visible);
   if(widgets.length>2||shown.length>1)return error('fare-currency-widget-multiple');
   const groups=widgets.map(w=>[...w.querySelectorAll('[role="tab"]')]).filter(tabs=>tabs.length);
   if(!groups.length)return error(!shown.length?'fare-currency-widget-hidden':widgets.some(w=>[...w.querySelectorAll('*')].some(e=>visible(e)&&!e.children.length&&/miles/i.test(text(e))))?'fare-currency-miles':'fare-currency-tabs-absent');
   const selected:Element[]=[];
   for(const tabs of groups){
    const picked=tabs.filter(t=>t.getAttribute('aria-selected')==='true');
    if(!picked.length)return error('fare-currency-selection-absent');
    if(picked.length!==1)return error('fare-currency-selection-multiple');
    const value=text(picked[0]);
    if(value!=='$USD')return error(!value?'fare-currency-text-empty':value.replaceAll(' ','')==='$USD'?'fare-currency-usd-spacing':/USD/.test(value)?'fare-currency-usd-decoration':/miles/i.test(value)?'fare-currency-miles':'fare-currency');
    if(tabs.some(t=>!['true','false'].includes(t.getAttribute('aria-selected')??'')))return error('fare-currency');
    const names=tabs.map(text);
    if(new Set(names).size!==names.length||names.some(n=>!['$USD','Miles','Miles + Cash'].includes(n)))return error('fare-currency');
    selected.push(picked[0]!);
   }
   if(selected.some(visible))return null;
   // Hidden responsive UI is accepted only with the complete observed tab family
   // and independently correlated USD response evidence for this query and phase.
   // currencyRows is created only by deltaCurrencyRows after those checks; this
   // supported responsive layout needs currency evidence, not full row coverage.
   const hiddenProof=input.currencyKeys??input.currencyRows;
   if(groups.every(tabs=>tabs.length===3)&&Array.isArray(hiddenProof)&&hiddenProof.length>0&&hiddenProof.length<=50)return null;
   return error('fare-currency-widget-hidden');
  };
  const currencyFailure=currencyCheck();
  const responseProof=input.currencyKeys??input.currencyRows;
  const responseFallback=currencyFailure?.state==='error'&&['fare-currency-widget-absent','fare-currency-widget-hidden','fare-currency-tabs-absent'].includes(currencyFailure.reason)&&Array.isArray(responseProof)&&responseProof.length>0&&responseProof.length<=50;
  if(currencyFailure&&!responseFallback)return currencyFailure;
  if(phase==='return'){
   const selected=input.selected,bar=one('[data-testid="selected-flight-bar"]');
   if(!selected||!bar||one('[role="img"]',bar)?.getAttribute('aria-label')!==`${q.origin} ${q.destination}`||field('idp-selected-flight-date',bar)!==dateText(q.depart).replace(/ (\d)(?=,|$)/,' 0$1'))return queryError('selected-summary');
   const clocks=all('idp-selected-flight-time span',bar).map(e=>clock(text(e)));
   if(clocks.length!==2||clocks[0]!==selected.departureTime||clocks[1]!==selected.arrivalTime)return queryError('selected-times');
   const brand=one('idp-selected-flight-brand',bar),label=field('span',brand??document),native=field('div > div',brand??document);
   if(!brand||native!=='Delta '+q.outboundFare||!label.includes(',')||duration(label.slice(label.indexOf(',')+1).trim())!==selected.durationMinutes)return queryError('selected-product');
  }
  const filter=one('[data-testid="sort-and-filter-desktop"]');
  if(action==='open-filter'&&!guarded){
   if(!filter)click(one('[data-testid="sort-and-filter-button"] button'));
   return {state:'acted'};
  }
  if(action==='close-filter'&&!guarded){if(filter)click(one('button[aria-label="Close Sort & Filter"]',filter));return {state:'acted'};}
  // Count fields may remain in DOM after the panel closes; they must have been
  // positively observed by the flow before capture. Keep it open during reading.
  if(!filter)return {state:'waiting',reason:'results-filter-missing'};
  const count=/^(\d+) Flight Results$/.exec(field('.results-label',filter));
  if(!count)return error('results-count-label');if(field('.sort-filter__footer-filter-count',filter)!=='0')return error('results-active-filters');
  const total=Number(count[1]);if(total>50)return error('results-limit');if(total===0)return error('no-results');
  const grid=all('[id^="flight-results-grid-"]');
  if(guarded&&(total!==expected!.length||grid.length!==total))return error('results-changed');
  let partialList:DeltaListDiagnostic|undefined;if(grid.length!==total){
   let truncated=false;const cap=(n:number)=>{if(n>10000){truncated=true;return 10000;}return n;};
   const indexed=grid.filter(e=>/^flight-results-grid-\d+$/.test(e.id));
   if(indexed.length>51)truncated=true;
   const controls:DeltaListDiagnostic['controls']=[];
   for(const button of all('button')){
    const label=(button.getAttribute('aria-label')||text(button)).replace(/\s+/g,' ').trim().toLowerCase();
    if(!/^(?:show|view|load) (?:more|all)(?: flights| results)?$|^more flights$|^see more results$/.test(label))continue;
    if(controls.length===8){truncated=true;break;}
    const category=label==='see more results'?'see-more':label.startsWith('show more')?'show-more':label.startsWith('view more')?'view-more':label.startsWith('load more')?'load-more':label.startsWith('show all')?'show-all':label.startsWith('view all')?'view-all':label==='more flights'?'more-flights':'other';
    controls.push({label:category,enabled:!(button as HTMLButtonElement).disabled&&button.getAttribute('aria-disabled')!=='true'});
   }
   const list:DeltaListDiagnostic={total,visibleGrids:cap(grid.length),allGrids:cap(all(`[role="group"][aria-label="Flight from ${route[0]} to ${route[1]}"]`).length),indexedGrids:cap(indexed.length),otherGrids:cap(grid.length-indexed.length),indices:indexed.slice(0,51).map(e=>cap(Number(e.id.slice('flight-results-grid-'.length)))),truncated,controls};
   list.truncated=truncated;partialList=list;if(action!=='show-more-results')return {state:'waiting',reason:'row-count-mismatch',list};
  }
  if(partialList&&(partialList.truncated||grid.length<=0||grid.length>=total||input.expectedRows!==grid.length||partialList.allGrids!==grid.length||partialList.indexedGrids!==grid.length||partialList.otherGrids!==0||partialList.indices.some((value,index)=>value!==index)))return {state:'waiting',reason:'row-count-mismatch',list:partialList};
  const summaries:DeltaDomRow[]=grid.map((e,index)=>{
   if(e.id!==`flight-results-grid-${index}`)reject('row-index');
   const line=one('[role="group"][aria-label^="Flight from "]',e);if(!line||line.getAttribute('aria-label')!==`Flight from ${route[0]} to ${route[1]}`)rejectQuery('row-route');
   const numbers=all('[data-analytics-id="flight-card-number-link"]',e).map(x=>{const m=/^([A-Z0-9]{2}\d{1,4})(?:\s|,|$)/.exec(text(x));if(!m)reject('page-unrecognized');return m![1]!;});
   if(numbers.length<1||numbers.length>4)reject('row-flight-numbers');
   const departureTime=clock(field('.flight-line__times-origin',line!)),arrivalTime=clock(field('.flight-line__times-destination',line!));
   const advisory=field('.flight-line__date-status-destination',line!);const arrivalDate=advisory?resolveDate(advisory,base):base;
   const durationFields=all('[data-testid="flight-card-header-duration"]',e).map(text).filter(Boolean);if(durationFields.length!==1)reject('date-unrecognized');const durationMinutes=duration(durationFields[0]!);
   if(durationMinutes<1)reject('date-unrecognized');
   const row={origin:route[0]!,destination:route[1]!,departureTime,arrivalTime,arrivalDate,durationMinutes,stops:numbers.length-1,flightNumbers:numbers,cabins:[] as DeltaDomCabin[]};
   return {key:JSON.stringify(row),...row};
  });
  const summaryKeys=summaries.map(r=>r.key);
  if(new Set(summaryKeys).size!==summaries.length)return error('row-duplicates');
  if(guarded&&JSON.stringify(summaryKeys)!==JSON.stringify(expected))return error('results-changed');
  const rows:DeltaDomRow[]=summaries.map((summary,index)=>{
   if(input.summaryOnly||guarded&&!allowed!.includes(summary.key))return summary;
   const e=grid[index]!,numbers=summary.flightNumbers;
   const cells=all('.fare-cell-desktop',e);
   const familyLabel=(value:string):DeltaLayoutFamily=>{
    const clean=value.replace(/^Delta\s+/,'').replace(/[®,]+$/,'').trim();
    return ({Main:'main',Comfort:'comfort',First:'first','Premium Select':'premium-select',One:'delta-one','Basic Business':'basic-business','':'empty'} as Record<string,DeltaLayoutFamily>)[clean]??'other';
   };
   const codePrefix='grid-row-'+index+'-fare-cell-desktop-';
   const unknown=cells.filter(c=>c.id.startsWith(codePrefix)&&!Object.hasOwn(nativeCatalog,c.id.slice(codePrefix.length)));
   if(unknown.length){
    let truncated=unknown.length>8;
    const entries=unknown.slice(0,8).map(c=>{const suffix=c.id.slice(codePrefix.length),code=/^[A-Z][A-Z0-9]{0,15}$/.test(suffix)?suffix:null,brands=all('.brand-name',c).map(text);
     if(code===null||brands.length>4)truncated=true;
     return {code,header:code?familyLabel(field('#mach-cabin-header-desktop-'+code)):'other' as DeltaLayoutFamily,brands:brands.slice(0,4).map(familyLabel)};
    });
    layout={kind:'products',phase,action,rowIndex:index,rowCount:total,truncated,products:entries};reject('unsupported-products');
   }
   const mixedCabins:Partial<Record<DeltaDomCabin,DeltaCabinFamily[]>>={};
   const codes=cells.map(c=>{const prefix=`grid-row-${index}-fare-cell-desktop-`;if(!c.id.startsWith(prefix))reject('row-cabins');const code=c.id.slice(prefix.length);if(!Object.hasOwn(nativeCatalog,code))reject('unsupported-products');return code as DeltaDomCabin;});
   if(!codes.length||new Set(codes).size!==codes.length||codes.length!==all('[id^="mach-cabin-header-desktop-"]').length)reject('row-cabins');
   const cabins=codes.filter((code,i)=>{
    const c=cells[i]!,names=all('.brand-name',c).map(text),sold=all('.sold-out-fare-cell',c);
    if(names.length<=1&&!names.some(Boolean)&&sold.length===1&&text(sold[0])==='Sold Out'&&!all('.rounded-amount',c).length)return phase==='return'||!nativeCatalog[code].product;
    if(sold.length)reject('fare-brand-name');
    if(oneWay&&(field('.fare-cell-trip-type',c)!=='One-Way'||field('.from-label',c)))reject('fare-price-disclaimer');
    const native=nativeCatalog[code],family=native.family;
    const familyName=(name:string,f:DeltaCabinFamily,suffix='')=>name==='Delta '+f+suffix||f==='One'&&name==='Delta One®'+suffix;
    if(names.length===1&&((phase==='outbound'||!native.product?familyName(names[0]!,family):names[0]==='Delta '+native.product)||oneWay&&!!native.product&&names[0]===code))return true;
    // Only the observed outbound family-list grammar is supported. Return
    // experience-list layouts require independent provider evidence.
    if(phase!=='outbound'||names.length<2||names.length>Math.min(4,numbers.length))reject('fare-brand-name');
    const labels=names.map((name,j)=>{
     const suffix=j<names.length-1?',':'';
     const label=families.find(f=>familyName(name,f,suffix));if(!label)reject('fare-brand-name');return label as DeltaCabinFamily;
    });
    if(new Set(labels).size!==labels.length||!labels.includes(family as DeltaCabinFamily))reject('fare-brand-name');
    mixedCabins[code]=labels;return true;
   });
   const {key:summaryKey,...fields}=summary;
   const row={...fields,cabins,...(Object.keys(mixedCabins).length?{mixedCabins}:{})};
   return {key:JSON.stringify(row),...row};
  });
  if(new Set(rows.map(r=>r.key)).size!==rows.length)return error('row-duplicates');
  if(responseFallback){
   const keys=rows.map(r=>JSON.stringify([r.origin,r.destination,base,r.departureTime,r.arrivalDate,r.arrivalTime,r.durationMinutes,r.stops,r.flightNumbers])).sort();
   const proof=input.currencyRows??[];
   // Currency belongs to quoted fares. Discarded rows need only a complete,
   // stable summary; every retained fare needs its own response identity.
   const identities=rows.map(r=>JSON.stringify([r.origin,r.destination,base,r.departureTime,r.arrivalDate,r.arrivalTime,r.stops,r.flightNumbers]));
   const currentProof=input.currencyKeys;
   const navigationCovered=Array.isArray(currentProof)&&currentProof.length>0&&new Set(currentProof).size===currentProof.length&&new Set(identities).size===identities.length&&currentProof.every(k=>identities.includes(k));
   const required=input.key?[input.key]:input.retainedKeys??[];
   const matches=currentProof?navigationCovered&&required.every(key=>{const i=rows.findIndex(r=>r.key===key);return i>=0&&currentProof.includes(identities[i]!);}):
    action==='show-more-results'&&partialList?proof.length===total&&new Set(proof).size===proof.length&&new Set(keys).size===keys.length&&keys.every(key=>proof.includes(key)):JSON.stringify(keys)===JSON.stringify(proof);
   if(!matches){
    if(!currency)currency={flightRows:Math.min(51,all('[id^="flight-results-grid-"]').length),visibility:document.visibilityState==='visible'||document.visibilityState==='hidden'?document.visibilityState:'other',readyState:document.readyState,truncated:false,nodes:[]};
    // Compare only in memory; diagnostics contain bounded counts, never keys or
    // flight/date/time values. A unique flight sequence is required for pairing.
    const parse=(key:string):unknown[]|null=>{try{const a:unknown=JSON.parse(key);return Array.isArray(a)&&a.length===9&&a.slice(0,6).every(v=>typeof v==='string')&&a.slice(6,8).every(v=>typeof v==='number'&&Number.isFinite(v))&&Array.isArray(a[8])&&a[8].length>=1&&a[8].length<=4&&a[8].every(v=>typeof v==='string')?a:null;}catch{return null;}};
    const candidates=proof.map(parse).filter((v):v is unknown[]=>v!==null);
    const fields:DeltaCurrencyMatch['fields']={origin:0,destination:0,departureDate:0,departureTime:0,arrivalDate:0,arrivalTime:0,duration:0,stops:0};let unpairedRows=0;
    for(const key of keys){const row=parse(key),paired=row?candidates.filter(p=>JSON.stringify(p[8])===JSON.stringify(row[8])):[];
     if(!row||paired.length!==1){unpairedRows++;continue;}
     (Object.keys(fields) as (keyof typeof fields)[]).forEach((field,i)=>{if(row[i]!==paired[0]![i])fields[field]++;});
    }
    currency!.match={phase,action,total,loaded:keys.length,proofRows:proof.length,matchedRows:keys.filter(key=>proof.includes(key)).length,uniqueProofRows:new Set(proof).size,uniqueLoadedRows:new Set(keys).size,unpairedRows,fields};
    return error('fare-currency-response-mismatch');
   }
  }
  if(action==='open-filter')return {state:'acted'};
  if(action==='close-filter'){click(one('button[aria-label="Close Sort & Filter"]',filter));return {state:'acted'};}
  if(action==='show-more-results'){
   if(!partialList)return {state:'acted'};
   const buttons=all('button.see-more-button').filter(e=>text(e)==='See More Results');
   if(buttons.length!==1||(buttons[0] as HTMLButtonElement).disabled||buttons[0]!.getAttribute('aria-disabled')==='true')return {state:'waiting',reason:'row-count-mismatch',list:partialList};
   click(buttons[0]!);return {state:'acted'};
  }
  if(action==='state')return {state:'rows',rows};
  const idx=rows.findIndex(r=>r.key===input.key),row=rows[idx],element=grid[idx];if(!row||!element||guarded&&!allowed!.includes(summaries[idx]!.key))return error('selection-unavailable');
  if(action==='open-details'){
   if(all('dialog[open]').length)return error('page-unrecognized');click(one('[data-analytics-id="flight-card-details-link"]',element));return {state:'acted'};
  }
  if(action==='close-details'){const dialog=one('dialog[open].flight-details-modal');if(dialog)click(one('[aria-label="close"]',dialog));return {state:'acted'};}
  if(action==='read-details'){
   const dialogs=all('dialog[open]'),expected=dialogs.filter(d=>d.classList.contains('flight-details-modal'));
   if(expected.length>1||!expected.length&&dialogs.some(d=>!d.querySelector('idp-flight-segment-card'))){
    const snapshots=dialogs.slice(0,4).map(d=>({kind:d.classList.contains('flight-details-modal')?'flight-details' as const:d.classList.contains('shopping-product-modal')?'shopping-product' as const:'other' as const,segmentHosts:d.querySelectorAll('idp-flight-segment-card').length,visibleSegmentNumbers:all('.segment-flight-number',d).length}));
    const truncated=dialogs.length>4||snapshots.some(d=>d.segmentHosts>16||d.visibleSegmentNumbers>16);
    layout={kind:'details',phase,action,rowIndex:idx,rowCount:total,truncated,dialogs:snapshots.map(d=>({...d,segmentHosts:Math.min(16,d.segmentHosts),visibleSegmentNumbers:Math.min(16,d.visibleSegmentNumbers)}))};
    return error('details-modal-unsupported');
   }
   const dialog=expected[0];if(!dialog)return {state:'waiting',reason:'details-dialog-missing'};
   // Component hosts may use display:contents and have no box of their own.
   // Require visible flight/sequence fields, then validate every segment field.
   const hosts=[...dialog.querySelectorAll('idp-flight-segment-card')];
   const cards=hosts.filter(card=>all('.segment-flight-number',card).length===1&&all('.segment-sequence-text',card).length===1);
   if(cards.length<row.flightNumbers.length)return {state:'waiting',reason:!hosts.length?'details-segment-card-missing':cards.length<hosts.length?'details-segment-card-hidden':'details-segment-card-partial'};
   if(cards.length>row.flightNumbers.length)return error('details-segment-card-extra');
   let precedingConnection:number|null=null;
   const segments:DeltaDomSegment[]=cards.map((card,index)=>{
    const flightNumber=field('.segment-flight-number',card),departureDate=resolveDate(field('.segment-flight-departure-date',card),base);
    if(flightNumber!==row.flightNumbers[index]||field('.segment-sequence-text',card)!==`${index+1} OF ${cards.length}`)rejectQuery('details-flight');
    const arrivalAdvisory=field('.segment-flight-arrival-date',card),arrivalDate=arrivalAdvisory?resolveDate(arrivalAdvisory,base):departureDate;
    const operating=field('.airline-disclaimer',card).replace(/^Operated by /,'').replace(/\.$/,'')||null;
    if(operating&&(operating.length>160||/[\x00-\x1f\x7f-\x9f]/.test(operating)))reject('page-unrecognized');
    const segment={flightNumber,origin:field('.origin-airport',card),destination:field('.destination-info.airport-info',card),departureDate,arrivalDate,departureTime:clock(field('.departure-time',card)),arrivalTime:clock(field('.arrival-time',card)),durationMinutes:duration(field('.flight-duration',card)),connectionMinutes:precedingConnection,operatingAirline:operating};
    const layover=field('.flight-segment-layover-time',card);if((index<cards.length-1)!==Boolean(layover))reject('date-unrecognized');precedingConnection=layover?duration(layover):null;
    return segment;
   });
   return {state:'details',segments};
  }
  const cabin=input.cabin;if(!cabin||!row.cabins.includes(cabin))return error('selection-unavailable');
  if(!nativeCatalog[cabin].product)return error('unsupported-products');
  const cell=one(`#grid-row-${idx}-fare-cell-desktop-${cabin}`,element);if(!cell)return error('fare-cell-missing');
  const panelState=():DeltaFarePanelState=>{
   let truncated=false;const cap=(n:number)=>{if(n>32)truncated=true;return Math.min(n,32);};
   const cards=all('[data-testid="drawer-card"]',element),family=familyOf(products[cabin]!);
   const lists=[...element.querySelectorAll('[data-testid="drawer-cabins-list"][role="list"]')],shown=lists.filter(visible);
   const counts={skeletons:cap(all('idp-drawer-skeleton,.drawer-skeleton',element).length),cards:cap(cards.length),matchingCards:cap(cards.filter(c=>field('[data-testid="drawer-card-brand-name"]',c).startsWith(family+' ')).length),lists:cap(lists.length),visibleLists:cap(shown.length),listItems:cap(shown.reduce((n,list)=>n+[...list.children].filter(e=>e.getAttribute('role')==='listitem').length,0))};
   return {...counts,truncated,visibility:document.visibilityState==='visible'?'visible':document.visibilityState==='hidden'?'hidden':'other',readyState:document.readyState};
  };
  const fareWaiting=(reason:DeltaDomSearchFailure):DeltaDomPageResult=>({state:'waiting',reason,farePanel:panelState()});
  if(action==='open-fares'){
   if(phase!=='outbound')return error('selection-unavailable');
   const cards=all('[data-testid="drawer-card"]',element),family=familyOf(products[cabin]!);
   const loading=all('idp-drawer-skeleton,.drawer-skeleton',element).length>0;
   const before=panelState(),shouldClick=!loading&&(!cards.length||cards.some(c=>!field('[data-testid="drawer-card-brand-name"]',c).startsWith(family+' ')));
   if(shouldClick)click(cell);
   return {state:'acted',fareOpen:{disposition:shouldClick?'clicked':loading?'skipped-loading':'skipped-ready',before}};
  }
  let fares:DeltaDomFare[];
  if(phase==='return'){
   if(action!=='read-fares')return error('selection-unavailable');
   if(field('.from-label',cell))return error('fare-return-cell');
   if(field('.sold-out-fare-cell',cell)==='Sold Out'){if(one('.rounded-amount',cell))return error('fare-return-cell');fares=[{product:products[cabin]!,available:false,amount:null,from:false}];}
   else{
    if(field('.fare-cell-trip-type',cell)!=='Round Trip'||field('.currency-symbol',cell)!=='$')return error('fare-return-cell');
    fares=[{product:products[cabin]!,available:true,amount:amount('$'+field('.rounded-amount',cell)),from:false}];
   }
  }else{
   const cards=all('[data-testid="drawer-card"]',element);
   if(all('idp-drawer-skeleton,.drawer-skeleton',element).length)return fareWaiting('fare-panel-skeleton');
   const candidates=[...element.querySelectorAll('[data-testid="drawer-cabins-list"][role="list"]')];
   const lists=candidates.filter(visible),list=lists[0];
   if(!candidates.length)return fareWaiting('fare-panel-list-absent');
   if(!lists.length)return fareWaiting('fare-panel-list-hidden');
   if(lists.length!==1)return fareWaiting('fare-panel-list-multiple');
   const items=[...list!.children].filter(e=>e.getAttribute('role')==='listitem');
   // Delta repeats the entire brand list; clipped cards still count. Never
   // accept a partially mounted list as the provider's complete fare set.
   if(items.length<1||items.length>3)return fareWaiting('fare-panel-item-count');
   if(cards.length!==items.length)return fareWaiting('fare-panel-card-count');
   for(const item of items){
    const hosts=[...item.querySelectorAll('idp-drawer-card')],content=all('[data-testid="drawer-card"]',item);
    if(hosts.length!==1)return fareWaiting('fare-panel-item-host');
    if(content.length!==1)return fareWaiting('fare-panel-item-card');
    if(!hosts[0]!.contains(content[0]!)||!cards.includes(content[0]!))return fareWaiting('fare-panel-host-containment');
   }
   const family=familyOf(products[cabin]!);
   if(cards.some(card=>!field('[data-testid="drawer-card-brand-name"]',card).startsWith(family+' ')))return fareWaiting('fare-panel-family');
   const expected=['Basic','Classic','Extra'].map(v=>family+' '+v);
   const names=cards.map(card=>field('[data-testid="drawer-card-brand-name"]',card));
   if(!names.includes(products[cabin]!)||names.some(name=>!Object.values(products).includes(name as DeltaDomProduct))||names.some((name,index)=>expected.indexOf(name)<0||(index>0&&expected.indexOf(name)<=expected.indexOf(names[index-1]!))))return error('fare-drawer-card');
   fares=cards.map(card=>{
    const product=field('[data-testid="drawer-card-brand-name"]',card) as DeltaDomProduct;
    const money=one('[data-testid="drawer-footer-price-revenue-amount"]',card);
    if(field('[data-testid="drawer-card-sold-out"]',card)==='Sold Out'){if(money||one('[data-testid="drawer-card-select-button"]',card))reject('fare-drawer-card');return {product,available:false,amount:null,from:!oneWay};}
    const button=one('[data-testid="drawer-card-select-button"]',card),code=Object.keys(products).find(k=>products[k as DeltaDomCabin]===product)!;
    if(!money||field('[data-testid="drawer-footer-price-revenue-label"]',card)!==(oneWay?'One-Way':'Round Trip From')||button?.id!==`drawer-select-cta-${code}`)reject('fare-drawer-card');
    return {product,available:true,amount:amount(text(money)),from:!oneWay};
   });
  }
  const mixed=row.mixedCabins?.[cabin];if(mixed)fares=fares.map(f=>({...f,mixedCabins:mixed}));
  if(action==='read-fares')return {state:'fares',fares};
  if(action==='select'){
   if(phase!=='outbound'||!input.product||!fares.some(f=>f.product===input.product&&f.available))return error('selection-unavailable');
   const code=Object.keys(products).find(k=>products[k as DeltaDomCabin]===input.product)!;
   if(input.product.endsWith(' Basic')){
    const check=one('[data-testid="drawer-card-restriction-checkbox"]',element) as HTMLInputElement|null;
    if(!check||check.tagName!=='INPUT'||check.type!=='checkbox')return error('selection-unavailable');
    if(!check.checked){click(check);return {state:'waiting'};}
   }
   click(one(`#drawer-select-cta-${code}`,element));return {state:'acted'};
  }
  return error('page-unrecognized');
 }catch(reason){return error(typeof reason==='string'&&['results-count-label','results-active-filters','results-limit','row-index','row-flight-numbers','row-cabins','row-duplicates','details-segment-count','fare-cell-missing','results-changed','provider-error','query-mismatch','date-unrecognized','page-unrecognized','incomplete-results','unsupported-products','fare-price-disclaimer','fare-currency','fare-brand-name','fare-amount-format','fare-drawer-card','fare-return-cell','selection-unavailable'].includes(reason)?reason as DeltaDomSearchFailure:'page-unrecognized');}
}
