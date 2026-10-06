import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {ihgSearchPage,validIhgNativeTwoRoomQuery,validIhgSearchFormQuery,validIhgSearchFormResult,type IhgSearchFormAction,type IhgSearchFormQuery,type IhgSearchFormRequest} from '../src/hotel/ihg-search-page.js';

const href='https://www.ihg.com/hotels/us/en/reservation';
const query:IhgSearchFormQuery={destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2,rooms:1,children:0,currency:'USD'};
const operationId='a'.repeat(32),resolved='Miami, FL, United States';
const html=`<main>
 <input id="dest-input" aria-label="Destination"><div id="suggestions" role="listbox"></div>
 <button id="stay" type="button" aria-label="Stay: Choose dates">Dates</button>
 <input class="calendar-input" aria-label="Check in" readonly><input class="calendar-input" aria-label="Check out" readonly>
 <div id="calendar" data-pc-section="panel" hidden><button type="button" aria-label="Next" id="next">Next</button><div id="days"><span data-datestring="11/23/2026">23</span><span data-datestring="11/26/2026">26</span></div></div>
 <button type="button" data-testid="roomAndGuestModal" aria-expanded="false" id="guest-toggle">Rooms and guests</button>
 <div id="guests" hidden><input aria-label="rooms" value="3"><input aria-label="adults" value="1"><input aria-label="children" value="2"></div>
 <button type="button" id="rates-preferences">Best Available</button><button type="button" id="submit-button">Search</button>
</main>`;
type Fixture={window:any;document:Document;calls:Record<string,number>;act:(action:IhgSearchFormAction,patch?:Record<string,unknown>)=>ReturnType<typeof ihgSearchPage>;prepare:()=>void};
async function fixture(run:(f:Fixture)=>void|Promise<void>,options:{url?:string;markup?:string;destinations?:string[]}={}){
 const dom=new JSDOM(options.markup??html,{url:options.url??href}),window=dom.window,document=window.document;
 window.HTMLElement.prototype.getClientRects=function(){return this.closest('[hidden]')?[]:[{}] as any;};
 const saved=new Map<string,PropertyDescriptor|undefined>();
 for(const [key,value]of Object.entries({window,document,location:window.location,getComputedStyle:window.getComputedStyle.bind(window),HTMLElement:window.HTMLElement,HTMLInputElement:window.HTMLInputElement,HTMLButtonElement:window.HTMLButtonElement,Event:window.Event})){
  saved.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 }
 const stateKey='__personalAssistantIhgSearchFormV1',oldState=Object.getOwnPropertyDescriptor(globalThis,stateKey);delete (globalThis as any)[stateKey];
 const calls:Record<string,number>={};
 const note=(key:string)=>{calls[key]=(calls[key]??0)+1;};
 document.addEventListener('click',event=>{const element=event.target as HTMLElement;note('click:'+element.id);event.preventDefault();});
 const input=document.querySelector<HTMLInputElement>('#dest-input');
 input?.addEventListener('input',()=>{
  note('destination-input');const box=document.querySelector('#suggestions');if(!box)return;box.replaceChildren();
  for(const value of options.destinations??[resolved]){const option=document.createElement('div');option.setAttribute('role','option');option.textContent=value;option.addEventListener('click',()=>{note('option');input.value=value;box.replaceChildren();});box.append(option);}
 });
 input?.addEventListener('change',()=>note('destination-change'));
 document.querySelector('#stay')?.addEventListener('click',()=>{(document.querySelector('#calendar') as HTMLElement).hidden=false;});
 document.querySelector('#days')?.addEventListener('click',event=>{const day=event.target as HTMLElement,stamp=day.getAttribute('data-datestring');if(!stamp)return;note('day');const fields=document.querySelectorAll<HTMLInputElement>('.calendar-input');fields[calls.day===1?0:1]!.value=stamp;});
 document.querySelector('#guest-toggle')?.addEventListener('click',()=>{const guests=document.querySelector('#guests') as HTMLElement;guests.hidden=!guests.hidden;document.querySelector('#guest-toggle')!.setAttribute('aria-expanded',String(!guests.hidden));});
 for(const field of document.querySelectorAll<HTMLInputElement>('#guests input'))for(const kind of ['input','change'])field.addEventListener(kind,()=>note(field.getAttribute('aria-label')+'-'+kind));
 const act=(action:IhgSearchFormAction,patch:Record<string,unknown>={})=>ihgSearchPage(href,{operationId,query,action,...(action==='submit'?{captureArmed:true}:{}),...patch} as IhgSearchFormRequest);
 const prepare=()=>{
  for(const action of ['fill-destination','select-destination','open-dates','select-check-in','select-check-out','open-guests','set-guests','close-guests'] as const){const result=act(action);assert.ok(['acted','ready'].includes(result.status),JSON.stringify({action,result}));}
  const result=act('verify');assert.equal(result.status,'ready',JSON.stringify(result));assert.deepEqual(result.readiness,{destination:true,checkIn:true,checkOut:true,guests:true,bestAvailable:true,submit:true});
 };
 try{await run({window,document,calls,act,prepare});}
 finally{delete (globalThis as any)[stateKey];if(oldState)Object.defineProperty(globalThis,stateKey,oldState);for(const [key,value]of saved){if(value)Object.defineProperty(globalThis,key,value);else delete (globalThis as any)[key];}window.close();}
}

