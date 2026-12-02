// Alaska search, inside the owned tab. Both functions are serialized by Chrome:
// no module variables, no arbitrary selectors, no account text returned.

export type AlaskaCaptureKind='results'|'returns';
export interface AlaskaCapture {kind:AlaskaCaptureKind;status:number;text:string}
// Main world, installed on every document before the page is used. It records the
// two responses the managed browser waited for: the results data
// (GET /search/results/__data.json) and the return-flight results
// (POST /search/api/flightresults). Nothing is sent; the page's own requests are
// only observed. 'read' returns and clears the records of one kind.
export function alaskaSearchObserver(_source:string,action:'install'|'read',kind?:AlaskaCaptureKind):string|AlaskaCapture[] {
 const key=Symbol.for('pa.alaska.capture');
 const scope=window as unknown as Record<symbol,{records:AlaskaCapture[]}|undefined>;
 if(!scope[key]){
  const state={records:[] as AlaskaCapture[]};scope[key]=state;
  const limit=900_000;
  const classify=(url:string,method:string):AlaskaCaptureKind|null=>{
   try{
    const u=new URL(url,location.href);
    if(u.origin!=='https://www.alaskaair.com')return null;
    if(u.pathname==='/search/results/__data.json'&&method==='GET')return 'results';
    if(u.pathname==='/search/api/flightresults'&&method==='POST')return 'returns';
   }catch{}
   return null;
  };
  const original=window.fetch;
  window.fetch=async function(this:unknown,input:RequestInfo|URL,init?:RequestInit){
   const response=await original.call(this,input,init);
   const url=input instanceof Request?input.url:String(input);
   const method=(init?.method??(input instanceof Request?input.method:'GET')).toUpperCase();
   const kind=classify(url,method);
   if(kind)void response.clone().text().then(text=>{state.records.push({kind,status:response.status,text:text.length<=limit?text:''});},()=>{state.records.push({kind,status:response.status,text:''});});
   return response;
  } as typeof window.fetch;
 }
 if(action==='install')return 'installed';
 const state=scope[key]!;
 const found=state.records.filter(r=>r.kind===kind);
 state.records=state.records.filter(r=>r.kind!==kind);
 return found;
}

