// Alaska in the everyday-Chrome flight extension, over synthetic fixture pages.
// The injected functions are serialized exactly as Chrome receives them and run in
// a jsdom window per page. No browser, provider, account or network is contacted;
// every identity, credential and fare is synthetic or a committed fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {JSDOM} from 'jsdom';
import {build} from 'esbuild';
import {serializeHotelPage} from './fixtures/hotel-page.js';
import {performAccount,runAccountFlow,type AccountDriver} from '../src/account-flow.js';
import {performAlaskaSearch} from '../src/alaska-search-flow.js';
import {validAlaskaSearchResult,validAlaskaSearchRequest,type AlaskaSearchRequest} from '../src/alaska-search-protocol.js';
import {validAccountRequest,validAccountResultForRequest,validAccountCheck,validAccountDiagnostic,validPageStructure,type AccountRequest} from '../src/account-protocol.js';
import {binding} from '../src/protocol.js';
import type {TabsApi} from '../src/account-tabs.js';
import {parseAlaskaIdentity} from '../../flight-harness/src/providers/alaska-identity.js';
import {parseAlaskaResponse,parseAlaskaReturns} from '../../flight-harness/src/providers/alaska-response.js';
import type {FlightSearch} from '../../flight-harness/src/types.js';

const src=(file:string)=>new URL('../src/'+file,import.meta.url);
const sources:Record<string,string>={
 alaskaAccountPage:serializeHotelPage(src('alaska-account-page.ts'),'alaskaAccountPage'),
 alaskaIdentity:serializeHotelPage(src('alaska-account-page.ts'),'alaskaIdentity'),
 alaskaPageStructure:serializeHotelPage(src('alaska-account-page.ts'),'alaskaPageStructure'),
 alaskaSearchObserver:serializeHotelPage(src('alaska-search-page.ts'),'alaskaSearchObserver'),
 alaskaSearchPage:serializeHotelPage(src('alaska-search-page.ts'),'alaskaSearchPage'),
 alaskaResultsData:serializeHotelPage(src('alaska-search-flow.ts'),'alaskaResultsData'),
};
const person='SYNTHETIC-PERSON-1',salt='c'.repeat(64);
const proofFor=(identity:string,s=salt)=>({salt:s,identityDigest:createHash('sha256').update(s+'\0'+identity).digest('hex')});
const identityData=(id:string|null)=>JSON.stringify({type:'data',nodes:[{data:id===null?[{user:1},null]:[{user:1},{personId:2},id]}]})+'\n';
const fixtureDir=new URL('../../flight-harness/test/fixtures/',import.meta.url);
const initialRaw=fs.readFileSync(new URL('alaska-roundtrip.ndjson',fixtureDir),'utf8');
const returnRaw=fs.readFileSync(new URL('alaska-return-results.json',fixtureDir),'utf8');

const remember=(checked:boolean)=>`<label><input type="checkbox" name="rememberMe"${checked?' checked':''}> Remember me</label>`;
const header=(signedIn:boolean)=>signedIn?'<nav><a href="/account/logout">Sign out</a></nav>':'<nav><a href="/account/login">Sign in</a></nav>';
const searchForm=`<form id="search"><label><input type="radio" name="trip" value="rt" checked> Round trip</label><label><input type="radio" name="trip" value="ow"> One way</label>
<label for="from">From</label><input id="from" role="combobox"><label for="to">To</label><input id="to" role="combobox"><ul id="options"></ul>
<input placeholder="MM/DD/YYYY"><input placeholder="MM/DD/YYYY"><button type="button" id="pax">Passengers 1 adult</button><div id="panel"></div>
<label><input type="checkbox" id="points"> Use points</label><label><input type="checkbox" id="flex" checked> Flexible dates</label>
<button type="button" id="go">Search flights</button></form><main id="results"></main>`;

