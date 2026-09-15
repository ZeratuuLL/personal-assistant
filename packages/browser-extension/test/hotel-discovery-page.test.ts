import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transformSync} from 'esbuild';
import type {HotelEntryPageResult} from '../src/hotel/discovery-page.js';

// Compile first and serialize into an otherwise empty world, as Chrome does.
// A tsx-imported function can carry lexical helpers and would miss this failure.
function compilePage(file:string):string {
 const compiled=transformSync(fs.readFileSync(new URL(file,import.meta.url),'utf8'),{
  loader:'ts',format:'cjs',target:'chrome120',keepNames:false,
 });
 const moduleContext=vm.createContext({module:{exports:{}},exports:{}});
 vm.runInContext(compiled.code,moduleContext);
 return vm.runInContext('module.exports.hotelDiscoveryPage.toString()',moduleContext) as string;
}
const source=compilePage('../src/hotel/discovery-page.ts');
const legacySource=compilePage('../src/hotel/discovery-page-v1.ts');
const origins={marriott:'https://www.marriott.com',hyatt:'https://www.hyatt.com'};
const secret='PRIVATE_SYNTHETIC_VALUE';
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value));

class FixtureNode {
 parentNode:FixtureElement|FixtureShadowRoot|null=null;
 constructor(readonly nodeType:number,readonly nodeValue:string|null=null){}
 get firstChild():FixtureNode|null{return null;}
 get nextSibling():FixtureNode|null{
  const siblings=this.parentNode?.children??[];return siblings[siblings.indexOf(this)+1]??null;
 }
 get parentElement():FixtureElement|null{return this.parentNode instanceof FixtureElement?this.parentNode:null;}
 getRootNode():FixtureNode{let root:FixtureNode=this;while(root.parentNode)root=root.parentNode;return root;}
}
class FixtureShadowRoot extends FixtureNode {
 children:FixtureNode[]=[];
 constructor(readonly host:FixtureElement,...children:(FixtureNode|string)[]){
  super(11);
  for(const child of children){const node=typeof child==='string'?new FixtureNode(3,child):child;node.parentNode=this;this.children.push(node);}
 }
 get firstChild(){return this.children[0]??null;}
}
class FixtureElement extends FixtureNode {
 readonly tagName:string;
 children:FixtureNode[]=[];
 shown=true;
 visibility='visible';
 opacity='1';
 display='block';
 shadowRoot:object|null=null;
 assignedSlot:FixtureElement|null=null;
 associatedForm:FixtureElement|null=null;
 labels:FixtureElement[]=[];
 attributeReads:string[]=[];
 constructor(tag:string,readonly attributes:Record<string,string>={},children:(FixtureNode|string)[]=[]){
  super(1);this.tagName=tag.toUpperCase();this.append(...children);
 }
 append(...children:(FixtureNode|string)[]){
  for(const child of children){const node=typeof child==='string'?new FixtureNode(3,child):child;node.parentNode=this;this.children.push(node);}
  return this;
 }
 get firstChild(){return this.children[0]??null;}
 get form():FixtureElement|null{
  if(this.associatedForm)return this.associatedForm;
  for(let node=this.parentElement;node;node=node.parentElement)if(node.tagName==='FORM')return node;
  return null;
 }
 getAttribute(name:string){
  this.attributeReads.push(name);assert.notEqual(name,'value','no value attributes');return this.attributes[name]??null;
 }
 hasAttribute(name:string){return name in this.attributes;}
 getClientRects():unknown[]{
  if(this.tagName==='INPUT'&&this.attributes.type==='hidden')return [];
  for(let node:FixtureElement|null=this;node;node=node.parentElement)if(!node.shown||node.hasAttribute('hidden'))return [];
  return [{}];
 }
 get value():never{throw Error('No input/select value reads');}
 get textContent():never{throw Error('No whole-subtree textContent reads');}
 get innerText():never{throw Error('No innerText reads');}
 get innerHTML():never{throw Error('No page or hydration bodies');}
 click():never{throw Error('No clicks');}
 submit():never{throw Error('No submissions');}
 querySelectorAll():never{throw Error('No unbounded selector enumeration');}
 assignedNodes():never{throw Error('No slot expansion');}
 assignedElements():never{throw Error('No slot expansion');}
}
const el=(tag:string,attributes:Record<string,string>={},...children:(FixtureNode|string)[])=>new FixtureElement(tag,attributes,children);
const shadow=(host:FixtureElement,...children:(FixtureNode|string)[])=>{host.shadowRoot=new FixtureShadowRoot(host,...children);return host;};
type Options={legacy?:boolean;provider?:'marriott'|'hyatt';origin?:string;readyState?:string;setup?:string;root?:FixtureElement|null};
function invoke(children:FixtureNode[]=[],options:Options={}):HotelEntryPageResult {
 const provider=options.provider??'marriott',root=options.root===undefined?el('html',{},el('head'),el('body',{},...children)):options.root;
 const document={documentElement:root,readyState:options.readyState??'complete',
  get cookie():never{throw Error('No cookies');},get title():never{throw Error('No whole page/title captures');},
  get body():never{throw Error('No body text');},querySelectorAll():never{throw Error('No unbounded enumeration');},
 };
 const blocked=()=>{throw Error('No requests or mutation');};
 const context=vm.createContext({document,location:{origin:options.origin??origins[provider],pathname:'/'},
  URL,TextEncoder,ShadowRoot:FixtureShadowRoot,fetch:blocked,XMLHttpRequest:blocked,setTimeout:blocked,
  getComputedStyle:(element:FixtureElement)=>({display:element.shown?element.display:'none',visibility:element.visibility,opacity:element.opacity}),
 });
 vm.runInContext(`getterCalls=0;performance={getEntriesByType:()=>[]};
 for(const key of ['localStorage','sessionStorage','authClient'])Object.defineProperty(globalThis,key,{get(){throw Error('No private globals');}});
 ${options.setup??''}`,context);
 const result=copy(vm.runInContext('('+(options.legacy?legacySource:source)+')('+JSON.stringify(provider)+')',context) as HotelEntryPageResult);
 assert.equal(vm.runInContext('getterCalls',context),0,'no application getters run');
 assert.deepEqual(Object.keys(result).sort(),['evidence','state']);
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE_SYNTHETIC_VALUE|person@example\.com|765432109|eyJabcdefghijklmno0123456789/);
 return result;
}

