// `rooms:2` exists only for the developer native-two-room probe (exactly 2 rooms,
// 3 adults per the form's adults field, 4 nights); every other caller requires 1.
export interface IhgSearchFormQuery {
 destination:string;checkIn:string;checkOut:string;adults:number;rooms:1|2;children:0;currency:'USD';
}
export type IhgSearchFormAction='inspect'|'fill-destination'|'select-destination'|'open-dates'|'select-check-in'|'select-check-out'|'open-guests'|'set-guests'|'close-guests'|'verify'|'submit';
export type IhgSearchFormRequest={operationId:string;query:IhgSearchFormQuery}&(
 {action:Exclude<IhgSearchFormAction,'submit'>}|{action:'submit';captureArmed:true}
);
export type IhgSearchFormStatus='ready'|'acted'|'pending'|'ambiguous'|'unsupported'|'access-denied'|'rate-limited'|'challenge'|'site-changed'|'submitted';
export type IhgSearchFormReason='none'|'invalid-input'|'unsupported-query'|'untrusted-document'|'document-changed'|'operation-conflict'|'step-order'|'login-context'|'dom-limit'|'control-ambiguous'|'control-disabled'|'control-changed'|'destination-input-missing'|'destination-options-pending'|'destination-focus-lost'|'destination-ambiguous'|'destination-unverified'|'date-panel-pending'|'calendar-pending'|'calendar-limit'|'date-unverified'|'guest-fields-pending'|'guest-values-unverified'|'guest-close-pending'|'rate-unverified'|'form-unverified'|'capture-not-armed'|'already-submitted'|'native-action-failed';
export interface IhgSearchFormResult {
 status:IhgSearchFormStatus;reason:IhgSearchFormReason;
 // Only the selected, matched destination is returned as reduced query evidence.
 // No other labels, input values, HTML, account fields or exception text are emitted.
 resolvedDestination:string|null;
 readiness:{destination:boolean;checkIn:boolean;checkOut:boolean;guests:boolean;bestAvailable:boolean;submit:boolean};
 calendarAdvances:{checkIn:number;checkOut:number};
}

/** Host/worker input guard. It never reads browser state. */
export function validIhgSearchFormQuery(value:unknown):value is IhgSearchFormQuery {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const q=value as Record<string,unknown>;
 const safe=(s:unknown,max:number):s is string=>typeof s==='string'&&s.length>0&&s.length<=max&&s.replace(/\s+/g,' ').trim()===s&&!/[\x00-\x1f\x7f<>]|https?:|@|\d{7,}|(?:password|credential|token|secret|username)\s*[:=]/i.test(s);
 const date=(s:unknown):s is string=>typeof s==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
 return Object.keys(q).sort().join(',')==='adults,checkIn,checkOut,children,currency,destination,rooms'&&safe(q.destination,75)&&date(q.checkIn)&&date(q.checkOut)&&q.checkOut>q.checkIn&&(Date.parse(q.checkOut)-Date.parse(q.checkIn))/86400000<=365&&Number.isSafeInteger(q.adults)&&Number(q.adults)>=1&&Number(q.adults)<=4&&q.rooms===1&&q.children===0&&q.currency==='USD';
}
/** Developer native-two-room guard: the one fixed probe shape (2 rooms, adults
 * field 3, no children, USD, exactly 4 nights). Ordinary callers never accept it. */
export function validIhgNativeTwoRoomQuery(value:unknown):value is IhgSearchFormQuery {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const q=value as Record<string,unknown>;
 return validIhgSearchFormQuery({...q,rooms:1})&&q.rooms===2&&q.adults===3&&(Date.parse(String(q.checkOut))-Date.parse(String(q.checkIn)))/86400000===4;
}

