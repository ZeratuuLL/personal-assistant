import type {UnitedPageAction,UnitedPageInput,UnitedPageResult,UnitedRow,UnitedSegment,UnitedFare,UnitedProduct,UnitedCabin,UnitedSearchFailure,UnitedListDiagnostic} from './united-search-protocol.js';
// Serialized into the owned United document. Every selector and action is fixed
// here; only validated flight criteria and previously observed row keys enter.
export function unitedSearchPage(action:UnitedPageAction,input:UnitedPageInput,observeTiming=false):UnitedPageResult|Promise<UnitedPageResult> {
 let targetedRow:HTMLElement|undefined;
 let beforeOpen:((row:HTMLElement)=>void)|undefined;
 const parse=(action:UnitedPageAction):UnitedPageResult=>{
 const error=(reason:UnitedSearchFailure):never=>{throw reason;};
 const clean=(s:string|null|undefined)=>(s??'').replace(/\s+/g,' ').trim();
 const visible=(e:Element)=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
 const all=(e:ParentNode,s:string)=>Array.from(e.querySelectorAll<HTMLElement>(s));
 const one=(e:ParentNode,s:string)=>{const a=all(e,s);if(a.length!==1)error('page-unrecognized');return a[0]!;};
 const names:Record<string,UnitedProduct>={'ECO-BASIC':'Economy Basic','ECONOMY':'Economy Standard','ECONOMY-UNRESTRICTED':'Economy Flexible','ECONOMY-MERCH-EPLUS':'Economy Plus Standard','ECONOMY-UNRESTRICTED-MERCH-EPLUS':'Economy Plus Flexible','ECO-PREMIUM':'Premium Plus Standard','ECO-PREMIUM-UNRESTRICTED':'Premium Plus Flexible','MIN-BUSINESS-OR-FIRST':'First Standard','MIN-BUSINESS-OR-FIRST-UNRESTRICTED':'First Flexible'};
 const families:Record<UnitedCabin,string[]>={'ECO-BASIC':['ECO-BASIC','ECONOMY','ECONOMY-UNRESTRICTED'],'ECONOMY-MERCH-EPLUS':['ECONOMY-MERCH-EPLUS','ECONOMY-UNRESTRICTED-MERCH-EPLUS'],'ECO-PREMIUM':['ECO-PREMIUM','ECO-PREMIUM-UNRESTRICTED'],'MIN-BUSINESS-OR-FIRST':['MIN-BUSINESS-OR-FIRST','MIN-BUSINESS-OR-FIRST-UNRESTRICTED']};
 const summaryCabin=(raw:string)=>raw==='ECONOMY'?'ECO-BASIC':raw==='MIN-BUSINESS-OR-FIRST-UNRESTRICTED'?'MIN-BUSINESS-OR-FIRST':raw;
 const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
 const fullMonths=['January','February','March','April','May','June','July','August','September','October','November','December'];
 const civilAdd=(d:string,days:number)=>new Date(Date.parse(d+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
 const minutes=(s:string)=>{
  const m=/^(?:(\d+) hours?(?: and )?)?(?:(\d+) minutes?)?$/.exec(s);
  if(!m||!m[1]&&!m[2])return error('page-unrecognized');const n=Number(m[1]??0)*60+Number(m[2]??0);
  if(n<0||n>10080)return error('page-unrecognized');return n;
 };
 const clock=(s:string)=>{const m=/^(\d{1,2}):([0-5]\d) (AM|PM)$/.exec(s);if(!m||Number(m[1])<1||Number(m[1])>12)return error('page-unrecognized');return String(Number(m[1])%12+(m[3]==='PM'?12:0)).padStart(2,'0')+':'+m[2];};
 const message=(e:ParentNode,re:RegExp)=>{const a=all(e,'[class*="AriaMessage-styles__visuallyHidden--"]').map(n=>clean(n.textContent)).filter(x=>re.test(x));if(a.length!==1)return error('page-unrecognized');return a[0]!.match(re)!;};
 const info=(e:ParentNode)=>({origin:message(e,/^Origin .+ \(([A-Z]{3})\)$/)[1]!,destination:message(e,/^Destination .+ \(([A-Z]{3})\)$/)[1]!,departureTime:clock(message(e,/^Departing at (.+)$/)[1]!),arrivalTime:clock(message(e,/^Arriving at (.+)$/)[1]!),durationMinutes:minutes(message(e,/^Duration (.+)$/)[1]!)});
 try{
  if(targetedRow&&!targetedRow.isConnected)return {state:'error',reason:'query-mismatch'};
  // Chrome scripting drops null object properties after protocol validation.
  const q={...input.query,returnDate:input.query.returnDate??null},oneWay=q.returnDate===null;
  if(oneWay&&(input.phase!=='outbound'||q.outboundFlight!=null||q.outboundFare!=null))return {state:'error',reason:'query-mismatch'};
  if(oneWay&&action==='select')return {state:'error',reason:'selection-unavailable'};
  const baseDate=input.phase==='return'?q.returnDate!:q.depart;
  if(location.origin!=='https://www.united.com'||location.pathname!=='/en/us/fsr/choose-flights')return {state:'error',reason:'query-mismatch'};
  const params=new URLSearchParams(location.search);
  for(const [k,v]of Object.entries({f:q.origin,t:q.destination,d:q.depart,...(oneWay?{tt:'1'}:{r:q.returnDate!}),tqp:'R'}))if(params.getAll(k).length!==1||params.get(k)!==v)return {state:'error',reason:'query-mismatch'};
  if(oneWay?params.has('r'):params.has('tt')&&(params.getAll('tt').length!==1||params.get('tt')!=='2'))return {state:'error',reason:'query-mismatch'};
  // The website drops the trailing zero passenger slot after outbound selection.
  const passengers=params.getAll('px');
  if(passengers.length!==1||!(input.phase==='return'?['1,0,0,0,0,0,0','1,0,0,0,0,0,0,0']:['1,0,0,0,0,0,0,0']).includes(passengers[0]!))return {state:'error',reason:'query-mismatch'};
  const body=clean(document.body.innerText);
  if(body.includes('Loading results...'))return {state:'waiting',pending:'results-loading'};
  const heading=all(document,'h2').filter(n=>/^(Depart|Return) on:/i.test(clean(n.textContent)));
  const expected=`${input.phase==='return'?'Return':'Depart'} on: ${fullMonths[Number(baseDate.slice(5,7))-1]} ${Number(baseDate.slice(8,10))}`;
  if(heading.length!==1||clean(heading[0]!.textContent).toLowerCase()!==expected.toLowerCase())return {state:'error',reason:'query-mismatch'};
  if(!body.includes(oneWay?'Fares are for the entire one-way trip, per person.':'All fares shown are the total price roundtrip, per person.'))return {state:'error',reason:'page-unrecognized'};
  if(!all(document,'button[aria-label]').some(n=>clean(n.getAttribute('aria-label'))==='Currently in English United States $ enter to change'))return {state:'error',reason:'page-unrecognized'};
  const mode=document.querySelector<HTMLSelectElement>('select[name="FSRSearch.swap0.travelType"]');
  if(!mode||mode.value!=='money'||mode.selectedOptions[0]?.textContent!=='Money')return {state:'error',reason:'query-mismatch'};
  if(document.querySelector<HTMLInputElement>('[id="airport-autocomplete-.swap0.fromTrip"]')?.value!==q.origin||document.querySelector<HTMLInputElement>('[id="airport-autocomplete-.swap0.toTrip"]')?.value!==q.destination)return {state:'error',reason:'query-mismatch'};
  const counters=all(document.body,'div,span,p').filter(n=>n.children.length===0&&/^Displaying \d+ of \d+$/.test(clean(n.textContent)));
  if(counters.length!==1)return {state:'waiting',pending:counters.length?'results-count-multiple':'results-count-missing'};
  const count=clean(counters[0]!.textContent).match(/^Displaying (\d+) of (\d+)$/)!;
  if(Number(count[1])===0&&Number(count[2])===0)return {state:'error',reason:'no-results'};
  const partialList=(reveal?:UnitedListDiagnostic['reveal']):UnitedPageResult=>{
   let truncated=false;const bounded=(n:number)=>{if(n>10000){truncated=true;return 10000;}return n;};
   const controls:UnitedListDiagnostic['controls']=[];
   for(const button of all(document,'button,[role="button"]')){
    if(!visible(button))continue;
    const label=clean(button.getAttribute('aria-label')||button.textContent).toLowerCase();
    if(!/^(?:show|view|load) (?:more|all)(?: flights| results)?$|^more flights$/.test(label))continue;
    if(controls.length===8){truncated=true;break;}
    let ancestor:Element|null=counters[0]!,counterDepth=5;
    for(let depth=0;depth<=4&&ancestor;depth++,ancestor=ancestor.parentElement)if(ancestor.contains(button)){counterDepth=depth;break;}
    const category=label.startsWith('show more')?'show-more':label.startsWith('view more')?'view-more':label.startsWith('load more')?'load-more':label.startsWith('show all')?'show-all':label.startsWith('view all')?'view-all':label==='more flights'?'more-flights':'other';
    controls.push({label:category,enabled:!(button as HTMLButtonElement).disabled&&button.getAttribute('aria-disabled')!=='true',counterDepth});
   }
   const list:UnitedListDiagnostic={...(reveal?{reveal}:{}),displayed:bounded(Number(count[1])),total:bounded(Number(count[2])),visibleRows:bounded(all(document,'[role="row"][class*="Flight-styles__flightContainer--"]').filter(visible).length),truncated,controls};
   list.truncated=truncated;return {state:'error',reason:'results-count-partial',list};
  };
  if(action==='show-all-results'&&count[1]!==count[2]){
   const displayed=Number(count[1]),total=Number(count[2]);
   if(total>250)return {state:'error',reason:'results-limit'};
   const parent=counters[0]!.parentElement;
   const buttons=parent?all(parent,'button').filter(n=>visible(n)&&/^show all(?: flights| results)?$/i.test(clean(n.getAttribute('aria-label')||n.textContent))):[];
   const rows=all(document,'[role="row"][class*="Flight-styles__flightContainer--"]').filter(visible);
   const refusal=(guard:NonNullable<UnitedListDiagnostic['reveal']>['guard'])=>partialList({guard,matchingButtons:Math.min(10000,buttons.length)});
   if(!Number.isSafeInteger(displayed)||!Number.isSafeInteger(total)||displayed<=0||displayed>=total)return refusal('invalid-count');
   if(rows.length!==displayed)return refusal('row-count');
   if(buttons.length!==1)return refusal('button-count');
   if((buttons[0] as HTMLButtonElement).disabled||buttons[0]!.getAttribute('aria-disabled')==='true')return refusal('disabled');
   // All preconditions above are checked in this same synchronous injection.
   buttons[0]!.click();return {state:'acted'};
  }
  if(count[1]!==count[2])return partialList();
  if(Number(count[1])>250)return {state:'error',reason:'results-limit'};
  const elements=all(document,'[role="row"][class*="Flight-styles__flightContainer--"]').filter(visible);
  if(targetedRow&&!elements.includes(targetedRow))return {state:'error',reason:'query-mismatch'};
  if(elements.length!==Number(count[1]))return {state:'waiting',pending:'results-rows-incomplete'};
  // Only observer reads reuse this injection's row. Opening and state checkpoints
  // still parse every summary; global query, currency and count checks always run.
  const routeMatches=(row:{origin:string;destination:string})=>row.origin===(input.phase==='return'?q.destination:q.origin)&&row.destination===(input.phase==='return'?q.origin:q.destination);
  const nearbyNotices=all(document,'h2[id^="alert-header-"]').filter(n=>visible(n)&&/^We're showing nearby airports in .{1,160} \(All Airports\) to give you more flexible options within your search\.$/.test(clean(n.textContent))&&!/[\p{Cc}\p{Cf}]/u.test(n.textContent??''));
  const nearby=nearbyNotices.length===1;
  const selectedElements=targetedRow?[targetedRow]:elements;
  const rows:UnitedRow[]=selectedElements.map(row=>{
   const summary=one(row,'[class*="FlightBaseCard-styles__flightBaseCardContainer--"]'),data=info(summary);
   const stopText=clean(one(summary,'[class*="FlightBaseCard-styles__flightHeaderRight--"]').textContent);
   const stops=stopText==='NONSTOP'?0:/^[1-3] STOPS?$/.test(stopText)?Number(stopText[0]):error('page-unrecognized');
   if(data.origin===data.destination||data.durationMinutes<=0||!routeMatches(data)&&!nearby)return error('query-mismatch');
   const arrivals=all(summary,'[class*="FlightInfoBlock-styles__specialMsg--"]').map(n=>clean(n.textContent)).filter(Boolean);
   let arrivalDate=baseDate;
   if(arrivals.length){
    if(arrivals.length!==1)return error('date-unrecognized');
    const dates=Array.from({length:9},(_,i)=>civilAdd(baseDate,i-1)).filter(d=>`Arrives ${months[Number(d.slice(5,7))-1]} ${Number(d.slice(8,10))}`===arrivals[0]);
    if(dates.length!==1)return error('date-unrecognized');arrivalDate=dates[0]!;
   }
   const cells=all(row,'[role="gridcell"][aria-describedby]').filter(visible);
   const allCabins=cells.map(n=>summaryCabin(n.getAttribute('aria-describedby')!));
   if(new Set(allCabins).size!==allCabins.length)return error('unsupported-products');
   const cabins:UnitedCabin[]=[];
   for(const cell of cells){
    const raw=cell.getAttribute('aria-describedby')!,canonical=summaryCabin(raw);
    if(!Object.hasOwn(families,canonical)&&raw!=='ECO-PREMIUM-BASIC')return error('unsupported-products');
    const unavailable=all(cell,'[class*="PriceCard-styles__notAvailable--"]').filter(visible);
    const buttons=all(cell,'button[aria-labelledby*="priceCardContent-"]').filter(visible) as HTMLButtonElement[];
    if(unavailable.length){
     if(unavailable.length!==1||clean(unavailable[0]!.textContent)!=='Not available'||buttons.length)return error('unsupported-products');
     continue;
    }
    if(raw==='ECO-PREMIUM-BASIC'||buttons.length!==1||buttons[0]!.disabled||buttons[0]!.getAttribute('aria-disabled')==='true')return error('unsupported-products');
    cabins.push(canonical as UnitedCabin);
   }
   if(!cabins.length||cabins.some(c=>!Object.hasOwn(families,c))||new Set(cabins).size!==cabins.length)return error('unsupported-products');
   const flight=all(summary,'[class*="AriaMessage-styles__visuallyHidden--"]').map(n=>clean(n.textContent)).find(x=>/^Flight Number /i.test(x))??'';
   // Summary endpoints/times alone can collide for different connections.
   // Keep the existing nonstop key; add only the observed ordered stop summary.
   const sections=all(summary,'[class*="FlightBaseCard-styles__stopSection--"]').filter(visible);
   let connections:[string,number][]|undefined;
   if(sections.length){
    if(sections.length!==1||stops===0)return error('page-unrecognized');
    const airports=all(sections[0]!,'[class*="FlightBaseCard-styles__bold--"]').filter(visible).map(n=>clean(n.textContent));
    const durations=all(sections[0]!,'[class*="AriaMessage-styles__visuallyHidden--"]').map(n=>minutes(clean(n.textContent)));
    if(airports.length!==stops||durations.length!==stops||airports.some(a=>!/^[A-Z]{3}$/.test(a))||durations.some(n=>n<=0))return error('page-unrecognized');
    connections=airports.map((airport,i)=>[airport,durations[i]!]);
   }
   const key=JSON.stringify([data.origin,data.destination,data.departureTime,data.arrivalTime,arrivalDate,data.durationMinutes,stops,flight,cells.map(c=>c.getAttribute('aria-describedby')!).sort(),...(connections?[connections]:[])]);
   return {...data,arrivalDate,stops,cabins:cabins as UnitedCabin[],key};
  });
  if(new Set(rows.map(r=>r.key)).size!==rows.length)return {state:'error',reason:'results-duplicate-rows'};
  if(action==='state')return {state:'rows',rows};
  if(action==='show-all-results')return {state:'acted'};
  const index=rows.findIndex(r=>r.key===input.key);if(index<0)return {state:'error',reason:'query-mismatch'};
  if(!routeMatches(rows[index]!))return {state:'error',reason:'query-mismatch'};
  const row=selectedElements[index]!;
  if(action==='open-details'||action==='read-details'){
   const button=one(row,'button[aria-label^="Details for the flight:"]') as HTMLButtonElement;
   if(!visible(button)||button.disabled)return {state:'error',reason:'page-unrecognized'};
   if(action==='open-details'){beforeOpen?.(row);if(button.getAttribute('aria-expanded')!=='true')button.click();return {state:'acted'};}
   const list=row.querySelector('[class*="FlightDetailCard-styles__segments--"][role="list"]');
   if(button.getAttribute('aria-expanded')!=='true'||!list)return {state:'waiting'};
   const children=Array.from(list.children);if(children.length!==rows[index]!.stops+1||children.length>4)return {state:'error',reason:'page-unrecognized'};
   const segments:UnitedSegment[]=children.map((n,i)=>{
    const block=one(n,'[class*="FlightDetailCard-styles__detailflightInfo--"]'),data=info(block);
    const f=message(block,/^Flight number ([A-Z0-9]{2}) (\d{1,4})\. Aircraft .+$/i);
    const connections=all(n,'[class*="AriaMessage-styles__visuallyHidden--"]').map(x=>clean(x.textContent)).filter(x=>x.startsWith('Connection: '));
    if(connections.length!==(i?1:0))return error('page-unrecognized');
    const advisory=clean(block.querySelector('[aria-label="advisories"]')?.textContent);
    const days=Array.from(advisory.matchAll(/([+-]\d+) days? arrival/g));
    if(days.length>1||/days? departure/.test(advisory)||/days? arrival/.test(advisory)&&days.length!==1)return error('date-unrecognized');
    const arrivalDayOffset=days.length?Number(days[0]![1]):0;
    if(arrivalDayOffset< -1||arrivalDayOffset>3)return error('date-unrecognized');
    const operator=block.querySelector('[class*="FlightDetailCard-styles__nonUAOperating--"]');
    const operatingAirline=operator?clean(operator.textContent).replace(/^Operated by /,''):null;
    if(operatingAirline!==null&&(!operatingAirline||operatingAirline.length>160))return error('page-unrecognized');
    return {...data,arrivalDayOffset,connectionMinutes:i?minutes(connections[0]!.slice('Connection: '.length)):null,flightNumber:(f[1]!+f[2]!).toUpperCase(),operatingAirline};
   });
   return {state:'details',segments};
  }
  const cabin=input.cabin;if(!cabin||!Object.hasOwn(families,cabin)||!rows[index]!.cabins.includes(cabin))return {state:'error',reason:'fare-unrecognized'};
  const cells=all(row,'[role="gridcell"][aria-describedby]').filter(c=>visible(c)&&summaryCabin(c.getAttribute('aria-describedby')!)===cabin);
  if(cells.length!==1)return {state:'error',reason:'fare-unrecognized'};
  const cell=cells[0]!;
  const buttons=all(cell,'button[aria-labelledby*="priceCardContent-"]').filter(visible) as HTMLButtonElement[];
  if(buttons.length!==1||buttons[0]!.disabled)return {state:'error',reason:'fare-unrecognized'};
  const button=buttons[0]!;
  if(action==='open-fares'){beforeOpen?.(row);if(button.getAttribute('aria-expanded')!=='true')button.click();return {state:'acted'};}
  const groups=all(row,'[role="group"][aria-labelledby^="fare-option-label-"]').filter(visible);
  if(button.getAttribute('aria-expanded')!=='true'||!groups.length)return {state:'waiting'};
  const keys=groups.map(n=>n.getAttribute('aria-labelledby')!.slice('fare-option-label-'.length));
  if(keys.some(k=>!families[cabin].includes(k))||new Set(keys).size!==keys.length)return {state:'waiting'};
  const expectedFamilies=cell.getAttribute('aria-describedby')==='MIN-BUSINESS-OR-FIRST-UNRESTRICTED'?['MIN-BUSINESS-OR-FIRST-UNRESTRICTED']:cabin==='ECO-BASIC'&&(cell.getAttribute('aria-describedby')==='ECONOMY'||input.phase==='return'&&q.outboundFare!=='Economy Basic')?families[cabin].filter(k=>k!=='ECO-BASIC'):families[cabin];
  if(keys.length!==expectedFamilies.length||expectedFamilies.some(k=>!keys.includes(k)))return {state:'waiting'};
  const fares:UnitedFare[]=groups.map((g,i)=>{
   const content=one(g,'[class*="NestedPriceCards-styles__priceContent--"]');const amountText=clean(content.textContent);
   if(!/^\$(?:\d{1,3}(?:,\d{3})*|\d+)(?:\.\d{2})?$/.test(amountText))return error('fare-unrecognized');
   const amount=Number(amountText.replace(/[$,]/g,''));if(amount>1000000)return error('fare-unrecognized');
   const from=g.innerText.split('\n').some(line=>clean(line)==='From');
   if(from!==(!oneWay&&input.phase==='outbound'))return error('fare-unrecognized');
   return {product:names[keys[i]!]!,amount,from};
  });
  if(action==='read-fares')return {state:'fares',fares};
  if(action!=='select'||input.phase!=='outbound'||!input.product)return {state:'error',reason:'selection-unavailable'};
  const productIndex=fares.findIndex(f=>f.product===input.product);if(productIndex<0)return {state:'error',reason:'selection-unavailable'};
  const group=groups[productIndex]!,select=one(group,'button[aria-label^="Select "]') as HTMLButtonElement;
  if(input.product==='Economy Basic'){
   const checkbox=one(group,'input[type="checkbox"]') as HTMLInputElement;
   if(!checkbox.checked){checkbox.click();return {state:'waiting'};}
  }
  if(select.disabled||!visible(select))return {state:'error',reason:'selection-unavailable'};
  select.click();return {state:'acted'};
 }catch(reason){
  const reasons=['query-mismatch','page-unrecognized','incomplete-results','results-count-partial','results-limit','results-duplicate-rows','unsupported-products','date-unrecognized','fare-unrecognized','selection-unavailable'] as const;
  return {state:'error',reason:reasons.includes(reason as typeof reasons[number])?reason as UnitedSearchFailure:'page-unrecognized'};
 }
 };
 if(action!=='capture-details'&&action!=='capture-fares')return parse(action);
 const details=action==='capture-details';
 return new Promise<UnitedPageResult>(resolve=>{
  let settled=false,queued=false;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const finish=(result:UnitedPageResult)=>{
   if(settled)return;settled=true;observer.disconnect();clearTimeout(timer);
   window.removeEventListener('pagehide',pagehide);beforeOpen=undefined;resolve(result);
  };
  const pagehide=()=>finish({state:'error',reason:'query-mismatch'});
  const read=()=>{
   if(settled)return;
   const result=parse(details?'read-details':'read-fares');
   if(result.state!=='waiting')finish(result);
  };
  const observer=new MutationObserver(()=>{
   if(settled||queued)return;queued=true;
   queueMicrotask(()=>{queued=false;read();});
  });
  beforeOpen=row=>{
   targetedRow=row;
   observer.observe(row,{subtree:true,childList:true,attributes:true,characterData:true});
   if(row.parentElement)observer.observe(row.parentElement,{childList:true});
  };
  window.addEventListener('pagehide',pagehide,{once:true});
  if(!observeTiming)timer=setTimeout(()=>finish({state:'error',reason:'timed-out'}),5000);
  const opened=parse(details?'open-details':'open-fares');
  beforeOpen=undefined;
  if(opened.state!=='acted')finish(opened.state==='error'?opened:{state:'error',reason:'page-unrecognized'});
  else read(); // Covers panels populated synchronously by the native click.
 });
}
