import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transformSync} from 'esbuild';
import type {HotelEntryPageResult} from '../src/hotel/discovery-page.js';

// Compile first and serialize into an otherwise empty world, as Chrome does.
// A tsx-imported function can carry lexical helpers and would miss this failure.
const compiled=transformSync(fs.readFileSync(new URL('../src/hotel/discovery-page.ts',import.meta.url),'utf8'),{
 loader:'ts',format:'cjs',target:'chrome120',keepNames:false,
});
const moduleContext=vm.createContext({module:{exports:{}},exports:{}});
vm.runInContext(compiled.code,moduleContext);
const source=vm.runInContext('module.exports.hotelDiscoveryPage.toString()',moduleContext) as string;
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
type Options={provider?:'marriott'|'hyatt';origin?:string;readyState?:string;setup?:string;root?:FixtureElement|null};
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
 vm.runInContext(`getterCalls=0;
 for(const key of ['localStorage','sessionStorage','authClient'])Object.defineProperty(globalThis,key,{get(){throw Error('No private globals');}});
 ${options.setup??''}`,context);
 const result=copy(vm.runInContext('('+source+')('+JSON.stringify(provider)+')',context) as HotelEntryPageResult);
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

test('only search-related public controls are described, without reading any values',()=>{
 const destination=el('input',{id:'destination','name':'destination','type':'text','data-testid':'destination-input','aria-label':'Destination'});
 const checkIn=el('input',{id:'checkInDate','type':'date'}),dateLabel=el('label',{'for':'checkInDate'},'Check-in date');checkIn.labels=[dateLabel];
 const rooms=el('select',{name:'rooms','aria-label':'Rooms'},el('option',{'value':'1'},'1 room'));
 const form=el('form',{id:'hotel-search'},destination,checkIn,dateLabel,rooms,el('button',{type:'submit'},el('span',{},'Find hotels')),el('button',{'aria-label':'Increase'},'+'));
 const hidden=el('input',{type:'hidden',id:secret,'value':secret}),password=el('input',{type:'password',id:secret,'value':secret});
 const result=invoke([form,el('input',{type:'search'}),el('button',{},'Update preferences'),hidden,password,el('textarea',{name:'destination'},secret)]);
 assert.equal(result.state,'ready');assert.equal(result.evidence?.controls.length,6);
 assert.deepEqual(result.evidence?.controls[0],{tag:'input',type:'text',name:'destination',id:'destination',role:null,testId:'destination-input',label:'Destination'});
 assert.equal(result.evidence?.controls[1]?.label,'Check-in date');
 assert.equal(result.evidence?.controls[2]?.tag,'select');
 assert.equal(result.evidence?.controls[3]?.label,'Find hotels');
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
 assert.equal(result.state,'ready');assert.equal(result.evidence?.controls.length,3);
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
 assert.deepEqual(invoke([oversized],{provider:'hyatt'}).evidence?.controls,[]);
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

test('output counts are bounded and a too-large evidence envelope fails closed',()=>{
 const controls=Array.from({length:45},(_,index)=>el('input',{name:'destination'+index,'aria-label':'Destination'}));
 const links=Array.from({length:18},(_,index)=>el('a',{href:'/hotels/property-'+index},'Hotel '+index));
 const scripts=Array.from({length:28},(_,index)=>el('script',{src:'/static/chunks/app-'+index+'.js'}));
 const result=invoke([...controls,...links,...scripts]);assert.equal(result.state,'ready');
 assert.equal(result.evidence?.controls.length,40);assert.equal(result.evidence?.links.length,15);assert.equal(result.evidence?.scripts.length,24);
 assert.deepEqual(result.evidence?.layout,{totalElements:94,nativeControls:45,visibleNativeControls:45,authExcludedControls:0,openShadowHosts:0,frames:0});
 const large=Array.from({length:24},(_,index)=>el('script',{src:'/static/'+('a'.repeat(975))+index+'.js'}));
 assert.deepEqual(invoke(large),{state:'site-changed',evidence:null});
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
