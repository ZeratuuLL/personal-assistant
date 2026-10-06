import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {ihgSignOutPage,validIhgSignOutPageResult,type IhgSignOutPageMode} from '../src/hotel/ihg-prepare-page.js';
import {ihgHomeURL} from '../src/hotel/ihg-account-page.js';
import {ihgStructureToken,validIhgSignOutStructure} from '../src/hotel/ihg-prepare-protocol.js';

// Synthetic documents only; the page function runs with JSDOM globals installed.
// Every click is recorded by its synthetic `data-k` marker. `setup` installs the
// synthetic site's own menu behaviour.
async function page(html:string,mode:IhgSignOutPageMode,options:{href?:string;url?:string;setup?:(document:Document)=>void;structure?:boolean}={}){
 const dom=new JSDOM(html,{url:options.url??ihgHomeURL}),window=dom.window,clicked:string[]=[];
 // No layout in JSDOM: no rects inside [hidden], an inline display:none container
 // or the non-summary content of a closed <details>.
 window.HTMLElement.prototype.getClientRects=function(){
  const details=this.closest('details:not([open])'),summary=details?[...details.children].find(child=>child.matches('summary')):undefined;
  return this.closest('[hidden],[style*="display:none"]')||details&&!summary?.contains(this)?[]:[{}] as any;
 };
 window.document.addEventListener('click',event=>{clicked.push((event.target as Element).getAttribute('data-k')??'?');},true);
 // JSDOM has no layout-based innerText: render only text outside the same hidden containers.
 Object.defineProperty(window.HTMLElement.prototype,'innerText',{configurable:true,get(){
  const walker=window.document.createTreeWalker(this,window.NodeFilter.SHOW_TEXT),parts:string[]=[];
  for(let node=walker.nextNode();node;node=walker.nextNode())if(!(node.parentElement?.closest('[hidden],[style*="display:none"]')))parts.push(node.textContent??'');
  return parts.join(' ');
 }});
 options.setup?.(window.document);
 const before=new Map<string,PropertyDescriptor|undefined>();
 for(const [key,value] of Object.entries({window,HTMLElement:window.HTMLElement,document:window.document,location:window.location,getComputedStyle:window.getComputedStyle.bind(window)})){
  before.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 }
 // v3: only inspect mode's inspected result carries a topology; the rest of the
 // classification is compared without it.
 // v4: `structure` is a key only when requested.
 try{const structure=options.structure===true,full=await (structure?ihgSignOutPage(options.href??ihgHomeURL,mode,true):ihgSignOutPage(options.href??ihgHomeURL,mode));assert.equal(validIhgSignOutPageResult(full,mode,structure),true,JSON.stringify(full));
  assert.equal(full.topology!==null,mode==='inspect'&&full.state==='inspected',JSON.stringify(full));assert.equal(Object.hasOwn(full,'structure'),structure);
  const {topology,structure:observed,...result}=full;return {result,topology,structure:observed,clicks:clicked.length,clicked};}
 finally{for(const [key,value] of before){if(value)Object.defineProperty(globalThis,key,value);else delete (globalThis as any)[key];}window.close();}
}
const modes=['inspect','expand','click'] as const;
const inspected=(control:string,menu='none',hiddenReason:string|null=null)=>({state:'inspected',control,menu,hiddenReason});

test('the page function serializes alone',()=>{
 const built=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/ihg-prepare-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'probe',logLevel:'silent'}),context=vm.createContext({});
 vm.runInContext(built.outputFiles[0]!.text,context);assert.doesNotMatch(vm.runInContext('probe.ihgSignOutPage.toString()',context) as string,/__name|__async|probe\.|import/);
});

test('exactly one eligible visible control is classified, clicked once only in click mode, and expand never clicks it',async()=>{
 for(const html of ['<nav><a href="/hotels/us/en/reservation#out">Sign out</a></nav>','<button type="button">Log Out</button>','<div role="button" aria-label="Sign out">  Sign   out </div>','<a href="#"><span role="button">Sign out</span></a>','<button>Sign out</button><button>Sign out of all devices</button>','<base target="_blank"><a href="/x" target="_self">Sign out</a>','<span role="link" title="Sign out">Sign out</span>',
  // A hidden unsafe duplicate does not outweigh the visible eligible control.
  '<button>Sign out</button><div hidden><button aria-label="Account">Sign out</button></div>']){
  for(const mode of ['inspect','expand'] as const){const read=await page(html,mode);assert.deepEqual(read.result,inspected('one'),html);assert.equal(read.clicks,0,html);}
 }
 const click=await page('<button type="button" data-k="out">Sign out</button><button>Sign out of all devices</button>','click');
 assert.deepEqual(click.result,{state:'clicked',control:'one',menu:'none',hiddenReason:null});assert.deepEqual(click.clicked,['out']);
});