test('native fixed steps prepare exact query and submit once only after the caller arms capture',()=>fixture(({act,calls,prepare})=>{
 assert.equal(act('inspect').status,'pending');assert.equal(Object.keys(calls).length,0);prepare();
 assert.equal(act('submit',{captureArmed:false}).reason,'capture-not-armed');assert.equal(calls['click:submit-button'],undefined);
 assert.equal(act('submit').status,'submitted');assert.equal(act('submit').reason,'already-submitted');assert.equal(act('inspect').status,'submitted');assert.equal(calls['click:submit-button'],1);
 for(const key of ['destination-input','destination-change','rooms-input','rooms-change','adults-input','adults-change','children-input','children-change'])assert.equal(calls[key],1,key);
}));

test('developer native-two-room shape sets rooms 2, adults 3, children 0 with readback; other shapes stay refused',async()=>{
 const twoRoom={...query,checkOut:'2026-11-27',rooms:2 as const,adults:3};
 assert.equal(validIhgNativeTwoRoomQuery(twoRoom),true);assert.equal(validIhgSearchFormQuery(twoRoom),false,'ordinary callers keep one room');
 for(const bad of [{...twoRoom,adults:2},{...twoRoom,checkOut:'2026-11-26'},{...twoRoom,children:1},{...twoRoom,rooms:3},{...twoRoom,currency:'EUR'},{...twoRoom,extra:1}])assert.equal(validIhgNativeTwoRoomQuery(bad),false,JSON.stringify(bad));
 const markup=html.replace('<span data-datestring="11/26/2026">26</span>','<span data-datestring="11/27/2026">27</span>');
 await fixture(({act,document})=>{
  const step=(action:IhgSearchFormAction)=>act(action,{query:twoRoom});
  for(const action of ['fill-destination','select-destination','open-dates','select-check-in','select-check-out','open-guests','set-guests'] as const){const result=step(action);assert.ok(['acted','ready'].includes(result.status),JSON.stringify({action,result}));}
  assert.deepEqual([...document.querySelectorAll<HTMLInputElement>('#guests input')].map(input=>input.value),['2','3','0']);
  assert.ok(['acted','ready'].includes(step('close-guests').status));assert.equal(step('verify').status,'ready');
  assert.equal(validIhgSearchFormResult(step('verify'),twoRoom),true);
 },{markup});
 // A two-room shape other than the fixed one never acts.
 await fixture(({act,calls})=>{assert.equal(act('fill-destination',{query:{...twoRoom,adults:2}}).reason,'unsupported-query');assert.deepEqual(calls,{});});
});

test('runtime input validation rejects extra commands, invalid dates and unsupported occupancy/currency before actions',async()=>{
 const cases:[Record<string,unknown>,string][]=[
  [{query:{...query,checkIn:'2026-02-30'}},'invalid-input'],[{query:{...query,checkOut:query.checkIn}},'invalid-input'],
  [{query:{...query,rooms:2}},'unsupported-query'],[{query:{...query,adults:5}},'unsupported-query'],[{query:{...query,children:1}},'unsupported-query'],[{query:{...query,currency:'EUR'}},'unsupported-query'],
  [{query:{...query,selector:'#password'}},'invalid-input'],[{action:'fetch'},'invalid-input'],[{operationId:'bad'},'invalid-input'],[{url:'https://other.example'},'invalid-input'],
 ];
 for(const [patch,reason]of cases)await fixture(({act,calls})=>{assert.equal(act('fill-destination',patch).reason,reason);assert.deepEqual(calls,{});});
});