export type AlaskaPageStep='trip'|'airport'|'pick-airport'|'dates'|'open-passengers'|'passengers'|'close-passengers'|'options'|'submit'|'location'|'select-fare'|'continue-fare';
export interface AlaskaPageInput {
 roundTrip?:boolean;field?:'From'|'To';code?:string;dates?:string[];
 counts?:{adults:number;children:number};points?:boolean;flight?:string;fare?:string;
}
// Isolated world. Each step returns 'done', 'pending' (try again shortly) or
// 'unrecognized'. Controls are found by their accessible names, as the managed
// browser's locators were. Only the search form and the result list are touched.
export function alaskaSearchPage(step:AlaskaPageStep,input:AlaskaPageInput):'done'|'pending'|'unrecognized'|'more'|'unavailable'|string {
 if(location.origin!=='https://www.alaskaair.com')return 'unrecognized';
 const visible=(e:Element):boolean=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';
 const text=(e:Element|null|undefined):string=>(e?.textContent??'').replace(/\s+/g,' ').trim();
 const name=(e:Element):string=>{
  const label=e.getAttribute('aria-label');if(label)return label.trim();
  const ids=e.getAttribute('aria-labelledby');
  if(ids)return ids.split(/\s+/).map(id=>text(document.getElementById(id))).join(' ').trim();
  if(e.id){const own=document.querySelector(`label[for="${CSS.escape(e.id)}"]`);if(own)return text(own);}
  const wrap=e.closest('label');if(wrap)return text(wrap);
  return e instanceof HTMLInputElement&&(e.type==='submit'||e.type==='button')?e.value.trim():text(e);
 };
 const byRole=(role:string,match:(n:string)=>boolean,scope:ParentNode=document):HTMLElement[]=>{
  const native:Record<string,string>={radio:'input[type="radio"]',checkbox:'input[type="checkbox"]',button:'button,input[type="submit"],input[type="button"]',combobox:'input[role="combobox"]',spinbutton:'input[type="number"]',option:'option',group:'fieldset'};
  const selector=`[role="${role}"]`+(native[role]?','+native[role]:'');
  return [...scope.querySelectorAll<HTMLElement>(selector)].filter(e=>visible(e)&&match(name(e)));
 };
 const one=(list:HTMLElement[]):HTMLElement|undefined=>list.length===1?list[0]:undefined;
 const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
 const type=(input:HTMLInputElement,value:string)=>{input.focus();setter?.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));};
 const checked=(e:HTMLElement)=>e instanceof HTMLInputElement?e.checked:e.getAttribute('aria-checked')==='true';
 switch(step){
  case 'trip':{
   const radio=one(byRole('radio',n=>n===(input.roundTrip?'Round trip':'One way')));
   if(!radio)return 'unrecognized';
   if(!checked(radio))radio.click();
   return checked(radio)?'done':'pending';
  }
  case 'airport':{
   const box=one(byRole('combobox',n=>n===input.field));
   if(!(box instanceof HTMLInputElement)||!input.code)return 'unrecognized';
   type(box,input.code);return 'done';
  }
  case 'pick-airport':{
   const options=byRole('option',n=>n.includes('('+input.code+'-'));
   if(!options.length)return 'pending';
   options[0]!.click();return 'done';
  }
  case 'dates':{
   const fields=[...document.querySelectorAll<HTMLInputElement>('input[placeholder="MM/DD/YYYY"]')].filter(visible);
   const values=input.dates??[];
   if(fields.length<values.length)return 'unrecognized';
   for(const [i,value] of values.entries()){
    const field=fields[i]!;type(field,value);field.dispatchEvent(new FocusEvent('blur'));field.dispatchEvent(new FocusEvent('focusout',{bubbles:true}));
    if(field.value!==value)return 'unrecognized';
   }
   return 'done';
  }
  case 'open-passengers':case 'close-passengers':{
   const toggle=one(byRole('button',n=>/^Passengers/.test(n)));
   if(!toggle)return 'unrecognized';
   const open=byRole('spinbutton',n=>/^Adults$/.test(n)).length>0;
   if(step==='open-passengers'?open:!open)return 'done';
   toggle.click();return 'pending';
  }
  case 'passengers':{
   const targets:[RegExp,number][]=[[/^Adults$/,input.counts?.adults??1],[/^Children/,input.counts?.children??0],[/^Lap infants/,0]];
   for(const [pattern,target] of targets){
    const control=one(byRole('spinbutton',n=>pattern.test(n)));
    if(!control)return 'unrecognized';
    const raw=control.getAttribute('aria-valuenow');
    const count=raw===null?Number(text(control).match(/\d+/)?.[0]):Number(raw);
    if(!Number.isInteger(count))return 'unrecognized';
    if(count===target)continue;
    const scope=control.getAttribute('role')==='spinbutton'?control:control.parentElement??control;
    const button=one(byRole('button',n=>n===(count<target?'+':'−'),scope));
    if(!button)return 'unrecognized';
    button.click();return 'pending';
   }
   return 'done';
  }
  case 'options':{
   for(const [label,want] of [['Use points',!!input.points],['Flexible dates',false]] as const){
    const box=one(byRole('checkbox',n=>n===label));
    if(!box)return 'unrecognized';
    if(checked(box)!==want){box.click();return 'pending';}
   }
   return 'done';
  }
  case 'submit':{
   const button=one(byRole('button',n=>n==='Search flights'));
   if(!button||(button as HTMLButtonElement).disabled)return 'unrecognized';
   button.click();return 'done';
  }
  case 'location':return location.pathname+location.search;
  case 'select-fare':{
   const main=[...document.querySelectorAll('main')].filter(visible).at(-1);
   if(!main||!input.flight||!input.fare)return 'unrecognized';
   const groups=byRole('group',n=>n==='Select a fare',main);
   if(!groups.length)return 'pending';
   const flightsOf=(group:Element):string=>{
    let parent=group.parentElement;
    for(let level=0;parent&&level<6;level++,parent=parent.parentElement){
     if(parent.tagName==='MAIN')break;
     const found=(parent.textContent??'').match(/\b[A-Z0-9]{2}\s+\d{1,4}\b/g);
     if(found?.length)return [...new Set(found.map(x=>x.replace(/\s+/g,'')))].join(',');
    }
    return '';
   };
   const group=groups.find(g=>flightsOf(g)===input.flight);
   if(!group){
    const more=one(byRole('button',n=>n==='Show more results',main));
    if(!more)return 'unavailable';
    more.click();return 'more';
   }
   const fare=byRole('button',n=>new RegExp('^'+input.fare+'(?: |$)').test(n),group)[0];
   if(!fare||(fare as HTMLButtonElement).disabled||fare.getAttribute('aria-disabled')==='true')return 'unavailable';
   fare.click();return 'done';
  }
  case 'continue-fare':{
   const button=one(byRole('button',n=>n===(input.fare==='Saver'?'Continue with Saver':'Continue with flights')));
   if(!button)return 'pending';
   button.click();return 'done';
  }
 }
 return 'unrecognized';
}