test('compiled function is self-contained and both provider origins produce exact empty evidence',()=>{
 assert.doesNotMatch(source,/__name|module\.exports/);
 for(const provider of ['marriott','hyatt'] as const){
  assert.deepEqual(invoke([],{provider}),{state:'ready',evidence:{readyState:'complete',controls:[],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},layout:{totalElements:3,nativeControls:0,visibleNativeControls:0,authExcludedControls:0,openShadowHosts:0,frames:0}}});
 }
 assert.equal(invoke([],{origin:'https://account.marriott.com'}).state,'site-changed');
 assert.equal(invoke([],{origin:'https://www.marriott.com.evil.example'}).state,'site-changed');
 assert.equal(invoke([],{origin:'http://www.marriott.com'}).state,'site-changed');
 assert.deepEqual(invoke([],{root:null}),{state:'pending',evidence:null});
 assert.deepEqual(invoke([],{readyState:'loading'}),{state:'pending',evidence:null});
 assert.equal(invoke([],{readyState:'interactive'}).evidence?.readyState,'interactive');
});

test('public native controls retain relevance without reading any values',()=>{
 const destination=el('input',{id:'destination','name':'destination','type':'text','data-testid':'destination-input','aria-label':'Destination'});
 const checkIn=el('input',{id:'checkInDate','type':'date'}),dateLabel=el('label',{'for':'checkInDate'},'Check-in date');checkIn.labels=[dateLabel];
 const rooms=el('select',{name:'rooms','aria-label':'Rooms'},el('option',{'value':'1'},'1 room'));
 const form=el('form',{id:'hotel-search'},destination,checkIn,dateLabel,rooms,el('button',{type:'submit'},el('span',{},'Find hotels')),el('button',{'aria-label':'Increase'},'+'));
 const hidden=el('input',{type:'hidden',id:secret,'value':secret}),password=el('input',{type:'password',id:secret,'value':secret});
 const result=invoke([form,el('input',{type:'search'}),el('button',{},'Update preferences'),hidden,password,el('textarea',{name:'destination'},secret)]);
 assert.equal(result.state,'ready');assert.equal(result.evidence?.controls.length,7);
 assert.deepEqual(result.evidence?.controls[0],{tag:'input',type:'text',name:'destination',id:'destination',role:null,testId:'destination-input',label:'Destination',relevance:'search'});
 assert.equal(result.evidence?.controls[1]?.label,'Check-in date');
 assert.equal(result.evidence?.controls[2]?.tag,'select');
 assert.equal(result.evidence?.controls[3]?.label,'Find hotels');
 assert.equal(result.evidence?.controls[6]?.label,'Update preferences');assert.equal(result.evidence?.controls[6]?.relevance,'unknown');
 assert.deepEqual(hidden.attributeReads,['type','autocomplete','type']);
 assert.ok(password.attributeReads.every(name=>['type','aria-hidden'].includes(name)));
});

test('layout counts private input existence and public structure without inspecting their contents',()=>{
 const search=el('form',{id:'hotel-search'},el('input',{name:'destination'}),el('button',{},'Find hotels'),el('select',{name:'rooms'}));
 const candidate=el('input',{name:'destination'});
 Object.defineProperty(candidate,'labels',{get(){throw Error('No labels for an excluded control');}});
 const auth=el('form',{},candidate,el('input',{type:'password'}),el('input',{type:'email'}),el('button',{},'Search'));
 const hidden=el('input',{type:'hidden'}),invisible=el('input',{name:'destination'});invisible.shown=false;
 const host=el('div');host.shadowRoot=new Proxy({},{get(){throw Error('No shadow content reads');},ownKeys(){throw Error('No shadow enumeration');}});
 const frame=el('iframe');
 for(const name of ['src','contentDocument','contentWindow'])Object.defineProperty(frame,name,{get(){throw Error('No frame contents or URL');}});
 const result=invoke([search,auth,hidden,invisible,el('footer',{},el('button',{},'Find hotels')),el('button',{},'Preferences'),el('button',{},'Member benefits'),host,frame]);
 assert.equal(result.state,'ready');assert.equal(result.evidence?.controls.length,4);
 assert.deepEqual(result.evidence?.layout,{totalElements:20,nativeControls:12,visibleNativeControls:10,authExcludedControls:3,openShadowHosts:1,frames:1});
 assert.equal(frame.attributeReads.includes('src'),false);
});

test('layout counts continue past the descriptor cap and exclude auth context before label reads',()=>{
 const controls=Array.from({length:45},()=>el('input',{name:'destination'}));
 const excluded=Array.from({length:4},()=>{
  const control=el('input',{name:'destination'});
  Object.defineProperty(control,'labels',{get(){throw Error('No excluded labels after export cap');}});
  return control;
 });
 const result=invoke([...controls,el('form',{},...excluded,el('input',{type:'password'}),el('input',{type:'email'}))]);
 assert.equal(result.state,'ready');assert.equal(result.evidence?.controls.length,40);
 assert.deepEqual(result.evidence?.layout,{totalElements:55,nativeControls:51,visibleNativeControls:51,authExcludedControls:4,openShadowHosts:0,frames:0});
});

test('auth forms and externally associated controls are excluded even when password follows the candidate',()=>{
 const candidate=el('input',{name:'search',placeholder:'Destination'}),password=el('input',{type:'password'});
 const auth=el('form',{id:'unknown-form'},candidate,password,el('button',{},'Search'));
 const outside=el('button',{'aria-label':'Find hotels'});outside.associatedForm=auth;
 const result=invoke([auth,outside,
  el('form',{action:'/authenticate'},el('input',{name:'destination'})),
  el('form',{id:'newsletter'},el('input',{name:'destination'}),el('input',{type:'email'})),
  el('nav',{id:'account-navigation'},el('button',{},'Find hotels')),
  el('footer',{},el('button',{},'Find hotels')),
  el('button',{'aria-label':'Search member 765432109'}),
 ]);
 assert.deepEqual(result.evidence?.controls,[]);
});