test('untrusted origin, changed href and unsupported route cannot act',async()=>{
 for(const url of ['https://other.example/','https://www.ihg.com/hotels/us/en/reservation?changed=1','https://www.ihg.com/login'])await fixture(({act,calls})=>{assert.equal(act('fill-destination').reason,'untrusted-document');assert.deepEqual(calls,{});},{url});
});

test('query/operation changes on the same document cannot inherit prior actions',()=>fixture(({act,calls})=>{
 act('fill-destination');assert.equal(act('select-destination',{operationId:'b'.repeat(32)}).reason,'operation-conflict');assert.equal(act('select-destination',{query:{...query,adults:3}}).reason,'operation-conflict');assert.equal(calls.option,undefined);
}));

test('destination selection accepts one exact match or one non-airport city and rejects ambiguity',async()=>{
 for(const destinations of [[resolved],['Miami'],['Miami International Airport',resolved]])await fixture(({act,calls})=>{act('fill-destination');assert.equal(act('select-destination').status,'acted');assert.equal(calls.option,1);assert.equal(act('select-destination').status,'ready');assert.equal(calls.option,1);},{destinations});
 for(const destinations of [[resolved,'Miami, OH, United States'],['Miami','Miami'],['Miami, Airport'],['Miami, PRIVATE@example.com'],['Miami, token=PRIVATE']])await fixture(({act,calls})=>{act('fill-destination');const result=act('select-destination');assert.equal(result.status,'ambiguous');assert.equal(calls.option,undefined);assert.equal(JSON.stringify(result).includes('PRIVATE'),false);},{destinations});
});

test('destination events are sent once, options can hydrate later, and readback is required after a single selection',()=>fixture(({act,calls,document})=>{
 act('fill-destination');document.querySelector('#suggestions')!.replaceChildren();assert.equal(act('select-destination').reason,'destination-options-pending');assert.equal(act('fill-destination').status,'pending');assert.equal(calls['destination-input'],1);
 const option=document.createElement('div');option.setAttribute('role','option');option.textContent=resolved;let clicked=0;option.addEventListener('click',()=>clicked++);document.querySelector('#suggestions')!.append(option);
 assert.equal(act('select-destination').reason,'destination-unverified');assert.equal(act('select-destination').reason,'destination-unverified');assert.equal(clicked,1);assert.equal(act('open-dates').reason,'step-order');
 (document.querySelector('#dest-input') as HTMLInputElement).value=resolved;assert.equal(act('select-destination').status,'ready');
}));

test('destination retains one focus for async autocomplete while guest writes still blur',()=>fixture(({act,document})=>{
 const input=document.querySelector<HTMLInputElement>('#dest-input')!,originalDestinationBlur=input.blur.bind(input);let destinationBlurs=0;input.blur=()=>{destinationBlurs++;originalDestinationBlur();};
 document.querySelector('#suggestions')!.replaceChildren();assert.equal(act('fill-destination').status,'acted');assert.equal(document.activeElement,input);assert.equal(destinationBlurs,0);
 const option=document.createElement('div');option.setAttribute('role','option');option.textContent=resolved;option.addEventListener('click',()=>{input.value=resolved;option.remove();});document.querySelector('#suggestions')!.append(option);assert.equal(act('select-destination').status,'acted');
 act('open-dates');act('select-check-in');act('select-check-out');act('open-guests');let guestBlurs=0;for(const field of document.querySelectorAll<HTMLInputElement>('#guests input')){const original=field.blur.bind(field);field.blur=()=>{guestBlurs++;original();};}assert.equal(act('set-guests').status,'acted');assert.equal(guestBlurs,3);
},{destinations:[]}));

