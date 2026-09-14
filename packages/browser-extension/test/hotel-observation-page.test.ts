import test from 'node:test';
import assert from 'node:assert/strict';
import {hiltonObservationPage} from '../src/hotel/observation-page.js';
import {validObservationResult} from '../src/hotel/observation-protocol.js';
import {observationRequest,observationResult,nativeRequest,observationEvidence} from './hotel-observation-fixtures.js';

// Small DOM doubles exercise the serialized fixed function without launching a
// browser. They do not establish trusted input, site selectors or live access.
class MouseEventDouble extends Event {
 readonly button:number;readonly clientX:number;readonly clientY:number;
 constructor(type:string,init:MouseEventInit={}){super(type,init);this.button=init.button??0;this.clientX=init.clientX??0;this.clientY=init.clientY??0;}
}
class KeyboardEventDouble extends Event {
 readonly key:string;readonly code:string;
 constructor(type:string,init:KeyboardEventInit={}){super(type,init);this.key=init.key??'';this.code=init.code??'';}
}
class ElementDouble {
 disabled=false;checked=false;attrs:Record<string,string>={};textContent='';nextElementSibling:ElementDouble|null=null;form:ElementDouble|null=null;onClick=(_event:MouseEventDouble)=>{};onEvent=(_event:Event)=>{};primary:ElementDouble|null=null;
 getClientRects(){return [{}];}getAttribute(key:string){return this.attrs[key]??null;}
 querySelector(){return this.primary;}click(){if(!this.disabled)this.onClick(new MouseEventDouble('click',{bubbles:true,cancelable:true}));}dispatchEvent(event:Event){this.onEvent(event);return !event.defaultPrevented;}
}
class InputDouble extends ElementDouble {private current='';get value(){return this.current;}set value(value:string){this.current=value;}}
type Options={status?:number;body?:unknown;query?:(value:any)=>void;fetchThrow?:unknown;afterFetch?:()=>void;unrelated?:boolean;deadline?:number;laterWrapper?:boolean;destination?:string;primary?:string;detail?:string;duplicate?:boolean;wrongNavigation?:boolean;metadata?:string;appVersion?:unknown;appName?:unknown;configAccessor?:'APP_VER'|'APP_NAME';bodyAccessor?:boolean;disabledControl?:'destination-input'|'dates-open'|'check-in'|'check-out'|'flexible-dates'|'dates-done'|'submit-control'};
async function fixture(options:Options={},assertion?:(state:any)=>void){
 const stay={...observationRequest.stay,destination:options.destination??observationRequest.stay.destination},resolved=[options.primary??'Miami',options.detail??'Florida, USA'].join(', '),member='123456789',url=new URL('https://www.hilton.com/en/locations/usa/florida/miami/');
 const state={submits:0,fetches:0,clones:0,headerReads:0,bodyReads:0,configReads:0,optionSelections:0,inputBeforeSelection:'',optionEvents:[] as {button:number;bubbles:boolean;cancelable:boolean}[],dateSelections:{checkIn:0,checkOut:0},dateEvents:{checkIn:[] as {key:string;code:string;bubbles:boolean;cancelable:boolean}[],checkOut:[] as {key:string;code:string;bubbles:boolean;cancelable:boolean}[]},originalOutcome:undefined as Promise<Response>|undefined,seenOutcome:undefined as Promise<Response>|undefined};
 const input=new InputDouble(),toggle=new ElementDouble(),update=new ElementDouble(),done=new ElementDouble(),flex=new InputDouble(),form=new ElementDouble();
 let optionsShown=false,calendar=false,selected=false;
 const primary=new ElementDouble(),detail=new ElementDouble(),option=new ElementDouble();primary.textContent=options.primary??'Miami';detail.textContent=options.detail??'Florida, USA';primary.nextElementSibling=detail;option.primary=primary;
 option.onEvent=event=>{
  if(event.type!=='mousedown')return;
  const mouse=event as MouseEventDouble;state.optionEvents.push({button:mouse.button,bubbles:mouse.bubbles,cancelable:mouse.cancelable});event.preventDefault();
  if(mouse.button!==0||option.disabled||option.attrs['aria-disabled']==='true')return;
  state.optionSelections++;state.inputBeforeSelection=input.value;input.value=resolved;optionsShown=false;
 };
 input.onEvent=event=>{if(event.type==='keydown')optionsShown=true;};toggle.onClick=()=>{calendar=true;};
 const format=(value:string,weekday=false)=>new Intl.DateTimeFormat('en-US',{timeZone:'UTC',...(weekday?{weekday:'long' as const}:{}),year:'numeric',month:'long',day:'numeric'}).format(new Date(value+'T00:00:00Z'));
 const arrival=new ElementDouble(),departure=new ElementDouble();arrival.textContent=`Choose ${format(stay.checkIn,true)} as your Check-in date.`;departure.textContent=`Choose ${format(stay.checkOut,true)} as your Check-out date.`;
 for(const [day,target] of [['checkIn',arrival],['checkOut',departure]] as const){
  const select=()=>{state.dateSelections[day]++;};
  target.onClick=event=>{if(event.clientX&&event.clientY)select();};
  target.onEvent=event=>{
   if(event.type!=='keydown')return;
   const key=event as KeyboardEventDouble;state.dateEvents[day].push({key:key.key,code:key.code,bubbles:key.bubbles,cancelable:key.cancelable});
   if(key.key==='Enter'||key.key===' '){select();event.stopPropagation();event.preventDefault();}
  };
 }
 done.textContent='Done';done.onClick=()=>{calendar=false;if(state.dateSelections.checkIn!==1||state.dateSelections.checkOut!==1)return;selected=true;toggle.attrs['aria-label']=`Check-in ${format(stay.checkIn)},  Check-out ${format(stay.checkOut)}`;};update.textContent='Update';update.form=form;
 if(options.disabledControl)({'destination-input':input,'dates-open':toggle,'check-in':arrival,'check-out':departure,'flexible-dates':flex,'dates-done':done,'submit-control':update})[options.disabledControl].disabled=true;
 const native=options.body??{data:{shopMultiPropAvail:observationEvidence().response.nativePayloadSamples,guest:{member:'RAW_ACCOUNT_MUST_NOT_EXPORT'},unknownToken:'RAW_TOKEN_MUST_NOT_EXPORT'}};
 const original=function(...args:any[]):Promise<Response>{
  state.fetches++;if(options.fetchThrow!==undefined)throw options.fetchThrow;
  const response=new Response(JSON.stringify(native),{status:options.status??200});
  Object.defineProperty(response,'url',{value:'https://www.hilton.com/graphql/customer'});
  const clone=response.clone.bind(response);response.clone=()=>{state.clones++;return clone();};
  Object.defineProperty(response,'headers',{get(){state.headerReads++;throw Error('headers forbidden');}});
  state.originalOutcome=Promise.resolve(response);return state.originalOutcome;
 };
 const listeners=new Map<string,()=>void>();const windowDouble={fetch:original,addEventListener:(key:string,fn:()=>void)=>listeners.set(key,fn),removeEventListener:(key:string)=>listeners.delete(key)};
 const later=function(...args:any[]){return original(...args);};
 update.onClick=()=>{
  assert.equal(selected,true);assert.equal(state.optionSelections,1,'typed text alone must not stand in for native option selection');state.submits++;
  url.pathname='/en/search/';url.search='';
  for(const [key,value] of Object.entries({query:options.wrongNavigation?'Wrong City':resolved,placeId:'dx-location::locality::us::fl::miami',arrivalDate:stay.checkIn,departureDate:stay.checkOut,flexibleDates:'false',numRooms:'1',numAdults:'1',numChildren:'0',room1ChildAges:'',room1AdultAges:'',specialRateTokens:'',sortBy:'DISTANCE'}))url.searchParams.set(key,value);
  const req=nativeRequest();options.query?.(req);if(options.unrelated)req.operationName='guest';
  const init:RequestInit={method:'POST',body:JSON.stringify(req)};if(options.bodyAccessor)Object.defineProperty(init,'body',{get(){state.bodyReads++;throw Error('Unrelated body must stay unread');}});
  state.seenOutcome=windowDouble.fetch('/graphql/customer'+(options.metadata??''),init);if(options.laterWrapper)windowDouble.fetch=later;options.afterFetch?.();
 };
 const documentDouble={querySelectorAll(selector:string){
  if(selector==='h1,h2,[role="alert"]'||selector==='a[href]')return [];
  if(selector==='input[name="query"]')return [input];if(selector==='#shop-form-dates')return [toggle];
  if(selector==='[role="listbox"] [role="option"]')return optionsShown?(options.duplicate?[option,option]:[option]):[];
  if(selector==='input[name="dates.datesFlex"]')return calendar?[flex]:[];
  if(selector==='button')return [toggle,update,...(calendar?[arrival,departure,done]:[])];throw Error('Unapproved selector '+selector);
 }};
 const config={APP_NAME:options.appName??'dx_shop_search_app',APP_VER:options.appVersion};if(options.configAccessor)Object.defineProperty(config,options.configAccessor,{get(){state.configReads++;throw Error('Config getter forbidden');}});
 const globals:Record<string,unknown>={__ENV:config,window:windowDouble,document:documentDouble,location:url,getComputedStyle:()=>({visibility:'visible'}),HTMLInputElement:InputDouble,MouseEvent:MouseEventDouble,KeyboardEvent:KeyboardEventDouble};
 const prior=new Map<string,PropertyDescriptor|undefined>();
 for(const [key,value] of Object.entries(globals)){prior.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{value,writable:true,configurable:true});}
 try{
  const result=await hiltonObservationPage(stay,member,Date.now()+(options.deadline??2000));
  assert.equal(state.headerReads,0);assert.equal(state.configReads,0);assert.equal(windowDouble.fetch,options.laterWrapper?later:original,'restore only the owned wrapper');assert.equal(listeners.size,0);
  assertion?.(state);return result;
 }finally{for(const [key,value] of prior){if(value)Object.defineProperty(globalThis,key,value);else delete (globalThis as any)[key];}}
}