interface Site {
 signedIn:string|null;remembered:boolean;
 rememberEvents:number;rememberChanged:boolean;passwordSubmits:number;identifierSubmits:number;
 requests:{path:string;method:string}[];
 chosen?:{from?:string;to?:string;counts:Record<string,number>};
 // The first sign-in page, and an account name the password page displays.
 firstLogin?:'identifier'|'password'|'combined'|'observed';hiddenSubmitClicks?:number;shownAccount?:string;passwordTyped?:number;
}
// One owned tab over fixture pages. Pages are replaced on navigation, as Chrome
// replaces documents; each document has its own id.
function browser(site:Site) {
 let dom:JSDOM|undefined,doc=0,url='about:blank',removed=0,created=0;
 const load=(next:string)=>{
  dom?.window.close();
  const u=new URL(next);
  let target=next,html='';
  if(u.pathname==='/account/login')target=site.firstLogin==='observed'?'https://auth0.alaskaair.com/u/login':'https://auth0.alaskaair.com/u/login/'+({identifier:'identifier',password:'password',combined:'combined'})[site.firstLogin??'identifier'];
  const t=new URL(target);
  if(t.pathname==='/u/login/identifier')html=`<form method="post" action="/u/login/identifier"><input name="username" autocomplete="username">${remember(site.remembered)}<button type="submit">Continue</button></form>`;
  // A synthetic equivalent of the observed live sign-in form (structure only): an
  // accessibility-hidden default submit first, a hidden state field, a close control,
  // both credential fields, a show-password switch and the visible submit.
  else if(t.pathname==='/u/login')html=`<form method="post" action="/u/login"><div aria-hidden="true"><button type="submit" name="action" value="default" id="hidden-default">Sign in</button></div><input type="hidden" name="state" value="SYNTHETIC_STATE"><button type="button" id="close-modal">×</button><label for="username">Email address or account number *</label><input type="text" id="username" name="username" autocomplete="username" required><label for="password">Password *</label><input type="password" id="password" name="password" autocomplete="current-password" required><button type="button" role="switch">Show password</button><button type="submit" name="action" value="default" id="real-submit">Sign in</button></form>`;
  else if(t.pathname==='/u/login/combined')html=`<form method="post" action="/u/login/combined"><input name="username" autocomplete="username"><input type="password" name="password" autocomplete="current-password">${remember(site.remembered)}<button type="submit">Log in</button></form>`;
  else if(t.pathname==='/u/login/password')html=`${site.shownAccount?'<p>'+site.shownAccount+' <a href="/u/login/identifier">Edit</a></p>':''}<form method="post" action="/u/login/password"><input type="password" name="password" autocomplete="current-password">${remember(site.remembered)}<button type="submit">Continue</button></form>`;
  else html=header(site.signedIn!==null)+(t.pathname==='/search/'?searchForm:'<main>Account</main>');
  url=target;doc++;
  dom=new JSDOM(`<!doctype html><body>${html}</body>`,{url:target,runScripts:'outside-only'});
  const w=dom.window as unknown as Window & typeof globalThis & Record<string,unknown>;
  w.Element.prototype.getClientRects=function(){return [{}] as unknown as DOMRectList;};
  Object.assign(w,{AbortSignal,Response,Request,CSS:{escape:(s:string)=>s.replace(/[^a-zA-Z0-9_-]/g,'\\$&')}});
  w.fetch=(async(input:string,init?:RequestInit)=>{
   const p=new URL(String(input),target),method=(init?.method??'GET').toUpperCase();
   site.requests.push({path:p.pathname,method});
   if(p.origin!==target.slice(0,p.origin.length)&&new URL(target).origin!==p.origin)throw Error('cross-origin');
   if(p.pathname==='/search/__data.json')return new Response(identityData(site.signedIn),{status:200});
   if(p.pathname==='/search/results/__data.json')return new Response(initialRaw,{status:200});
   if(p.pathname==='/search/api/flightresults'&&method==='POST')return new Response(returnRaw,{status:200});
   return new Response('',{status:404});
  }) as typeof fetch;
  const d=w.document;
  d.addEventListener('submit',e=>e.preventDefault());
  const box=d.querySelector<HTMLInputElement>('input[name="rememberMe"]');
  if(box){const initial=box.checked;for(const type of ['click','change','input'])box.addEventListener(type,()=>{site.rememberEvents++;});
   const watch=()=>{if(box.checked!==initial)site.rememberChanged=true;};
   d.querySelector('button[type="submit"]')!.addEventListener('click',()=>{watch();});}
  const submit=d.querySelector('#real-submit')??d.querySelector('button[type="submit"]');
  d.querySelector('#hidden-default')?.addEventListener('click',()=>{site.hiddenSubmitClicks=(site.hiddenSubmitClicks??0)+1;});
  d.querySelector('input[type="password"]')?.addEventListener('input',()=>{site.passwordTyped=(site.passwordTyped??0)+1;});
  if(t.pathname==='/u/login/identifier')submit!.addEventListener('click',()=>{
   if(d.querySelector<HTMLInputElement>('input[autocomplete="username"]')!.value!=='synthetic@example.invalid')return;
   site.identifierSubmits++;setTimeout(()=>load('https://auth0.alaskaair.com/u/login/password'),10);});
  if(t.pathname==='/u/login/combined'||t.pathname==='/u/login')submit!.addEventListener('click',()=>{
   if(d.querySelector<HTMLInputElement>('input[autocomplete="username"]')!.value!=='synthetic@example.invalid'||d.querySelector<HTMLInputElement>('input[type="password"]')!.value!=='SYNTHETIC_PASSWORD')return;
   site.passwordSubmits++;site.signedIn=person;setTimeout(()=>load('https://www.alaskaair.com/account/overview'),10);});
  if(t.pathname==='/u/login/password')submit!.addEventListener('click',()=>{
   if(d.querySelector<HTMLInputElement>('input[type="password"]')!.value!=='SYNTHETIC_PASSWORD')return;
   site.passwordSubmits++;site.signedIn=person;setTimeout(()=>load('https://www.alaskaair.com/account/overview'),10);});
  if(t.pathname==='/search/')wireSearchForm(w,d,site);
 };
 const api:TabsApi={
  permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},
  tabs:{create:async()=>{created++;return {id:2};},update:async(_id,change)=>{if(change.url)load(change.url);return {id:2,url};},
   get:async()=>{if(removed)throw Error('closed');return {id:2,windowId:1,url,status:'complete'};},remove:async()=>{removed++;dom?.window.close();}},
  scripting:{executeScript:async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
   const documentId='doc-'+doc;
   if(o.target.documentIds&&o.target.documentIds[0]!==documentId)throw Error('document replaced');
   if(o.func.name==='documentReadiness')return [{documentId,result:'ready' as T}];
   const source=sources[o.func.name];
   if(!source)throw Error('unexpected page function '+o.func.name);
   const fn=(dom!.window as unknown as {eval(code:string):(...args:unknown[])=>unknown}).eval('('+source+')');
   // Chrome structured-clones results out of the page.
   const value=await fn(...o.args);
   return [{documentId,result:(value===undefined?undefined:JSON.parse(JSON.stringify(value))) as T}];
  }},
 };
 return {api,removed:()=>removed,created:()=>created,window:()=>dom!.window};
}
// The fixture search form: options appear after typing; the passengers panel opens
// on its toggle; submit loads the results data and renders one fare group.
function wireSearchForm(w:Window & typeof globalThis,d:Document,site:Site) {
 const options=d.getElementById('options')!;
 for(const id of ['from','to'])d.getElementById(id)!.addEventListener('input',e=>{
  const input=e.target as HTMLInputElement,code=input.value;
  options.innerHTML=`<li role="option">Synthetic (${code}-Airport)</li>`;
  options.firstElementChild!.addEventListener('click',()=>{input.dataset.chosen=code;options.innerHTML='';});
 });
 const counts:Record<string,number>={Adults:1,Children:0,'Lap infants':0};
 const panel=d.getElementById('panel')!;
 const render=()=>{
  panel.innerHTML=Object.entries(counts).map(([name,value])=>`<div role="spinbutton" aria-label="${name}" aria-valuenow="${value}"><button type="button" aria-label="−">−</button><button type="button" aria-label="+">+</button></div>`).join('');
  for(const control of panel.querySelectorAll('[role="spinbutton"]')){
   const name=control.getAttribute('aria-label')!;
   control.querySelector('[aria-label="+"]')!.addEventListener('click',()=>{counts[name]!++;render();});
   control.querySelector('[aria-label="−"]')!.addEventListener('click',()=>{counts[name]!--;render();});
  }
 };
 d.getElementById('pax')!.addEventListener('click',()=>{if(panel.childElementCount)panel.innerHTML='';else render();});
 d.getElementById('go')!.addEventListener('click',()=>{
  const main=d.getElementById('results')!;
  site.chosen={from:(d.getElementById('from') as HTMLInputElement).dataset.chosen,to:(d.getElementById('to') as HTMLInputElement).dataset.chosen,counts:{...counts}};
  void w.fetch('/search/results/__data.json?synthetic=1').then(()=>{
   main.innerHTML='<section><p>AS 725 SEA to SFO</p><fieldset aria-label="Select a fare"><button type="button" id="main-fare">Main $120</button><button type="button" disabled>Saver $90</button></fieldset></section>';
   d.getElementById('main-fare')!.addEventListener('click',()=>{void w.fetch('/search/api/flightresults',{method:'POST',body:'{}'});});
  });
 });
}
const newSite=(overrides:Partial<Site>={}):Site=>({signedIn:null,remembered:true,rememberEvents:0,rememberChanged:false,passwordSubmits:0,identifierSubmits:0,requests:[],...overrides});
const recover=(expected=proofFor(person)):Extract<AccountRequest,{action:'recover'}>=>({action:'recover',source:'alaska',profile:'synthetic',expected,credential:{username:'synthetic@example.invalid',password:'SYNTHETIC_PASSWORD'},humanPolicy:'allow'});