test('destination focus loss is finite and never refocuses or clicks an option',()=>fixture(({act,document,calls})=>{
 act('fill-destination');(document.querySelector<HTMLInputElement>('#dest-input')!).blur();assert.equal(act('select-destination').reason,'destination-focus-lost');assert.equal(calls.option,undefined);assert.notEqual(document.activeElement,document.querySelector('#dest-input'));
}));

test('hidden and disabled destination options are never selected',async()=>{
 await fixture(({act,document,calls})=>{act('fill-destination');(document.querySelector('[role="option"]') as HTMLElement).hidden=true;assert.equal(act('select-destination').reason,'destination-options-pending');assert.equal(calls.option,undefined);});
 await fixture(({act,document,calls})=>{act('fill-destination');document.querySelector('[role="option"]')!.setAttribute('aria-disabled','true');assert.equal(act('select-destination').reason,'control-disabled');assert.equal(calls.option,undefined);});
});

test('duplicate destination inputs and duplicate visible calendar days fail closed',async()=>{
 await fixture(({act,document,calls})=>{document.querySelector('main')!.append(document.querySelector('#dest-input')!.cloneNode());assert.equal(act('fill-destination').status,'ambiguous');assert.deepEqual(calls,{});});
 await fixture(({act,document,calls})=>{act('fill-destination');act('select-destination');act('open-dates');document.querySelector('#days')!.append(document.querySelector('[data-datestring]')!.cloneNode(true));assert.equal(act('select-check-in').reason,'control-ambiguous');assert.equal(calls.day,undefined);});
});

test('calendar next waits for a changed displayed calendar before any additional click',()=>fixture(({act,document,calls})=>{
 act('fill-destination');act('select-destination');act('open-dates');document.querySelector('#days')!.innerHTML='<span data-datestring="10/01/2026">1</span>';
 assert.equal(act('select-check-in').reason,'calendar-pending');for(let i=0;i<5;i++)assert.equal(act('select-check-in').status,'pending');assert.equal(calls['click:next'],1);
 document.querySelector('#days')!.innerHTML='<span data-datestring="11/23/2026">23</span>';assert.equal(act('select-check-in').status,'acted');assert.equal(calls.day,1);
}));

test('calendar advance limit persists across calls and cannot reset by reopening the picker',()=>fixture(({act,document,calls})=>{
 act('fill-destination');act('select-destination');act('open-dates');const days=document.querySelector('#days')!;days.innerHTML='<span data-datestring="01/01/2020">1</span>';
 document.querySelector('#next')!.addEventListener('click',()=>{days.innerHTML=`<span data-datestring="01/01/${2020+(calls['click:next']??0)+1}">1</span>`;});
 for(let i=0;i<24;i++){assert.equal(act('select-check-in').status,'acted');act('open-dates');}
 const result=act('select-check-in');assert.equal(result.reason,'calendar-limit');assert.equal(result.calendarAdvances.checkIn,24);assert.equal(calls['click:next'],24);
}));

test('disabled date and Next controls cannot be clicked',async()=>{
 for(const kind of ['day','next'])await fixture(({act,document,calls})=>{act('fill-destination');act('select-destination');act('open-dates');if(kind==='day')document.querySelector('[data-datestring]')!.setAttribute('aria-disabled','true');else{document.querySelector('#days')!.replaceChildren();(document.querySelector('#next') as HTMLButtonElement).disabled=true;}assert.equal(act('select-check-in').reason,'control-disabled');assert.equal(calls.day,undefined);assert.equal(calls['click:next'],undefined);});
});

test('a selected day is never clicked twice when the website has not committed readback',()=>fixture(({act,document,calls})=>{
 act('fill-destination');act('select-destination');act('open-dates');const days=document.querySelector('#days')!,copy=days.cloneNode(true);days.replaceWith(copy);let clicks=0;copy.addEventListener('click',()=>clicks++);
 assert.equal(act('select-check-in').reason,'date-unverified');assert.equal(act('select-check-in').reason,'date-unverified');assert.equal(clicks,1);assert.equal(calls['click:next'],undefined);assert.equal(act('select-check-out').reason,'step-order');
}));