test('Hyatt reads nested open components with the same descriptor schema; Marriott stays light-only',()=>{
 const destination=el('input',{id:'shared-id','aria-label':'Destination'});
 const rooms=el('select',{id:'shared-id','aria-label':'Rooms'});
 const nested=shadow(el('hotel-guests'),rooms);
 const host=shadow(el('hotel-search'),destination,nested,el('button',{},'Find hotels'),el('a',{href:'/hotels/miami'},'Miami hotel'));
 const result=invoke([host],{provider:'hyatt'});
 assert.equal(result.state,'ready');
 assert.deepEqual(result.evidence?.controls.map(control=>[control.tag,control.id,control.label]),[['input','shared-id','Destination'],['select','shared-id','Rooms'],['button',null,'Find hotels']]);
 assert.deepEqual(result.evidence?.links,[{label:'Miami hotel',path:'/hotels/miami'}]);
 assert.deepEqual(result.evidence?.layout,{totalElements:9,nativeControls:3,visibleNativeControls:3,authExcludedControls:0,openShadowHosts:2,frames:0});
 const marriott=invoke([host]);
 assert.deepEqual(marriott.evidence?.controls,[]);
 assert.deepEqual(marriott.evidence?.layout,{totalElements:4,nativeControls:0,visibleNativeControls:0,authExcludedControls:0,openShadowHosts:1,frames:0});
});

test('composed visibility crosses outer hosts, slots and labels without requiring host geometry',()=>{
 for(const conceal of [(host:FixtureElement)=>{host.attributes['aria-hidden']='true';},(host:FixtureElement)=>{host.opacity='0';},(host:FixtureElement)=>{host.visibility='hidden';},(host:FixtureElement)=>{host.display='none';}]){
  const host=shadow(el('hotel-search'),shadow(el('hotel-rooms'),el('input',{name:'destination'})));
  conceal(host);const result=invoke([host],{provider:'hyatt'});
  assert.deepEqual(result.evidence?.controls,[]);assert.equal(result.evidence?.layout?.visibleNativeControls,0);
 }
 const host=el('hotel-search');host.display='contents';
 Object.defineProperty(host,'getClientRects',{value:()=>[]});
 const hiddenLabel=el('span',{'aria-hidden':'true'},secret);
 const button=el('button',{},'Find hotels',hiddenLabel);
 const label=el('label',{},'Destination'),input=el('input',{name:'destination'});input.labels=[label];
 const hiddenLabelHost=shadow(el('ui-label'),label);hiddenLabelHost.opacity='0';
 shadow(host,button,input,hiddenLabelHost);
 const result=invoke([host],{provider:'hyatt'});
 assert.equal(result.evidence?.controls[0]?.label,'Find hotels');assert.equal(result.evidence?.controls[1]?.label,null);
 const slot=el('slot',{'aria-hidden':'true'}),slotted=el('input',{name:'destination'});slotted.assignedSlot=slot;
 const slottedHost=shadow(el('hotel-search',{},slotted),slot);
 const hidden=invoke([slottedHost],{provider:'hyatt'});
 assert.deepEqual(hidden.evidence?.controls,[]);assert.equal(hidden.evidence?.layout?.nativeControls,1);
});

test('slot ancestry supplies search and auth context while each light control is visited once',()=>{
 const slot=el('slot'),control=el('input',{'aria-label':'City'});control.assignedSlot=slot;
 const host=shadow(el('ui-shell',{},control),el('hotel-search',{},slot));
 let result=invoke([host],{provider:'hyatt'});
 assert.equal(result.evidence?.controls.length,1);assert.equal(result.evidence?.layout?.nativeControls,1);
 assert.equal(result.evidence?.layout?.totalElements,7);
 const authSlot=el('slot'),privateControl=el('input',{name:'destination'});privateControl.assignedSlot=authSlot;
 Object.defineProperty(privateControl,'labels',{get(){throw Error('No slotted account labels');}});
 result=invoke([shadow(el('hotel-search',{},privateControl),el('member-panel',{},authSlot))],{provider:'hyatt'});
 assert.deepEqual(result.evidence?.controls,[]);assert.equal(result.evidence?.layout?.authExcludedControls,1);
});

test('custom host names provide symmetric search and account context through nested roots',()=>{
 const search=shadow(el('hotel-search'),el('input',{'aria-label':'City'}));
 const account=shadow(el('member-search'),shadow(el('hotel-search'),el('input',{name:'destination'})));
 const result=invoke([search,account],{provider:'hyatt'});
 assert.equal(result.evidence?.controls.length,1);assert.equal(result.evidence?.controls[0]?.label,'City');
 assert.equal(result.evidence?.layout?.authExcludedControls,1);
 const oversized=shadow(el('x'.repeat(129)+'-search'),el('input',{'aria-label':'City'}));
 assert.equal(invoke([oversized],{provider:'hyatt'}).evidence?.controls[0]?.relevance,'unknown');
});

test('later shadow private fields taint their immediate host and native form before any candidate labels',()=>{
 for(const privateType of ['password','email']){
  const candidate=el('input',{name:'destination'}),privateInput=el('input',{type:privateType});
  Object.defineProperty(candidate,'labels',{get(){throw Error('No labels from a private component');}});
  const host=shadow(el('ui-shell'),candidate,privateInput,el('button',{},'Find hotels'));
  assert.equal(privateInput.form,null);
  const result=invoke([host],{provider:'hyatt'});
  assert.deepEqual(result.evidence?.controls,[]);assert.equal(result.evidence?.layout?.authExcludedControls,2);
 }
 const sibling=el('input',{name:'destination'}),external=el('button',{'aria-label':'Find hotels'});
 const auth=el('form',{},el('input',{type:'password'}));external.associatedForm=auth;
 const host=shadow(el('hotel-search'),sibling,auth,external);
 const result=invoke([host],{provider:'hyatt'});
 assert.deepEqual(result.evidence?.controls,[]);assert.equal(result.evidence?.layout?.authExcludedControls,2);
});

