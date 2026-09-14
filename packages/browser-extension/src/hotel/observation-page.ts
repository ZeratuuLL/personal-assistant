import type {HiltonObservationStay,HiltonObservationPageResult,HiltonObservationOutcome,HiltonObservationControl,HiltonSearchEvidence,HiltonNativeSample} from './observation-protocol.js';

// Chrome serializes this function, not its module. All runtime helpers are local;
// arguments contain data only. No page-global buffer, arbitrary selector or code.
export async function hiltonObservationPage(stay:HiltonObservationStay,member:string,deadline:number):Promise<HiltonObservationPageResult>{
 const origin='https://www.hilton.com',entry='/en/locations/usa/florida/miami/';
 let control:HiltonObservationControl|undefined;
 const result=(outcome:HiltonObservationOutcome,evidence:HiltonSearchEvidence|null=null):HiltonObservationPageResult=>({outcome,evidence,...(outcome==='interaction-unavailable'&&control?{control}:{})});
 const encoder=new TextEncoder(),size=(value:unknown)=>encoder.encode(JSON.stringify(value)).byteLength;
 const fail=(outcome:HiltonObservationOutcome):never=>{throw outcome;};
 const caught=(error:unknown):HiltonObservationOutcome=>typeof error==='string'&&['capture-unavailable','interaction-unavailable','query-unverified','schema-unrecognized','oversized','timeout','access-denied','network-error'].includes(error)?error as HiltonObservationOutcome:'capture-unavailable';
 const visible=(element:Element)=>element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden';
 const normalize=(value:string)=>value.replace(/\s+/g,' ').trim();
 const safe=(value:unknown,max=160):value is string=>typeof value==='string'&&value.length>0&&value.length<=max&&!value.includes(member)&&!/[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:access|refresh|session)[_-]?token\s*[:=]|eyJ[A-Za-z0-9_-]{16}/i.test(value);
 const isObject=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
 const scalar=(value:unknown)=>value===null||typeof value==='boolean'||(typeof value==='number'&&Number.isFinite(value)&&String(value)!==member)||safe(value);
 const code=(value:unknown):value is string=>typeof value==='string'&&/^[A-Z0-9]{7}$/.test(value)&&value!==member;
 const currency=(value:unknown):value is string=>typeof value==='string'&&/^[A-Z]{3}$/.test(value);
 let stopped=false,claimed=false,resolveCapture:(value:HiltonObservationPageResult)=>void=()=>{};
 const readers=new Set<ReadableStreamDefaultReader<Uint8Array>>();
 const timers=new Set<ReturnType<typeof setTimeout>>();
 const original=window.fetch;
 let wrapper:typeof fetch|undefined;
 const stop=()=>{stopped=true;for(const reader of readers)void reader.cancel().catch(()=>{});resolveCapture(result('capture-unavailable'));};
 const guard=()=>{
  if(stopped)fail('capture-unavailable');
  if(Date.now()>=deadline)fail('timeout');
  if(location.origin!==origin||![entry,'/en/search/'].includes(location.pathname))fail('capture-unavailable');
  if([...document.querySelectorAll('h1,h2,[role="alert"]')].some(element=>visible(element)&&/^(Access Denied|SOMETHING WENT WRONG|Verify you are human|Verify your identity)$/i.test(normalize(element.textContent??''))))fail('access-denied');
 };
 const pause=()=>new Promise<void>(resolve=>{const timer=setTimeout(()=>{timers.delete(timer);resolve();},80);timers.add(timer);});
 async function wait<T>(read:()=>T|undefined,milliseconds=12000):Promise<T>{
  const end=Math.min(deadline,Date.now()+milliseconds);
  do{guard();const value=read();if(value!==undefined)return value;await pause();}while(Date.now()<end);
  return fail('interaction-unavailable');
 }
 const elements=(selector:string)=>[...document.querySelectorAll(selector)].filter(visible);
 const unique=(values:Element[])=>values.length===1?values[0]:undefined;
 const buttonLabel=(button:Element)=>normalize(button.getAttribute('aria-label')??button.textContent??'');
 const button=(name:string)=>unique(elements('button').filter(element=>buttonLabel(element)===name)) as HTMLButtonElement|undefined;
 const enabled=(element:HTMLButtonElement|HTMLInputElement)=>!element.disabled&&element.getAttribute('aria-disabled')!=='true';
 const day=(value:string,weekday=false)=>new Intl.DateTimeFormat('en-US',{timeZone:'UTC',...(weekday?{weekday:'long' as const}:{}),year:'numeric',month:'long',day:'numeric'}).format(new Date(value+'T00:00:00Z'));
 const expectedDateText=`Check-in ${day(stay.checkIn)},  Check-out ${day(stay.checkOut)}`;
 async function boundedBody(response:Response):Promise<unknown>{
  const clone=response.clone();if(!clone.body)fail('capture-unavailable');
  const reader=clone.body!.getReader();readers.add(reader);const chunks:Uint8Array[]=[];let length=0;
  try{
   while(true){guard();const part=await reader.read();if(part.done)break;
    length+=part.value.byteLength;if(length>256*1024)fail('oversized');chunks.push(part.value);
   }
   const buffer=new Uint8Array(length);let offset=0;for(const chunk of chunks){buffer.set(chunk,offset);offset+=chunk.byteLength;}
   try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer));}catch{fail('schema-unrecognized');}
  }finally{readers.delete(reader);void reader.cancel().catch(()=>{});}
 }
 function requestMetadata(input:RequestInfo|URL,init?:RequestInit):HiltonSearchEvidence['request']|undefined{
  let url:URL;try{url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);}catch{return;}
  const method=init?.method??(typeof Request!=='undefined'&&input instanceof Request?input.method:'GET');
  if(url.origin!==origin||url.pathname!=='/graphql/customer'||url.username||url.password||url.hash||method.toUpperCase()!=='POST')return;
  // A named unrelated operation is skipped before even reading its body.
  if(url.searchParams.has('operationName')&&url.searchParams.get('operationName')!=='shopMultiPropAvail')return;
  // Hilton's observed request has a JSON string body. Other body/transport shapes
  // are unsupported, not an excuse to enumerate Request/auth/header state.
  if(typeof init?.body!=='string'||encoder.encode(init.body).byteLength>16384)return;
  let body:unknown;try{body=JSON.parse(init.body);}catch{return;}
  if(!isObject(body)||body.operationName!=='shopMultiPropAvail')return;
  if(claimed)return;
  if(url.search){
   const params=url.searchParams,required=['appName','appVersion','operationName','originalOpName','bl'];
   if(url.search.length>2048||[...params.keys()].some(key=>![...required,'language'].includes(key))||required.some(key=>params.getAll(key).length!==1)||params.getAll('language').length>1||params.has('language')&&params.get('language')!=='en'||params.get('appName')!=='dx_shop_search_app'||params.get('operationName')!=='shopMultiPropAvail'||params.get('originalOpName')!=='shopMultiPropAvail'||params.get('bl')!=='en')fail('query-unverified');
   const envProperty=Object.getOwnPropertyDescriptor(globalThis,'__ENV');
   const env=envProperty&&Object.hasOwn(envProperty,'value')?envProperty.value:undefined;
   if(!env||typeof env!=='object'||Object.getPrototypeOf(env)!==Object.prototype)fail('query-unverified');
   const app=Object.getOwnPropertyDescriptor(env,'APP_NAME'),version=Object.getOwnPropertyDescriptor(env,'APP_VER');
   if(!app||!Object.hasOwn(app,'value')||app.value!=='dx_shop_search_app'||version&&!Object.hasOwn(version,'value'))fail('query-unverified');
   const configured=version?.value;
   const expected=configured===undefined||configured===''?'dx_shop_search_app:0.0.1':configured;
   if(typeof expected!=='string'||!/^[A-Za-z0-9_.:-]{1,128}$/.test(expected)||params.get('appVersion')!==expected)fail('query-unverified');
  }
  const variables=body.variables,query=body.query;
  if(!isObject(variables)||variables.language!=='en'||!isObject(variables.input))fail('query-unverified');
  const v=variables as Record<string,unknown>,i=v.input as Record<string,unknown>;
  const inputKeys=['guestId','guestLocationCountry','arrivalDate','departureDate','numAdults','numChildren','numRooms','childAges','ratePlanCodes','rateCategoryTokens','specialRates','programAccountId','bookedFor'];
  if(Object.keys(i).some(key=>!inputKeys.includes(key))||i.programAccountId!=null||i.bookedFor!=null)fail('query-unverified');
  const empty=(value:unknown)=>Array.isArray(value)&&value.length===0;
  if(i.arrivalDate!==stay.checkIn||i.departureDate!==stay.checkOut||i.numAdults!==1||i.numRooms!==1||i.numChildren!==0||!empty(i.childAges)||!empty(i.ratePlanCodes)||!empty(i.rateCategoryTokens))fail('query-unverified');
  const s=i.specialRates;
  const flags=['aaa','aarp','governmentMilitary','hhonors','lta','senior','smb','travelAgent','teamMember','familyAndFriends','owner','ownerHGV'],strings=['corporateId','groupCode','pnd','promoCode'];
  if(!isObject(s)||Object.keys(s).some(key=>![...flags,...strings,'offerId'].includes(key))||flags.some(key=>s[key]!==false)||strings.some(key=>s[key]!=='')||s.offerId!==null)fail('query-unverified');
  if(!Array.isArray(v.ctyhocns)||v.ctyhocns.length<1||v.ctyhocns.length>100||!v.ctyhocns.every(code)||new Set(v.ctyhocns).size!==v.ctyhocns.length)fail('query-unverified');
  if(typeof query!=='string')fail('query-unverified');
  const currencies=[...new Set([...(query as string).matchAll(/\b(?:rateAmount|amountAfterTax)\s*\(\s*currencyCode:\s*"([A-Z]{3})"/g)].map(match=>match[1]!))];
  if(currencies.length<1||currencies.length>4)fail('query-unverified');
  return {operationName:'shopMultiPropAvail',arrivalDate:stay.checkIn,departureDate:stay.checkOut,numRooms:1,numAdults:1,numChildren:0,specialRatesEmpty:true,ctyhocns:v.ctyhocns as string[],currencyCodes:currencies};
 }
 function sample(value:Record<string,unknown>):HiltonNativeSample{
  if(!code(value.ctyhocn)||!currency(value.currencyCode)||!Number.isInteger(value.lengthOfStay)||!isObject(value.summary))fail('schema-unrecognized');
  const native:Record<string,unknown>={ctyhocn:value.ctyhocn,currencyCode:value.currencyCode,lengthOfStay:value.lengthOfStay,summary:{}};
  if('statusCode' in value){if(!scalar(value.statusCode))fail('schema-unrecognized');native.statusCode=value.statusCode;}
  const summary=native.summary as Record<string,unknown>,source=value.summary as Record<string,unknown>;
  if(!('status' in source)&&!('lowest' in source))fail('schema-unrecognized');
  if('status' in source){if(!isObject(source.status)||!scalar(source.status.type))fail('schema-unrecognized');summary.status={type:(source.status as Record<string,unknown>).type};}
  if('lowest' in source){
   if(source.lowest===null)summary.lowest=null;
   else{
    if(!isObject(source.lowest))fail('schema-unrecognized');
    const low:Record<string,unknown>={},src=source.lowest as Record<string,unknown>;
    for(const key of ['rateAmount','amountAfterTax','ratePlanCode','cmaTotalPriceIndicator','feeTransparencyIndicator','rateChangeIndicator'])if(key in src){if(!scalar(src[key]))fail('schema-unrecognized');low[key]=src[key];}
    if('ratePlan' in src&&src.ratePlan!==null){
     if(!isObject(src.ratePlan))fail('schema-unrecognized');const plan:Record<string,unknown>={},p=src.ratePlan as Record<string,unknown>;
     for(const key of ['ratePlanName','specialRateType','confidentialRates'])if(key in p){if(!scalar(p[key]))fail('schema-unrecognized');plan[key]=p[key];}
     if('attributes' in p){if(!Array.isArray(p.attributes)||p.attributes.length>12||!p.attributes.every(scalar))fail('schema-unrecognized');plan.attributes=p.attributes;}
     low.ratePlan=plan;
    }
    if(!Object.keys(low).some(key=>key!=='ratePlan'))fail('schema-unrecognized');summary.lowest=low;
   }
  }
  if(size(native)>3072)fail('oversized');return native as unknown as HiltonNativeSample;
 }
 function navigation(destination:string):HiltonSearchEvidence['navigation']{
  guard();const url=new URL(location.href),p=url.searchParams;
  const expected={query:destination,arrivalDate:stay.checkIn,departureDate:stay.checkOut,flexibleDates:'false',numRooms:'1',numAdults:'1',numChildren:'0',room1ChildAges:'',room1AdultAges:'',specialRateTokens:'',sortBy:'DISTANCE'};
  if(url.pathname!=='/en/search/'||url.username||url.password||Object.entries(expected).some(([key,value])=>p.getAll(key).length!==1||p.get(key)!==value)||p.getAll('placeId').length!==1||!safe(p.get('placeId'),256))fail('query-unverified');
  return {destination,checkIn:stay.checkIn,checkOut:stay.checkOut,placeId:p.get('placeId')!,hotelLocationBinding:'unverified'};
 }
 function dom(destination:string,codes:string[]):HiltonSearchEvidence['dom']{
  const input=unique(elements('input[name="query"]')) as HTMLInputElement|undefined;
  const dates=unique(elements('#shop-form-dates'));
  if(input?.value!==destination||dates?.getAttribute('aria-label')!==expectedDateText)fail('query-unverified');
  const links:HiltonSearchEvidence['dom']['bookingLinks']=[];
  for(const element of elements('a[href]')){
   let url:URL;try{url=new URL(element.getAttribute('href')!,location.href);}catch{continue;}
   if(url.origin!==origin||!url.pathname.startsWith('/en/book/reservation/')||url.username||url.password)continue;
   const p=url.searchParams,c=p.get('ctyhocn'),label=normalize(element.textContent??'');
   if(!code(c)||!codes.includes(c)||!safe(label)||p.get('arrivalDate')!==stay.checkIn||p.get('departureDate')!==stay.checkOut||p.get('room1NumAdults')!=='1'||!['true','false'].includes(p.get('flexibleDates')??''))continue;
   if(['ctyhocn','arrivalDate','departureDate','room1NumAdults','flexibleDates'].some(key=>p.getAll(key).length!==1))continue;
   links.push({label,ctyhocn:c,arrivalDate:stay.checkIn,departureDate:stay.checkOut,room1NumAdults:'1',flexibleDates:p.get('flexibleDates') as 'true'|'false'});if(links.length===3)break;
  }
  return {destinationText:destination,dateText:expectedDateText,bookingLinks:links};
 }
 let destination='';
 async function capture(response:Response,request:HiltonSearchEvidence['request']):Promise<HiltonObservationPageResult>{
  guard();if(response.status===403||response.status===429)return result('access-denied');
  if(response.status!==200)return result('network-error');
  let url:URL;try{url=new URL(response.url);}catch{return result('capture-unavailable');}
  if(url.origin!==origin||url.pathname!=='/graphql/customer'||response.redirected)return result('capture-unavailable');
  const body=await boundedBody(response);guard();
  if(!isObject(body))return result('schema-unrecognized');
  if(Array.isArray(body.errors)&&body.errors.some(error=>isObject(error)&&[403,429,'403','429'].includes(error.code as number|string)))return result('access-denied');
  if('errors' in body&&(!Array.isArray(body.errors)||body.errors.length>0))return result('schema-unrecognized');
  if(!isObject(body.data)||!Array.isArray(body.data.shopMultiPropAvail))return result('schema-unrecognized');
  const properties=body.data.shopMultiPropAvail;
  if(properties.length>100)return result('oversized');
  const nights=(Date.parse(stay.checkOut)-Date.parse(stay.checkIn))/86400000;
  if(properties.some(value=>!isObject(value)||!code(value.ctyhocn)||!request.ctyhocns.includes(value.ctyhocn)||!request.currencyCodes.includes(String(value.currencyCode))||value.lengthOfStay!==nights)||new Set(properties.map(value=>value.ctyhocn)).size!==properties.length)return result('query-unverified');
  const samples=properties.slice(0,3).map(value=>sample(value));
  // SPA navigation may settle after the first response. Only local state is read;
  // never trigger another fetch/submission while waiting for the matching route.
  await wait(()=>location.pathname==='/en/search/'?true:undefined,5000);
  await wait(()=>{const input=unique(elements('input[name="query"]')) as HTMLInputElement|undefined;return input?.value===destination&&unique(elements('#shop-form-dates'))?.getAttribute('aria-label')===expectedDateText?true:undefined;},5000);
  const evidence:HiltonSearchEvidence={navigation:navigation(destination),request,response:{httpStatus:200,bodyFormat:'json',propertyCount:properties.length,samplesTruncated:properties.length>3,nativePayloadSamples:samples},dom:dom(destination,request.ctyhocns)};
  if(size(evidence)>22*1024)return result('oversized');
  return result('captured',evidence);
 }
 try{
  if(location.origin!==origin||location.pathname!==entry||!/^\d{4,32}$/.test(member))return result('capture-unavailable');
  control='destination-input';
  const input=await wait(()=>unique(elements('input[name="query"]')) as HTMLInputElement|undefined);
  if(!enabled(input))return result('interaction-unavailable');
  const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;if(!setter)return result('interaction-unavailable');
  setter.call(input,stay.destination);input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',code:'ArrowDown',bubbles:true}));
  control='destination-options';
  const options=await wait(()=>{const found=elements('[role="listbox"] [role="option"]');return found.length?found:undefined;});
  control='destination-match';
  const labels=options.map(element=>{const primary=element.querySelector('[data-testid="autocomplete-text"]');return {element,name:normalize(primary?.textContent??''),detail:normalize(primary?.nextElementSibling?.textContent??'')};});
  if(labels.some(value=>!safe(value.name)||value.detail&&!safe(value.detail)))return result('interaction-unavailable');
  const needle=normalize(stay.destination).toLowerCase(),full=(value:typeof labels[number])=>[value.name,value.detail].filter(Boolean).join(', ');
  const exact=labels.filter(value=>full(value).toLowerCase()===needle),matches=exact.length?exact:labels.filter(value=>value.name.toLowerCase()===needle);
  if(matches.length!==1)return result('interaction-unavailable');
  destination=full(matches[0]!);if(!safe(destination))return result('interaction-unavailable');
  control='destination-selection';
  const selectedOption=matches[0]!.element as HTMLButtonElement;
  if(!enabled(selectedOption))return result('interaction-unavailable');
  selectedOption.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,button:0}));
  await wait(()=>input.value===destination?true:undefined);
  control='dates-open';
  const toggle=await wait(()=>unique(elements('#shop-form-dates')) as HTMLButtonElement|undefined);if(!enabled(toggle))return result('interaction-unavailable');toggle.click();
  let calendarMoves=0;
  for(const [date,kind] of [[stay.checkIn,'Check-in'],[stay.checkOut,'Check-out']] as const){
   control=kind==='Check-in'?'check-in':'check-out';
   const targetName=`Choose ${day(date,true)} as your ${kind} date.`;
   let target:HTMLButtonElement|undefined;
   while(true){
    guard();target=unique(elements('button').filter(element=>buttonLabel(element).startsWith(targetName))) as HTMLButtonElement|undefined;
    if(target)break;if(calendarMoves===24)return result('interaction-unavailable');
    const first=await wait(()=>elements('button').find(element=>new RegExp(`^Choose .+ as your ${kind} date\\.`).test(buttonLabel(element))));
    const old=buttonLabel(first),match=old.match(/Choose [A-Za-z]+, ([A-Za-z]+ \d{1,2}, \d{4}) as your Check-(?:in|out) date\./),current=match?Date.parse(match[1]+' UTC'):NaN;
    if(!Number.isFinite(current))return result('interaction-unavailable');
    const forward=Date.parse(date+'T00:00:00Z')>current;
    const next=button(forward?'Next Month':'Previous Month')??button(forward?'nextMonth':'previousMonth');if(!next||!enabled(next))return result('interaction-unavailable');next.click();calendarMoves++;
    await wait(()=>{const first=elements('button').find(element=>/^Choose .+ as your Check-(?:in|out) date\./.test(buttonLabel(element)));return first&&buttonLabel(first)!==old?true:undefined;},5000);
   }
   if(!target||!enabled(target))return result('interaction-unavailable');
   // The native calendar selects on Enter; its click handler requires pointer coordinates.
   target.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'Enter',code:'Enter'}));
  }
  control='flexible-dates';
  const flexible=unique(elements('input[name="dates.datesFlex"]')) as HTMLInputElement|undefined;
  if(!flexible||!enabled(flexible))return result('interaction-unavailable');if(flexible.checked)flexible.click();if(flexible.checked)return result('interaction-unavailable');
  control='dates-done';
  const done=button('Done');if(!done||!enabled(done))return result('interaction-unavailable');done.click();
  control='dates-verify';
  await wait(()=>toggle.getAttribute('aria-label')===expectedDateText?true:undefined);
  control='submit-control';
  const update=button('Update');if(!update||!enabled(update)||!update.form)return result('interaction-unavailable');
  for(const action of [update.form.getAttribute('action'),update.getAttribute('formaction')])if(action){const url=new URL(action,location.href);if(url.origin!==origin||![entry,'/en/search/'].includes(url.pathname))return result('interaction-unavailable');}
  const captured=new Promise<HiltonObservationPageResult>(resolve=>{resolveCapture=resolve;});
  // Return the original fetch outcome unchanged, preserving its this/arguments.
  // Body inspection belongs only to the exact matching operation's clone.
  wrapper=function(this:Window,...args:Parameters<typeof fetch>):ReturnType<typeof fetch>{
   let metadata:HiltonSearchEvidence['request']|undefined;
   try{if(!stopped&&!claimed)metadata=requestMetadata(args[0],args[1]);}catch(error){claimed=true;resolveCapture(result(caught(error)));}
   let outcome:ReturnType<typeof fetch>;
   try{outcome=Reflect.apply(original,this,args);}catch(error){if(metadata){claimed=true;resolveCapture(result('network-error'));}throw error;}
   if(metadata&&!claimed){claimed=true;const selected=metadata;
    try{void Promise.prototype.then.call(outcome,(response:Response)=>{if(!stopped)void capture(response,selected).then(resolveCapture,error=>resolveCapture(result(caught(error))));},()=>resolveCapture(result('network-error')));}catch{resolveCapture(result('capture-unavailable'));}
   }
   return outcome;
  };
  window.addEventListener('pagehide',stop,{once:true});window.fetch=wrapper;
  if(window.fetch!==wrapper)return result('capture-unavailable');
  guard();control=undefined;update.click(); // Form controls succeeded; later capture failures have no failed control.
  const timer=setTimeout(()=>{resolveCapture(result('capture-unavailable'));stop();},Math.max(1,Math.min(45000,deadline-Date.now())));timers.add(timer);
  const observed=await captured;guard();return observed;
 }catch(error){return result(caught(error));}
 finally{
  stopped=true;for(const timer of timers)clearTimeout(timer);for(const reader of readers)void reader.cancel().catch(()=>{});
  window.removeEventListener('pagehide',stop);if(wrapper&&window.fetch===wrapper)window.fetch=original;
 }
}