test('fixed observation submits once, preserves original fetch outcome and projects only native pricing fields',async()=>{
 const result=await fixture({},state=>{assert.equal(state.submits,1);assert.equal(state.fetches,1);assert.equal(state.clones,1);assert.equal(state.seenOutcome,state.originalOutcome);});
 assert.equal(result.outcome,'captured');assert.equal(validObservationResult({...observationResult(),...result}),true);
 const text=JSON.stringify(result);for(const secret of ['guestId','987654321','RAW_ACCOUNT','RAW_TOKEN','headers'])assert.equal(text.includes(secret),false);
 assert.equal(result.evidence?.navigation.hotelLocationBinding,'unverified');
});
test('native mouse-down and Enter handlers select the option and both dates despite already matching input text',async()=>{
 const result=await fixture({},state=>{
  assert.equal(state.optionSelections,1,'already matching input text is not proof of option selection');
  assert.equal(state.inputBeforeSelection,observationRequest.stay.destination);
  assert.deepEqual(state.optionEvents,[{button:0,bubbles:true,cancelable:true}]);
  const enter=[{key:'Enter',code:'Enter',bubbles:true,cancelable:true}];
  assert.deepEqual(state.dateEvents,{checkIn:enter,checkOut:enter});assert.deepEqual(state.dateSelections,{checkIn:1,checkOut:1});
  assert.equal(state.submits,1);assert.equal(state.fetches,1);
 });
 assert.equal(result.outcome,'captured');
});
test('forbidden status stops without reading its response body',async()=>{
 const result=await fixture({status:403},state=>{assert.equal(state.clones,0);assert.equal(state.submits,1);});assert.deepEqual(result,{outcome:'access-denied',evidence:null});
});
test('wrong query, currency, unknown schema and oversized responses do not retain evidence',async()=>{
 const cases:[Options,string][]=[
  [{query:value=>{value.variables.input.numAdults=2;}},'query-unverified'],
  [{body:{data:{shopMultiPropAvail:[{...observationEvidence().response.nativePayloadSamples[0],currencyCode:'EUR'}]}}},'query-unverified'],
  [{body:{data:{guest:{member:'secret'}}}},'schema-unrecognized'],
  [{body:{data:{shopMultiPropAvail:[{...observationEvidence().response.nativePayloadSamples[0],summary:{newPricingSchema:{raw:'secret'}}}]}}},'schema-unrecognized'],
  [{body:{data:'x'.repeat(270000)}},'oversized'],
  [{body:{errors:[{code:403,message:'RAW_ACCOUNT'}]}},'access-denied'],
  [{fetchThrow:'RAW_ACCOUNT_OR_TOKEN'},'capture-unavailable'],
 ];
 for(const [options,outcome] of cases){const result=await fixture(options);assert.deepEqual(result,{outcome,evidence:null});}
});
test('later wrappers survive cleanup and generic resolved destinations must agree with navigation',async()=>{
 const result=await fixture({laterWrapper:true,destination:'Boston',primary:'Boston',detail:'Massachusetts, USA'});assert.equal(result.outcome,'captured');assert.equal(result.evidence?.navigation.destination,'Boston, Massachusetts, USA');
 assert.deepEqual(await fixture({wrongNavigation:true}),{outcome:'query-unverified',evidence:null});
 assert.deepEqual(await fixture({duplicate:true},state=>{assert.equal(state.submits,0);assert.equal(state.fetches,0);}),{outcome:'interaction-unavailable',evidence:null,control:'destination-match'});
});
test('the fixed function identifies disabled controls without submitting or making a request',async()=>{
 for(const control of ['destination-input','dates-open','flexible-dates','dates-done','submit-control'] as const){
  const result=await fixture({disabledControl:control},state=>{assert.equal(state.submits,0);assert.equal(state.fetches,0);assert.equal(state.clones,0);});
  assert.deepEqual(result,{outcome:'interaction-unavailable',evidence:null,control});
  assert.equal(validObservationResult({...observationResult(),phase:'controls-capture',...result}),true);
 }
});
test('disabled dates receive no Enter dispatch or selection and never submit',async()=>{
 for(const control of ['check-in','check-out'] as const){
  const result=await fixture({disabledControl:control},state=>{
   const disabled=control==='check-in'?'checkIn':'checkOut';assert.deepEqual(state.dateEvents[disabled],[]);assert.equal(state.dateSelections[disabled],0);
   assert.equal(state.submits,0);assert.equal(state.fetches,0);assert.equal(state.clones,0);
   if(control==='check-out'){assert.equal(state.dateEvents.checkIn.length,1);assert.equal(state.dateSelections.checkIn,1);}
  });
  assert.deepEqual(result,{outcome:'interaction-unavailable',evidence:null,control});
 }
});
test('unrelated account operation is forwarded but its body is never cloned',async()=>{
 const result=await fixture({unrelated:true,deadline:120},state=>{assert.equal(state.clones,0);assert.equal(state.fetches,1);});assert.equal(result.evidence,null);assert.ok(['capture-unavailable','timeout'].includes(result.outcome));
});