test('sensitive autocomplete tokens exclude fields and taint native forms and shadow hosts before labels',()=>{
 for(const token of ['cc-name','CC-NUMBER','current-password','new-password','one-time-code']){
  for(const tag of ['input','select','textarea']){
   const privateField=el(tag,{name:'destination',autocomplete:'section-payment shipping '+token});
   Object.defineProperty(privateField,'labels',{get(){throw Error('No private autocomplete labels');}});
   const candidate=el('input',{name:'destination'});
   Object.defineProperty(candidate,'labels',{get(){throw Error('No sibling labels for private autocomplete');}});
   const form=el('form',{},privateField),associated=el('button',{'aria-label':'Find hotels'});associated.associatedForm=form;
   const host=shadow(el('ui-shell'),candidate,form,associated);
   const result=invoke([host],{provider:'hyatt'});
   assert.deepEqual(result.evidence?.controls,[],tag+' '+token);assert.equal(result.evidence?.layout?.authExcludedControls,2);
  }
 }
 assert.equal(invoke([el('input',{name:'destination',autocomplete:'address-level2'})]).evidence?.controls.length,1);
 assert.deepEqual(invoke([el('form',{},el('input',{name:'destination'}),el('input',{autocomplete:'x'.repeat(257)}))]).evidence?.controls,[]);
});

test('composed depth and shadow-root depth fail closed independently of auth classification',()=>{
 const wrap=(child:FixtureElement,count:number)=>{for(let i=0;i<count;i++)child=el('div',{},child);return child;};
 assert.equal(invoke([wrap(el('input',{name:'destination'}),61)]).evidence?.controls.length,1,'64 composed elements are allowed');
 const deep=invoke([wrap(el('input',{name:'destination'}),62)]);
 assert.deepEqual(deep.evidence?.controls,[]);assert.equal(deep.evidence?.layout?.authExcludedControls,0);
 const privateDepth=invoke([el('member-panel',{},wrap(el('input',{name:'destination'}),62))]);
 assert.equal(privateDepth.evidence?.layout?.authExcludedControls,0,'depth rejection is not counted as auth evidence');
 const nested=(count:number)=>{let child=el('input',{name:'destination'});for(let i=0;i<count;i++)child=shadow(el('ui-shell'),child);return child;};
 assert.equal(invoke([nested(32)],{provider:'hyatt'}).evidence?.controls.length,1);
 assert.deepEqual(invoke([nested(33)],{provider:'hyatt'}),{state:'site-changed',evidence:null});
 const slot=el('slot'),input=el('input',{name:'destination'});input.assignedSlot=slot;slot.assignedSlot=slot;
 const cyclic=invoke([shadow(el('hotel-search',{},input),slot)],{provider:'hyatt'});
 assert.deepEqual(cyclic.evidence?.controls,[]);assert.equal(cyclic.evidence?.layout?.authExcludedControls,0);
});

test('Hyatt applies one global traversal budget and preserves complete counts beyond export caps',()=>{
 const controls=Array.from({length:45},()=>el('input',{name:'destination'}));
 const result=invoke([shadow(el('hotel-search'),...controls)],{provider:'hyatt'});
 assert.equal(result.evidence?.controls.length,40);assert.equal(result.evidence?.layout?.nativeControls,45);
 assert.equal(result.evidence?.layout?.totalElements,49);
 const atLimit=()=>shadow(el('ui-shell'),...Array.from({length:23995},()=>el('div')));
 assert.equal(invoke([atLimit()],{provider:'hyatt'}).state,'ready','23999 elements plus one root consume 24000 steps');
 assert.deepEqual(invoke([atLimit(),el('div')],{provider:'hyatt'}),{state:'site-changed',evidence:null});
});

test('closed components and frame contents remain unread and shadow refusal markers retain terminal behavior',()=>{
 const closed=el('hotel-search'),unexposed=new FixtureShadowRoot(closed,el('input',{name:'destination'}));
 Object.defineProperty(unexposed,'firstChild',{get(){throw Error('No closed roots');}});
 const frame=el('iframe');
 for(const name of ['src','contentDocument','contentWindow','firstChild'])Object.defineProperty(frame,name,{get(){throw Error('No frame reads');}});
 const result=invoke([closed,shadow(el('ui-shell'),frame)],{provider:'hyatt'});
 assert.deepEqual(result.evidence?.controls,[]);assert.equal(result.evidence?.layout?.frames,1);assert.equal(result.evidence?.layout?.openShadowHosts,1);
 assert.deepEqual(invoke([shadow(el('ui-shell'),el('h1',{},'Access Denied'))],{provider:'hyatt'}),{state:'access-denied',evidence:null});
});

test('explicit rendered markers classify refusal, challenge and rate limiting before readiness or evidence',()=>{
 const markers=[['Access Denied','access-denied'],['Request rejected','access-denied'],['Verify you are human','challenge'],['Security verification','challenge'],['Too Many Requests','rate-limited'],['429 Too Many Requests','rate-limited'],['Rate limit exceeded','rate-limited']] as const;
 for(const [label,state] of markers){
  assert.deepEqual(invoke([el('h1',{},label),el('input',{name:'destination'})],{readyState:'loading'}),{state,evidence:null},label);
 }
 assert.deepEqual(invoke([el('h2',{},'Too many requests'),el('div',{role:'alert'},'Access Denied')]),{state:'access-denied',evidence:null});
});

test('hidden scaffolding, page prose, generic errors and HTTP-looking ordinary text do not prove a refusal',()=>{
 const hidden=el('h1',{},'Access Denied');hidden.shown=false;
 const invisible=el('h1',{},'Verify you are human');invisible.visibility='hidden';
 const transparent=el('h1',{},'Too many requests');transparent.opacity='0';
 const transparentParent=el('div',{},el('h1',{},'Access Denied'));transparentParent.opacity='0';
 const result=invoke([hidden,invisible,transparent,el('div',{},'Access Denied'),
  el('h2',{},'Learn about Access Denied errors'),el('h2',{},'Please try again later'),
  el('h2',{},'HTTP 200'),el('h3',{},'One more step'),
  el('div',{hidden:''},el('h1',{},'Access Denied')),
  el('div',{'aria-hidden':'true'},el('h1',{},'Access Denied')),transparentParent,
 ]);
 assert.equal(result.state,'ready');assert.deepEqual(result.evidence?.controls,[]);
});