test('conflicting, broader, disabled, off-site or retargeted controls are unsafe and never clicked',async()=>{
 const cases=[
  '<button aria-label="Sign out of all devices">Sign out</button>','<button><span aria-label="Sign out all devices">Sign out</span></button>','<a>Sign out</a>','<button aria-label="Account">Sign out</button>','<button title="Sign out everywhere">Sign out</button>',
  '<span id="l">Sign out</span><button aria-labelledby="l">Sign out</button>','<button disabled>Sign out</button>','<button aria-disabled="true">Sign out</button>','<form><button>Sign out</button></form>',
  '<a href="https://example.com/out">Sign out</a>','<a href="http://www.ihg.com/out">Sign out</a>','<a href="https://user@www.ihg.com/out">Sign out</a>','<a href="javascript:void(0)">Sign out</a>',
  '<a href="/out" target="_blank">Sign out</a>','<base target="_blank"><a href="/out">Sign out</a>','<a href="/out" download>Sign out</a>',
  // v7: the no-op href is allowed only on IHG's hooked anchor inside a visible header.
  '<a class="login-signout" href="javascript:void(0)">Sign out</a>','<main><a class="login-signout" href="javascript:void(0)">Sign out</a></main>',
  '<header><a href="javascript:void(0)">Sign out</a></header>','<header><a class="logIn-link logOut" href="javascript:void(0)">Sign out</a></header>',
  '<header><a class="login-signout" href="javascript:">Sign out</a></header>','<header><a class="login-signout" href="javascript:void(1)">Sign out</a></header>',
  '<header><a class="login-signout" href="javascript:logout()">Sign out</a></header>','<header><a class="login-signout" href="javascript:void(0);alert(1)">Sign out</a></header>',
  '<header><a class="login-signout" href="javascript:void(0)" target="_blank">Sign out</a></header>','<base target="_blank"><header><a class="login-signout" href="javascript:void(0)">Sign out</a></header>',
  '<header><a class="login-signout" href="javascript:void(0)" download>Sign out</a></header>','<header><form><a class="login-signout" href="javascript:void(0)">Sign out</a></form></header>',
  '<header><a class="login-signout" href="javascript:void(0)" title="Sign out of all devices">Sign out</a></header>','<header><a class="login-signout" href="javascript:void(0)" aria-disabled="true">Sign out</a></header>',
  // Exact wording outside any control is not a control.
  '<ul><li><span>Sign out</span></li></ul>',
  // A visible unsafe match outweighs an eligible one.
  '<button>Sign out</button><button aria-label="Account">Sign out</button>',
 ];
 for(const html of cases)for(const mode of modes){
  const {result,clicks}=await page(html,mode);assert.deepEqual(result,inspected('unsafe'),html);assert.equal(clicks,0,html);
 }
});

test('multiple, hidden-only and absent controls are classified with a finite hidden reason and without a click',async()=>{
 for(const [html,control,hiddenReason] of [['<button>Sign out</button><a href="/x">Log out</a>','many',null],['<div hidden><button>Sign out</button></div>','hidden-only','hidden-attr'],['<button style="display:none">Sign out</button>','hidden-only','style'],['<div aria-hidden="true"><a href="/x">Sign out</a></div>','hidden-only','aria-hidden'],
  // An overlay that makes the page inert is not a closed menu.
  ['<main inert><button>Sign out</button></main><div role="dialog"><button>Accept</button></div>','hidden-only','inert'],
  ['<button>Sign in</button><a>Sign out now</a>','none',null],['<main></main>','none',null]] as const){
  for(const mode of modes){const {result,clicks}=await page(html,mode);assert.deepEqual(result,inspected(control,'none',hiddenReason),html);assert.equal(clicks,0,html);}
 }
});

// The synthetic site opens its menu itself when the expander is clicked.
const menu=(expander:string,extra='')=>`<header>${expander}<ul id="m" role="menu" aria-labelledby="b" hidden><li><button data-k="out">Sign out</button></li></ul>${extra}</header>`;
const opens=(delay=0)=>(document:Document)=>{document.getElementById('b')?.addEventListener('click',()=>setTimeout(()=>{document.getElementById('m')!.hidden=false;document.getElementById('b')!.setAttribute('aria-expanded','true');},delay));};
test('a linked hidden menu is reported zero-click and expand opens it once without clicking sign-out',async()=>{
 const linked=[menu('<button id="b" data-k="menu" aria-expanded="false" aria-controls="m">Account</button>'),menu('<button id="b" data-k="menu" aria-expanded="false">Account</button>'),
  // A hidden mobile copy and its hidden toggle do not make the visible desktop menu ambiguous.
  menu('<button id="b" data-k="menu" aria-expanded="false" aria-controls="m">Account</button>','<div hidden><button aria-expanded="false" aria-controls="n">Menu</button><div id="n"><button>Sign out</button></div></div>')];
 for(const html of linked){
  for(const mode of ['inspect','click'] as const){const read=await page(html,mode,{setup:opens()});assert.deepEqual(read.result,inspected('hidden-only','one','hidden-attr'),html);assert.equal(read.clicks,0,html);}
  const expand=await page(html,'expand',{setup:opens(150)});
  assert.deepEqual(expand.result,{state:'expanded',control:'one',menu:'one',hiddenReason:null},html);assert.deepEqual(expand.clicked,['menu'],'the expander once, never sign-out');
 }
 const disclosure='<details><summary data-k="menu">Account</summary><button data-k="out">Sign out</button></details>';
 for(const mode of ['inspect','click'] as const){const read=await page(disclosure,mode);assert.deepEqual(read.result,inspected('hidden-only','one','no-rects'));assert.equal(read.clicks,0);}
 const details=await page(disclosure,'expand',{setup:document=>{const summary=document.querySelector('summary')!;summary.addEventListener('click',event=>{event.preventDefault();(summary.parentElement as HTMLDetailsElement).open=true;});}});
 assert.deepEqual(details.result,{state:'expanded',control:'one',menu:'one',hiddenReason:null});assert.deepEqual(details.clicked,['menu']);
 // A menu that never shows exactly one control is reported after the bounded wait, still without a sign-out click.
 const closed=await page(menu('<button id="b" data-k="menu" aria-expanded="false" aria-controls="m">Account</button>'),'expand');
 assert.deepEqual(closed.result,{state:'expanded',control:'hidden-only',menu:'one',hiddenReason:'hidden-attr'});assert.deepEqual(closed.clicked,['menu']);
 const two=await page(menu('<button id="b" data-k="menu" aria-expanded="false" aria-controls="m">Account</button>','<button hidden id="x">Log out</button>'),'expand',{setup:document=>{document.getElementById('b')!.addEventListener('click',()=>{document.getElementById('m')!.hidden=false;document.getElementById('x')!.hidden=false;document.getElementById('b')!.setAttribute('aria-expanded','true');});}});
 assert.equal(two.result.control,'many');assert.deepEqual(two.clicked,['menu']);
});