const metadata=(changes:Record<string,string>={},version='dx-shop-search-ui:1234567')=>'?'+new URLSearchParams({appName:'dx_shop_search_app',appVersion:version,operationName:'shopMultiPropAvail',originalOpName:'shopMultiPropAvail',bl:'en',...changes});
test('current native availability metadata is matched without exporting query or config values',async()=>{
 for(const params of [metadata(),metadata({language:'en'}),'?'+[...new URLSearchParams(metadata().slice(1))].reverse().map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(v)).join('&')]){
  const result=await fixture({metadata:params,appVersion:'dx-shop-search-ui:1234567'},state=>{assert.equal(state.fetches,1);assert.equal(state.clones,1);assert.equal(state.seenOutcome,state.originalOutcome);});
  assert.equal(result.outcome,'captured');assert.equal(JSON.stringify(result).includes('appVersion'),false);assert.equal(JSON.stringify(result).includes('dx-shop-search-ui'),false);
 }
 for(const appVersion of [undefined,''])assert.equal((await fixture({metadata:metadata({},'dx_shop_search_app:0.0.1'),appVersion})).outcome,'captured');
});
test('drifted metadata and unsupported native context are finite failures with no response cloning',async()=>{
 const cases:Options[]=[...['appName','appVersion','originalOpName','bl','language'].map(key=>({metadata:metadata({[key]:'wrong'}),appVersion:'dx-shop-search-ui:1234567'})),
  {metadata:metadata()+'&appVersion=duplicate',appVersion:'dx-shop-search-ui:1234567'},
  {metadata:metadata()+'&extra=untrusted',appVersion:'dx-shop-search-ui:1234567'},
  {metadata:metadata(),appVersion:'dx-shop-search-ui:1234567',appName:'other-app'},
  ...(['APP_VER','APP_NAME'] as const).map(configAccessor=>({metadata:metadata(),configAccessor})),
  {query:value=>{value.variables.input.programAccountId='PRIVATE_PROGRAM';}},
  {query:value=>{value.variables.input.bookedFor='PRIVATE_PERSON';}},
  {query:value=>{value.variables.input.unknownNewField='UNRECOGNIZED';}},
 ];
 for(const options of cases)assert.deepEqual(await fixture(options,state=>{assert.equal(state.submits,1);assert.equal(state.fetches,1);assert.equal(state.clones,0);}),{outcome:'query-unverified',evidence:null});
});
test('named account URL is forwarded without touching its body or response',async()=>{
 const result=await fixture({metadata:'?appName=dx_shop_search_app&operationName=guest',bodyAccessor:true,deadline:120},state=>{assert.equal(state.bodyReads,0);assert.equal(state.clones,0);assert.equal(state.fetches,1);assert.equal(state.seenOutcome,state.originalOutcome);});
 assert.equal(result.evidence,null);assert.ok(['capture-unavailable','timeout'].includes(result.outcome));
});