test('Alaska account requests are valid on the wire; the hello is unchanged',()=>{
 assert.equal(validAccountRequest({action:'check',source:'alaska',profile:'synthetic',expected:proofFor(person)}),true);
 assert.equal(validAccountRequest(recover()),true);
 assert.equal(validAccountRequest({action:'manual',source:'alaska',profile:'synthetic',expected:proofFor(person)}),true);
 assert.equal(validAccountRequest({action:'check',source:'other',profile:'synthetic',expected:null}),false);
 assert.deepEqual(binding(),{version:3,capabilities:['delta-resources','delta-session-probe','account-check','account-recover','account-diagnostics-v8','account-human-verification-v2','account-manual-v1','account-delta-modal-v1','delta-flight-search-v17','united-flight-search-v15','delta-flight-search-v1','account-routed-recovery-v1']});
 const manifest=JSON.parse(fs.readFileSync(new URL('../manifest.json',import.meta.url),'utf8'));
 assert.equal(manifest.version,'0.6.85');
 for(const host of ['https://www.alaskaair.com/*','https://auth0.alaskaair.com/*'])assert.ok(manifest.host_permissions.includes(host));
});

test('Alaska identity is personId from /search/__data.json, the same string the managed browser read',async()=>{
 const site=newSite({signedIn:person}),b=browser(site);
 await b.api.tabs.update(2,{url:'https://www.alaskaair.com/search/'});
 const run=async(name:string,...args:unknown[])=>(await b.api.scripting.executeScript({target:{tabId:2},injectImmediately:true,world:'MAIN',func:Object.defineProperty(()=>{},'name',{value:name}),args}))[0]!.result;
 assert.deepEqual(await run('alaskaIdentity'),{state:'authenticated',identity:person});
 assert.equal(parseAlaskaIdentity(identityData(person)),person);
 site.signedIn=null;assert.deepEqual(await run('alaskaIdentity'),{state:'signed-out'});
 await b.api.tabs.update(2,{url:'https://www.alaskaair.com/account/login'});
 assert.deepEqual(await run('alaskaIdentity'),{state:'unavailable'},'never read off www.alaskaair.com');
});