test('guests require exactly one readback field for each name and a closed modal before submit',()=>fixture(({act,document,prepare,calls})=>{
 prepare();const adults=document.querySelector<HTMLInputElement>('#guests input[aria-label="adults"]')!;adults.value='1';assert.equal(act('verify').readiness.guests,false);assert.equal(act('submit').reason,'form-unverified');assert.equal(calls['click:submit-button'],undefined);
 adults.value='2';(document.querySelector('#guests') as HTMLElement).hidden=false;document.querySelector('#guests')!.append(adults.cloneNode());assert.equal(act('verify').status,'ambiguous');
}));

test('native setters cannot write or submit an auth form even with expected IDs and labels',async()=>{
 for(const addition of ['<input type="password" value="PRIVATE">','<input type="email" value="PRIVATE">','<input autocomplete="username" value="PRIVATE">'])await fixture(({act,calls})=>{const result=act('fill-destination');assert.equal(result.reason,'login-context');assert.deepEqual(calls,{});assert.equal(JSON.stringify(result).includes('PRIVATE'),false);},{markup:'<form>'+html+addition+'</form>'});
});

test('rate preference drift, missing inputs, or later query changes block submit',async()=>{
 for(const mutation of ['rate','destination','date','guest-missing'])await fixture(({act,document,prepare,calls})=>{prepare();if(mutation==='rate')document.querySelector('#rates-preferences')!.textContent='Reward Nights';if(mutation==='destination')(document.querySelector('#dest-input') as HTMLInputElement).value='Other city';if(mutation==='date')(document.querySelector('.calendar-input') as HTMLInputElement).value='11/24/2026';if(mutation==='guest-missing')document.querySelector('#guests')!.remove();assert.notEqual(act('submit').status,'submitted');assert.equal(calls['click:submit-button'],undefined);});
});

test('refusal, rate limit and challenge stop all operations without exposing page text',async()=>{
 const cases:[string,string][]=[['<h1>Access Denied PRIVATE</h1>','access-denied'],['<h2>Too many requests PRIVATE</h2>','rate-limited'],['<h1>Verification required PRIVATE</h1>','challenge'],['<iframe title="captcha PRIVATE"></iframe>','challenge'],['<input autocomplete="one-time-code" value="PRIVATE">','challenge']];
 for(const [marker,status]of cases)await fixture(({act,calls})=>{for(const action of ['inspect','fill-destination','submit'] as const){const result=act(action);assert.equal(result.status,status);assert.equal(JSON.stringify(result).includes('PRIVATE'),false);}assert.deepEqual(calls,{});},{markup:html+marker});
});

test('a challenge appearing synchronously during input prevents further events and clicks',()=>fixture(({act,document,calls})=>{
 document.querySelector('#dest-input')!.addEventListener('input',()=>{const challenge=document.createElement('h1');challenge.textContent='Verify your identity';document.body.append(challenge);});
 assert.equal(act('fill-destination').status,'challenge');assert.equal(calls['destination-change'],undefined);assert.equal(act('select-destination').status,'challenge');assert.equal(calls.option,undefined);
}));

test('same-href root replacement and href drift invalidate operation state',async()=>{
 await fixture(({act,document})=>{act('fill-destination');document.replaceChild(document.documentElement.cloneNode(true),document.documentElement);assert.equal(act('select-destination').reason,'operation-conflict');});
 await fixture(({act,window})=>{act('fill-destination');window.history.replaceState(null,'',href+'?changed=1');assert.equal(act('select-destination').reason,'untrusted-document');});
});

test('unknown native action failure is reduced and cannot replay submission',()=>fixture(({act,document,prepare,calls})=>{
 prepare();const submit=document.querySelector('#submit-button') as HTMLButtonElement;submit.click=()=>{throw Error('PRIVATE');};const result=act('submit');assert.equal(result.reason,'native-action-failed');assert.equal(JSON.stringify(result).includes('PRIVATE'),false);assert.equal(act('submit').reason,'already-submitted');assert.equal(calls['click:submit-button'],undefined);
}));

test('inspections do not access SDK, cookies, network APIs or unrelated field values',()=>fixture(({act,window,document})=>{
 Object.defineProperty(window,'gigya',{get(){assert.fail('SDK access');}});Object.defineProperty(document,'cookie',{get(){assert.fail('cookie access');}});window.fetch=()=>assert.fail('fetch');window.XMLHttpRequest=()=>assert.fail('XHR');
 const unrelated=document.createElement('input');unrelated.type='text';unrelated.setAttribute('aria-label','unrelated');Object.defineProperty(unrelated,'value',{get(){assert.fail('Unrelated value read');}});document.body.append(unrelated);
 assert.equal(act('inspect').status,'pending');assert.equal(act('fill-destination').status,'acted');assert.equal(act('select-destination').status,'acted');
}));