test('orphaned, ambiguous, unsafe or disabled expanders are never clicked',async()=>{
 for(const [html,expected] of [
  // No ARIA or <details> relationship: nothing is guessed.
  ['<button aria-expanded="false">Account</button><ul hidden><li><button>Sign out</button></li></ul>','none'],
  ['<button aria-expanded="false" aria-controls="other">Account</button><div id="other"></div><ul hidden><li><button>Sign out</button></li></ul>','none'],
  [menu('<button id="b" aria-expanded="false" aria-controls="m">Account</button>','<button aria-expanded="false" aria-controls="m">Profile</button>'),'many'],
  [menu('<a id="b" href="/account" aria-controls="m">Account</a>'),'unsafe'],
  [menu('<div id="b" role="button" aria-expanded="false" aria-controls="m">Account</div>'),'unsafe'],
  [menu('<button id="b" aria-controls="m">Account</button>'),'unsafe'],
  [menu('<button id="b" aria-expanded="true" aria-controls="m">Account</button>'),'unsafe'],
  [menu('<button id="b" disabled aria-expanded="false" aria-controls="m">Account</button>'),'unsafe'],
  [menu('<button id="b" aria-disabled="true" aria-expanded="false" aria-controls="m">Account</button>'),'unsafe'],
  [menu('<form><button id="b" aria-expanded="false" aria-controls="m">Account</button></form>'),'unsafe'],
  [menu('<button id="b" form="f" aria-expanded="false" aria-controls="m">Account</button>'),'unsafe'],
  [menu('<a href="/x"><button id="b" aria-expanded="false" aria-controls="m">Account</button></a>'),'unsafe'],
  [menu('<button id="b" aria-expanded="false" aria-controls="m">Sign out everywhere</button>'),'unsafe'],
 ] as const){
  for(const mode of modes){const {result,clicks}=await page(html,mode,{setup:opens()});assert.deepEqual(result,inspected('hidden-only',expected,'hidden-attr'),html);assert.equal(clicks,0,html);}
 }
 // A hidden control that is itself unsafe has no menu.
 const unsafeTarget='<button aria-expanded="false" aria-controls="m">Account</button><ul id="m" hidden><li><a href="https://example.com/out">Sign out</a></li></ul>';
 for(const mode of modes){const {result,clicks}=await page(unsafeTarget,mode);assert.deepEqual(result,inspected('hidden-only','none','hidden-attr'));assert.equal(clicks,0);}
});

test('a native sign-out click that throws after its effect rejects instead of reporting no click',async()=>{
 let effects=0;
 const throwing=(document:Document)=>{const prototype=document.defaultView!.HTMLElement.prototype,click=prototype.click;prototype.click=function(this:HTMLElement){click.call(this);effects++;throw Error('synthetic native failure');};};
 await assert.rejects(page('<button data-k="out">Sign out</button>','click',{setup:throwing}),(error:unknown)=>error instanceof Error&&error.message==='ihg-sign-out-outcome-unknown');
 assert.equal(effects,1);
 // A throwing expander is not a sign-out action and stays a finite site-changed reply.
 const expander=await page(menu('<button id="b" aria-expanded="false" aria-controls="m">Account</button>'),'expand',{setup:throwing});
 assert.deepEqual(expander.result,{state:'site-changed',control:null,menu:null,hiddenReason:null});assert.equal(effects,2);
});