test('labels ignore hidden descendants and return no text from oversized or private labels',()=>{
 const hidden=el('span',{hidden:''},secret);
 const nodes=[el('button',{id:'hotel-search'},'Find hotels',hidden),
  el('input',{name:'destination','aria-label':'person@example.com'}),
  el('input',{id:'765432109',name:'destination','aria-label':'Destination'}),
  el('input',{name:'destination','aria-label':'sessionToken=PRIVATE_SYNTHETIC_VALUE'}),
  el('input',{name:'destination','aria-label':'eyJabcdefghijklmno0123456789'}),
  el('input',{name:'destination','data-testid':'x'.repeat(129),'aria-label':'x'.repeat(129)}),
  el('button',{id:'hotel-search'},'x'.repeat(513)),
 ];
 const result=invoke(nodes);assert.equal(result.state,'ready');
 assert.equal(result.evidence?.controls[0]?.label,'Find hotels');
 assert.equal(result.evidence?.controls[1]?.label,null);
 assert.equal(result.evidence?.controls[2]?.id,null);
 assert.ok(result.evidence?.controls.slice(3).every(control=>control.label===null));
 assert.equal(result.evidence?.controls[5]?.testId,null);
});

test('same-origin public search links discard all query/fragment data and exclude account or reservation paths',()=>{
 const result=invoke([
  el('a',{href:'/search/default.mi?email=person@example.com&token='+secret+'#'+secret},'Find hotels'),
  el('a',{href:'/en-US/hotel/florida/miami-beach?checkin=2026-11-23'},'Miami beach hotel'),
  ...['https://elsewhere.example/hotels/miami','https://person:private@www.marriott.com/search/',
   '/account/hotels','/hotels/reservation/765432109','/hotels/confirmation','/hotels/payment','/hotels/checkout','/hotels/receipt',
   '/hotels/member','/hotels/profile','/hotels/765432109','/hotels/person%40example.com','/hotels/%2576%2561%256c%2575%2565','javascript:alert(1)','/about',
  ].map(href=>el('a',{href},'Find hotels')),
  el('a',{href:'/search/'},'My account'),el('footer',{},el('a',{href:'/hotels/'},'Our hotels')),
 ]);
 assert.deepEqual(result.evidence?.links,[{label:'Find hotels',path:'/search/default.mi'},{label:'Miami beach hotel',path:'/en-US/hotel/florida/miami-beach'}]);
});

test('only same-origin literal static JavaScript URLs leave the page; inline hydration remains unread',()=>{
 const hydration=new FixtureNode(3,secret);Object.defineProperty(hydration,'nodeValue',{get(){throw Error('No hydration read');}});
 const result=invoke([
  el('script',{id:'__NEXT_DATA__',type:'application/json'},hydration),el('div',{id:'__next'}),
  ...['/_next/static/chunks/123456789-abcdef.js','/etc.clientlibs/site/clientlibs/search.js','/assets/app.js'].map(src=>el('script',{src})),
  ...['https://thirdparty.example/assets/app.js','https://person:private@www.marriott.com/assets/app.js','/assets/app.js?token='+secret,
   '/assets/app.js#'+secret,'/api/search.js','/static/data.json','/static/app.mjs','/static/person%40example.com.js','/static/eyJabcdefghijklmno0123456789.js',
  ].map(src=>el('script',{src})),
 ]);
 assert.equal(result.state,'ready');assert.deepEqual(result.evidence?.scripts,[origins.marriott+'/_next/static/chunks/123456789-abcdef.js',origins.marriott+'/etc.clientlibs/site/clientlibs/search.js',origins.marriott+'/assets/app.js']);
 assert.deepEqual(result.evidence?.config,{nextData:true,nextRoot:true,envKeys:[]});
});

test('__ENV exposes only bounded valid key names and never invokes data-property or global accessors',()=>{
 const result=invoke([],{setup:`__ENV={APP_NAME:${JSON.stringify(secret)},NEXT_PUBLIC_API_URL:'https://person@example.com',API_TOKEN:${JSON.stringify(secret)}};
 Object.defineProperty(__ENV,'PUBLIC_GETTER',{get(){getterCalls++;throw Error('No config values');}});
 __ENV['person@example.com']='ignored';__ENV['765432109']='ignored';__ENV['x'.repeat(129)]='ignored';`});
 assert.deepEqual(result.evidence?.config.envKeys,['APP_NAME','NEXT_PUBLIC_API_URL','API_TOKEN','PUBLIC_GETTER']);
 assert.deepEqual(invoke([],{setup:"Object.defineProperty(globalThis,'__ENV',{get(){getterCalls++;throw Error('No root getter');}});"}).evidence?.config.envKeys,[]);
 assert.deepEqual(invoke([],{setup:"__ENV=Object.create({PRIVATE:1});__ENV.APP_NAME='x';"}).evidence?.config.envKeys,[]);
 assert.equal(invoke([],{setup:"__ENV=Object.fromEntries(Array.from({length:40},(_,i)=>['PUBLIC_'+i,'private']));"}).evidence?.config.envKeys.length,20);
});

test('output counts and byte budget retain complete bounded records',()=>{
 const controls=Array.from({length:45},(_,index)=>el('input',{name:'destination'+index,'aria-label':'Destination'}));
 const links=Array.from({length:18},(_,index)=>el('a',{href:'/hotels/property-'+index},'Hotel '+index));
 const scripts=Array.from({length:28},(_,index)=>el('script',{src:'/static/chunks/app-'+index+'.js'}));
 const result=invoke([...controls,...links,...scripts]);assert.equal(result.state,'ready');
 assert.equal(result.evidence?.controls.length,40);assert.equal(result.evidence?.links.length,15);assert.equal(result.evidence?.scripts.length,24);
 assert.deepEqual(result.evidence?.layout,{totalElements:94,nativeControls:45,visibleNativeControls:45,authExcludedControls:0,openShadowHosts:0,frames:0});
 const large=Array.from({length:24},(_,index)=>el('script',{src:'/static/'+('a'.repeat(975))+index+'.js'}));
 const trimmed=invoke(large);assert.equal(trimmed.state,'ready');assert.ok(trimmed.evidence!.scripts.length<24);
 assert.ok(Buffer.byteLength(JSON.stringify(trimmed.evidence))<=23*1024);
 assert.equal(trimmed.evidence?.scripts[0],origins.marriott+'/static/'+('a'.repeat(975))+'0.js');
 assert.ok(Buffer.byteLength(JSON.stringify(result))<24*1024);
});

