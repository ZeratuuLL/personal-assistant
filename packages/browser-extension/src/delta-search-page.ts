import type {DeltaDomSearchFailure,DeltaPickerFailure} from './delta-dom-search-protocol.js';
import type {AccountSource} from './account-protocol.js';
import type {DeltaOffersCapture,DeltaSearchQuery} from './delta-search-protocol.js';
export type DeltaObservation={state:'watching'}|{state:'captured';data:DeltaOffersCapture}|{state:'provider-error'|'invalid-response'|'capture-too-large'|'query-mismatch'};
// Serialized into MAIN by Chrome. All helpers stay inside this closure. Only the
// fixed flight endpoint is observed; headers, sender and opaque IDs never leave it.
export function deltaSearchObserver(source:AccountSource,action:'install'|'read'|'remove'):DeltaObservation {
 if(source!=='delta'||location.origin!=='https://www.delta.com')return {state:'invalid-response'};
 const endpoint='https://offer-api-prd.delta.com/prd/rm-offer-gql',key='__personalAssistantDeltaFlights';
 type Store={result:DeltaObservation;remove():void};
 const root=window as unknown as Record<string,unknown>;let store=root[key] as Store|undefined;
 if(action==='remove'){store?.remove();return {state:'watching'};}
 if(action==='read')return store?.result??{state:'watching'};
 if(store)return {state:'watching'};
 let active=true,invalidated=false;
 const sameContext=(a:DeltaOffersCapture['context'],b:DeltaOffersCapture['context'])=>JSON.stringify([a.legs,a.adults,a.priceMode,a.tripIndex])===JSON.stringify([b.legs,b.adults,b.priceMode,b.tripIndex]);
 const num=(v:unknown):number|null=>typeof v==='number'&&Number.isFinite(v)?v:typeof v==='string'&&/^\d+(?:\.\d+)?$/.test(v)?Number(v):null;
 const flag=(v:unknown):boolean|null=>typeof v==='boolean'?v:null;
 const code=(v:unknown):string|null=>typeof v==='string'&&/^[A-Z0-9_-]{1,32}$/.test(v)?v:null;
 const list=(v:unknown,max:number):any[]=>{if(!Array.isArray(v)||v.length>max)throw Error();return v;};
 const duration=(v:any,departure:unknown,arrival:unknown):number|null=>{
  if(!v||typeof v!=='object'||Array.isArray(v))return null;
  const entries=[v.dayCnt,v.hourCnt,v.minuteCnt].map(x=>x===undefined?0:num(x));
  if(entries.some(x=>x===null||!Number.isInteger(x)||x<0))return null;
  const [days,hours,minutes]=entries as number[];
  if(days!>7||hours!>168||minutes!>59)return null;
  const calendar=(stamp:unknown)=>{
   if(typeof stamp!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/.test(stamp))return null;
   const date=stamp.slice(0,10),value=Date.parse(date+'T00:00:00Z');
   return Number.isFinite(value)&&new Date(value).toISOString().slice(0,10)===date?value/86400000:null;
  };
  const from=calendar(departure),to=calendar(arrival);
  if(from===null||to===null||to-from!==days)return null;
  // Delta's dayCnt tracks the local calendar change; hourCnt already includes
  // elapsed hours. Adding days again double-counts overnight trips and legs.
  return hours!*60+minutes!;
 };
 const leg=(v:any)=>({origin:v.originAirportCode,destination:v.destinationAirportCode,departure:v.scheduledDepartureLocalTs,arrival:v.scheduledArrivalLocalTs,marketingCarrier:code(v.marketingCarrier?.carrierCode??v.carrierCode),operatingCarrier:code(v.operatingCarrier?.carrierCode),durationMinutes:duration(v.duration,v.scheduledDepartureLocalTs,v.scheduledArrivalLocalTs)});
 const segment=(v:any)=>{
  const parent=leg(v);
  // A missing parent duration is expected; a supplied malformed value is not.
  // Do not erase a contradiction into null and accept the child's duration.
  if(v.duration!==undefined&&parent.durationMinutes===null)throw Error();
  return {...parent,flightNumber:v.marketingCarrier?.carrierNum===undefined?null:String(v.marketingCarrier.carrierNum),legs:list(v.flightLeg,8).map(leg)};
 };
 const trip=(v:any)=>({origin:v.originAirportCode,destination:v.destinationAirportCode,departure:v.scheduledDepartureLocalTs,arrival:v.scheduledArrivalLocalTs,stops:num(v.stopCnt),durationMinutes:duration(v.totalTripTime,v.scheduledDepartureLocalTs,v.scheduledArrivalLocalTs),segments:list(v.flightSegment,8).map(segment)});
 const fare=(v:any)=>{
  const p=v.additionalOfferProperties??{},brandCodes:string[]=[],prices:{amount:number|null;label:string|null}[]=[];
  for(const item of list(v.offerItems??[],32))for(const retail of list(item.retailItems??[],32))for(const f of list(retail.retailItemMetaData?.fareInformation??[],32)){
   for(const b of list(f.brandByFlightLegs??[],32)){const c=code(b.brandId);if(c&&!brandCodes.includes(c))brandCodes.push(c);}
   const money=f.farePrice?.totalFarePrice?.currencyEquivalentPrice;
   if(money){const label=typeof money.formattedCurrencyAmt==='string'&&/^[\p{Sc}A-Z\d.,\s-]{1,40}$/u.test(money.formattedCurrencyAmt)?money.formattedCurrencyAmt:null;prices.push({amount:num(money.roundedCurrencyAmt),label});}
  }
  return {offered:flag(p.offered),soldOut:flag(v.soldOut??p.soldOut),refundable:flag(p.refundable),brandCodes,prices};
 };
 // Projection owns the field set; validate values before accepting or comparing
 // later pages, so a malformed response cannot leave an earlier USD proof alive.
 const airport=(v:unknown)=>typeof v==='string'&&/^[A-Z]{3}$/.test(v);
 const stamp=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/.test(v);
 const integer=(v:unknown,max=10000)=>typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=max;
 const optionalInteger=(v:unknown,max=10000)=>v===null||integer(v,max);
 const validLeg=(v:DeltaOffersCapture['offers'][number]['trips'][number]['segments'][number]['legs'][number])=>airport(v.origin)&&airport(v.destination)&&stamp(v.departure)&&stamp(v.arrival)&&optionalInteger(v.durationMinutes);
 const validProjected=(v:DeltaOffersCapture)=>v.context.legs.length>0&&v.context.legs.every(l=>airport(l.origin)&&airport(l.destination)&&stamp(l.departure))&&integer(v.context.adults,9)&&v.context.adults>0&&integer(v.context.tripIndex,1)&&optionalInteger(v.context.page)&&optionalInteger(v.context.pageSize)&&optionalInteger(v.page)&&optionalInteger(v.pageResultCount)&&optionalInteger(v.resultsPerRequest)&&v.offers.every(o=>o.trips.length>0&&o.trips.every(t=>airport(t.origin)&&airport(t.destination)&&stamp(t.departure)&&stamp(t.arrival)&&optionalInteger(t.durationMinutes)&&optionalInteger(t.stops,8)&&t.segments.length>0&&t.segments.every(s=>validLeg(s)&&(s.flightNumber===null||/^\d{1,5}$/.test(s.flightNumber))&&s.legs.length>0&&s.legs.every(validLeg)))&&o.fares.every(f=>f.prices.every(p=>p.amount===null||typeof p.amount==='number'&&Number.isFinite(p.amount)&&p.amount>=0&&p.amount<=1000000)));
 const requestContext=(body:unknown)=>{
  if(typeof body!=='string'||body.length>65536)return null;
  let flightRequest=false;
  try{
   const request=JSON.parse(body),criteria=request.variables?.offerSearchCriteria;
   if(typeof request.query!=='string'||!request.query.includes('gqlSearchOffers'))return null;
   flightRequest=true;if(!criteria)throw Error();
   const offer=criteria.offersCriteria,flight=offer.flightRequestCriteria;
   const legs=list(flight.searchOriginDestination,2).map(t=>({origin:list(t.origins,1)[0].airportCode,destination:list(t.destinations,1)[0].airportCode,departure:t.departureLocalTs}));
   const customers=list(criteria.customers,9);if(customers.some(c=>c.passengerTypeCode!=='ADT')||JSON.stringify(offer.pricingCriteria?.priceableIn)!=='["CURRENCY"]')throw Error();
   const index=num(flight.currentTripIndexId);if(index===null)throw Error();
   const context={legs,adults:customers.length,priceMode:'CURRENCY' as const,tripIndex:index,page:num(offer.resultsPageNum),pageSize:num(offer.resultsPerRequestNum)};
   if(store?.result.state==='captured'&&!sameContext(store.result.data.context,context)){fail('query-mismatch');return null;}
   return context;
  }catch{if(flightRequest)fail('query-mismatch');return null;}
 };
 const fail=(state:'provider-error'|'invalid-response'|'capture-too-large'|'query-mismatch')=>{if(active){invalidated=true;store!.result={state};}};
 const record=(body:unknown,context:NonNullable<ReturnType<typeof requestContext>>)=>{
  if(!active||invalidated)return;
  try{
   const data=(body as any)?.data?.gqlSearchOffers;
   if(!data){fail(Array.isArray((body as any)?.errors)?'provider-error':'invalid-response');return;}
   const meta=data.offerDataList??{},props=meta.responseProperties??{};
   const projected:DeltaOffersCapture={context,offers:list(data.gqlOffersSets,250).map(o=>({trips:list(o.trips,2).map(trip),fares:list(o.offers,100).map(fare)})),currencyCodes:list(meta.pricingOptions??[],5).map(p=>{const c=p.pricingOptionDetail?.currencyCode;if(typeof c!=='string'||!/^[A-Z]{3}$/.test(c))throw Error();return c;}),tripType:code(props.tripTypeText),page:num(props.resultsPageNum),pageResultCount:num(props.pageResultCnt),resultsPerRequest:num(props.resultsPerRequestNum)};
   if(!validProjected(projected)){fail('invalid-response');return;}
   if(JSON.stringify(projected).length>750000){fail('capture-too-large');return;}
   // Keep the first page, but later evidence must not contradict it. A mode,
   // query or currency change invalidates proof instead of leaving stale USD.
   if(store!.result.state==='captured'){
    if(!sameContext(store!.result.data.context,context)){fail('query-mismatch');return;}
    if(!projected.currencyCodes.length||projected.currencyCodes.some(c=>c!=='USD')||JSON.stringify([...new Set(projected.currencyCodes)].sort())!==JSON.stringify([...new Set(store!.result.data.currencyCodes)].sort())){fail('invalid-response');return;}
   }else store!.result={state:'captured',data:projected};
  }catch{fail('invalid-response');}
 };
 const originalFetch=window.fetch,originalOpen=XMLHttpRequest.prototype.open,originalSend=XMLHttpRequest.prototype.send;
 const watched=new WeakSet<XMLHttpRequest>();
 const matches=(url:string,method:string)=>{try{return new URL(url,location.href).href===endpoint&&method.toUpperCase()==='POST';}catch{return false;}};
 const readResponse=async(response:Response,context:NonNullable<ReturnType<typeof requestContext>>)=>{
  if(!response.ok){fail('provider-error');return;}
  const reader=response.body?.getReader();if(!reader)return;const chunks:Uint8Array[]=[];let size=0;
  try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>2000000){await reader.cancel();fail('capture-too-large');return;}chunks.push(part.value);}
   const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}record(JSON.parse(new TextDecoder().decode(bytes)),context);
  }catch{fail('invalid-response');}finally{reader.releaseLock();}
 };
 const wrapper:typeof fetch=async function(this:Window,input,init){
  // Clone a Request before fetch consumes it. Observer failures must never
  // reject a successful website request or consume its original response body.
  let context:ReturnType<typeof requestContext>=null,copy:Request|undefined;
  try{if(matches(typeof input==='string'?input:input instanceof URL?input.href:input.url,init?.method??(input instanceof Request?input.method:'GET'))){
   if(typeof init?.body==='string')context=requestContext(init.body);
   else if(init?.body===undefined&&input instanceof Request)copy=input.clone();
  }}catch{}
  const readRequest=async(request:Request)=>{
   const reader=request.body?.getReader();if(!reader)return null;let text='',size=0;const decoder=new TextDecoder();
   try{for(;;){const p=await reader.read();if(p.done)break;size+=p.value.length;if(size>65536){void reader.cancel().catch(()=>{});return null;}text+=decoder.decode(p.value,{stream:true});}return requestContext(text+decoder.decode());}catch{return null;}finally{reader.releaseLock();}
  };
  const contextPromise=copy?readRequest(copy):Promise.resolve(context);
  const response=await originalFetch.call(this,input,init);
  if(!copy&&!context)return response;
  try{const clone=response.clone();void contextPromise.then(c=>{if(c)return readResponse(clone,c);void clone.body?.cancel().catch(()=>{});}).catch(()=>{});}catch{}
  return response;
 };
 const open:typeof XMLHttpRequest.prototype.open=function(this:XMLHttpRequest,method:string,url:string|URL,...rest:any[]){if(matches(String(url),method))watched.add(this);else watched.delete(this);return (originalOpen as Function).call(this,method,url,...rest);};
 const send:typeof XMLHttpRequest.prototype.send=function(this:XMLHttpRequest,body){
  const context=watched.has(this)?requestContext(body):null;
  if(context)this.addEventListener('load',()=>{
   if(this.status!==200){fail('provider-error');return;}
   try{const bytes=this.responseType==='json'?JSON.stringify(this.response):this.responseType===''||this.responseType==='text'?this.responseText:'';
    if(bytes.length>2000000){fail('capture-too-large');return;}record(JSON.parse(bytes),context);
   }catch{fail('invalid-response');}
  },{once:true});
  return originalSend.call(this,body);
 };
 store={result:{state:'watching'},remove:()=>{active=false;if(window.fetch===wrapper)window.fetch=originalFetch;if(XMLHttpRequest.prototype.open===open)XMLHttpRequest.prototype.open=originalOpen;if(XMLHttpRequest.prototype.send===send)XMLHttpRequest.prototype.send=originalSend;delete root[key];}};
 root[key]=store;window.fetch=wrapper;XMLHttpRequest.prototype.open=open;XMLHttpRequest.prototype.send=send;return {state:'watching'};
}
// Chrome scripting omits null object properties; nullish return dates here
// are one-way only after the host has validated the explicit nullable contract.
// DOM-only, fixed controls. Never read or return page/account dumps.
export async function deltaSearchForm(action:'submit'|'state',query:DeltaSearchQuery):Promise<'submitted'|'unrecognized'|'provider-error'|'waiting'> {
 if(location.origin!=='https://www.delta.com')return 'unrecognized';
 const visible=(e:Element)=>!!(e as HTMLElement).offsetWidth&&!!(e as HTMLElement).offsetHeight&&getComputedStyle(e).visibility!=='hidden';
 if([...document.querySelectorAll('[role="alert"],idp-notification,main')].some(e=>visible(e)&&/\bSFAF\d{3,12}\b/.test(e.textContent??'')))return 'provider-error';
 // Error may be outside main; inspect only leaf text nodes, never expose text.
 if([...document.querySelectorAll('p,span,div')].some(e=>e.children.length===0&&visible(e)&&/\bSFAF\d{3,12}\b/.test(e.textContent??'')))return 'provider-error';
 if(action==='state')return 'waiting';
 if(location.pathname!=='/flightsearch/book-a-flight')return 'unrecognized';
 const one=(selector:string)=>{const all=[...document.querySelectorAll(selector)].filter(visible);return all.length===1?all[0]:null;};
 const origin=one('#one-way-route-picker-origin-button, #one-way-route-picker-apps-desktop-ow-origin-button'),destination=one('#one-way-route-picker-destination-button, #one-way-route-picker-apps-desktop-ow-destination-button');
 const trip=one('[role="combobox"][aria-label^="Trip Type,"]'),pax=one('[role="combobox"][aria-label^="Passenger Count,"]');
 const date=one('button[aria-label^="Flight Date Field,"]'),button=one('button#findFilghtsCta');
 const dateLabel=(d:string)=>new Date(d+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
 if(!origin?.textContent?.trim().startsWith(query.origin)||!destination?.textContent?.trim().startsWith(query.destination)||trip?.getAttribute('aria-label')!==`Trip Type, ${query.returnDate==null?'One Way':'Round Trip'}`||pax?.getAttribute('aria-label')!==`Passenger Count, ${query.adults}`||date?.getAttribute('aria-label')!==`Flight Date Field, DepartDate ${dateLabel(query.depart)}${query.returnDate==null?'':' - ReturnDate '+dateLabel(query.returnDate)}`||!(button instanceof HTMLButtonElement)||button.disabled||button.textContent?.trim()!=='Find Flights')return 'unrecognized';
 // A deep link may display the IATA code without resolving its airport object.
 // Only a committed code/city label permits submission. The picker uses exact
 // option titles AND the displayed airport code; no first-result guessing.
 for(const [label,code,control]of [['Origin',query.origin,origin],['Destination',query.destination,destination]] as const){
  const prefix=label+', '+code+', ',name=control?.getAttribute('aria-label')??'';
  if(name.startsWith(prefix)&&name.slice(prefix.length).trim())continue;
  const inputs=[...document.querySelectorAll('idp-predictive-search-mach-core input[id^="predictive_search_"]')].filter(visible);
  if(inputs.length>1)return 'unrecognized';
  const input=inputs[0];
  if(input){
   if(!(input instanceof HTMLInputElement)||input.disabled)return 'unrecognized';
   const picker=input.closest('idp-predictive-search-mach-core');
   if(!picker||picker.querySelector('label')?.textContent?.trim()!==label)return 'waiting';
   if(input.dataset.personalAssistantAirportPicked===code)return 'waiting';
   if(input.dataset.personalAssistantAirport!==code){
    const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;if(!setter)return 'unrecognized';
    input.dataset.personalAssistantAirport=code;setter.call(input,code);input.dispatchEvent(new Event('input',{bubbles:true}));
   }else if(input.value===code){
    // A dropped first input event leaves an empty picker indefinitely. After
    // that priming pass has returned, replay once per field/search document,
    // including across remounted inputs. Existing options and picks win.
    const replayKey=label==='Origin'?'personalAssistantOriginReplayed':'personalAssistantDestinationReplayed';
    const hasOptions=[...picker.querySelectorAll('[role="option"]')].some(visible);
    if(!hasOptions&&document.documentElement.dataset[replayKey]!==code){
     document.documentElement.dataset[replayKey]=code;input.dispatchEvent(new Event('input',{bubbles:true}));
    }
   }
   if(input.value!==code)return 'unrecognized';
   // One injection owns this wait and click. Background extension round trips
   // must not consume the form budget between priming and selecting an option.
   return await new Promise<'waiting'|'unrecognized'>(resolve=>{
    let observer:MutationObserver|undefined,timer:ReturnType<typeof setTimeout>|undefined,finished=false;const deadline=Date.now()+2000;
    const finish=(result:'waiting'|'unrecognized')=>{if(finished)return;finished=true;observer?.disconnect();clearTimeout(timer);resolve(result);};
    const choose=()=>{
     if(finished)return;
     if(Date.now()>=deadline){finish('waiting');return;}
     if(location.origin!=='https://www.delta.com'||location.pathname!=='/flightsearch/book-a-flight'||!input.isConnected||!picker.isConnected||one('idp-predictive-search-mach-core input[id^="predictive_search_"]')!==input||picker.querySelector('label')?.textContent?.trim()!==label||input.value!==code){finish('unrecognized');return;}
     if(input.dataset.personalAssistantAirportPicked===code){finish('waiting');return;}
     const choices=[...picker.querySelectorAll('[role="listbox"][aria-label="predictive_search_list"] [role="option"]')].filter(e=>visible(e)&&e.getAttribute('title')===code&&e.querySelector('.predictive-search__list__item__content--label')?.textContent?.trim()===code);
     if(choices.length!==1)return;
     input.dataset.personalAssistantAirportPicked=code;document.documentElement.dataset[label==='Origin'?'personalAssistantOriginPicked':'personalAssistantDestinationPicked']=code;
     try{(choices[0] as HTMLElement).click();finish('waiting');}catch{finish('unrecognized');}
    };
    choose();if(finished)return;
    observer=new MutationObserver(choose);observer.observe(picker,{childList:true,subtree:true,attributes:true,characterData:true});
    timer=setTimeout(()=>finish('waiting'),2000);choose();
   });
  }
  if(!(control instanceof HTMLButtonElement)||control.disabled)return 'unrecognized';control.click();return 'waiting';
 }
 if(one('idp-predictive-search-mach-core input[id^="predictive_search_"]'))return 'waiting';
 for(const [id,checked]of [['shopWithMiles',false],['flexibleDate',false],['basicFaresField',true],['showExtraFareOnly',false],['includeNearByAirport',false]] as const){
  const field=one('input#'+id);if(!(field instanceof HTMLInputElement)||field.disabled)return 'unrecognized';
  if(field.checked!==checked)field.click();if(field.checked!==checked)return 'unrecognized';
 }
 const meeting=document.querySelector('input#meeting-code-input');if(meeting instanceof HTMLInputElement&&meeting.value.trim())return 'unrecognized';
 const current=one('button#findFilghtsCta');if(!(current instanceof HTMLButtonElement)||current.disabled)return 'unrecognized';
 current.click();return 'submitted';
}

// Read-only finite diagnostic for a form that did not become submittable.
export function deltaSearchFormDiagnostic(query:DeltaSearchQuery):DeltaDomSearchFailure {
 const visible=(e:Element)=>!!(e as HTMLElement).offsetWidth&&!!(e as HTMLElement).offsetHeight&&getComputedStyle(e).visibility!=='hidden';
 const one=(s:string)=>{const a=[...document.querySelectorAll(s)].filter(visible);return a.length===1?a[0]:null;};
 if(location.origin!=='https://www.delta.com'||location.pathname!=='/flightsearch/book-a-flight')return 'form-location';
 const a=one('#one-way-route-picker-origin-button, #one-way-route-picker-apps-desktop-ow-origin-button'),b=one('#one-way-route-picker-destination-button, #one-way-route-picker-apps-desktop-ow-destination-button');
 for(const [field,code,control]of [['origin',query.origin,a],['destination',query.destination,b]] as const){
  const all=[...document.querySelectorAll('#one-way-route-picker-'+field+'-button, #one-way-route-picker-apps-desktop-ow-'+field+'-button')],shown=all.filter(visible);
  if(!all.length)return `form-${field}-absent`;if(!shown.length)return `form-${field}-hidden`;if(shown.length>1)return `form-${field}-multiple`;
  if(!control?.textContent?.trim().startsWith(code))return `form-${field}-mismatch`;
 }
 if(one('[role="combobox"][aria-label^="Trip Type,"]')?.getAttribute('aria-label')!==`Trip Type, ${query.returnDate==null?'One Way':'Round Trip'}`)return 'form-trip';
 if(one('[role="combobox"][aria-label^="Passenger Count,"]')?.getAttribute('aria-label')!=='Passenger Count, '+query.adults)return 'form-passengers';
 const dateLabel=(d:string)=>new Date(d+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
 if(one('button[aria-label^="Flight Date Field,"]')?.getAttribute('aria-label')!=='Flight Date Field, DepartDate '+dateLabel(query.depart)+(query.returnDate==null?'':' - ReturnDate '+dateLabel(query.returnDate)))return 'form-dates';
 const button=one('button#findFilghtsCta');if(!(button instanceof HTMLButtonElement)||button.disabled||button.textContent?.trim()!=='Find Flights')return 'form-submit';
 const input=one('idp-predictive-search-mach-core input[id^="predictive_search_"]');
 if(input instanceof HTMLInputElement){
  const picker=input.closest('idp-predictive-search-mach-core'),label=picker?.querySelector('label')?.textContent?.trim();
  if(label!=='Origin'&&label!=='Destination')return 'form-airport-picker-label';
  const code=label==='Origin'?query.origin:query.destination,control=label==='Origin'?a:b,prefix=label+', '+code+', ',name=control?.getAttribute('aria-label')??'';
  if(name.startsWith(prefix)&&name.slice(prefix.length).trim())return 'form-airport-picker-committed';
  if(input.dataset.personalAssistantAirport!==code)return 'form-airport-picker-unprimed';
  if(input.value!==code)return 'form-airport-picker-input';
  const choices=[...picker!.querySelectorAll('[role="listbox"][aria-label="predictive_search_list"] [role="option"]')].filter(e=>visible(e)&&e.getAttribute('title')===code&&e.querySelector('.predictive-search__list__item__content--label')?.textContent?.trim()===code);
  if(!choices.length)return 'form-airport-picker-empty';if(choices.length>1)return 'form-airport-picker-ambiguous';
  const committed=(label:string,code:string,control:Element)=>{const prefix=label+', '+code+', ',name=control.getAttribute('aria-label')??'';return name.startsWith(prefix)&&name.slice(prefix.length).trim()?'committed':'unresolved';};
  const choice=input.dataset.personalAssistantAirportPicked===code?'picked':document.documentElement.dataset[label==='Origin'?'personalAssistantOriginPicked':'personalAssistantDestinationPicked']===code?'reopened':'unpicked';
  return `form-picker-${label==='Origin'?'origin':'destination'}-origin-${committed('Origin',query.origin,a!)}-destination-${committed('Destination',query.destination,b!)}-choice-${choice}` as DeltaPickerFailure;
 }
 if(input)return 'form-airport-picker';
 for(const [label,code,control]of [['Origin',query.origin,a],['Destination',query.destination,b]] as const){const prefix=label+', '+code+', ',name=control?.getAttribute('aria-label')??'';if(!name.startsWith(prefix)||!name.slice(prefix.length).trim())return 'form-unresolved-airport';}
 for(const [id,checked]of [['shopWithMiles',false],['flexibleDate',false],['basicFaresField',true],['showExtraFareOnly',false],['includeNearByAirport',false]] as const){const e=one('input#'+id);if(!(e instanceof HTMLInputElement)||e.disabled||e.checked!==checked)return 'form-checkboxes';}
 const meeting=document.querySelector('input#meeting-code-input');if(meeting instanceof HTMLInputElement&&meeting.value.trim())return 'form-discount';
 return 'form-ready';
}