// v3 inspect-only topology: finite and value-free, never a click or an action-path change.
const none={ariaControls:'none',ariaOwns:'none',menuLabelledby:'none',details:'none',sibling:'none'};
test('topology names the nearest hiding ancestor and an unlinked sibling toggle without clicking or guessing a menu',async()=>{
 const html='<header class="PRIVATE-class"><nav><button id="PRIVATE-id" data-k="menu" aria-expanded="false" aria-haspopup="menu">PRIVATE account name</button><div style="display:none"><ul><li><button data-k="out">Sign out</button></li></ul></div></nav></header>';
 const read=await page(html,'inspect');
 assert.deepEqual(read.result,inspected('hidden-only','none','no-rects'),'the action path still sees no linked menu');assert.equal(read.clicks,0);
 assert.deepEqual(read.topology,{eligibleHidden:'one',truncated:false,targets:[{reason:'no-rects',ancestor:{depth:'3',cause:'display-none',role:'none',header:true,nav:true},
  relations:{...none,sibling:'one'},candidate:{kind:'button',expanded:'false',haspopup:'menu',safeExpander:true}}]});
 assert.doesNotMatch(JSON.stringify(read),/PRIVATE|Sign out|account name/);
 // Expand and click are unchanged: no topology, no expander click.
 for(const mode of ['expand','click'] as const){const other=await page(html,mode);assert.equal(other.topology,null);assert.deepEqual(other.clicked,[]);}
});
test('topology reports aria-owns and aria-controls relations into the hiding container',async()=>{
 const owns=await page('<button aria-owns="p" aria-expanded="false">Account</button><div id="p" style="display:none"><button>Sign out</button></div>','inspect');
 assert.deepEqual(owns.topology?.targets[0]?.relations,{...none,ariaOwns:'one',sibling:'one'});assert.equal(owns.topology?.targets[0]?.candidate?.kind,'button');assert.equal(owns.result.menu,'none');
 const controls=await page('<div role="button" aria-controls="q" aria-expanded="true">Account</div><section><div id="q" role="menu" style="display:none"><a href="/out">Sign out</a></div></section>','inspect');
 assert.deepEqual(controls.topology?.targets[0]?.ancestor,{depth:'1',cause:'display-none',role:'menu',header:false,nav:false});
 assert.deepEqual(controls.topology?.targets[0]?.candidate,{kind:'role-button',expanded:'true',haspopup:'absent',safeExpander:false});
 // Two different related toggles: counted, no single candidate.
 const two=await page('<button aria-controls="r">A</button><button aria-controls="r">B</button><div id="r" style="display:none"><button>Sign out</button></div>','inspect');
 assert.equal(two.topology?.targets[0]?.relations.ariaControls,'many');assert.equal(two.topology?.targets[0]?.candidate,null);
});
test('topology distinguishes an unrelated hidden copy, no hiding ancestor, and bounded counts',async()=>{
 const mobile=await page('<main><nav style="display:none"><button>Sign out</button></nav></main>','inspect');
 assert.deepEqual(mobile.topology?.targets[0],{reason:'no-rects',ancestor:{depth:'1',cause:'display-none',role:'navigation',header:false,nav:true},relations:none,candidate:null});
 const own=await page('<button style="display:none">Sign out</button>','inspect');
 assert.deepEqual(own.topology?.targets[0],{reason:'style',ancestor:{depth:'beyond',cause:'none-found',role:'none',header:false,nav:false},relations:none,candidate:null});
 const many=await page('<div hidden><button>Sign out</button></div><div hidden><button>Log out</button></div><div hidden><button>Sign out</button></div>','inspect');
 assert.equal(many.topology?.eligibleHidden,'many');assert.equal(many.topology?.targets.length,2);assert.equal(many.topology?.truncated,true);
 // Unsafe and plain-text matches are not eligible targets.
 const unsafe=await page('<div hidden><button aria-label="Account">Sign out</button><span>Sign out</span></div>','inspect');
 assert.deepEqual(unsafe.topology,{eligibleHidden:'none',truncated:false,targets:[]});assert.equal(unsafe.result.control,'hidden-only');
 const visible=await page('<button>Sign out</button>','inspect');assert.deepEqual(visible.topology,{eligibleHidden:'none',truncated:false,targets:[]});
});
test('the topology validator is closed and consistent',()=>{
 const target={reason:'no-rects',ancestor:{depth:'2',cause:'display-none',role:'none',header:false,nav:false},relations:none,candidate:null};
 const good={state:'inspected',control:'hidden-only',menu:'none',hiddenReason:'no-rects',topology:{eligibleHidden:'one',truncated:false,targets:[target]}};
 assert.equal(validIhgSignOutPageResult(good,'inspect'),true);
 for(const [bad,mode] of [
  [{...good,topology:null},'inspect'],[good,'expand'],[good,'click'],[{...good,topology:{...good.topology,eligibleHidden:'many'}},'inspect'],
  [{...good,topology:{...good.topology,targets:[{...target,label:'PRIVATE'}]}},'inspect'],[{...good,topology:{...good.topology,targets:[{...target,ancestor:{...target.ancestor,depth:'7'}}]}},'inspect'],
  [{...good,topology:{...good.topology,targets:[{...target,candidate:{kind:'button',expanded:'false',haspopup:'menu',safeExpander:true}}]}},'inspect'],
  [{...good,topology:{...good.topology,targets:[{...target,ancestor:{depth:'beyond',cause:'none-found',role:'none',header:false,nav:false},relations:{...none,sibling:'one'}}]}},'inspect'],
  [{...good,topology:{...good.topology,targets:[{...target,ancestor:{...target.ancestor,depth:'beyond'}}]}},'inspect'],
  [{state:'clicked',control:'one',menu:'none',hiddenReason:null,topology:good.topology},'click'],
 ] as const)assert.equal(validIhgSignOutPageResult(bad,mode),false,JSON.stringify(bad));
});

// v4 developer structure: real fixed hooks, public vocabulary labels and
// base-only CSS evidence; never text, href, values or dynamic tokens.
const structured='<style>.site-header .acct:hover > .acct-menu{display:block} .acct:focus-within .acct-menu{visibility:visible;opacity:1} .other:hover{color:red}</style>'+
 '<header class="site-header" data-testid="global-header"><nav class="primary"><a href="/hotels/us/en/PRIVATE-path" class="logo">PRIVATE Brand Home</a></nav>'+
 '<div class="acct user-12345678" id="acct-root"><button class="acct-toggle" aria-haspopup="menu" aria-expanded="false" aria-controls="m1 PRIVATE@x.com">Account</button>'+
 '<span class="greeting">Hi PRIVATE Jane, 98765 points</span><input value="PRIVATE-value">'+
 '<div class="acct-menu" style="display:none"><ul><li><button style="display:none" class="signout-btn 3f2a9c1e-77aa">Sign out</button></li></ul></div></div></header>';