for(const remembered of [true,false])test(`Alaska page states; Remember-me ${remembered?'checked':'unchecked'} is never touched`,async()=>{
 const site=newSite({remembered}),b=browser(site);
 const run=async(...args:unknown[])=>(await b.api.scripting.executeScript({target:{tabId:2},injectImmediately:true,world:'ISOLATED',func:Object.defineProperty(()=>{},'name',{value:'alaskaAccountPage'}),args}))[0]!.result;
 await b.api.tabs.update(2,{url:'https://www.alaskaair.com/search/'});
 assert.equal(await run('inspect'),'login-entry');
 await b.api.tabs.update(2,{url:'https://www.alaskaair.com/account/login'});
 assert.equal(await run('inspect'),'identifier');
 assert.deepEqual(await run('inspect-shape'),{state:'identifier',formShape:{usernameSelector:'matched',passwordSelector:'absent',submit:'ready',requiredInvalid:0,providerError:'none'}});
 assert.equal(await run('password',{username:'x',password:'y'}),'unknown','no password on the identifier step');
 assert.equal(await run('identifier',{username:'synthetic@example.invalid',password:''}),'submitted');
 assert.equal(b.window().document.querySelector<HTMLInputElement>('input[name="rememberMe"]')!.checked,remembered);
 await new Promise(r=>setTimeout(r,30));
 assert.equal(await run('inspect'),'password');
 assert.equal(await run('password',{username:'synthetic@example.invalid',password:'SYNTHETIC_PASSWORD'}),'submitted');
 await new Promise(r=>setTimeout(r,30));
 assert.equal(await run('inspect'),'signed-in');
 assert.equal(site.rememberEvents,0);assert.equal(site.rememberChanged,false);
 // Challenge, rejection and foreign pages.
 const w=b.window();
 w.document.body.innerHTML='<form action="/u/login/password"><input autocomplete="one-time-code"><button type="submit">Continue</button></form>';
 assert.equal(await run('inspect'),'verification-required');
 w.document.body.innerHTML='<div role="alert">Wrong email or password</div><form action="/x"><input type="password" autocomplete="current-password"><button type="submit">Continue</button></form>';
 assert.equal(await run('inspect'),'credential-rejected');
 w.document.body.innerHTML='<form><input autocomplete="username"><input autocomplete="username"><button type="submit">Continue</button></form>';
 assert.equal(await run('inspect'),'unknown','ambiguous forms are never guessed');
});

