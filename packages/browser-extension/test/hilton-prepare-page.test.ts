import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {hiltonSignOutPage,validHiltonSignOutPageResult,type HiltonSignOutPageMode} from '../src/hotel/hilton-prepare-page.js';
import {hiltonHomeURL} from '../src/hotel/tabs.js';

// Synthetic documents only; the page function runs with JSDOM globals installed.
// Every click is recorded by its synthetic `data-k` marker; `setup` installs the
// synthetic site's own menu behaviour. JSDOM has no layout, so an element inside
// [hidden] or an inline display:none container has no rects.
async function page(html:string,mode:HiltonSignOutPageMode,options:{href?:string;url?:string;setup?:(document:Document)=>void}={}){
 const dom=new JSDOM(html,{url:options.url??hiltonHomeURL}),window=dom.window,clicked:string[]=[];
 window.HTMLElement.prototype.getClientRects=function(){return this.closest('[hidden],[style*="display:none"]')?[]:[{}] as any;};
 window.document.addEventListener('click',event=>{clicked.push((event.target as Element).getAttribute('data-k')??'?');event.preventDefault();},true);
 options.setup?.(window.document);
 const before=new Map<string,PropertyDescriptor|undefined>();
 for(const [key,value] of Object.entries({window,HTMLElement:window.HTMLElement,document:window.document,location:window.location,getComputedStyle:window.getComputedStyle.bind(window)})){
  before.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 }
 try{const result=await hiltonSignOutPage(options.href??hiltonHomeURL,mode);assert.equal(validHiltonSignOutPageResult(result,mode),true,JSON.stringify(result));return {result,clicked};}
 finally{for(const [key,value] of before){if(value)Object.defineProperty(globalThis,key,value);else delete (globalThis as any)[key];}window.close();}
}
const classified=(control:string,menu='none')=>({state:'classified',control,menu});

test('the page function serializes alone',()=>{
 const built=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/hilton-prepare-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'probe',logLevel:'silent'}),context=vm.createContext({});
 vm.runInContext(built.outputFiles[0]!.text,context);assert.doesNotMatch(vm.runInContext('probe.hiltonSignOutPage.toString()',context) as string,/__name|__async|probe\.|import/);
});

test('exactly one visible exact-name control is classified, and clicked once only in click mode',async()=>{
 for(const html of ['<header><a href="/en/hilton-honors/logout/">Sign Out</a></header>','<button type="button">Log out</button>','<div role="button" aria-label="Sign out"> Sign   out </div>','<button>Sign out</button><button>Sign out of all devices</button>']){
  for(const mode of ['inspect','expand'] as const){const read=await page(html,mode);assert.deepEqual(read.result,classified('one'),html);assert.deepEqual(read.clicked,[],html);}
 }
 const click=await page('<button type="button" data-k="out">Sign out</button>','click');
 assert.deepEqual(click.result,{state:'clicked',control:'one',menu:'none'});assert.deepEqual(click.clicked,['out']);
});

test('conflicting, labelled-by, disabled, form, off-site, retargeted or downloading controls are unsafe and never clicked',async()=>{
 for(const html of [
  '<button aria-label="Account">Sign out</button>','<span id="l">x</span><button aria-labelledby="l">Sign out</button>','<button disabled>Sign out</button>','<button aria-disabled="true">Sign out</button>',
  '<form><button>Sign out</button></form>','<a href="https://evil.example/out">Sign out</a>','<a href="https://user:pw@www.hilton.com/out">Sign out</a>','<a href="/out" target="_blank">Sign out</a>',
  '<base target="_blank"><a href="/out">Sign out</a>','<a href="/out" download>Sign out</a>','<a>Sign out</a>','<a href="javascript:void(0)">Sign out</a>']){
  for(const mode of ['inspect','expand','click'] as const){const read=await page(html.replace('Sign out','<i data-k="x">Sign out</i>'),mode);assert.deepEqual(read.result,classified('unsafe'),html+' '+mode);assert.deepEqual(read.clicked,[],html);}
 }
});

test('several, no or only hidden controls are never clicked; no heuristic menu is used',async()=>{
 assert.deepEqual((await page('<button>Sign out</button><a href="/x">Log out</a>','click')).result,classified('many'));
 assert.deepEqual((await page('<p>Sign out</p><button>Account</button>','click')).result,classified('none'));
 // A hidden control with an unlinked or open toggle, a sibling or an anchor opener: no menu.
 for(const html of [
  '<button data-k="t">Account</button><div hidden><button>Sign out</button></div>',
  '<button aria-controls="m" aria-expanded="true">Account</button><div id="m" hidden><button>Sign out</button></div>',
  '<a href="/acct" role="button" aria-controls="m" aria-expanded="false">Account</a><div id="m" hidden><button>Sign out</button></div>',
  '<button aria-controls="m other" aria-expanded="false">Account</button><div id="m" hidden><button>Sign out</button></div>']){
  const read=await page(html,'expand');assert.deepEqual(read.result,classified('hidden-only'),html);assert.deepEqual(read.clicked,[],html);
 }
 assert.deepEqual((await page('<button aria-controls="m" aria-expanded="false">A</button><button aria-controls="m" aria-expanded="false">B</button><div id="m" hidden><button>Sign out</button></div>','expand')).result,classified('hidden-only','many'));
});

test('expand opens only the one aria-controls menu once and never clicks the sign-out control',async()=>{
 const html='<button data-k="menu" aria-controls="m" aria-expanded="false">Account</button><div id="m" hidden><button data-k="out">Sign out</button></div>';
 const setup=(document:Document)=>{document.querySelector('[data-k="menu"]')!.addEventListener('click',()=>{document.getElementById('m')!.hidden=false;});};
 assert.deepEqual((await page(html,'inspect',{setup})).result,classified('hidden-only','one'));
 const opened=await page(html,'expand',{setup});assert.deepEqual(opened.result,{state:'expanded',control:'one',menu:'one'});assert.deepEqual(opened.clicked,['menu']);
 const inert=await page(html,'expand');assert.deepEqual(inert.result,{state:'expanded',control:'hidden-only',menu:'one'});assert.deepEqual(inert.clicked,['menu']);
 // Click mode never opens a menu.
 assert.deepEqual((await page(html,'click',{setup})).result,classified('hidden-only','one'));
});

test('a different origin or href is site-changed with no read or click',async()=>{
 for(const options of [{url:'https://www.hilton.com/en/other/'},{url:'https://example.com/',href:'https://example.com/'}]){
  const read=await page('<button data-k="out">Sign out</button>','click',options);assert.deepEqual(read.result,{state:'site-changed',control:null,menu:null});assert.deepEqual(read.clicked,[]);
 }
});