test('structure returns the hidden control chain to the header, its controls and base-only CSS evidence, without private values',async()=>{
 const read=await page(structured,'inspect',{structure:true});
 assert.equal(read.result.control,'hidden-only');assert.equal(read.clicks,0);
 const shape=read.structure!;assert.ok(shape);assert.equal(shape.target,'found');assert.equal(shape.header,'found');assert.equal(shape.chainTruncated,false);
 assert.deepEqual(shape.chain.map(node=>node.tag),['button','li','ul','div','div','header']);
 const [control,,, menu,account,header]=shape.chain;
 assert.deepEqual(control?.classes,['signout-btn']);assert.equal(control?.omitted,1,'the UUID-like class is only counted');assert.equal(control?.display,'none');
 assert.deepEqual(menu?.classes,['acct-menu']);assert.equal(menu?.display,'none');
 assert.deepEqual(account?.classes,['acct']);assert.equal(account?.id,'acct-root');assert.equal(account?.omitted,1,'the numbered user class is omitted');
 assert.equal(header?.testId,'global-header');assert.deepEqual(header?.classes,['site-header']);
 const toggle=shape.controls.find(entry=>entry.label==='account');assert.ok(toggle);
 assert.deepEqual([toggle.node.tag,toggle.node.haspopup,toggle.node.expanded,toggle.node.controls,toggle.chainAncestor],['button','menu','false',['m1'],4]);assert.equal(toggle.node.omitted,1);
 assert.ok(shape.controls.some(entry=>entry.label==='text'&&entry.node.tag==='a'),'other text becomes `text`');
 assert.deepEqual(shape.css.selectors.map(entry=>[entry.selector,entry.pseudo,entry.chainIndex,entry.match,entry.properties]),[
  ['.site-header .acct:hover > .acct-menu','hover',3,'base-only',['display']],['.acct:focus-within .acct-menu','focus-within',3,'base-only',['visibility','opacity']]]);
 assert.equal(shape.css.readable,1);assert.equal(shape.css.unreadable,0);
 assert.doesNotMatch(JSON.stringify(read),/PRIVATE|Jane|98765|12345678|3f2a9c1e|points|Brand/);
});
test('structure is inspect-only, absent unless requested, and bounded',async()=>{
 const plain=await page(structured,'inspect');assert.equal(plain.structure,undefined);
 const none=await page('<header><button>Account</button></header><main></main>','inspect',{structure:true});
 assert.equal(none.structure?.target,'none');assert.deepEqual(none.structure?.chain,[]);assert.equal(none.structure?.header,'found');assert.deepEqual(none.structure?.css.selectors,[]);
 const refused=await page('<h1>Access Denied</h1><button>Sign out</button>','inspect',{structure:true});assert.equal(refused.structure,null);
 assert.equal(validIhgSignOutPageResult({state:'inspected',control:'none',menu:'none',hiddenReason:null,topology:{eligibleHidden:'none',truncated:false,targets:[]},structure:null},'expand',true),false,'never outside inspect');
 let many='<header>';for(let index=0;index<60;index++)many+=`<a href="/x" class="nav-${index}">Menu</a>`;many+='<div style="display:none"><button>Sign out</button></div></header>';
 const bounded=await page(many,'inspect',{structure:true});assert.ok((bounded.structure?.controls.length??0)<=40&&(bounded.structure?.controls.length??0)>=30);assert.equal(bounded.structure?.controlsTruncated,true);
 assert.ok(new TextEncoder().encode(JSON.stringify(bounded.structure)).byteLength<=16384);
});
test('the structure token filter keeps fixed hooks and drops personal or dynamic shapes',()=>{
 for(const value of ['acct-menu','site-header','account-menu','nav_item','m1','btn--primary'])assert.equal(ihgStructureToken(value),true,value);
 for(const value of ['user-12345678','3f2a9c1e-77aa','a1b2c3d4e5f6a7','member7','jane@x.com','token_9','x'.repeat(65),'9lead',''])assert.equal(ihgStructureToken(value),false,value);
 const source=ihgSignOutPage.toString();assert.ok(source.includes(String.raw`\d{4,}|[0-9a-f]{8}-?[0-9a-f]{4}|(?:account|member|user|email|token|session|nonce|uid|guid)[-_]?[a-z]*\d`),'the page repeats the shared filter');
});

test('existing refusal, challenge and route pins stop before any classification or click',async()=>{
 for(const [html,state] of [['<h1>Access Denied</h1><button>Sign out</button>','access-denied'],['<iframe title="Security CAPTCHA"></iframe><button>Sign out</button>','challenge'],['<h2>Verify your identity</h2><button>Sign out</button>','challenge']] as const){
  for(const mode of modes){const {result,clicks}=await page(html,mode);assert.deepEqual(result,{state,control:null,menu:null,hiddenReason:null});assert.equal(clicks,0);}
 }
 const moved=await page('<button>Sign out</button>','click',{href:ihgHomeURL+'?other=1'});assert.deepEqual(moved.result,{state:'site-changed',control:null,menu:null,hiddenReason:null});assert.equal(moved.clicks,0);
 const offsite=await page(menu('<button id="b" aria-expanded="false" aria-controls="m">Account</button>'),'expand',{url:'https://example.com/',href:'https://example.com/'});assert.equal(offsite.result.state,'site-changed');assert.equal(offsite.clicks,0);
 for(const [bad,mode] of [[{state:'clicked',control:'many',menu:'none',hiddenReason:null},'click'],[{state:'clicked',control:'one',menu:'none',hiddenReason:null},'expand'],[{state:'expanded',control:'one',menu:'one',hiddenReason:null},'click'],[{state:'expanded',control:'one',menu:'none',hiddenReason:null},'expand'],
  [{state:'inspected',control:null,menu:'none',hiddenReason:null},'inspect'],[{state:'inspected',control:'hidden-only',menu:'none',hiddenReason:null},'inspect'],[{state:'inspected',control:'one',menu:'none',hiddenReason:'style'},'inspect'],
  [{state:'challenge',control:'one',menu:null,hiddenReason:null},'inspect'],[{state:'inspected',control:'one',menu:'none',hiddenReason:null,extra:1},'inspect']] as const)
  assert.equal(validIhgSignOutPageResult(bad,mode),false,JSON.stringify(bad));
});

// CSS selectors can themselves carry account values: omit those just like node hooks.
test('structure omits attribute-valued and identifier-bearing CSS selectors',async()=>{
 const html='<style>[data-account="PRIVATE"]:hover button{display:block}.user-1234:hover button{display:block}</style><header data-account="PRIVATE" class="user-1234"><button style="display:none">Sign out</button></header>';
 const read=await page(html,'inspect',{structure:true});
 assert.deepEqual(read.structure?.css.selectors,[]);
 assert.equal(read.structure?.css.truncated,true);
 assert.doesNotMatch(JSON.stringify(read.structure),/PRIVATE|user-1234/);
});