test('query/result validators accept only exact bounded public shapes and optional query correlation',()=>fixture(({act,prepare})=>{
 assert.equal(validIhgSearchFormQuery(query),true);
 for(const q of [{...query,adults:0},{...query,adults:5},{...query,rooms:2},{...query,children:1},{...query,currency:'EUR'},{...query,destination:'Miami@example.com'},{...query,checkIn:'2026-02-30'},{...query,extra:'PRIVATE'}])assert.equal(validIhgSearchFormQuery(q),false);
 assert.equal(validIhgSearchFormResult(act('inspect'),query),true);prepare();const result=act('verify');assert.equal(validIhgSearchFormResult(result,query),true);
 for(const bad of [{...result,extra:'PRIVATE'},{...result,status:['ready']},{...result,reason:'PRIVATE'},{...result,resolvedDestination:'PRIVATE@example.com'},{...result,resolvedDestination:null},{...result,readiness:{...result.readiness,checkIn:false}},{...result,calendarAdvances:{checkIn:25,checkOut:0}},{...result,calendarAdvances:{checkIn:0.5,checkOut:0}},{...result,calendarAdvances:{checkIn:0,checkOut:0,extra:0}}])assert.equal(validIhgSearchFormResult(bad,query),false,JSON.stringify(bad));
 assert.equal(validIhgSearchFormResult(result,{...query,destination:'Other city'}),false);
}));

test('a reopened guest modal and changed submit target invalidate full readiness',async()=>{
 await fixture(({act,document,prepare,calls})=>{prepare();(document.querySelector('#guests') as HTMLElement).hidden=false;assert.equal(act('verify').readiness.guests,false);assert.equal(act('submit').reason,'form-unverified');assert.equal(calls['click:submit-button'],undefined);});
 for(const action of ['https://other.example/','https://www.ihg.com/login'])await fixture(({act,document,prepare,calls})=>{prepare();document.querySelector('#submit-button')!.setAttribute('formaction',action);assert.equal(act('submit').reason,'control-changed');assert.equal(calls['click:submit-button'],undefined);});
});

test('the browser bundle and serialized page function need no module closure or host runtime',async()=>{
 const bundle=await build({entryPoints:[fileURLToPath(new URL('../src/hotel/ihg-search-page.ts',import.meta.url))],bundle:true,platform:'browser',format:'iife',globalName:'IhgFormScratch',target:'chrome120',write:false});
 const source=new JSDOM('',{url:href,runScripts:'outside-only'}),target=new JSDOM(html,{url:href,runScripts:'outside-only'});
 try{
  const serialized=source.window.eval(bundle.outputFiles[0]!.text+'\nIhgFormScratch.ihgSearchPage.toString();');
  target.window.HTMLElement.prototype.getClientRects=function(){return this.closest('[hidden]')?[]:[{}] as any;};
  const page=target.window.eval('('+serialized+')') as typeof ihgSearchPage;
  const result=page(href,{action:'inspect',query,operationId});assert.equal(result.status,'pending');assert.equal(validIhgSearchFormResult(JSON.parse(JSON.stringify(result)),query),true);
  assert.equal(page(href,{action:'fill-destination',query,operationId}).status,'acted');assert.equal((target.window.document.querySelector('#dest-input') as HTMLInputElement).value,'Miami');
 }finally{source.window.close();target.window.close();}
});


test('single destination fill stores only the exact input reference for diagnostic continuity',()=>fixture(({act,document,calls})=>{
 assert.equal(act('fill-destination').status,'acted');const state=Object.getOwnPropertyDescriptor(globalThis,'__personalAssistantIhgSearchFormV1')!.value;assert.equal(Object.getOwnPropertyDescriptor(state,'destinationInput')!.value,document.querySelector('#dest-input'));assert.equal(calls['destination-input'],1);assert.equal(calls['destination-change'],1);assert.equal(calls.option,undefined);
}));