test('Alaska recovery signs in through the owned tab, matches the proof and closes the tab',{timeout:20000},async()=>{
 for(const remembered of [true,false]){
  const site=newSite({remembered}),b=browser(site),request=recover();
  const result=await performAccount(request,b.api,new AbortController().signal,()=>{assert.fail('no human step');});
  assert.ok(validAccountResultForRequest(result,{...recover()}),JSON.stringify(result));
  assert.ok('status' in result);assert.equal(result.status,'authenticated');
  assert.equal(site.identifierSubmits,1);assert.equal(site.passwordSubmits,1);
  assert.equal(b.removed(),1);assert.deepEqual(request.credential,{username:'',password:''});
  assert.equal(site.rememberEvents,0);assert.equal(site.rememberChanged,false);
  assert.ok(site.requests.every(r=>r.path==='/search/__data.json'),'only the identity read is fetched');
 }
});

test('Alaska check: matching, different and conflicting accounts; signed out',{timeout:20000},async()=>{
 const check=(expected:ReturnType<typeof proofFor>,secondaryExpected?:ReturnType<typeof proofFor>):AccountRequest=>({action:'check',source:'alaska',profile:'synthetic',expected,...(secondaryExpected?{secondaryExpected}:{})});
 const cases:[Site,AccountRequest,string][]=[
  [newSite({signedIn:person}),check(proofFor(person)),'authenticated'],
  [newSite({signedIn:'SYNTHETIC-OTHER'}),check(proofFor(person)),'identity-mismatch'],
  [newSite({signedIn:person}),check(proofFor(person),proofFor('SYNTHETIC-OTHER','d'.repeat(64))),'binding-conflict'],
  [newSite(),check(proofFor(person)),'login-required'],
 ];
 for(const [site,request,status] of cases){
  const b=browser(site),result=await performAccount(request,b.api,new AbortController().signal);
  assert.ok(validAccountCheck(result),JSON.stringify(result));assert.equal(result.status,status);
  assert.equal(b.removed(),1);assert.doesNotMatch(JSON.stringify(result),/SYNTHETIC-/);
 }
});

const query:FlightSearch={provider:'alaska',profile:'synthetic',origin:'SEA',destination:'SFO',depart:'2026-09-06',returnDate:'2026-09-10',adults:1,children:0,points:false,outboundFlight:'AS725',outboundFare:'Main'};
const searchRequest=(outbound:boolean,expected=proofFor(person)):AlaskaSearchRequest=>({action:'alaska-search',source:'alaska',profile:'synthetic',expected,
 query:{origin:'SEA',destination:'SFO',depart:'2026-09-06',returnDate:'2026-09-10',adults:2,children:1,points:false,outboundFlight:outbound?'AS725':null,outboundFare:outbound?'Main':null}});
test('Alaska search fills the form and returns the responses the current parser reads',{timeout:30000},async()=>{
 for(const outbound of [false,true]){
  const site=newSite({signedIn:person}),b=browser(site),request=searchRequest(outbound);
  assert.equal(validAlaskaSearchRequest(request),true);
  const result=await performAlaskaSearch(request,b.api,new AbortController().signal);
  assert.ok(validAlaskaSearchResult(result),JSON.stringify(result).slice(0,300));
  assert.equal(result.status,'captured');
  if(result.status!=='captured')continue;
  assert.equal(result.data.results,initialRaw);
  const stamp='2026-01-01T00:00:00.000Z';
  assert.deepEqual(parseAlaskaResponse(result.data.results,query,stamp),parseAlaskaResponse(initialRaw,query,stamp));
  if(outbound){
   assert.equal(result.data.returns,returnRaw);
   const selected=parseAlaskaResponse(initialRaw,query).outbound[0]!;
   assert.deepEqual(parseAlaskaReturns(result.data.returns!,query,selected,stamp),parseAlaskaReturns(returnRaw,query,selected,stamp));
  }else assert.equal(result.data.returns,null);
  assert.equal(b.removed(),1);
  assert.deepEqual(site.chosen,{from:'SEA',to:'SFO',counts:{Adults:2,Children:1,'Lap infants':0}});
  const posts=site.requests.filter(r=>r.method==='POST').length;
  assert.equal(posts,outbound?1:0,'one return-flight request at most');
 }
});

test('Alaska search refuses a different account without touching the form',{timeout:20000},async()=>{
 const site=newSite({signedIn:'SYNTHETIC-OTHER'}),b=browser(site);
 const result=await performAlaskaSearch(searchRequest(false),b.api,new AbortController().signal);
 assert.deepEqual(result,{status:'account-required',account:{status:'identity-mismatch',stage:'session',lastPageState:'unobserved'}});
 assert.ok(site.requests.every(r=>r.path==='/search/__data.json'));assert.equal(b.removed(),1);
});