// v2: the account reader's own matches anywhere, so a reader conflict is located.
test('exactControls locate every account-reader Sign In and sign-out, with landmarks and no page text',async()=>{
 const html='<header class="site-header"><nav><a href="/x" class="signout" data-k="out">Sign out</a></nav><nav hidden><a data-k="mobile">Sign Out</a></nav></header>'+
  '<div role="dialog" aria-modal="true" class="gigya-modal"><form><input value="PRIVATE"><button class="login-submit" data-k="submit">Sign in</button></form></div>'+
  '<main><span class="greeting">Hi PRIVATE Jane</span><p><span>Log out</span></p></main><footer><a aria-label="Sign In / Join for free" data-k="join">PRIVATE label text</a></footer>';
 const read=await page(html,'inspect',{structure:true}),exact=read.structure!.exactControls;
 assert.equal(read.clicks,0);assert.equal(read.structure!.version,6);assert.equal(read.structure!.exactTruncated,false);
 assert.deepEqual(read.structure!.signinLabels,[],'no hooked header Sign In anchor here');
 // v3: only sign-out entries carry the scan's classification; the visible leaf is the plain-text source.
 assert.deepEqual(exact.map(entry=>[entry.classification,entry.hrefKind,entry.pageVisible]),[['eligible','relative-same-origin',true],[null,null,true],[null,null,true],['not-control',null,true]]);
 assert.equal(read.structure!.unsafeSources,'plain-text');assert.equal(read.result.control,'unsafe');
 assert.deepEqual(exact.map(entry=>[entry.label,entry.leaf,entry.inHeaderRoot,entry.landmark,entry.node.tag,entry.node.classes]),[
  ['sign out',false,true,'nav','a',['signout']],['sign in',false,false,'dialog','button',['login-submit']],['sign in',false,false,'footer','a',[]],['sign out',true,false,'main','span',[]]]);
 assert.doesNotMatch(JSON.stringify(read.structure),/PRIVATE|Jane|label text/);
 // At most eight, marked truncated, and nothing beyond the reader's own matches.
 let many='<header><button>Sign out</button></header>';for(let index=0;index<12;index++)many+=`<a class="in-${String.fromCharCode(97+index)}">Sign in</a>`;many+='<a>Sign in now</a><a>Account</a>';
 const bounded=await page(many,'inspect',{structure:true});
 assert.equal(bounded.structure!.exactControls.length,8);assert.equal(bounded.structure!.exactTruncated,true);
 assert.ok(bounded.structure!.exactControls.every(entry=>entry.label==='sign out'||entry.label==='sign in'));
});