test('DOM and label traversal themselves are bounded, without whole-document enumeration',()=>{
 const root=el('html',{},el('body'));
 let nextReads=0;
 const endless=new FixtureNode(3,' ');Object.defineProperty(endless,'nextSibling',{get(){nextReads++;return endless;}});
 root.append(endless);
 assert.deepEqual(invoke([],{root}),{state:'site-changed',evidence:null});
 assert.ok(nextReads<=48000,'finite traversal even for a changing or malicious fixture tree');
 assert.deepEqual(invoke(Array.from({length:24001},()=>el('div'))),{state:'site-changed',evidence:null},'overflow never returns partial layout counts');
 const oversizedLabel=el('button',{id:'hotel-search'},...Array.from({length:100},()=>el('span',{},'x')));
 assert.equal(invoke([oversizedLabel]).evidence?.controls[0]?.label,null);
});


const generic=(role:string,attributes:Record<string,string>={},...children:(FixtureNode|string)[])=>{
 const element=el('ui-control',{role,...attributes},...children);
 for(const name of ['form','labels'])Object.defineProperty(element,name,{get(){throw Error('No generic '+name+' getter');}});
 return element;
};

test('Hyatt finite role descriptors use only safe attributes and never generic getters or subtree text',()=>{
 const unread=new FixtureNode(3);Object.defineProperty(unread,'nodeValue',{get(){throw Error('No generic subtree text');}});
 const controls=[generic('button',{'aria-label':'Find hotels'}),generic('searchbox',{'aria-label':'Destination'}),generic('combobox',{'title':'City'}),generic('button',{},unread)];
 const result=invoke([shadow(el('ui-shell'),...controls),el('button',{},'Preferences')],{provider:'hyatt'});
 assert.deepEqual(result.evidence?.controls.map(c=>[c.tag,c.type,c.role,c.label,c.relevance]),[
  ['element',null,'button','Find hotels','search'],['element',null,'searchbox','Destination','search'],
  ['element',null,'combobox','City','unknown'],['element',null,'button',null,'unknown'],['button',null,null,'Preferences','unknown'],
 ]);
 assert.deepEqual(result.evidence?.layout,{totalElements:9,nativeControls:1,visibleNativeControls:1,authExcludedControls:0,openShadowHosts:1,frames:0});
 assert.deepEqual(invoke(controls).evidence?.controls,[],'Marriott cannot inspect generic component privacy boundaries');
 assert.deepEqual(invoke(['radio','checkbox','textbox','Button','button combobox'].map(role=>generic(role,{'aria-label':'Destination'})),{provider:'hyatt'}).evidence?.controls,[]);
 const forbidden=['script','style','template','noscript','textarea','iframe'].map(tag=>el(tag,{role:'button','aria-label':'Search'}));
 assert.deepEqual(invoke(forbidden,{provider:'hyatt'}).evidence?.controls,[]);
});

test('private generic candidates taint containing native forms and immediate shadow hosts before labels',()=>{
 for(const privateAttributes of [{type:'password'},{type:'email'},...['cc-name','current-password','new-password','one-time-code'].map(autocomplete=>({autocomplete})),{autocomplete:'x'.repeat(257)}]){
  const native=el('input',{name:'destination'});Object.defineProperty(native,'labels',{get(){throw Error('No private sibling label');}});
  const publicGeneric=generic('combobox',{'aria-label':'Destination'});
  const privateGeneric=generic('button',privateAttributes);
  const form=el('form',{},privateGeneric),external=el('button',{'aria-label':'Find hotels'});external.associatedForm=form;
  const result=invoke([shadow(el('ui-shell'),native,publicGeneric,form,external)],{provider:'hyatt'});
  assert.deepEqual(result.evidence?.controls,[],JSON.stringify(privateAttributes));
  assert.equal(result.evidence?.layout?.nativeControls,2);assert.equal(result.evidence?.layout?.visibleNativeControls,2);assert.equal(result.evidence?.layout?.authExcludedControls,2);
  assert.equal(publicGeneric.attributeReads.includes('placeholder'),false,'private context precedes generic label lookup');
 }
 const publicNative=el('input',{name:'destination'}),privateGeneric=generic('combobox',{autocomplete:'one-time-code'});
 const form=el('form',{},el('div',{},privateGeneric)),outside=el('button',{'aria-label':'Find hotels'});outside.associatedForm=form;
 const result=invoke([form,outside,publicNative],{provider:'hyatt'});
 assert.equal(result.evidence?.controls.length,1);assert.equal(result.evidence?.controls[0]?.name,'destination');
 assert.equal(result.evidence?.layout?.authExcludedControls,1);
});

test('generic private types, auth ancestry and visibility remain excluded without native counter changes',()=>{
 const hidden=generic('button',{'aria-label':'Search'});hidden.shown=false;
 const controls=[generic('button',{type:'hidden','aria-label':'Search'}),hidden,el('member-panel',{},generic('button',{'aria-label':'Search'})),el('footer',{},generic('combobox',{'aria-label':'Destination'}))];
 const result=invoke(controls,{provider:'hyatt'});assert.deepEqual(result.evidence?.controls,[]);
 assert.deepEqual(result.evidence?.layout,{totalElements:9,nativeControls:0,visibleNativeControls:0,authExcludedControls:0,openShadowHosts:0,frames:0});
 let deep=generic('combobox',{autocomplete:'one-time-code'});for(let i=0;i<65;i++)deep=el('div',{},deep);
 assert.deepEqual(invoke([deep],{provider:'hyatt'}),{state:'site-changed',evidence:null},'unclassifiable generic form ancestry fails closed');
});

test('empty label metadata falls through while private and oversized metadata remain terminal',()=>{
 const native=el('input',{'aria-label':'  ',placeholder:'',title:'Destination'});
 const associated=el('label',{},'Rooms'),select=el('select',{'aria-label':''});select.labels=[associated];
 const result=invoke([native,select,generic('button',{'aria-label':' ',placeholder:'Find hotels'})],{provider:'hyatt'});
 assert.deepEqual(result.evidence?.controls.map(c=>c.label),['Destination','Rooms','Find hotels']);
 for(const rejected of ['person@example.com','x'.repeat(129),' '.repeat(129),'\n','\t','sessionToken=PRIVATE_SYNTHETIC_VALUE']){
  const native=el('input',{'aria-label':rejected,placeholder:'Destination'}),custom=generic('button',{'aria-label':rejected,title:'Find hotels'});
  const result=invoke([native,custom],{provider:'hyatt'});
  assert.equal(result.evidence?.controls.length,2);assert.ok(result.evidence?.controls.every(c=>c.label===null&&c.relevance==='unknown'));
  assert.equal(native.attributeReads.includes('placeholder'),false);assert.equal(custom.attributeReads.includes('title'),false);
 }
 const rejectedLink=invoke([el('a',{href:'/search/','aria-label':'person@example.com'},'Find hotels')]);
 assert.deepEqual(rejectedLink.evidence?.links,[],'link text cannot hide rejected ARIA metadata');
});