// A stale extension (one without Alaska) neither opens a tab nor replies to an
// Alaska request. Today's worker is exercised for an unknown source; setting
// ALASKA_STALE_WORKER to a checkout of the previous source runs every Alaska
// request kind against that build.
async function staleRun(entry:string,requests:unknown[]){
 const bundle=(await build({entryPoints:[entry],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent',
  // Older sources choose their browser at build time; their Chrome build sets this flag false.
  define:{PA_FIREFOX:'false'}})).outputFiles[0]!.text;
 const sent:unknown[]=[],calls:string[]=[];let socket!:{onopen():void;onmessage(e:{data:string}):Promise<void>};
 const event={addListener(){},removeListener(){}};
 class Socket{static CONNECTING=0;static OPEN=1;readyState=1;onopen!:()=>void;onmessage!:(e:{data:string})=>Promise<void>;constructor(){socket=this as never;}send(text:string){sent.push(JSON.parse(text));}}
 const chrome={action:{setBadgeText:async()=>{}},permissions:{contains:async()=>{calls.push('permissions');return true;}},windows:{getAll:async()=>{calls.push('windows');return [];},update:async()=>({})},
  runtime:{onInstalled:event,onStartup:event},alarms:{get:async()=>({}),create:async()=>{},onAlarm:event},
  tabs:{onUpdated:event,create:async()=>{calls.push('create');return {id:2};},update:async()=>{calls.push('update');return {id:2};},get:async()=>{calls.push('get');return {id:2};},remove:async()=>{calls.push('remove');}},
  scripting:{executeScript:async()=>{calls.push('script');return [];}}};
 const timers=new Set<ReturnType<typeof setTimeout>>();
 vm.runInNewContext(bundle,{chrome,BRIDGE:{url:'ws://127.0.0.1:45678/browser',token:'a'.repeat(64)},importScripts(){},WebSocket:Socket,URL,AbortSignal,AbortController,TextDecoder,TextEncoder,performance,crypto:globalThis.crypto,
  setInterval:()=>1,clearInterval(){},setTimeout:(fn:()=>void,ms:number)=>{const t=setTimeout(fn,ms);timers.add(t);return t;},clearTimeout});
 await new Promise(r=>setImmediate(r));socket.onopen();sent.length=0;
 await socket.onmessage({data:JSON.stringify({type:'ready'})});
 for(const [i,request] of requests.entries())for(const routed of [false,true])
  await socket.onmessage({data:JSON.stringify({type:'account-command',id:(String(i)+(routed?'1':'0')).padEnd(32,'0'),...(routed?{routingVersion:1}:{}),request})});
 await new Promise(r=>setTimeout(r,50));for(const t of timers)clearTimeout(t);
 return {sent,calls};
}
const staleRequests=(source:string)=>[
 {action:'check',source,profile:'synthetic',expected:proofFor(person)},
 {action:'manual',source,profile:'synthetic',expected:proofFor(person)},
 {...recover(),source},
 {...searchRequest(true),source},
];
test('an extension that does not know a source opens no tab and sends no result',{timeout:20000},async()=>{
 const current=await staleRun(path.resolve('packages/browser-extension/src/worker.ts'),staleRequests('other'));
 assert.deepEqual(current,{sent:[],calls:[]});
 const stale=process.env.ALASKA_STALE_WORKER;
 if(stale){
  const before=await staleRun(path.resolve(stale,'packages/browser-extension/src/worker.ts'),staleRequests('alaska'));
  assert.deepEqual(before,{sent:[],calls:[]});
 }
});

// Alaska types a password only beside the identifier it submitted in this flow, or
// in the same form as that identifier. Alaska's proof is the server personId, which
// no sign-in page displays, so a displayed remembered account is never treated as
// verified: whether it shows this profile's account, another one or none, no
// password is typed and the flow's own outcome stands (no credential path, or the
// human step when one is available).
for(const shownAccount of [undefined,'other@example.invalid','synthetic@example.invalid'])
 test(`a password-only first page is never answered automatically (shown: ${shownAccount??'none'})`,{timeout:20000},async()=>{
  const site=newSite({firstLogin:'password',...(shownAccount?{shownAccount}:{})}),b=browser(site),request=recover();
  const result=await performAccount(request,b.api,new AbortController().signal);
  assert.ok(validAccountResultForRequest(result,recover()),JSON.stringify(result));
  assert.ok('status' in result);assert.equal(result.status,'contract-unobserved');
  assert.equal((result as {passwordSubmission?:unknown}).passwordSubmission,false);
  assert.equal(site.passwordSubmits,0);assert.equal(site.identifierSubmits,0);assert.equal(site.passwordTyped??0,0,'no password was typed');
  assert.equal(b.removed(),1);assert.equal(site.rememberEvents,0);
  // With a human channel the person is asked instead; still no password is typed.
  const human=newSite({firstLogin:'password',...(shownAccount?{shownAccount}:{})}),h=browser(human),controller=new AbortController();
  let prompted=0;
  const pending=performAccount(recover(),h.api,controller.signal,()=>{prompted++;setTimeout(()=>controller.abort(),20);});
  const ended=await pending;
  assert.equal(prompted,1);assert.ok('status' in ended);assert.equal(ended.status,'cancelled');
  assert.equal((ended as {passwordSubmission?:unknown}).passwordSubmission,false);assert.equal(human.passwordSubmits,0);assert.equal(human.passwordTyped??0,0);
 });