/** Exact reduced-result schema. Supplying query additionally binds destination evidence. */
export function validIhgSearchFormResult(value:unknown,query?:IhgSearchFormQuery):value is IhgSearchFormResult {
 const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
 const exact=(v:unknown,keys:string[])=>object(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
 if(!object(value)||!exact(value,['status','reason','resolvedDestination','readiness','calendarAdvances'])||typeof value.status!=='string'||!['ready','acted','pending','ambiguous','unsupported','access-denied','rate-limited','challenge','site-changed','submitted'].includes(value.status)||typeof value.reason!=='string'||!['none','invalid-input','unsupported-query','untrusted-document','document-changed','operation-conflict','step-order','login-context','dom-limit','control-ambiguous','control-disabled','control-changed','destination-input-missing','destination-options-pending','destination-focus-lost','destination-ambiguous','destination-unverified','date-panel-pending','calendar-pending','calendar-limit','date-unverified','guest-fields-pending','guest-values-unverified','guest-close-pending','rate-unverified','form-unverified','capture-not-armed','already-submitted','native-action-failed'].includes(value.reason))return false;
 const r=value.readiness,a=value.calendarAdvances,d=value.resolvedDestination;
 if(!object(r)||!exact(r,['destination','checkIn','checkOut','guests','bestAvailable','submit'])||Object.values(r).some(v=>typeof v!=='boolean')||!object(a)||!exact(a,['checkIn','checkOut'])||Object.values(a).some(v=>!Number.isSafeInteger(v)||Number(v)<0||Number(v)>24))return false;
 if(d!==null&&(typeof d!=='string'||d.length<1||d.length>160||d.replace(/\s+/g,' ').trim()!==d||/[\x00-\x1f\x7f<>]|https?:|@|\d{7,}|(?:password|credential|token|secret|username)\s*[:=]/i.test(d)))return false;
 if(r.destination===true&&d===null||r.submit===true&&['destination','checkIn','checkOut','guests','bestAvailable'].some(key=>r[key]!==true))return false;
 if(['access-denied','rate-limited','challenge'].includes(value.status)&&value.reason!=='none'||value.status==='submitted'&&!['none','already-submitted'].includes(value.reason))return false;
 if(query!==undefined){if(!validIhgSearchFormQuery(query)&&!validIhgNativeTwoRoomQuery(query))return false;if(typeof d==='string'){const q=query.destination.toLowerCase();if(d.toLowerCase()!==q&&(!d.toLowerCase().startsWith(q+',')||/airport/i.test(d)))return false;}}
 return true;
}

// Fixed, source-derived IHG controls. Not live-validated. Serialized alone into
// ISOLATED; every runtime helper is inside this function and no module is imported.
// pinnedHref is an equality guard only. This function never navigates or fetches.
// The caller must pin the Chrome document ID and independently arm capture before
// submit. captureArmed is that caller's assertion, not proof produced by this page.
export function ihgSearchPage(pinnedHref:string,request:IhgSearchFormRequest):IhgSearchFormResult {
 type State={operationId:string;queryKey:string;href:string;root:Element;filled:boolean;destinationInput:HTMLInputElement|null;selected:string|null;optionClicked:boolean;datesOpened:boolean;dateClicked:[boolean,boolean];advances:[number,number];calendarPending:string|null;guestsOpened:boolean;guestsSet:boolean;guestsCloseClicked:boolean;guestsClosed:boolean;submitted:boolean};
 const blank=()=>({destination:false,checkIn:false,checkOut:false,guests:false,bestAvailable:false,submit:false});
 let state:State|undefined,readiness=blank();
 const out=(status:IhgSearchFormStatus,reason:IhgSearchFormReason='none'):IhgSearchFormResult=>({status,reason,resolvedDestination:state?.selected??null,readiness:{...readiness},calendarAdvances:{checkIn:state?.advances[0]??0,checkOut:state?.advances[1]??0}});
 class Stop extends Error {constructor(readonly status:IhgSearchFormStatus,readonly reason:IhgSearchFormReason){super('ihg-form-stopped');}}
 function stop(status:IhgSearchFormStatus,reason:IhgSearchFormReason):never{throw new Stop(status,reason);}
 const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
 const exact=(value:unknown,keys:string[])=>object(value)&&Object.keys(value).sort().join(',')===[...keys].sort().join(',');
 const norm=(value:string)=>value.replace(/\s+/g,' ').trim();
 const safeDestination=(value:unknown,max:number):value is string=>typeof value==='string'&&value.length>0&&value.length<=max&&norm(value)===value&&!/[\x00-\x1f\x7f<>]|https?:|@|\d{7,}|(?:password|credential|token|secret|username)\s*[:=]/i.test(value);
 const date=(value:unknown):value is string=>typeof value==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
 const display=(value:string)=>value.slice(5,7)+'/'+value.slice(8,10)+'/'+value.slice(0,4);
 try{
  if(!object(request)||!object(request.query)||!exact(request.query,['destination','checkIn','checkOut','adults','rooms','children','currency'])||typeof request.action!=='string'||!['inspect','fill-destination','select-destination','open-dates','select-check-in','select-check-out','open-guests','set-guests','close-guests','verify','submit'].includes(request.action)||!exact(request,request.action==='submit'?['operationId','query','action','captureArmed']:['operationId','query','action'])||typeof request.operationId!=='string'||!/^[a-f0-9]{32}$/.test(request.operationId))return out('unsupported','invalid-input');
  const q=request.query;
  if(!safeDestination(q.destination,75)||!date(q.checkIn)||!date(q.checkOut)||q.checkOut<=q.checkIn||(Date.parse(q.checkOut)-Date.parse(q.checkIn))/86400000>365||!Number.isSafeInteger(q.adults)||!Number.isSafeInteger(q.rooms)||!Number.isSafeInteger(q.children)||typeof q.currency!=='string'||!/^[A-Z]{3}$/.test(q.currency))return out('unsupported','invalid-input');
  // One room, or only the developer native-two-room shape (2 rooms, adults field 3).
  if(q.adults<1||q.adults>4||!(q.rooms===1||q.rooms===2&&q.adults===3)||q.children!==0||q.currency!=='USD')return out('unsupported','unsupported-query');
  if(request.action==='submit'&&request.captureArmed!==true)return out('unsupported','capture-not-armed');
  let url:URL;try{url=new URL(pinnedHref);}catch{return out('unsupported','invalid-input');}
  if(window!==window.top||url.origin!=='https://www.ihg.com'||url.username||url.password||pinnedHref.length>8192||!['/hotels/us/en/reservation','/hotels/us/en/find-hotels/hotel-search'].includes(url.pathname)||location.href!==pinnedHref||location.origin!==url.origin)return out('site-changed','untrusted-document');
  const root=document.documentElement;
  const pin=()=>{if(location.href!==pinnedHref||location.origin!==url.origin||document.documentElement!==root)stop('site-changed','document-changed');};
  const visible=(element:Element):boolean=>{
   if(!element.isConnected||!element.getClientRects().length)return false;
   let node:Element|null=element,depth=0;
   while(node){if(++depth>64)stop('unsupported','dom-limit');if(node.hasAttribute('hidden')||node.getAttribute('aria-hidden')==='true')return false;const style=getComputedStyle(node);if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0')return false;node=node.parentElement;}return true;
  };
  const nodes=(selector:string,scope:ParentNode=document,show=true):Element[]=>{const all=[...scope.querySelectorAll(selector)];if(all.length>512)stop('unsupported','dom-limit');return show?all.filter(visible):all;};
  const enabled=(element:Element)=>!element.matches(':disabled')&&!element.hasAttribute('disabled')&&element.getAttribute('aria-disabled')!=='true'&&!element.closest('[aria-disabled="true"],[disabled]');
  const safeContext=(element:Element)=>{
   const field=element as HTMLInputElement,form=field.form??element.closest('form');
   if(form?.querySelector('input[type="password"],input[type="email"],input[autocomplete="username"],input[autocomplete="current-password"],input[autocomplete="new-password"],input[autocomplete="one-time-code"]'))stop('unsupported','login-context');
   let node:Element|null=element,depth=0;
   while(node){if(++depth>64)stop('unsupported','dom-limit');for(const name of ['id','name','autocomplete',...(node.tagName==='FORM'?['action']:[])]){const value=node.getAttribute(name)??'';if(value.length>1024)stop('unsupported','dom-limit');if(/(?:^|[^a-z])(?:login|signin|sign-in|password|credential|username|account|payment)(?:[^a-z]|$)/i.test(value))stop('unsupported','login-context');}node=node.parentElement;}
  };
  const one=(selector:string,scope:ParentNode=document,show=true):Element|null=>{const all=nodes(selector,scope,show);if(all.length>1)stop('ambiguous','control-ambiguous');const element=all[0]??null;if(element)safeContext(element);return element;};
  const text=(element:Element,max=256)=>{const raw=element.textContent??'';if(raw.length>max)stop('unsupported','control-changed');return norm(raw);};
  const label=(element:Element)=>{
   const aria=element.getAttribute('aria-label');if(aria!==null){if(aria.length>256)stop('unsupported','control-changed');return norm(aria);}
   const ids=element.getAttribute('aria-labelledby');if(ids){const parts=ids.split(/\s+/).filter(Boolean);if(parts.length>4)stop('unsupported','control-changed');const labels=parts.map(id=>{const found=document.getElementById(id);if(!found)stop('unsupported','control-changed');return text(found!);});return norm(labels.join(' '));}
   if(element instanceof HTMLInputElement&&element.labels?.length){if(element.labels.length!==1)stop('ambiguous','control-ambiguous');return text(element.labels[0]!);}return text(element);
  };
  const checkRefusal=()=>{
   pin();for(const marker of nodes('h1,h2,[role="alert"]')){const value=(marker.textContent??'').trim();if(value.length>512)continue;if(/^(?:access denied|forbidden|request (?:was )?(?:blocked|rejected))\b/i.test(value))stop('access-denied','none');if(/^(?:too many requests|rate limit(?:ed| exceeded)?|429\b)/i.test(value))stop('rate-limited','none');if(/^(?:verify (?:your identity|you are human|that you are human)|verification required|security (?:check|verification)|enter (?:the )?(?:verification|security) code)\b/i.test(value))stop('challenge','none');}
   if(nodes('iframe[title*="captcha" i],iframe[title*="challenge" i],input[autocomplete="one-time-code"]').length)stop('challenge','none');
   if(nodes('input[type="password"],input[autocomplete="current-password"],input[autocomplete="new-password"]').length)stop('unsupported','login-context');
  };
  checkRefusal();
  const store=globalThis as unknown as {__personalAssistantIhgSearchFormV1?:State};
  const descriptor=Object.getOwnPropertyDescriptor(store,'__personalAssistantIhgSearchFormV1');
  if(descriptor&&!Object.hasOwn(descriptor,'value'))return out('site-changed','operation-conflict');
  state=descriptor?.value as State|undefined;
  const queryKey=JSON.stringify([q.destination,q.checkIn,q.checkOut,q.adults,q.rooms,q.children,q.currency]);
  if(state&&(state.operationId!==request.operationId||state.queryKey!==queryKey||state.href!==pinnedHref||state.root!==root)){state=undefined;return out('site-changed','operation-conflict');}
  if(!state){state={operationId:request.operationId,queryKey,href:pinnedHref,root,filled:false,destinationInput:null,selected:null,optionClicked:false,datesOpened:false,dateClicked:[false,false],advances:[0,0],calendarPending:null,guestsOpened:false,guestsSet:false,guestsCloseClicked:false,guestsClosed:false,submitted:false};Object.defineProperty(store,'__personalAssistantIhgSearchFormV1',{value:state,configurable:true});}
  const s=state;
  const destination=():HTMLInputElement|null=>{const element=one('#dest-input');if(!element)return null;if(!(element instanceof HTMLInputElement)||!['text','search'].includes(element.type)||element.readOnly)stop('unsupported','control-changed');return element;};
  const calendars=():HTMLInputElement[]=>{const all=nodes('.calendar-input',document,false);if(all.length!==2)return [];for(const node of all){safeContext(node);if(!(node instanceof HTMLInputElement)||!['text','search'].includes(node.type))stop('unsupported','control-changed');}return all as HTMLInputElement[];};
  const guestInputs=(show:boolean):HTMLInputElement[]=>{
   const all=nodes('input[role="textbox"],input:not([type]),input[type="text"]',document,show),found:HTMLInputElement[]=[];
   for(const name of ['rooms','adults','children']){const matched=all.filter(element=>label(element).toLowerCase()===name);if(matched.length>1)stop('ambiguous','control-ambiguous');const node=matched[0];if(!node)return [];safeContext(node);if(!(node instanceof HTMLInputElement)||node.type!=='text'||node.readOnly)stop('unsupported','control-changed');found.push(node);}return found;
  };
  const guestValues=[q.rooms,q.adults,0].map(String);
  const guestsMatch=(show=false)=>{const all=guestInputs(show);return all.length===3&&all.every((input,i)=>input.value===guestValues[i]);};
  const button=()=>{const node=one('#submit-button');if(!node)return null;if(!(node instanceof HTMLButtonElement)||node.form?.getAttribute('target')&&node.form.getAttribute('target')!=='_self'||node.getAttribute('formtarget')&&node.getAttribute('formtarget')!=='_self')stop('unsupported','control-changed');const action=node.getAttribute('formaction')??node.form?.getAttribute('action');if(action){let target:URL;try{target=new URL(action,pinnedHref);}catch{stop('unsupported','control-changed');}if(target!.origin!=='https://www.ihg.com'||target!.username||target!.password||!['/hotels/us/en/reservation','/hotels/us/en/find-hotels/hotel-search'].includes(target!.pathname))stop('unsupported','control-changed');}return node;};
  const measure=()=>{
   checkRefusal();const dest=destination(),dates=calendars(),rate=one('#rates-preferences'),submit=button();
   readiness={destination:!!s.selected&&!!dest&&dest.value===s.selected,checkIn:s.dateClicked[0]&&dates[0]?.value===display(q.checkIn),checkOut:s.dateClicked[1]&&dates[1]?.value===display(q.checkOut),guests:s.guestsSet&&s.guestsClosed&&guestInputs(true).length===0&&guestsMatch(),bestAvailable:!!rate&&text(rate)==='Best Available',submit:false};
   readiness.submit=Object.values(readiness).slice(0,5).every(Boolean)&&!!submit&&enabled(submit);return readiness.submit;
  };
  const click=(element:Element)=>{checkRefusal();safeContext(element);if(!visible(element)||!enabled(element))stop('pending','control-disabled');if(!(element instanceof HTMLElement))stop('unsupported','control-changed');element.click();};
  const setValue=(input:HTMLInputElement,value:string,blur=true)=>{
   checkRefusal();safeContext(input);if(!visible(input)||!enabled(input)||input.readOnly)stop('pending','control-disabled');
   const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;if(!setter)stop('unsupported','control-changed');
   input.focus();pin();setter!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));checkRefusal();input.dispatchEvent(new Event('change',{bubbles:true}));checkRefusal();if(blur)input.blur();checkRefusal();
  };
  measure();
  if(s.submitted)return out(request.action==='inspect'?'submitted':'unsupported','already-submitted');
  if(request.action==='inspect'||request.action==='verify')return out(readiness.submit?'ready':'pending',readiness.submit?'none':!readiness.bestAvailable?'rate-unverified':'form-unverified');
  if(request.action==='fill-destination'){
   const input=destination();if(!input)return out('pending','destination-input-missing');if(s.filled)return out(readiness.destination?'ready':'pending',readiness.destination?'none':'destination-options-pending');
   if(!enabled(input))return out('pending','control-disabled');s.filled=true;s.destinationInput=input;setValue(input,q.destination,false);if(input.value!==q.destination)return out('pending','destination-unverified');measure();return out('acted');
  }
  if(request.action==='select-destination'){
   if(!s.filled)return out('unsupported','step-order');if(readiness.destination)return out('ready');if(s.optionClicked)return out('pending','destination-unverified');
   const input=destination();if(!input||input.value!==q.destination)return out('site-changed','destination-unverified');if(document.activeElement!==input)return out('pending','destination-focus-lost');
   const options=nodes('[role="option"]');if(!options.length)return out('pending','destination-options-pending');if(options.length>40)return out('unsupported','dom-limit');
   const labels=options.map(element=>{safeContext(element);const value=text(element,160);return {element,value,valid:safeDestination(value,160)};});
   const requested=q.destination.toLowerCase(),exactOptions=labels.filter(row=>row.valid&&row.value.toLowerCase()===requested),cityOptions=labels.filter(row=>row.valid&&row.value.toLowerCase().startsWith(requested+',')&&!/airport/i.test(row.value));
   const matches=exactOptions.length?exactOptions:cityOptions;if(matches.length!==1)return out('ambiguous','destination-ambiguous');
   const selected=matches[0]!;if(!enabled(selected.element))return out('pending','control-disabled');s.selected=selected.value;s.optionClicked=true;click(selected.element);measure();return out(readiness.destination?'acted':'pending',readiness.destination?'none':'destination-unverified');
  }
  if(!readiness.destination)return out('unsupported','step-order');
  if(request.action==='open-dates'){
   if(one('[data-pc-section="panel"]')){s.datesOpened=true;return out('ready');}
   if(s.datesOpened)return out('pending','date-panel-pending');const toggle=one('button[aria-label^="Stay:"]');if(!toggle)return out('pending','date-panel-pending');if(!(toggle instanceof HTMLButtonElement))return out('unsupported','control-changed');
   s.datesOpened=true;click(toggle);return out('acted');
  }
  if(request.action==='select-check-in'||request.action==='select-check-out'){
   const index=request.action==='select-check-in'?0:1;if(!s.datesOpened||index===1&&!readiness.checkIn)return out('unsupported','step-order');
   if((index===0?readiness.checkIn:readiness.checkOut))return out('ready');if(s.dateClicked[index])return out('pending','date-unverified');
   const panel=one('[data-pc-section="panel"]');if(!panel)return out('pending','date-panel-pending');const days=nodes('[data-datestring]',panel);if(days.length>100)return out('unsupported','dom-limit');
   const signature=days.map(day=>day.getAttribute('data-datestring')).join('|');
   if(s.calendarPending!==null){if(signature===s.calendarPending)return out('pending','calendar-pending');s.calendarPending=null;}
   const target=display(index===0?q.checkIn:q.checkOut),matches=days.filter(day=>day.getAttribute('data-datestring')===target);
   if(matches.length>1)return out('ambiguous','control-ambiguous');const day=matches[0];
   if(day){if(!day.matches('span,button,[role="button"],[role="gridcell"]'))return out('unsupported','control-changed');if(!enabled(day))return out('pending','control-disabled');s.dateClicked[index]=true;click(day);measure();return out((index===0?readiness.checkIn:readiness.checkOut)?'acted':'pending',(index===0?readiness.checkIn:readiness.checkOut)?'none':'date-unverified');}
   if(s.advances[index]>=24)return out('unsupported','calendar-limit');const next=nodes('button,[role="button"]',panel).filter(element=>label(element)==='Next');if(next.length>1)return out('ambiguous','control-ambiguous');if(!next.length)return out('pending','date-unverified');
   if(!enabled(next[0]!))return out('pending','control-disabled');s.calendarPending=signature;s.advances[index]++;click(next[0]!);return out('acted','calendar-pending');
  }
  if(!readiness.checkIn||!readiness.checkOut)return out('unsupported','step-order');
  const guestToggle=()=>{const element=one('[data-testid="roomAndGuestModal"]');if(element&&!element.matches('button,[role="button"]'))stop('unsupported','control-changed');return element;};
  if(request.action==='open-guests'){
   if(guestInputs(true).length===3){s.guestsOpened=true;return out('ready');}if(s.guestsOpened)return out('pending','guest-fields-pending');const toggle=guestToggle();if(!toggle)return out('pending','guest-fields-pending');s.guestsOpened=true;click(toggle);return out('acted');
  }
  if(request.action==='set-guests'){
   if(!s.guestsOpened)return out('unsupported','step-order');if(s.guestsSet)return out(guestsMatch()?'ready':'pending',guestsMatch()?'none':'guest-values-unverified');const inputs=guestInputs(true);if(inputs.length!==3)return out('pending','guest-fields-pending');if(inputs.some(input=>!enabled(input)))return out('pending','control-disabled');
   s.guestsSet=true;for(const [i,input]of inputs.entries()){const current=guestInputs(true);if(current[i]!==input)return out('site-changed','control-changed');setValue(input,guestValues[i]!);if(input.value!==guestValues[i])return out('pending','guest-values-unverified');}
   return out(guestsMatch(true)?'acted':'pending',guestsMatch(true)?'none':'guest-values-unverified');
  }
  if(request.action==='close-guests'){
   if(!s.guestsSet||!guestsMatch())return out('unsupported','step-order');if(guestInputs(true).length===0){s.guestsClosed=true;measure();return out('ready');}if(s.guestsCloseClicked)return out('pending','guest-close-pending');const toggle=guestToggle();if(!toggle)return out('pending','guest-fields-pending');s.guestsCloseClicked=true;click(toggle);if(guestInputs(true).length===0)s.guestsClosed=true;measure();return out(s.guestsClosed?'acted':'pending',s.guestsClosed?'none':'guest-close-pending');
  }
  if(request.action==='submit'){
   if(!measure())return out('pending',!readiness.bestAvailable?'rate-unverified':'form-unverified');const submit=button();if(!submit)return out('pending','form-unverified');
   // The mark precedes the one click: a thrown handler or unknown completion can
   // never authorize a replay. Navigation can destroy the caller's script result.
   s.submitted=true;click(submit);return out('submitted');
  }
  return out('unsupported','invalid-input');
 }catch(error){return error instanceof Stop?out(error.status,error.reason):out('site-changed','native-action-failed');}
}