test('search controls displace unknowns within the same cap and preserve DOM-order ties',()=>{
 const unknown=Array.from({length:45},(_,i)=>el('button',{id:'other-'+i},'Preferences'));
 const search=Array.from({length:45},(_,i)=>el('button',{id:'candidate-'+i},'Find hotels'));
 const result=invoke([...unknown,...search]);
 assert.equal(result.evidence?.controls.length,40);assert.ok(result.evidence?.controls.every(c=>c.relevance==='search'));
 assert.deepEqual(result.evidence?.controls.map(c=>c.id),Array.from({length:40},(_,i)=>'candidate-'+i));
 assert.equal(result.evidence?.layout?.nativeControls,90);assert.equal(result.evidence?.layout?.visibleNativeControls,90);
});

test('later search label/path links displace directory prefixes without raising the cap',()=>{
 const directories=Array.from({length:18},(_,i)=>el('a',{href:'/hotels/brand-'+i},'Brand '+i));
 const result=invoke([...directories,el('a',{href:'/search/'},'Explore'),el('a',{href:'/hotels/all'},'Find hotels'),el('a',{href:'/rates/'},'Offers'),el('a',{href:'/search/'},'Explore')]);
 assert.equal(result.evidence?.links.length,15);
 assert.deepEqual(result.evidence?.links.slice(0,3),[{label:'Explore',path:'/search/'},{label:'Find hotels',path:'/hotels/all'},{label:'Offers',path:'/rates/'}]);
 assert.deepEqual(result.evidence?.links.slice(3).map(link=>link.label),Array.from({length:12},(_,i)=>'Brand '+i));
});

const largeControl=(index:number,search:boolean)=>el('input',{
 type:'t'.repeat(128),name:'n'.repeat(128),id:(search?'search-':'other-')+index+'i'.repeat(110),role:'r'.repeat(128),'data-testid':'d'.repeat(128),'aria-label':'L'.repeat(128),
});
const largeScript=(index:number)=>el('script',{src:'/static/'+'s'.repeat(975)+index+'.js'});
const largeLink=(index:number,search:boolean)=>el('a',{href:(search?'/search/':'/hotels/')+'h'.repeat(480)+index},'L'.repeat(120));

test('mixed byte pressure evicts directory links, scripts, then unknown controls as whole records',()=>{
 const result=invoke([
  ...Array.from({length:30},(_,i)=>largeControl(i,false)),...Array.from({length:10},(_,i)=>largeControl(i,true)),
  ...Array.from({length:13},(_,i)=>largeLink(i,false)),...Array.from({length:2},(_,i)=>largeLink(i,true)),
  ...Array.from({length:24},(_,i)=>largeScript(i)),
 ]);
 assert.equal(result.state,'ready');assert.ok(Buffer.byteLength(JSON.stringify(result.evidence))<=23*1024);
 assert.equal(result.evidence?.scripts.length,0);assert.equal(result.evidence?.links.length,2);assert.ok(result.evidence?.links.every(link=>link.path.startsWith('/search/')));
 assert.equal(result.evidence?.controls.filter(c=>c.relevance==='search').length,10);
 const unknown=result.evidence!.controls.filter(c=>c.relevance==='unknown');assert.ok(unknown.length>0&&unknown.length<30);
 assert.ok(result.evidence?.controls.every(c=>c.type?.length===128&&c.name?.length===128&&c.label?.length===128));
 assert.deepEqual(unknown.map(c=>c.id),Array.from({length:unknown.length},(_,i)=>'other-'+i+'i'.repeat(110)));
 assert.equal(result.evidence?.layout?.nativeControls,40,'layout is never clamped for output pressure');
});

test('search links are evicted before search controls and search-control ties remain stable',()=>{
 const result=invoke([...Array.from({length:40},(_,i)=>largeControl(i,true)),...Array.from({length:15},(_,i)=>largeLink(i,true))]);
 assert.equal(result.state,'ready');assert.equal(result.evidence?.links.length,0);assert.ok(result.evidence!.controls.length>0&&result.evidence!.controls.length<40);
 assert.ok(Buffer.byteLength(JSON.stringify(result.evidence))<=23*1024);
 assert.deepEqual(result.evidence?.controls.map(c=>c.id),Array.from({length:result.evidence!.controls.length},(_,i)=>'search-'+i+'i'.repeat(110)));
 assert.ok(result.evidence?.controls.every(c=>c.type?.length===128&&c.label?.length===128));
});


test('a later sensitive generic shadow widget excludes an earlier sibling in the outer native form',()=>{
 const earlier=el('input',{name:'destination'});Object.defineProperty(earlier,'labels',{get(){throw Error('No outer private form labels');}});
 const privateWidget=generic('combobox',{autocomplete:'one-time-code'});
 const host=shadow(el('ui-outer'),shadow(el('ui-inner'),privateWidget));
 const form=el('form',{},earlier,host),outside=el('button',{'aria-label':'Find hotels'});outside.associatedForm=form;
 const result=invoke([form,outside],{provider:'hyatt'});
 assert.deepEqual(result.evidence?.controls,[]);assert.equal(result.evidence?.layout?.authExcludedControls,2);
 assert.equal(result.evidence?.layout?.nativeControls,2);assert.equal(result.evidence?.layout?.openShadowHosts,2);
});