test('a combined identifier-and-password form types both in one submission',{timeout:20000},async()=>{
 const site=newSite({firstLogin:'combined'}),b=browser(site),request=recover();
 const result=await performAccount(request,b.api,new AbortController().signal);
 assert.ok('status' in result);assert.equal(result.status,'authenticated');
 assert.equal(site.passwordSubmits,1);assert.equal(site.passwordTyped,1,'the counter sees typing');assert.equal(b.removed(),1);assert.equal(site.rememberEvents,0);
});

// The shared everyday Chrome can be signed in to another Alaska account by the time
// a recovery starts. That account is refused as it is: never signed out, never
// replaced, no identifier or password typed.
function recordingDriver(signedIn:string,actions:string[]):AccountDriver {
 return {
  identity:async()=>({state:'authenticated',identity:signedIn}),
  page:async(action)=>{actions.push(action);return action==='inspect'?'signed-in':'submitted';},
  beforePassword:async()=>{actions.push('before-password');},
  verifyWithHuman:async()=>{actions.push('human');return {state:'authenticated',identity:signedIn};},
  wait:async()=>{},
 };
}
test('an Alaska recovery or manual sign-in that starts on a different account stops with identity-mismatch',async()=>{
 for(const request of [recover(),{...recover(),humanPolicy:'after-password' as const},{action:'manual' as const,source:'alaska' as const,profile:'synthetic',expected:proofFor(person)}]){
  const actions:string[]=[];
  const result=await runAccountFlow(request,recordingDriver('SYNTHETIC-OTHER',actions),new AbortController().signal);
  assert.equal(result.status,'identity-mismatch',JSON.stringify(result));
  assert.deepEqual(actions,[],'no sign-out, identifier, password or human step');
  assert.doesNotMatch(JSON.stringify(result),/SYNTHETIC-/);
  if(request.action==='recover')assert.equal((result as {passwordSubmission?:unknown}).passwordSubmission,false);
 }
 // The matching account is accepted at once, with no page action.
 const actions:string[]=[];
 const matched=await runAccountFlow(recover(),recordingDriver(person,actions),new AbortController().signal);
 assert.equal(matched.status,'authenticated');assert.deepEqual(actions,[]);
});
test('the same refusal through the owned tab: no form action and the tab is closed',{timeout:20000},async()=>{
 const site=newSite({signedIn:'SYNTHETIC-OTHER'}),b=browser(site),request=recover();
 const result=await performAccount(request,b.api,new AbortController().signal,()=>{assert.fail('no human step');});
 assert.ok('status' in result);assert.equal(result.status,'identity-mismatch');
 assert.equal(site.identifierSubmits,0);assert.equal(site.passwordSubmits,0);assert.equal(site.passwordTyped??0,0);
 assert.equal(site.signedIn,'SYNTHETIC-OTHER','the other account stays signed in');
 assert.ok(site.requests.every(r=>r.path==='/search/__data.json'));assert.equal(b.removed(),1);
 assert.deepEqual(request.credential,{username:'',password:''});
});

