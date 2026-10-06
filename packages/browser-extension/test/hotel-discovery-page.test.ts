import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {validDiscoveryEvidence,validHotelEntryPageResult} from '../src/hotel/discovery-protocol.js';
import type {HotelEntryPageResult} from '../src/hotel/discovery-page.js';

// Compile first and serialize into an otherwise empty world, as Chrome does.
// A tsx-imported function can carry lexical helpers and would miss this failure.
function compilePage(file:string):string {
 const bundle=buildSync({entryPoints:[fileURLToPath(new URL(file,import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',keepNames:false,globalName:'pageExports',logLevel:'silent'});
 const compiled=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,compiled);
 const serialized=vm.runInContext('pageExports.hotelDiscoveryPage.toString()',compiled) as string;
 assert.doesNotMatch(serialized,/__name|module\.exports|pageExports/);
 return serialized;
}
const source=compilePage('../src/hotel/discovery-page.ts');
const legacySource=compilePage('../src/hotel/discovery-page-v1.ts');
const origins={marriott:'https://www.marriott.com',hyatt:'https://www.hyatt.com'};
const secret='PRIVATE_SYNTHETIC_VALUE';
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value));
const emptyResourceBucket=()=>({total:0,status2xx:0,status3xx:0,status4xx:0,status5xx:0,statusUnknown:0,transferZero:0,transferNonzero:0});
const emptyBootstrap=(resourceTiming:'available'|'unavailable'|'possibly-truncated'|'oversized'='available')=>({scriptTags:{appAsset:0,otherSameOrigin:0},resourceTiming,scriptResources:{appAsset:emptyResourceBucket(),otherSameOrigin:emptyResourceBucket()}});
const emptyDocument=(pathClass:'homepage'|'search-results'|'other'='homepage')=>({pathClass,navigationType:null,redirectCount:null,responseStatus:null,transfer:null});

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
 get firstElementChild(){return this.children.find(node=>node.nodeType===1)??null;}
 get form():FixtureElement|null{
  if(this.associatedForm)return this.associatedForm;
  for(let node=this.parentElement;node;node=node.parentElement)if(node.tagName==='FORM')return node;
  return null;
 }
 getAttribute(name:string){
  this.attributeReads.push(name);assert.notEqual(name,'value','no value attributes');assert.notEqual(name,'srcdoc','srcdoc presence only');return this.attributes[name]??null;
 }
 hasAttribute(name:string){return name in this.attributes;}
 getClientRects():unknown[]{
  if(this.tagName==='INPUT'&&this.attributes.type==='hidden')return [];
  for(let node:FixtureElement|null=this;node;node=node.parentElement)if(!node.shown||node.hasAttribute('hidden'))return [];
  return [{}];
 }
 get value():never{throw Error('No input/select value reads');}
 get srcdoc():never{throw Error('No srcdoc body');}
 get contentDocument():never{throw Error('No frame document');}
 get contentWindow():never{throw Error('No frame window');}
 get src():never{throw Error('Read only the declared src attribute');}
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
type Options={legacy?:boolean;provider?:'marriott'|'hyatt';origin?:string;pathname?:string;baseURI?:string;readyState?:string;setup?:string;root?:FixtureElement|null};
function invoke(children:FixtureNode[]=[],options:Options={}):HotelEntryPageResult {
 const provider=options.provider??'marriott',root=options.root===undefined?el('html',{},el('head'),el('body',{},...children)):options.root;
 const document={documentElement:root,readyState:options.readyState??'complete',baseURI:options.baseURI??origins[provider]+'/',
  get cookie():never{throw Error('No cookies');},get title():never{throw Error('No whole page/title captures');},
  get body():never{throw Error('No body text');},querySelectorAll():never{throw Error('No unbounded enumeration');},
 };
 const blocked=()=>{throw Error('No requests or mutation');};
 const context=vm.createContext({document,location:{origin:options.origin??origins[provider],pathname:options.pathname??'/'},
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
  assert.deepEqual(invoke([],{provider}),{state:'ready',evidence:{readyState:'complete',controls:[],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},layout:{totalElements:3,nativeControls:0,visibleNativeControls:0,authExcludedControls:0,openShadowHosts:0,frames:0},diagnostics:{omittedControls:{hidden:0,privateType:0,authContext:0,labelExcluded:0},customHosts:[],frames:[]},...(provider==='marriott'?{pageText:[],composition:{document:emptyDocument(),frames:{count:0,hiddenCount:0,sameOrigin:0,marriottSubdomain:0,thirdParty:0},scripts:{inline:0,external:0,sameOrigin:0,marriottSubdomain:0,thirdParty:0},bootstrap:emptyBootstrap(),nextMarkers:false,titleClass:'none',bodyTextLengthClass:'none'}}:{})}});
 }
 assert.equal(invoke([],{origin:'https://account.marriott.com'}).state,'site-changed');
 assert.equal(invoke([],{origin:'https://www.marriott.com.evil.example'}).state,'site-changed');
 assert.equal(invoke([],{origin:'http://www.marriott.com'}).state,'site-changed');
 assert.deepEqual(invoke([],{root:null}),{state:'pending',evidence:null});
 assert.deepEqual(invoke([],{readyState:'loading'}),{state:'pending',evidence:null});
 assert.equal(invoke([],{readyState:'interactive'}).evidence?.readyState,'interactive');
});

test('Marriott composition reports only closed bounded classes and validates its exact schema',()=>{
 const hiddenFrame=el('iframe',{src:'https://hidden.example/'+secret});hiddenFrame.shown=false;
 const root=el('html',{},el('head',{},el('title',{},'Please wait'),el('script'),el('script',{src:'/same.js'}),el('script',{src:'/mi-assets/mi-static/build/app.js?opaque='+secret}),el('script',{src:'https://assets.marriott.com/app.js'}),el('script',{src:'https://third.example/app.js?token='+secret})),el('body',{},el('div',{id:'__next'}),el('p',{},'Public summary'),el('iframe',{src:'/same-frame'}),el('iframe',{src:'https://widgets.marriott.com/frame'}),el('iframe',{src:'https://third.example/frame'}),hiddenFrame));
 const result=invoke([],{root,setup:`performance={getEntriesByType(type){if(type!=='resource')throw Error('Wrong type');return [
  {initiatorType:'script',name:'https://www.marriott.com/mi-assets/mi-static/build/app.js?opaque=${secret}',responseStatus:200,transferSize:123,get body(){getterCalls++;throw Error('No body');}},
  {initiatorType:'script',name:'https://www.marriott.com/mi-assets/mi-static/build/cached.js',responseStatus:0,transferSize:0},
  {initiatorType:'script',name:'https://www.marriott.com/assets/other.js',responseStatus:404,transferSize:11},
  {initiatorType:'script',name:'https://www.marriott.com/assets/ignored.js',responseStatus:503,transferSize:'unknown'},
  {initiatorType:'fetch',name:'https://www.marriott.com/mi-assets/mi-static/data.json',responseStatus:200,transferSize:9},
  {initiatorType:'script',name:'https://third.example/private.js?token=${secret}',responseStatus:200,transferSize:9}
 ];}};`}),evidence=result.evidence!;
 assert.deepEqual(evidence.composition,{document:emptyDocument(),frames:{count:4,hiddenCount:1,sameOrigin:1,marriottSubdomain:1,thirdParty:1},scripts:{inline:1,external:4,sameOrigin:2,marriottSubdomain:1,thirdParty:1},bootstrap:{scriptTags:{appAsset:1,otherSameOrigin:1},resourceTiming:'available',scriptResources:{appAsset:{total:2,status2xx:1,status3xx:0,status4xx:0,status5xx:0,statusUnknown:1,transferZero:1,transferNonzero:1},otherSameOrigin:{total:1,status2xx:0,status3xx:0,status4xx:1,status5xx:0,statusUnknown:0,transferZero:0,transferNonzero:1}}},nextMarkers:true,titleClass:'challenge',bodyTextLengthClass:'short'});
 assert.ok(validDiscoveryEvidence(evidence,'marriott'));assert.doesNotMatch(JSON.stringify(evidence.composition),new RegExp(secret));
 const composition=evidence.composition!;
 for(const invalid of [
  {...composition,extra:true},
  {...composition,document:{...composition.document,extra:true}},
  {...composition,document:{...composition.document,pathClass:'account'}},
  {...composition,document:{...composition.document,navigationType:null,responseStatus:200}},
  {...composition,document:{...composition.document,navigationType:'navigate',redirectCount:21}},
  {...composition,document:{...composition.document,navigationType:'navigate',responseStatus:600}},
  {...composition,document:{...composition.document,navigationType:'navigate',transfer:'cached'}},
  {...composition,bodyTextLengthClass:'medium'},
  {...composition,titleClass:'Please wait'},
  {...composition,frames:{...composition.frames,count:2}},
  {...composition,frames:{...composition.frames,count:5}},
  {...composition,scripts:{...composition.scripts,external:2}},
  {...composition,scripts:{...composition.scripts,inline:24001}},
  {...composition,bootstrap:{...composition.bootstrap,extra:true}},
  {...composition,bootstrap:{...composition.bootstrap,resourceTiming:'complete'}},
  {...composition,bootstrap:{...composition.bootstrap,resourceTiming:'unavailable'}},
  {...composition,bootstrap:{...composition.bootstrap,scriptTags:{...composition.bootstrap.scriptTags,appAsset:3}}},
  {...composition,bootstrap:{...composition.bootstrap,scriptResources:{...composition.bootstrap.scriptResources,appAsset:{...composition.bootstrap.scriptResources.appAsset,status2xx:0}}}},
  {...composition,bootstrap:{...composition.bootstrap,scriptResources:{...composition.bootstrap.scriptResources,otherSameOrigin:{...composition.bootstrap.scriptResources.otherSameOrigin,transferNonzero:0}}}},
  {...composition,nextMarkers:false},
 ])assert.equal(validDiscoveryEvidence({...evidence,composition:invalid},'marriott'),false);
 assert.equal(validDiscoveryEvidence({...evidence,composition},'hyatt'),false);
});

test('Marriott document identity exports only exact path and bounded navigation classes',()=>{
 for(const [pathname,pathClass] of [['/','homepage'],['/search/findHotels.mi','search-results'],['/search/findHotels.mi/','other'],['/Search/findHotels.mi','other'],['/%73earch/findHotels.mi','other'],['/default.mi','other']] as const){
  const value=invoke([],{pathname}).evidence!.composition!.document;assert.deepEqual(value,emptyDocument(pathClass));
 }
 const setup=`performance={getEntriesByType(type){if(type==='resource')return [];if(type!=='navigation')throw Error('Wrong type');return [{type:'reload',redirectCount:20,responseStatus:599,transferSize:1,get name(){getterCalls++;throw Error('No URL reads');}}];}};`;
 assert.deepEqual(invoke([],{pathname:'/search/findHotels.mi',setup}).evidence!.composition!.document,{pathClass:'search-results',navigationType:'reload',redirectCount:20,responseStatus:599,transfer:'nonzero'});
 for(const [entry,expected] of [
  [`{type:'navigate',redirectCount:0,responseStatus:100,transferSize:0}`,{navigationType:'navigate',redirectCount:0,responseStatus:100,transfer:'zero'}],
  [`{type:'back_forward',redirectCount:21,responseStatus:99,transferSize:-1}`,{navigationType:'back_forward',redirectCount:null,responseStatus:null,transfer:null}],
  [`{type:'prerender',redirectCount:1.5,responseStatus:200.5,transferSize:'0'}`,{navigationType:'prerender',redirectCount:null,responseStatus:null,transfer:null}],
  [`{type:'other',redirectCount:1,responseStatus:200,transferSize:1}`,{navigationType:null,redirectCount:null,responseStatus:null,transfer:null}],
 ] as const){
  const value=invoke([],{setup:`performance={getEntriesByType(type){return type==='navigation'?[${entry}]:[];}};`}).evidence!.composition!.document;
  assert.deepEqual(value,{pathClass:'homepage',...expected});
 }
 for(const expression of [`[]`,`[{type:'navigate',redirectCount:0,responseStatus:200,transferSize:1},{type:'reload'}]`,`[{get type(){throw Error('Unavailable');}}]`]){
  const value=invoke([],{setup:`performance={getEntriesByType(type){return type==='navigation'?${expression}:[];}};`}).evidence!.composition!.document;assert.deepEqual(value,emptyDocument());
 }
 const unavailable=invoke([],{pathname:'/other',setup:`performance={getEntriesByType(type){if(type==='navigation')throw Error('Unavailable');return [];}};`});assert.deepEqual(unavailable.evidence!.composition!.document,emptyDocument('other'));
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
 assert.equal(frame.attributeReads.includes('src'),true,'Marriott now reads public declared src metadata');
 assert.deepEqual(result.evidence?.diagnostics?.frames,[{reason:'public',origin:null}]);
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

test('legacy Hyatt and refusals do not access resource timing while Marriott tolerates unavailable diagnostics',()=>{
 const setup=`Object.defineProperty(globalThis,'performance',{get(){getterCalls++;throw Error('No resource access');}});`;
 const marriott=invoke([],{setup:`performance={getEntriesByType(){throw Error('Unavailable');}};`});assert.equal(marriott.state,'ready');assert.deepEqual(marriott.evidence?.composition?.bootstrap,emptyBootstrap('unavailable'));assert.equal(marriott.evidence?.controls.length,0);
 const truncated=invoke([],{setup:`performance={getEntriesByType(){return Array.from({length:250},()=>({get name(){getterCalls++;throw Error('Must not inspect');}}));}};`});assert.deepEqual(truncated.evidence?.composition?.bootstrap,emptyBootstrap('possibly-truncated'));
 const oversized=invoke([],{setup:`performance={getEntriesByType(){return Array.from({length:2049},()=>({get name(){getterCalls++;throw Error('Must not inspect');}}));}};`});assert.deepEqual(oversized.evidence?.composition?.bootstrap,emptyBootstrap('oversized'));
 assert.equal(invoke([],{provider:'hyatt',legacy:true,setup}).state,'ready');
 assert.equal(invoke([el('h1',{},'Access Denied')],{provider:'hyatt',setup}).state,'access-denied');
});


test('Hyatt public frame declarations resolve the document base and never read embedded contents',()=>{
 const relative=el('iframe',{src:'booking?email=person@example.com#'+secret,id:'booking-frame',title:'Book a stay'});
 const absolute=el('iframe',{src:'https://www.hyatt.com/hotels/miami?sessionToken='+secret,title:'Hotel location'});
 const inline=el('iframe',{src:'https://foreign.example/private',srcdoc:secret,title:'Inline form'});
 const frames=[relative,absolute,el('iframe',{src:'/reservations/search'}),el('iframe'),el('iframe',{src:''}),el('iframe',{src:'about:blank'}),inline];
 const result=invoke([shadow(el('hotel-search'),...frames)],{provider:'hyatt',baseURI:'https://www.hyatt.com/en-US/home'});
 assert.equal(result.state,'ready');assert.deepEqual(result.evidence?.publicFrames,[
  {kind:'hyatt-src',path:'/en-US/booking',id:'booking-frame',title:'Book a stay',visible:true},
  {kind:'hyatt-src',path:'/hotels/miami',id:null,title:'Hotel location',visible:true},
  {kind:'hyatt-src',path:'/reservations/search',id:null,title:null,visible:true},
  ...Array.from({length:3},()=>({kind:'blank',path:null,id:null,title:null,visible:true})),
  {kind:'srcdoc',path:null,id:null,title:'Inline form',visible:true},
 ]);
 assert.equal(result.evidence?.layout?.frames,7);assert.deepEqual(result.evidence?.controls,[]);
 assert.equal(inline.attributeReads.includes('src'),false,'srcdoc presence takes precedence over declared src');
 assert.equal(invoke([el('iframe',{src:'booking'})],{provider:'hyatt',baseURI:'https://other.example/'}).evidence?.publicFrames,undefined);
});

test('Hyatt omits foreign and private frame routes while retaining unchanged aggregate counts',()=>{
 const rejected=['http://www.hyatt.com/booking','https://hyatt.com/booking','https://account.hyatt.com/booking','https://www.hyatt.com.evil.example/booking',
  'https://person:private@www.hyatt.com/booking','https://www.hyatt.com:444/booking','javascript:alert(1)','data:text/html,private','about:srcdoc',
  '/account/booking','/profile','/password','/passcode','/credential','/username','/email','/authenticate','/sign-in','/log_out','/register','/enroll','/member','/loyalty','/bonvoy','/worldofhyatt',
  '/confirmation','/payment','/receipt','/reservations/confirmation','/checkout','/765432109','/person%40example.com','/%2570rivate','/eyJabcdefghijklmno0123456789',
  'https://www.hyatt.com//booking','/'+('a'.repeat(512)),'/booking?'+('x'.repeat(2048))];
 const result=invoke(rejected.map(src=>el('iframe',{src})),{provider:'hyatt'});
 assert.equal(result.state,'ready');assert.equal(result.evidence?.publicFrames,undefined);assert.equal(result.evidence?.layout?.frames,rejected.length);
});

test('Hyatt frame visibility and private context precede declaration and export label reads',()=>{
 const excluded=()=>{
  const frame=el('iframe',{src:'/booking',id:'booking-frame',title:'Private label'});
  const get=frame.getAttribute.bind(frame);
  frame.getAttribute=(name:string)=>{assert.ok(!['src','title'].includes(name),'excluded declaration or title read');return get(name);};
  return frame;
 };
 const auth=excluded(),footer=excluded(),privateHost=excluded(),hidden=excluded(),hiddenHost=excluded(),slotted=excluded(),ownPrivate=excluded();
 ownPrivate.attributes.id='member-frame';hidden.shown=false;
 const slot=el('slot',{'aria-hidden':'true'});slotted.assignedSlot=slot;
 const result=invoke([
  el('form',{},auth,el('input',{type:'password'})),el('footer',{},footer),shadow(el('member-panel'),privateHost),hidden,
  shadow(el('hotel-search',{'aria-hidden':'true'}),hiddenHost),shadow(el('hotel-search',{},slotted),slot),ownPrivate,
 ],{provider:'hyatt'});
 assert.equal(result.state,'ready');assert.equal(result.evidence?.publicFrames,undefined);assert.equal(result.evidence?.layout?.frames,7);
 for(const frame of [auth,footer,privateHost,ownPrivate])assert.equal(frame.attributeReads.filter(name=>name==='id').length,1,'id is used for classification only');
 for(const frame of [hidden,hiddenHost,slotted])assert.equal(frame.attributeReads.includes('id'),false,'hidden elements never reach classification or exported labels');
 const sanitized=invoke([
  el('iframe',{src:'/booking',id:'person@example.com',title:'My account'}),
  el('iframe',{src:'/booking',id:'x'.repeat(129),title:'x'.repeat(129)}),
  el('iframe',{src:'/booking',id:'765432109',title:'sessionToken='+secret}),
 ],{provider:'hyatt'});
 assert.equal(sanitized.state,'ready');assert.equal(sanitized.evidence?.publicFrames?.length,3);
 assert.ok(sanitized.evidence?.publicFrames?.every(frame=>frame.id===null&&frame.title===null));
});

test('public frame cap and complete-record byte eviction preserve primary discovery evidence',()=>{
 const frames=Array.from({length:11},(_,i)=>el('iframe',{src:'/booking/'+i,id:'frame-'+i}));
 const capped=invoke(frames,{provider:'hyatt'});
 assert.equal(capped.evidence?.layout?.frames,11);assert.equal(capped.evidence?.publicFrames?.length,8);
 assert.deepEqual(capped.evidence?.publicFrames?.map(frame=>frame.id),Array.from({length:8},(_,i)=>'frame-'+i));
 const scripts=Array.from({length:18},(_,i)=>el('script',{src:'/static/'+('a'.repeat(970))+i+'.js'}));
 const longFrames=Array.from({length:8},(_,i)=>el('iframe',{src:'/booking/'+('a'.repeat(490))+i,id:'x'.repeat(128),title:'中'.repeat(128)}));
 const bounded=invoke([...scripts,...longFrames],{provider:'hyatt'});
 assert.equal(bounded.state,'ready');assert.equal(bounded.evidence?.scripts.length,18);
 assert.ok(bounded.evidence!.publicFrames!.length>0&&bounded.evidence!.publicFrames!.length<8);
 assert.equal(bounded.evidence?.layout?.frames,8);assert.ok(new TextEncoder().encode(JSON.stringify(bounded.evidence)).byteLength<=23*1024);
 for(const frame of bounded.evidence!.publicFrames!)assert.deepEqual(Object.keys(frame).sort(),['id','kind','path','title','visible']);
});

test('legacy discovery does not inspect frame declarations',()=>{
 for(const options of [{provider:'hyatt',legacy:true},{provider:'marriott',legacy:true}] as Options[]){
  const frame=el('iframe',{src:'/booking',srcdoc:secret,id:'booking-frame',title:'Book a stay'});
  const result=invoke([frame],options);assert.equal(result.state,'ready');assert.equal(result.evidence?.publicFrames,undefined);
  assert.ok(frame.attributeReads.every(name=>!['src','srcdoc','id','title'].includes(name)));
 }
});


test('Hyatt diagnostic omission reasons preserve the existing control gates and descriptors',()=>{
 const hidden=el('button',{'aria-label':'Search'});hidden.shown=false;
 const result=invoke([hidden,el('input',{type:'hidden'}),el('input',{type:'password'}),el('form',{id:'account'},el('button',{},'Find hotels')),el('button',{},'Member benefits'),el('input',{'aria-label':'Destination'})],{provider:'hyatt'});
 assert.deepEqual(result.evidence?.diagnostics?.omittedControls,{hidden:1,privateType:2,authContext:1,labelExcluded:1});
 assert.deepEqual(result.evidence?.controls.map(control=>control.label),['Destination']);
 assert.ok(validDiscoveryEvidence(result.evidence,'hyatt'));
});
test('Hyatt custom host samples count walked physical descendants without slot expansion or state reads',()=>{
 const inner=shadow(el('destination-widget'),el('input',{'aria-label':'Destination'}),el('div',{role:'combobox','aria-label':'Location'}));
 const outer=shadow(el('search-shell'),inner,el('button',{},'Find hotels'));
 outer.append(el('select',{name:'rooms'}));
 const result=invoke([outer],{provider:'hyatt'});
 assert.deepEqual(result.evidence?.diagnostics?.customHosts,[
  {tag:'search-shell',openShadow:true,nativeControls:3,genericControls:1},
  {tag:'destination-widget',openShadow:true,nativeControls:1,genericControls:1},
 ]);
 assert.ok(validDiscoveryEvidence(result.evidence,'hyatt'));
});
test('Hyatt custom host names are independently redacted after public visibility and context gates',()=>{
 const hidden=el('hidden-widget');hidden.shown=false;
 const names=['search-widget','widget-765432109','widget-eyJabcdefghijklmno0123456789','account-widget','member-widget','worldofhyatt-widget','x-'+('x'.repeat(127))];
 const result=invoke([...names.map(name=>el(name)),hidden,el('div',{id:'account'},el('private-widget')),el('footer',{},el('footer-widget'))],{provider:'hyatt'});
 assert.deepEqual(result.evidence?.diagnostics?.customHosts,[{tag:'search-widget',openShadow:false,nativeControls:0,genericControls:0}]);
 assert.doesNotMatch(JSON.stringify(result),/widget-765432109|account-widget|member-widget|worldofhyatt-widget|hidden-widget|private-widget|footer-widget/);
 const capped=invoke(Array.from({length:40},(_,i)=>el('public-widget-'+i)),{provider:'hyatt'});
 assert.equal(capped.evidence?.diagnostics?.customHosts.length,32);
 assert.equal(capped.evidence?.diagnostics?.customHosts[31]?.tag,'public-widget-31');
});
test('Hyatt frame diagnostics expose finite reason and safe origin only, preserving publicFrames',()=>{
 const hidden=el('iframe',{src:'https://hidden.example/search'});hidden.shown=false;
 const result=invoke([
  hidden,el('div',{id:'account'},el('iframe',{src:'https://private.example/search'})),
  el('iframe',{src:'https://booking.example/public?email=person@example.com#PRIVATE_SYNTHETIC_VALUE'}),
  el('iframe',{src:'http://booking.example/public'}),el('iframe',{src:'/account/private'}),
  el('iframe',{src:'/reservations/search?sessionToken=PRIVATE_SYNTHETIC_VALUE'}),el('iframe',{srcdoc:'PRIVATE_SYNTHETIC_VALUE'}),el('iframe'),
 ],{provider:'hyatt'});
 assert.deepEqual(result.evidence?.diagnostics?.frames,[
  {reason:'hidden',origin:null},{reason:'private-context',origin:null},{reason:'foreign-origin',origin:'https://booking.example'},
  {reason:'path-rejected',origin:null},{reason:'path-rejected',origin:null},{reason:'public',origin:'https://www.hyatt.com'},
  {reason:'public',origin:null},{reason:'public',origin:null},
 ]);
 assert.deepEqual(result.evidence?.publicFrames,[
  {kind:'hyatt-src',path:'/reservations/search',id:null,title:null,visible:true},
  {kind:'srcdoc',path:null,id:null,title:null,visible:true},{kind:'blank',path:null,id:null,title:null,visible:true},
 ]);
 assert.ok(validDiscoveryEvidence(result.evidence,'hyatt'));
 assert.doesNotMatch(JSON.stringify(result.evidence?.diagnostics),/\/search|\/account|query|email|sessionToken|PRIVATE_SYNTHETIC_VALUE/);
});
test('frame diagnostics neither read hidden/private declarations nor leak malformed origins',()=>{
 for(const condition of ['hidden','account']){
  const frame=el('iframe',{src:'https://secret.example/private',title:'private'});
  if(condition==='hidden')frame.shown=false;
  const original=frame.getAttribute.bind(frame);frame.getAttribute=(name:string)=>{assert.ok(!['src','title'].includes(name));return original(name);};
  assert.equal(invoke([condition==='account'?el('div',{id:'account'},frame):frame],{provider:'hyatt'}).state,'ready');
 }
 const declarations=['https://person:secret@www.hyatt.com/public','javascript:alert(1)','data:text/html,secret','https://765432109.example/public','https://account.example/public','https://example.com/account/private','http://www.hyatt.com/public','not a valid url'];
 const result=invoke(declarations.map(src=>el('iframe',{src})),{provider:'hyatt'});
 assert.ok(result.evidence?.diagnostics?.frames.every(frame=>frame.reason==='path-rejected'&&frame.origin===null));
 const capped=invoke(Array.from({length:11},()=>el('iframe',{src:'https://booking.example/public'})),{provider:'hyatt'});
 assert.equal(capped.evidence?.diagnostics?.frames.length,8);assert.equal(capped.evidence?.layout?.frames,11);
});
test('supplemental diagnostics evict before primary records and never appear for legacy discovery',()=>{
 const controls=Array.from({length:40},()=>el('input',{type:'search',name:'x'.repeat(128),id:'x'.repeat(128),role:'x'.repeat(128),'data-testid':'x'.repeat(128),'aria-label':'中'.repeat(128)}));
 const result=invoke([...controls,...Array.from({length:32},()=>el('public-widget')),el('iframe')],{provider:'hyatt'});
 assert.equal(result.evidence?.diagnostics,undefined);assert.ok(result.evidence!.controls.length>0);
 assert.ok(new TextEncoder().encode(JSON.stringify(result.evidence)).byteLength<=23*1024);
 for(const options of [{provider:'marriott' as const,legacy:true},{provider:'hyatt' as const,legacy:true}])assert.equal(invoke([el('public-widget'),el('iframe')],options).evidence?.diagnostics,undefined);
});

function realDom(html:string,prepare?:(window:InstanceType<typeof JSDOM>['window'])=>void,provider:'marriott'|'hyatt'='hyatt'){
 const dom=new JSDOM(html,{url:origins[provider]+'/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 // Supply geometry only. Real DOM, form associations, shadow boundaries and CSS
 // remain intact; the exact production-built function gets no lexical helpers.
 Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});
 Object.defineProperty(w.document,'readyState',{value:'complete'});Object.defineProperty(w,'TextEncoder',{value:TextEncoder});
 Object.defineProperty(w.HTMLInputElement.prototype,'value',{get(){throw Error('No values');}});
 prepare?.(w);
 try{
  const result=copy(vm.runInContext('('+source+')('+JSON.stringify(provider)+')',dom.getInternalVMContext()) as HotelEntryPageResult);
  assert.equal(result.state,'ready');assert.ok(validHotelEntryPageResult(result,provider));return result;
 }finally{dom.window.close();}
}
test('production-serialized real DOM diagnostics observe CSS and auth exclusion with no component getter',()=>{
 const result=realDom('<hotel-search><button>Find hotels</button></hotel-search><div style="display:none"><hidden-widget><input aria-label="Destination"></hidden-widget><iframe src="https://hidden.example/public"></iframe></div><form id="account"><private-widget><button>Search</button></private-widget></form><button>Member benefits</button>',w=>{
  const host=w.document.querySelector('hotel-search')!;
  host.attachShadow({mode:'open'}).innerHTML='<input aria-label="Destination"><div role="combobox" aria-label="Location"></div>';
  Object.defineProperty(host,'value',{get(){throw Error('No custom state');}});
 });
 assert.deepEqual(result.evidence?.diagnostics,{
  omittedControls:{hidden:1,privateType:0,authContext:1,labelExcluded:1},
  customHosts:[{tag:'hotel-search',openShadow:true,nativeControls:2,genericControls:1}],
  frames:[{reason:'hidden',origin:null}],
 });
});
test('production-serialized real DOM frame diagnostics handle public relative origins and form ownership',()=>{
 const result=realDom('<base href="https://www.hyatt.com/en-US/"><iframe src="booking?private=secret#fragment"></iframe><iframe src="https://booking.example/search?secret=private"></iframe><form id="login"><input type="password"></form><button form="login">Search</button>');
 assert.deepEqual(result.evidence?.diagnostics?.frames,[{reason:'public',origin:'https://www.hyatt.com'},{reason:'foreign-origin',origin:'https://booking.example'}]);
 assert.equal(result.evidence?.publicFrames?.[0]?.path,'/en-US/booking');
 assert.deepEqual(result.evidence?.diagnostics?.omittedControls,{hidden:0,privateType:1,authContext:1,labelExcluded:0});
 assert.doesNotMatch(JSON.stringify(result),/secret|fragment/);
});

test('production-serialized diagnostics include display:contents hosts only with public visible descendants',()=>{
 const result=realDom('<search-contents style="display:contents"><input aria-label="Destination"></search-contents><empty-contents style="display:contents"></empty-contents><private-contents style="display:contents"><form id="account"><button>Search</button></form></private-contents><div style="display:none"><hidden-contents style="display:contents"><button>Find hotels</button></hidden-contents></div>',w=>{
  for(const host of w.document.querySelectorAll('search-contents,empty-contents,private-contents,hidden-contents'))Object.defineProperty(host,'getClientRects',{value:()=>[]});
 });
 assert.deepEqual(result.evidence?.diagnostics?.customHosts,[{tag:'search-contents',openShadow:false,nativeControls:1,genericControls:0}]);
 assert.deepEqual(result.evidence?.controls.map(control=>control.label),['Destination']);
});


test('Marriott serializes public leaf prose and the document title without broad text or attributes',()=>{
 const title=el('title',{},'Service temporarily unavailable');title.shown=false;
 const root=el('html',{},el('head',{},title,el('title',{},'Second unused title')),el('body',{},
  el('h1',{},'Unable to load this page'),el('p',{},'Please try again later.'),el('div',{role:'status'},'Loading hotel search'),
  el('section',{role:'alert'},'This service is temporarily unavailable.'),el('span',{},'Reference code: ABC'),
  el('p',{},'Please try again later.'),el('div',{},'Please try again later.'),
  el('p',{'aria-label':'Never substitute an attribute'},' '),el('div',{title:'Never read title attributes'}),
  el('h2',{},'Compound ',el('strong',{},'heading')),el('p',{},'Compound ',el('span',{},'Visible child')),
  el('div',{},'Container text ',el('b',{},'must not concatenate')),el('title',{},'Body title is not document metadata')));
 const result=invoke([],{root});
 assert.deepEqual(result.evidence?.pageText,[
  {kind:'title',text:'Service temporarily unavailable'},{kind:'heading',text:'Unable to load this page'},
  {kind:'leaf',text:'Please try again later.'},{kind:'status',text:'Loading hotel search'},
  {kind:'status',text:'This service is temporarily unavailable.'},{kind:'leaf',text:'Reference code: ABC'},
  {kind:'leaf',text:'Visible child'},
 ]);
 assert.ok(validHotelEntryPageResult(result,'marriott'));assert.equal(result.state,'ready','generic error prose is not an inferred refusal');
 assert.deepEqual(result.evidence?.diagnostics?.customHosts,[]);
 assert.equal(invoke([el('p',{},'Public prose')],{provider:'hyatt'}).evidence?.pageText,undefined);
 for(const state of ['Access Denied','Verify you are a human','Too many requests'])assert.equal(invoke([el('h1',{},state)]).evidence,null,'existing explicit refusal has priority');
});

test('Marriott prose applies hidden, auth, history, footer and secret guards before text export',()=>{
 const neverText=()=>{const node=new FixtureNode(3);Object.defineProperty(node,'nodeValue',{get(){throw Error('Excluded text must not be read');}});return node;};
 const privateRoots=[
  el('div',{id:'account'},el('p',{},neverText())),el('div',{class:'recent-searches'},el('p',{},neverText())),
  el('div',{'data-testid':'history'},el('p',{},neverText())),el('saved-trips',{},el('p',{},neverText())),
  el('footer',{},el('p',{},neverText())),el('form',{},el('p',{},neverText()),el('input',{type:'password'})),
  el('div',{id:'x'.repeat(513)},el('p',{},neverText())),el('div',{id:'apiKey=private'},el('p',{},neverText())),
  el('div',{hidden:''},el('p',{},neverText())),el('div',{'aria-hidden':'true'},el('p',{},neverText())),
  el('button',{'aria-label':'Preferences'},el('span',{},neverText())),
  ...['','true','plaintext-only','x'.repeat(4096)].map(contenteditable=>el('div',{contenteditable},el('span',{},neverText()))),
  ...['textbox','searchbox','combobox','listbox','option','spinbutton','slider'].map(role=>el('div',{role},el('span',{},neverText()))),
  ...['script','style','template','noscript','textarea','iframe'].map(tag=>el(tag,{role:'status'},neverText())),
 ];
 const hidden=el('p',{},neverText());hidden.opacity='0';privateRoots.push(hidden);
 const privateValues=['person@example.com','765432109','eyJabcdefghijklmno0123456789','Bearer private',
  'token=private','secret: private','API key: private','access token private','apiKey=private','authorization: private','sessionToken private',
  'My account','Your recent search was Miami','Saved trips','Booking history','Member profile','Payment receipt',
  '<b>raw markup</b>','See https://example.com/private'];
 const result=invoke([...privateRoots,...privateValues.map(text=>el('p',{},text)),el('p',{contenteditable:'false'},'Public retry instructions')]);
 assert.equal(result.state,'ready');assert.deepEqual(result.evidence?.pageText,[{kind:'leaf',text:'Public retry instructions'}]);
 assert.ok(validHotelEntryPageResult(result,'marriott'));
});

test('Marriott prose retains complete deduplicated rows within both row and UTF8 byte caps',()=>{
 const result=invoke([
  el('p',{},'x'.repeat(161)),el('p',{},' '.repeat(513)),el('p',{},'x'.repeat(512)),el('p',{},'  '),
  el('p',{},...Array.from({length:97},()=>'')),
  ...Array.from({length:20},(_,i)=>el('p',{},'Public text '+i)),el('h1',{},'Public text 0'),
 ]);
 assert.equal(result.evidence?.pageText?.length,12);
 assert.deepEqual(result.evidence?.pageText?.map(row=>row.text),Array.from({length:12},(_,i)=>'Public text '+i));
 const multibyte=invoke([...Array.from({length:10},(_,i)=>el('p',{},'中'.repeat(159)+i)),el('p',{},'Small later row')]);
 assert.equal(multibyte.evidence?.pageText?.length,4);
 assert.ok(Buffer.byteLength(JSON.stringify(multibyte.evidence?.pageText))<=2048);
 assert.ok(Buffer.byteLength(JSON.stringify([...multibyte.evidence!.pageText!,{kind:'leaf',text:'中'.repeat(159)+'4'}]))>2048);
 assert.ok(multibyte.evidence?.pageText?.every(row=>row.text.length===160),'complete rows are never truncated');
 const kinds=invoke([el('p',{},'Same text'),el('h1',{},'Same text'),el('p',{role:'status'},'Same text'),el('p',{},'Same text')]);
 assert.deepEqual(kinds.evidence?.pageText?.map(row=>row.kind),['leaf','heading','status']);
 assert.ok(validHotelEntryPageResult(multibyte,'marriott'));
 const crowded=invoke([...Array.from({length:40},(_,i)=>largeControl(i,true)),...Array.from({length:12},(_,i)=>el('p',{},'Public error '+i))]);
 assert.equal(crowded.evidence?.pageText,undefined);assert.equal(crowded.evidence?.diagnostics,undefined);
 assert.ok(crowded.evidence!.controls.length>0);assert.ok(Buffer.byteLength(JSON.stringify(crowded.evidence))<=23*1024);
});

test('Marriott frames expose only capped declared origins after visibility and private context gates',()=>{
 const hidden=el('iframe',{src:'https://hidden.example/private'});hidden.shown=false;
 const privateFrame=el('iframe',{src:'https://private.example/private',title:'Never read frame title'});
 for(const frame of [hidden,privateFrame]){
  const original=frame.getAttribute.bind(frame);frame.getAttribute=(name:string)=>{assert.ok(!['src','title'].includes(name));return original(name);};
 }
 const publicFrame=el('iframe',{src:'/booking?token=PRIVATE_SYNTHETIC_VALUE#PRIVATE_SYNTHETIC_VALUE',title:'Never read frame title'});
 const original=publicFrame.getAttribute.bind(publicFrame);publicFrame.getAttribute=(name:string)=>{assert.notEqual(name,'title');return original(name);};
 const capped=invoke([hidden,el('div',{class:'saved-trips'},privateFrame),publicFrame,
  el('iframe',{src:'https://booking.example/search?private=secret#fragment'}),el('iframe',{src:'/later'}),el('public-widget')]);
 assert.deepEqual(capped.evidence?.diagnostics?.frames,[{reason:'hidden',origin:null},{reason:'private-context',origin:null},
  {reason:'public',origin:'https://www.marriott.com'},{reason:'foreign-origin',origin:'https://booking.example'}]);
 assert.deepEqual(capped.evidence?.diagnostics?.customHosts,[]);assert.equal(capped.evidence?.layout?.frames,5);
 assert.equal(capped.evidence?.publicFrames,undefined);assert.ok(validHotelEntryPageResult(capped,'marriott'));
 const blanks=invoke([el('iframe'),el('iframe',{src:''}),el('iframe',{src:'about:blank'}),el('iframe',{srcdoc:secret,src:'https://foreign.example/private'})]);
 assert.deepEqual(blanks.evidence?.diagnostics?.frames,Array.from({length:4},()=>({reason:'public',origin:null})));
 for(const src of ['http://www.marriott.com/booking','https://person:secret@www.marriott.com/booking','data:text/html,private','javascript:alert(1)',
  'https://account.example/booking','https://765432109.example/booking','/account/private','/booking?'+('x'.repeat(2048))]){
  assert.deepEqual(invoke([el('iframe',{src})]).evidence?.diagnostics?.frames,[{reason:'path-rejected',origin:null}],src);
 }
});

test('production-serialized Marriott real DOM reads only public leaves and the actual title element',()=>{
 const result=realDom('<!doctype html><html><head><title>Service unavailable</title></head><body><h1>Unable to load <strong>search</strong></h1><div>Outer text<p>Try again later.</p></div><p role="status">Loading search</p><div hidden><p>Hidden text</p></div><div class="recent-searches"><span>Miami</span></div><form><p>Private form text</p><input type="password"></form><iframe src="https://booking.example/search?secret=private"></iframe><span>Public support instructions</span></body></html>',w=>{
  Object.defineProperty(w.document,'title',{get(){throw Error('Read the title element, never document.title');}});
  Object.defineProperty(w.Element.prototype,'textContent',{get(){throw Error('No subtree text reads');}});
  Object.defineProperty(w.Element.prototype,'innerHTML',{get(){throw Error('No HTML reads');}});
  // The fixture-DOM tests trap contentDocument/contentWindow. JSDOM's own
  // getComputedStyle reads contentDocument while matching :focus, unlike Chrome.
  for(const frame of w.document.querySelectorAll('iframe'))Object.defineProperty(frame,'srcdoc',{get(){throw Error('No frame contents');}});
 },'marriott');
 assert.deepEqual(result.evidence?.pageText,[{kind:'title',text:'Service unavailable'},{kind:'leaf',text:'Try again later.'},
  {kind:'status',text:'Loading search'},{kind:'leaf',text:'Public support instructions'}]);
 assert.deepEqual(result.evidence?.diagnostics?.frames,[{reason:'foreign-origin',origin:'https://booking.example'}]);
 assert.equal(result.evidence?.publicFrames,undefined);
});


test('production-serialized Marriott context keeps public numeric IDs and form URLs while excluding private markers',()=>{
 const result=realDom('<div id="123456789"><p>Public error paragraph</p><iframe src="/public"></iframe></div><form action="https://www.marriott.com/search/"><p>Search is temporarily unavailable.</p><iframe src="/booking"></iframe></form><form action="https://www.marriott.com/search/?apiKey=private"><p>Secret action text</p><iframe src="/secret"></iframe></form><form action="https://www.marriott.com/login/"><p>Private authentication text</p></form><div id="sessionToken-private"><p>Private token text</p></div><div class="recent-searches"><p>Private history text</p></div><div id="account-details"><p>Private account text</p></div>',undefined,'marriott');
 assert.deepEqual(result.evidence?.pageText,[{kind:'leaf',text:'Public error paragraph'},{kind:'leaf',text:'Search is temporarily unavailable.'}]);
 assert.deepEqual(result.evidence?.diagnostics?.frames,[{reason:'public',origin:'https://www.marriott.com'},
  {reason:'public',origin:'https://www.marriott.com'},{reason:'private-context',origin:null}]);
});


test('document identity validator rejects mixed, coerced and undeclared metadata',()=>{
 const evidence=invoke([]).evidence!,composition=evidence.composition!;
 const document={pathClass:'homepage',navigationType:'navigate',redirectCount:0,responseStatus:200,transfer:'zero'};
 const valid=(value:unknown)=>validDiscoveryEvidence({...evidence,composition:{...composition,document:value}},'marriott');
 assert.ok(valid(document));
 for(const bad of [undefined,null,[],{...document,extra:true},{...document,pathClass:['homepage']},{...document,navigationType:['navigate']},{...document,transfer:['zero']},{...document,navigationType:null},{...document,redirectCount:21},{...document,responseStatus:600},{...document,responseStatus:0},{...document,redirectCount:1.5}])assert.equal(valid(bad),false);
 for(const key of Object.keys(document)){const bad:Record<string,unknown>={...document};delete bad[key];assert.equal(valid(bad),false);}
});


test('composition enums reject single-element arrays',()=>{
 const evidence=invoke([]).evidence!,composition=evidence.composition!;
 for(const invalid of [{...composition,titleClass:['none']},{...composition,bodyTextLengthClass:['short']},{...composition,bootstrap:{...composition.bootstrap,resourceTiming:['unavailable']}}])assert.equal(validDiscoveryEvidence({...evidence,composition:invalid},'marriott'),false);
});