test('a sensitive generic FORM marks itself before native child or external associated labels',()=>{
 const child=el('input',{name:'destination'});Object.defineProperty(child,'labels',{get(){throw Error('No generic FORM child labels');}});
 const form=el('form',{role:'combobox',autocomplete:'one-time-code'},child);
 for(const name of ['form','labels'])Object.defineProperty(form,name,{get(){throw Error('No generic FORM '+name+' getter');}});
 const external=el('button',{'aria-label':'Find hotels'});external.associatedForm=form;
 const result=invoke([external,form],{provider:'hyatt'});
 assert.deepEqual(result.evidence?.controls,[]);assert.equal(result.evidence?.layout?.authExcludedControls,2);
 assert.equal(result.evidence?.layout?.nativeControls,2);assert.equal(result.evidence?.layout?.visibleNativeControls,2);
});


test('a public CTA anchor retains both its generic descriptor and public route',()=>{
 const anchor=el('a',{role:'button','aria-label':'Find hotels',href:'/search/?ignored=value#fragment'});
 for(const name of ['form','labels'])Object.defineProperty(anchor,name,{get(){throw Error('No CTA '+name+' getter');}});
 const privateAnchor=el('a',{role:'button',autocomplete:'one-time-code','aria-label':'Search',href:'/search/private'});
 const result=invoke([anchor,privateAnchor],{provider:'hyatt'});
 assert.deepEqual(result.evidence?.controls,[{tag:'element',type:null,name:null,id:null,role:'button',testId:null,label:'Find hotels',relevance:'search'}]);
 assert.deepEqual(result.evidence?.links,[{label:'Find hotels',path:'/search/'}]);
 assert.equal(result.evidence?.layout?.nativeControls,0);assert.equal(result.evidence?.layout?.authExcludedControls,0);
 assert.equal(privateAnchor.attributeReads.includes('href'),false,'private control continue skips both export branches');
});


test('the retained v1 collector preserves its original serialized shape and selection exclusions',()=>{
 const destination=el('input',{type:'text',name:'destination','aria-label':'Destination'});
 const privateChild=el('input',{name:'destination'});Object.defineProperty(privateChild,'labels',{get(){throw Error('No legacy private form labels');}});
 const result=invoke([destination,el('button',{},'Preferences'),generic('button',{'aria-label':'Find hotels'}),el('form',{},privateChild,el('input',{type:'password'}))],{provider:'hyatt',legacy:true});
 assert.equal(result.state,'ready');
 assert.deepEqual(result.evidence?.controls,[{tag:'input',type:'text',name:'destination',id:null,role:null,testId:null,label:'Destination'}]);
 assert.equal(Object.hasOwn(result.evidence!.controls[0]!,'relevance'),false);
 assert.equal(result.evidence?.layout?.nativeControls,4);assert.equal(result.evidence?.layout?.authExcludedControls,1);
});

test('Hyatt supplements DOM scripts with filtered resource names and reads no other properties',()=>{
 const base='https://www.hyatt.com/assets/';
 const result=invoke([el('script',{src:base+'entry.js'})],{provider:'hyatt',setup:`
 performance={getEntriesByType(type){if(type!=='resource')throw Error('Wrong type');return [
  {name:'${base}entry.js'},
  {name:'${base}search.js',get initiatorType(){getterCalls++;throw Error('No initiator');},get duration(){getterCalls++;throw Error('No timing');},get responseStatus(){getterCalls++;throw Error('No status');},get body(){getterCalls++;throw Error('No body');}},
  {name:'${base}search.js'},
  ...['https://other.example/assets/code.js','${base}code.js?token=PRIVATE_SYNTHETIC_VALUE','${base}code.js#private','${base}person@example.com.js','${base}account/code.js','${base}eyJabcdefghijklmno0123456789.js','${base}file.json','https://www.hyatt.com/api/code.js','https://user:password@www.hyatt.com/assets/code.js'].map(name=>({name})),
  {name:42}
 ];}};`});
 assert.deepEqual(result.evidence?.scripts,[base+'entry.js',base+'search.js']);
});

test('resource enumeration preserves DOM evidence on oversize, failure or malformed results',()=>{
 const base='https://www.hyatt.com/assets/';
 for(const expression of [
  `(()=>{throw Error('Unavailable');})()`,
  `[...Array(2049)].map(()=>({get name(){getterCalls++;throw Error('Must not inspect oversized buffer');}}))`,
  `[{name:'${base}partial.js'},{get name(){throw Error('Late resource failure');}}]`,
  `null`,
 ]){
  const result=invoke([el('script',{src:base+'entry.js'}),el('input',{name:'destination'})],{provider:'hyatt',setup:`performance={getEntriesByType:()=>${expression}};`});
  assert.equal(result.state,'ready');assert.equal(result.evidence?.controls.length,1);
  assert.deepEqual(result.evidence?.scripts,[base+'entry.js']);
 }
});

test('resource additions obey combined cap and complete-record byte eviction',()=>{
 const base='https://www.hyatt.com/assets/';
 let result=invoke([el('script',{src:base+'entry.js'})],{provider:'hyatt',setup:`performance={getEntriesByType:()=>Array.from({length:40},(_,i)=>({name:'${base}chunk-'+i+'.js'}))};`});
 assert.equal(result.evidence?.scripts.length,24);assert.equal(result.evidence?.scripts[0],base+'entry.js');assert.equal(result.evidence?.scripts[23],base+'chunk-22.js');
 result=invoke([el('script',{src:base+'entry.js'}),...Array.from({length:40},()=>el('input',{name:'destination','aria-label':'x'.repeat(120)}))],{provider:'hyatt',setup:`performance={getEntriesByType:()=>Array.from({length:24},(_,i)=>({name:'${base}'+('a'.repeat(940))+'-'+i+'.js'}))};`});
 assert.equal(result.state,'ready');assert.ok(result.evidence!.scripts.length>1&&result.evidence!.scripts.length<24);
 assert.ok(new TextEncoder().encode(JSON.stringify(result.evidence)).byteLength<=23*1024);
 assert.equal(result.evidence?.scripts[0],base+'entry.js');assert.ok(result.evidence?.scripts.every(url=>url.endsWith('.js')));
});

test('Marriott, legacy Hyatt and refusals do not access resource timing',()=>{
 const setup=`Object.defineProperty(globalThis,'performance',{get(){getterCalls++;throw Error('No resource access');}});`;
 assert.equal(invoke([],{setup}).state,'ready');
 assert.equal(invoke([],{provider:'hyatt',legacy:true,setup}).state,'ready');
 assert.equal(invoke([el('h1',{},'Access Denied')],{provider:'hyatt',setup}).state,'access-denied');
});