// Read-only diagnosis for adapter repair: the login page's value-free structure.
test('Alaska diagnosis reports the login page structure without values, names or actions',{timeout:20000},async()=>{
 const site=newSite({remembered:true}),b=browser(site);
 const result=await performAccount({action:'diagnose',source:'alaska',profile:'synthetic'},b.api,new AbortController().signal);
 assert.ok(validAccountDiagnostic(result),JSON.stringify(result));
 assert.ok('structure' in result&&result.structure);
 const s=result.structure!;
 assert.equal(result.lastPageState,'identifier');assert.equal(s.origin,'auth0');assert.equal(s.path,'/u/login/identifier');
 assert.deepEqual(s.forms.map(f=>f.controls.map(c=>[c.tag,c.type,c.autocomplete,c.name])),[[['input','','username','username'],['input','checkbox','','rememberMe'],['button','submit','','']]]);
 assert.equal(s.forms[0]!.controls[2]!.label,'continue');
 assert.equal(site.identifierSubmits,0);assert.equal(site.passwordTyped??0,0);assert.equal(site.rememberEvents,0);assert.equal(b.removed(),1);
 assert.ok(JSON.stringify(result).length<6500,'fits the control frame');
 // A signed-in session is reported and left alone: no login page is opened.
 const signed=newSite({signedIn:person}),c=browser(signed);
 const again=await performAccount({action:'diagnose',source:'alaska',profile:'synthetic'},c.api,new AbortController().signal);
 assert.deepEqual(again,{lastPageState:'signed-in',readyOutcome:'ready',failureCause:null,formShape:null,observation:null});
});
test('the structure reader never returns input values, checked states or private text',async()=>{
 const dom=new JSDOM(`<!doctype html><title>Welcome back Jane Doe</title><body><form action="/u/login/password?state=SECRETSTATE"><p>jane.doe@example.invalid</p>
<input type="hidden" name="state" value="SECRETSTATE"><input id="username" name="username" autocomplete="username" value="jane.doe@example.invalid" readonly>
<input type="password" name="password" autocomplete="current-password" value="SYNTHETIC_PASSWORD"><label><input type="checkbox" name="rememberMe" checked> Remember me</label>
<button type="submit" name="action" value="default">Continue as Jane Doe</button></form><iframe src="https://captcha.example.invalid/x"></iframe></body>`,{url:'https://auth0.alaskaair.com/u/login/password/AbC123dEf456GhI789?state=SECRETSTATE#frag',runScripts:'outside-only'});
 const w=dom.window as unknown as Window & typeof globalThis;
 w.Element.prototype.getClientRects=function(){return [{}] as unknown as DOMRectList;};
 Object.assign(w,{CSS:{escape:(x:string)=>x}});
 let reads=0;
 for(const input of w.document.querySelectorAll('input'))for(const key of ['value','checked'] as const){
  const proto=Object.getPrototypeOf(input);const desc=Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,key)!;
  Object.defineProperty(input,key,{get(){reads++;return desc.get!.call(this);},set(v){desc.set!.call(this,v);}});void proto;
 }
 const structure=(w as unknown as {eval(code:string):()=>unknown}).eval('('+sources.alaskaPageStructure+')')();
 assert.ok(validPageStructure(JSON.parse(JSON.stringify(structure))),JSON.stringify(structure));
 const text=JSON.stringify(structure);
 assert.doesNotMatch(text,/jane|doe|SECRET|SYNTHETIC|example|frag|AbC123/i);
 assert.equal(reads,0,'no value or checked state is read');
 assert.match(text,/"path":"\/u\/login\/password\/:id"/);assert.match(text,/"label":"continue as \[4\] \[3\]"/);assert.match(text,/"frames":\["other"\]/);
 assert.match(text,/"title":"\[7\] back \[4\] \[3\]"/);
 w.close();
});

test('the observed live sign-in form: credentials typed together, the hidden default submit never used',{timeout:20000},async()=>{
 const diagnosed=newSite({firstLogin:'observed'}),d=browser(diagnosed);
 const result=await performAccount({action:'diagnose',source:'alaska',profile:'synthetic'},d.api,new AbortController().signal);
 assert.ok(validAccountDiagnostic(result));
 assert.equal(result.lastPageState,'credentials');assert.equal(result.failureCause,null);
 assert.deepEqual(result.formShape,{usernameSelector:'matched',passwordSelector:'matched',submit:'ready',requiredInvalid:0,providerError:'none'});
 for(const remembered of [true,false]){
  const site=newSite({firstLogin:'observed',remembered}),b=browser(site),request=recover();
  const signedIn=await performAccount(request,b.api,new AbortController().signal);
  assert.ok('status' in signedIn);assert.equal(signedIn.status,'authenticated');
  assert.equal(site.passwordSubmits,1);assert.equal(site.hiddenSubmitClicks??0,0);assert.equal(b.removed(),1);
  assert.deepEqual(request.credential,{username:'',password:''});
 }
 // A different account already signed in is still refused before any form action.
 const other=newSite({firstLogin:'observed',signedIn:'SYNTHETIC-OTHER'}),o=browser(other);
 const refused=await performAccount(recover(),o.api,new AbortController().signal);
 assert.ok('status' in refused);assert.equal(refused.status,'identity-mismatch');assert.equal(other.passwordTyped??0,0);
});
