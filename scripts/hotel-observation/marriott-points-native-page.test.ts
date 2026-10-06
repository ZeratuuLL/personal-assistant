import assert from 'node:assert/strict';
import test from 'node:test';
import {JSDOM} from 'jsdom';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {validMarriottNativePointsPageResult,type MarriottNativePointsMode} from './marriott-points-native-page.js';
const built=buildSync({entryPoints:[fileURLToPath(new URL('./marriott-points-native-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'probe',logLevel:'silent'}),context=vm.createContext({});vm.runInContext(built.outputFiles[0]!.text,context);const serialized=vm.runInContext('probe.marriottNativePointsPage.toString()',context) as string;assert.doesNotMatch(serialized,/__name|probe\./);
const href='https://www.marriott.com/search/findHotels.mi?useRewardsPoints=false&fromDate=11%2F23%2F2026';
function fixture(markup='<label><input type="checkbox" name="useRewardsPoints" role="checkbox" data-testid="checkbox">Use Points/Awards</label><button type="button" data-testid="shop-FindBtn">Update Search</button>'){
 const dom=new JSDOM(markup,{url:href,runScripts:'outside-only'}),w=dom.window;
 Object.defineProperty(w.document,'readyState',{value:'complete',configurable:true});
 w.HTMLElement.prototype.getClientRects=function(){return [{width:20,height:20}] as unknown as DOMRectList;};
 Object.defineProperty(w.HTMLInputElement.prototype,'value',{get(){throw new Error('value read prohibited');}});
 for(const name of ['localStorage','sessionStorage','fetch','XMLHttpRequest','frames'])Object.defineProperty(w,name,{get(){throw new Error('forbidden '+name);}});
 Object.defineProperty(w.document,'cookie',{get(){throw new Error('cookie forbidden');}});
 let clicks=0;const click=w.HTMLElement.prototype.click;w.HTMLElement.prototype.click=function(){clicks++;click.call(this);};
 const invoke=(mode:MarriottNativePointsMode='select-points',deadline=Date.now()+10000,expected=href)=>(w.eval('('+serialized+')') as (href:string,deadline:number,mode:MarriottNativePointsMode)=>{outcome:string})(expected,deadline,mode) as {outcome:string};
 return {w,invoke,clicks:()=>clicks,box:()=>w.document.querySelector('input')!};
}
test('actual serialized function clicks checkbox once and confirms only in separate call; submit rechecks native checked',()=>{
 const f=fixture();assert.equal(f.invoke().outcome,'issued');assert.equal(f.clicks(),1);assert.equal(f.invoke('confirm-points').outcome,'confirmed');assert.equal(f.clicks(),1);
 assert.equal(f.invoke().outcome,'controls-unverified');assert.equal(f.clicks(),1);assert.equal(f.invoke('submit').outcome,'issued');assert.equal(f.clicks(),2);
 f.box().checked=false;assert.equal(f.invoke('submit').outcome,'controls-unverified');assert.equal(f.clicks(),2);
});
test('native checked getter ignores own getter and native click ignores own method',()=>{
 const f=fixture();Object.defineProperty(f.box(),'checked',{get(){throw new Error('own getter');}});f.box().click=()=>{throw new Error('own click');};assert.equal(f.invoke().outcome,'issued');assert.equal(f.invoke('confirm-points').outcome,'confirmed');assert.equal(f.clicks(),1);
});
test('all missing duplicate hidden disabled private or auth-associated targets refuse without clicks',()=>{
 const box='<input type="checkbox" name="useRewardsPoints" role="checkbox" data-testid="checkbox" aria-label="Use Points/Awards">';
 for(const markup of ['',box+box,box.replace('<input','<input hidden'),box.replace('<input','<input disabled'),'<div id="account">'+box+'</div>','<form>'+box+'<input type="password"></form>','<footer>'+box+'</footer>',box.replace('Use Points/Awards','Use Points'),box.replace('role="checkbox"','role="switch"')]){const f=fixture(markup);assert.equal(f.invoke().outcome,'controls-unverified',markup);assert.equal(f.clicks(),0);}
});
test('submit shape, label, enabled state and duplicates are independently required',()=>{
 for(const change of ['<button type="button" data-testid="shop-FindBtn" disabled>Update Search</button>','<button type="submit" data-testid="shop-FindBtn">Update Search</button>','<button type="button" data-testid="shop-FindBtn">Search</button>','<div id="login"><button type="button" data-testid="shop-FindBtn">Update Search</button></div>','<button type="button" data-testid="shop-FindBtn">Update Search</button><button type="button" data-testid="shop-FindBtn">Update Search</button>']){const f=fixture('<label><input type="checkbox" name="useRewardsPoints" role="checkbox" data-testid="checkbox" checked>Use Points/Awards</label>'+change);assert.equal(f.invoke('submit').outcome,'controls-unverified');assert.equal(f.clicks(),0);}
});
test('expired entry and late pre-click deadline refuse without actuation',()=>{
 const f=fixture();assert.equal(f.invoke('select-points',Date.now()).outcome,'timeout');assert.equal(f.clicks(),0);
 let calls=0;f.w.Date.now=()=>++calls===1?100:200;assert.equal(f.invoke('select-points',150).outcome,'timeout');assert.equal(f.clicks(),0);
});
test('trusted cash URL required; presentation equivalence only; drift and document replacement refuse',()=>{
 for(const expected of [href.replace('www.marriott.com','evil.example'),href.replace('false','true'),href+'&useRewardsPoints=false',href.replace('findHotels.mi','other.mi')]){const f=fixture();assert.equal(f.invoke('select-points',Date.now()+10000,expected).outcome,'context-changed');assert.equal(f.clicks(),0);}
 const f=fixture();f.w.history.replaceState(null,'',href+'&deviceType=desktop-web&view=list#/0/');assert.equal(f.invoke().outcome,'issued');
 const drift=fixture();drift.w.history.replaceState(null,'',href+'&other=drift');assert.equal(drift.invoke().outcome,'context-changed');assert.equal(drift.clicks(),0);
 const mid=fixture();const checked=Object.getOwnPropertyDescriptor(mid.w.HTMLInputElement.prototype,'checked')!.get!;Object.defineProperty(mid.w.HTMLInputElement.prototype,'checked',{get(){mid.w.history.replaceState(null,'',href+'&other=drift');return checked.call(this);}});assert.equal(mid.invoke().outcome,'context-changed');assert.equal(mid.clicks(),0);
 const changed=fixture(),original=changed.w.document,other=new JSDOM('').window.document,documentContext=vm.createContext({Date,URL,location:{href}});let documentReads=0;Object.defineProperty(documentContext,'document',{get:()=>++documentReads===1?original:other});assert.equal(vm.runInContext('('+serialized+')',documentContext)(href,Date.now()+10000,'select-points').outcome,'context-changed');assert.equal(changed.clicks(),0);
});
test('throwing click is unverified and never repeated',()=>{const f=fixture();let n=0;f.w.HTMLElement.prototype.click=function(){n++;throw new Error('possibly acted');};assert.equal(f.invoke().outcome,'unverified');assert.equal(n,1);});
test('control ancestor and text bounds reject safely',()=>{
 const controls=fixture('<input>'.repeat(6001));assert.equal(controls.invoke().outcome,'controls-unverified');
 const deep=fixture('<div>'.repeat(65)+'<input type="checkbox" name="useRewardsPoints" role="checkbox" data-testid="checkbox" aria-label="Use Points/Awards">'+'</div>'.repeat(65));assert.equal(deep.invoke().outcome,'controls-unverified');
 const text=fixture('<label><input type="checkbox" name="useRewardsPoints" role="checkbox" data-testid="checkbox">'+ '<span></span>'.repeat(260)+'Use Points/Awards</label>');assert.equal(text.invoke().outcome,'controls-unverified');
});
test('wire validator permits exact finite mode-specific objects only',()=>{
 for(const mode of ['select-points','confirm-points','submit'] as const){for(const outcome of ['unverified','controls-unverified','context-changed','timeout'])assert.ok(validMarriottNativePointsPageResult({outcome},mode));assert.equal(validMarriottNativePointsPageResult({outcome:'confirmed'},mode),mode==='confirm-points');assert.equal(validMarriottNativePointsPageResult({outcome:'issued'},mode),mode!=='confirm-points');for(const bad of [null,[],{outcome:'issued',raw:'secret'},{outcome:'other'},{}])assert.equal(validMarriottNativePointsPageResult(bad,mode),false);}
});

test('a click ignored by the page is issued once and separately reported as unverified',()=>{const f=fixture();let clicks=0;f.w.HTMLElement.prototype.click=function(){clicks++;};assert.equal(f.invoke().outcome,'issued');assert.equal(f.invoke('confirm-points').outcome,'unverified');assert.equal(f.invoke('submit').outcome,'controls-unverified');assert.equal(clicks,1);});