// v3: the first failing check of the unchanged production rule, as a finite reason.
test('a sign-out entry names its classification and href category without values, and decisions are unchanged',async()=>{
 const cases=[
  // v7: IHG's hooked header anchor with an exact no-op href is eligible; nothing else is.
  ['<a class="logIn-link logOut login-signout" href="javascript:void(0)">Sign Out</a>','eligible','javascript-noop','one'],
  ['<a class="login-signout" href="javascript:;">Sign Out</a>','eligible','javascript-noop','one'],
  ['<a class="login-signout" href=" JavaScript: void ( 0 ) ; ">Sign Out</a>','eligible','javascript-noop','one'],
  ['<a class="logIn-link logOut" href="javascript:void(0)">Sign Out</a>','href-scheme','javascript-noop','unsafe'],
  ['<a class="login-signout" href="javascript:void(0)" target="_blank">Sign Out</a>','target-other','javascript-noop','unsafe'],
  ['<a class="login-signout" href="javascript:void(0)" download>Sign Out</a>','download','javascript-noop','unsafe'],
  ['<a class="login-signout" href="javascript:">Sign Out</a>','href-scheme','javascript-other','unsafe'],
  ['<a class="login-signout" href="javascript:alert(\'PRIVATE\')">Sign Out</a>','href-scheme','javascript-other','unsafe'],
  ['<a class="login-signout">Sign Out</a>','href-missing','absent','unsafe'],
  ['<a class="login-signout" href="https://[">Sign Out</a>','href-invalid','invalid','unsafe'],
  ['<a class="login-signout" href="http://www.ihg.com/PRIVATE">Sign Out</a>','href-scheme','http','unsafe'],
  ['<a class="login-signout" href="mailto:PRIVATE@x.example">Sign Out</a>','href-scheme','other-scheme','unsafe'],
  ['<a class="login-signout" href="https://other.example/PRIVATE">Sign Out</a>','href-origin','https-other-origin','unsafe'],
  ['<a class="login-signout" href="https://PRIVATE:secret@www.ihg.com/">Sign Out</a>','href-userinfo','https-same-origin','unsafe'],
  ['<a class="login-signout" href="/logout" target="_blank">Sign Out</a>','target-other','relative-same-origin','unsafe'],
  ['<a class="login-signout" href="/logout" download>Sign Out</a>','download','relative-same-origin','unsafe'],
  ['<a class="login-signout" href="/logout" title="Sign out of all devices">Sign Out</a>','name-broad','relative-same-origin','unsafe'],
  ['<a class="login-signout" href="/logout" title="PRIVATE Leave">Sign Out</a>','name-conflict','relative-same-origin','unsafe'],
  ['<a class="login-signout" href="/logout" aria-labelledby="x">Sign Out</a>','aria-labelledby','relative-same-origin','unsafe'],
  ['<a class="login-signout" href="/logout"><span aria-label="Sign out everywhere"></span>Sign Out</a>','descendant-broad','relative-same-origin','unsafe'],
  ['<form><a class="login-signout" href="/logout">Sign Out</a></form>','form-associated','relative-same-origin','unsafe'],
  ['<a class="login-signout" href="/logout" aria-disabled="true">Sign Out</a>','disabled','relative-same-origin','unsafe'],
  ['<a class="login-signout" href="#">Sign Out</a>','eligible','hash','one'],
  ['<a class="login-signout" href="https://www.ihg.com/logout">Sign Out</a>','eligible','https-same-origin','one'],
  ['<button class="login-signout">Sign out</button>','eligible',null,'one'],
 ] as const;
 for(const [inner,classification,hrefKind,control] of cases){
  const read=await page(`<header>${inner}</header>`,'inspect',{structure:true});
  const entry=read.structure!.exactControls.find(item=>item.label==='sign out'&&!item.leaf);
  assert.ok(entry,inner);assert.deepEqual([entry.classification,entry.hrefKind,entry.pageVisible],[classification,hrefKind,true],inner);
  // The page's decision is exactly the old one: eligible is `one`, any reason is `unsafe`.
  assert.equal(read.result.control,control,inner);assert.equal(read.structure!.unsafeSources,control==='unsafe'?'control':'none',inner);
  assert.equal(read.clicks,0);assert.doesNotMatch(JSON.stringify(read.structure),/PRIVATE|secret|alert|logout|other\.example/,inner);
 }
});
test('v7: the observed native header sign-out is one control; click mode clicks it exactly once and nothing else',async()=>{
 const live='<header class="site-header"><nav hidden><a class="logIn-link logOut login-signout" href="javascript:void(0)" data-k="mobile">Sign Out</a></nav>'+
  '<a class="logIn-link logOut login-signout" href="javascript:void(0)" data-k="out">Sign Out</a></header><main><a data-k="body">Sign In</a></main>';
 const inspect=await page(live,'inspect');assert.deepEqual(inspect.result,inspected('one'));assert.equal(inspect.clicks,0);
 const click=await page(live,'click');assert.deepEqual(click.result,{state:'clicked',control:'one',menu:'none',hiddenReason:null});assert.deepEqual(click.clicked,['out']);
 const expand=await page(live,'expand');assert.deepEqual(expand.result,inspected('one'));assert.equal(expand.clicks,0,'expand never clicks a sign-out control');
});
// v4/v6: the label shapes of IHG's own header Sign In anchor; no wording value leaves.
test('signinLabels report only finite shapes for the visible hooked header Sign In anchor',async()=>{
 const html='<header><a class="logIn-link logIn-block login-signin" role="button" aria-label="" title="Sign in or join IHG One Rewards®">Sign In <span>/ Join</span></a>'+
  '<nav hidden><a class="login-signin">Hidden Sign In</a></nav><a class="login-signin" style="display:none">Gone</a></header>'+
  '<main><a class="login-signin">Body Sign In</a><input value="PRIVATE"></main><footer><a class="login-signin">Footer</a></footer>';
 const read=await page(html,'inspect',{structure:true});
 assert.equal(read.clicks,0);assert.equal(read.structure!.signinTruncated,false);
 assert.deepEqual(read.structure!.signinLabels,[{ariaLabel:{shape:'empty'},text:{shape:'text'},title:{shape:'text'},renderClass:'other'}]);
 // v6: no label wording at all, even ordinary public wording.
 assert.doesNotMatch(JSON.stringify(read.structure),/Sign In \/ Join|IHG One Rewards|Hidden Sign In|Gone|Body|Footer|PRIVATE|wording/);
 for(const [attributes,text,expected] of [
  ['','Sign In',{ariaLabel:{shape:'absent'},text:{shape:'text'},title:{shape:'absent'},renderClass:'sign-in'}],
  ['aria-label="   " title=""','  ',{ariaLabel:{shape:'whitespace'},text:{shape:'whitespace'},title:{shape:'empty'},renderClass:'empty'}],
  // Digits, @, URLs, other punctuation, no letters or over 80 characters are `other`.
  ['aria-label="PRIVATE 12345" title="https://www.ihg.com/PRIVATE"','PRIVATE@example.test',{ariaLabel:{shape:'other'},text:{shape:'other'},title:{shape:'other'},renderClass:'other'}],
  ['aria-label="Sign in: PRIVATE" title="/ - +"','x'.repeat(81),{ariaLabel:{shape:'other'},text:{shape:'other'},title:{shape:'other'},renderClass:'other'}],
  // The live shape: "Account Home" and stale DOM text that includes a member name.
  ['aria-label="Account Home" title="Member’s Sign-In ™"','Sign in <span hidden>Sign in PRIVATE Jane</span>',{ariaLabel:{shape:'text'},text:{shape:'text'},title:{shape:'text'},renderClass:'sign-in'}],
 ] as const){
  const one=await page(`<header><a class="login-signin" ${attributes}>${text}</a></header>`,'inspect',{structure:true});
  assert.deepEqual(one.structure!.signinLabels,[expected],attributes);assert.doesNotMatch(JSON.stringify(one.structure!.signinLabels),/PRIVATE|Jane|12345|example|https|Account Home|Member|Sign in|wording/,attributes);
 }
 // At most two, marked truncated; a role=banner root counts, an unhooked header link does not.
 const many=await page('<div role="banner"><a class="login-signin">Sign In</a><a class="login-signin">Join</a><a class="login-signin">Rewards</a><a>Sign In</a></div>','inspect',{structure:true});
 assert.equal(many.structure!.signinLabels.length,2);assert.equal(many.structure!.signinTruncated,true);
 assert.deepEqual(many.structure!.signinLabels.map(entry=>entry.renderClass),['sign-in','other']);
});
// v5: the rendered wording class, from the live shape (aria-label "Account Home",
// text "Sign in Sign in <member name>") to the cases a later reader rule may need.
test('renderClass classifies only the rendered anchor wording and never returns it',async()=>{
 for(const [inner,expected] of [
  ['<span>Sign in</span><span hidden>Sign in</span><span style="display:none">PRIVATE Jane</span>','sign-in'],
  ['<span>Sign in</span><span>Sign in</span><span hidden>PRIVATE Jane</span>','repeated-sign-in'],
  ['<span>Sign in</span><span>Sign in</span><span>PRIVATE Jane</span>','other'],
  ['<span>Sign in</span><span>Sign in</span><span>Sign in</span>','other'],
  ['<span>Sign in</span><span>Sign In</span>','repeated-sign-in'],
  ['Sign In / Join for free','sign-in'],['Sign Out','sign-out'],['<span hidden>Sign in</span>','empty'],['Welcome PRIVATE','other'],
 ] as const){
  const read=await page(`<header><a class="logIn-link logIn-block login-signin" aria-label="Account Home">${inner}</a></header>`,'inspect',{structure:true});
  const entry=read.structure!.signinLabels[0];
  assert.equal(entry?.renderClass,expected,inner);assert.deepEqual(entry?.ariaLabel,{shape:'text'});
  assert.doesNotMatch(JSON.stringify(entry?.renderClass),/PRIVATE|Jane|Welcome/,inner);assert.equal(read.clicks,0);
 }
});
test('signinLabels validate exactly: shapes only, and any old wording-carrying structure is refused',async()=>{
 const read=await page('<header><a class="login-signin">Sign In</a></header>','inspect',{structure:true}),structure=read.structure!;
 assert.equal(validIhgSignOutStructure(structure),true);
 const label=structure.signinLabels[0]!,swap=(change:Record<string,unknown>)=>({...structure,signinLabels:[{...label,...change}]});
 for(const bad of [{...structure,version:4},{...structure,version:5},swap({renderClass:'Sign in'}),swap({renderClass:undefined}),{...structure,signinTruncated:'no'},{...structure,signinLabels:[label,label,label]},
  // Any wording key, even null or ordinary public wording, is refused (structure v4/v5 shape).
  swap({text:{shape:'text',wording:'Sign In'}}),swap({text:{shape:'text',wording:null}}),swap({ariaLabel:{shape:'other',wording:null}}),swap({title:{shape:'absent',wording:null}}),
  {...structure,version:5,signinLabels:[{...label,text:{shape:'text',wording:'Sign In'}}]},
  swap({text:{shape:'PRIVATE'}}),swap({text:{}}),swap({href:{shape:'absent'}}),swap({title:{shape:'absent',value:'x'}})])
  assert.equal(validIhgSignOutStructure(bad),false,JSON.stringify(bad.signinLabels??bad).slice(0,160));
});
test('unsafe sources and scan visibility distinguish a bad control, plain text and an aria-hidden match',async()=>{
 for(const [html,sources,control] of [
  ['<header><a href="javascript:void(0)">Sign Out</a></header>','control','unsafe'],
  ['<header><a class="login-signout" href="/logout">Sign Out</a></header><main><p><span>Sign out</span></p></main>','plain-text','unsafe'],
  ['<header><a class="login-signout">Sign Out</a></header><main><p><span>Sign out</span></p></main>','both','unsafe'],
  ['<header><a class="login-signout" href="/logout">Sign Out</a><a>Sign In</a></header>','none','one'],
 ] as const){
  const read=await page(html,'inspect',{structure:true});
  assert.equal(read.structure!.unsafeSources,sources,html);assert.equal(read.result.control,control,html);
  assert.ok(read.structure!.exactControls.filter(entry=>entry.label==='sign in').every(entry=>entry.classification===null&&entry.hrefKind===null),'Sign In entries carry no classification');
 }
 // Reader-visible but excluded by the scan's stricter rule: reported, never counted.
 const hidden=await page('<header><a class="login-signout" href="/logout" aria-hidden="true">Sign Out</a></header>','inspect',{structure:true});
 const entry=hidden.structure!.exactControls.find(item=>item.label==='sign out');
 assert.deepEqual([entry?.classification,entry?.pageVisible],['eligible',false]);assert.equal(hidden.result.control,'hidden-only');assert.equal(hidden.structure!.unsafeSources,'none');
});
test('v3 exact-control diagnostics validate exactly and stay finite',async()=>{
 const read=await page('<header><a class="login-signout" href="javascript:void(0)">Sign Out</a><a class="login-signin">Sign In</a></header>','inspect',{structure:true});
 const structure=read.structure!;assert.equal(validIhgSignOutStructure(structure),true);
 const signOut=structure.exactControls.findIndex(entry=>entry.label==='sign out'),signIn=structure.exactControls.findIndex(entry=>entry.label==='sign in');
 const patch=(index:number,change:Record<string,unknown>)=>({...structure,exactControls:structure.exactControls.map((entry,at)=>at===index?{...entry,...change}:entry)});
 for(const bad of [{...structure,version:2},{...structure,unsafeSources:'PRIVATE'},patch(signOut,{classification:'PRIVATE'}),patch(signOut,{hrefKind:'javascript:void(0)'}),patch(signOut,{hrefKind:null}),patch(signOut,{classification:'not-control'}),
  patch(signIn,{classification:'eligible'}),patch(signIn,{hrefKind:'absent'}),patch(signOut,{pageVisible:'yes'}),patch(signOut,{href:'javascript:void(0)'})])
  assert.equal(validIhgSignOutStructure(bad),false,JSON.stringify(bad).slice(0,120));
});
