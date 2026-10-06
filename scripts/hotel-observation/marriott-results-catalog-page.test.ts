import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {marriottPublicPriceUrlsEquivalent} from '../../packages/browser-extension/src/hotel/marriott-price-url-change.js';
import {validMarriottResultsAssetUrl,validMarriottResultsCatalogPage,type MarriottResultsCatalogPageResult} from './marriott-results-catalog-protocol.js';
const origin='https://www.marriott.com',href=origin+'/search/findHotels.mi?destinationAddress.destination=Miami&roomCount=1&tag=a&tag=b';
const built=buildSync({entryPoints:[fileURLToPath(new URL('./marriott-results-catalog-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'probe',logLevel:'silent'}),context=vm.createContext({});vm.runInContext(built.outputFiles[0]!.text,context);const serialized=vm.runInContext('probe.marriottResultsCatalogPage.toString()',context) as string;assert.doesNotMatch(serialized,/__name|probe\./);
const resource=(name:string,initiatorType:unknown='script',encodedBodySize:unknown=100,decodedBodySize:unknown=200)=>({name,initiatorType,encodedBodySize,decodedBodySize});
type Script={src?:string;type?:string;id?:string;text?:string;multiple?:boolean};
function fixture(resources:any[]=[],scriptRows:Script[]=[],anchorHrefs:string[]=[],destinations=0){
 const dom=new JSDOM('<body>PRIVATE BODY</body>',{url:href,runScripts:'outside-only'}),w=dom.window,d=w.document;
 for(const row of scriptRows){const script=d.createElement('script');if(row.src!==undefined)script.setAttribute('src',row.src);if(row.type)script.type=row.type;if(row.id)script.id=row.id;if(row.text!==undefined)script.append(d.createTextNode(row.text));if(row.multiple)script.append(d.createTextNode('PRIVATE SECOND NODE'));d.head.append(script);if(row.multiple||row.src!==undefined)for(const child of Array.from(script.childNodes))Object.defineProperty(child,'nodeValue',{get(){throw Error('No unexamined or external inline content');}});}
 for(const link of anchorHrefs){const a=d.createElement('a');a.setAttribute('href',link);a.textContent='PRIVATE PRICE';d.head.append(a);}
 for(let i=0;i<destinations;i++){const input=d.createElement('input');input.id='search-destination';input.value='PRIVATE DESTINATION';d.head.append(input);}
 let ready='complete',reads=0;const hooks={resources:()=>resources};Object.defineProperty(d,'readyState',{get:()=>ready});Object.defineProperty(w.performance,'getEntriesByType',{value:(type:string)=>{assert.equal(type,'resource');reads++;return hooks.resources();}});
 const query=d.querySelectorAll.bind(d);d.querySelectorAll=((selector:string)=>{assert.ok(['a[href]','[id="search-destination"]'].includes(selector),'No broad DOM traversal: '+selector);return query(selector);}) as typeof d.querySelectorAll;
 for(const key of ['localStorage','sessionStorage','fetch','XMLHttpRequest','getComputedStyle','__NEXT_DATA__','__next_f'])Object.defineProperty(w,key,{get(){throw Error('No private state, global state, network or layout');}});
 for(const key of ['body','cookie','forms'])Object.defineProperty(d,key,{get(){throw Error('No body, credentials or forms');},configurable:true});
 const textDescriptor=Object.getOwnPropertyDescriptor(w.Node.prototype,'textContent')!;Object.defineProperty(w.Node.prototype,'textContent',{get(){throw Error('No textContent');},set(){throw Error('No textContent');},configurable:true});
 Object.defineProperty(w.HTMLElement.prototype,'innerText',{get(){throw Error('No innerText');}});Object.defineProperty(w.Element.prototype,'getClientRects',{value(){throw Error('No layout');}});Object.defineProperty(w.HTMLInputElement.prototype,'value',{get(){throw Error('No input values');}});
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());w.JSON.parse=()=>{throw Error('No inline JSON parse');};
 return {w,d,hooks,navigate:(url:string)=>dom.reconfigure({url}),loading:()=>{ready='loading';},reads:()=>reads,run:(expected=href):MarriottResultsCatalogPageResult=>{const result=JSON.parse(JSON.stringify(fn(expected)));assert.ok(validMarriottResultsCatalogPage(result),JSON.stringify(result));return result;},close:()=>{Object.defineProperty(w.Node.prototype,'textContent',textDescriptor);for(const key of ['body','cookie','forms'])Reflect.deleteProperty(d,key);w.close();}};
}

test('serialized catalog returns asset metadata and structural counts without private/global/input/layout/textContent reads',()=>{
 const f=fixture([resource(origin+'/main.js','script',200,400)],[{src:'/main.js',text:'PRIVATE'},{src:'/chunk.mjs'}],['/search/availabilityCalendar.mi?private=ignored','https://elsewhere.invalid/search/availabilityCalendar.mi','/different.mi'],3);
 try{const result=f.run();assert.equal(result.state,'ready');assert.equal(result.entries[0]!.provenance,'both');assert.equal(result.entries[0]!.encodedBodySize,200);assert.deepEqual(result.entries[1],{url:origin+'/chunk.mjs',provenance:'script',initiatorType:'unknown',encodedBodySize:null,decodedBodySize:null});assert.deepEqual(result.structure,{destinationControls:2,availabilityLinks:1});assert.equal(result.scriptCounts.external,2);assert.equal(result.readyState,'complete');assert.ok(result.observedAt!>0);assert.doesNotMatch(JSON.stringify(result),/PRIVATE|private=|elsewhere|Miami|roomCount/);}finally{f.close();}
});
test('shared source/predicate URL corpus preserves exact safe paths and rejects private/noncanonical variants',()=>{
 const accepted=[origin+'/a.js',origin+'/assets/[part]/(group)/@slot/main.mjs',origin+'/assets/%5Bpart%5D/%28group%29/%40slot/page.js',origin+'/assets/%5bpart%5d/main.js',origin+'/'+ 'x'.repeat(512-origin.length-4)+'.js'];
 const denied=['https://WWW.MARRIOTT.COM/a.js','http://www.marriott.com/a.js','https://hyatt.com/a.js',origin+':443/a.js','https://user@www.marriott.com/a.js',origin+'/a.js?x',origin+'/a.js#x',origin+'/a.js?',origin+'/a.js#',origin+'/a/../b.js',origin+'/a\\b.js',origin+'/a.JS',origin+'/a.css',origin+'/é.js',origin+'/a b.js',...['%2F','%2f','%2e','%3F','%00','%25','%41','%255B'].map(part=>origin+'/'+part+'/a.js'),...['account','AUTH','login','member','profile','reservation','booking','payment','checkout','session','token','admin','private'].map(part=>origin+'/assets/'+part+'.js'),origin+'/'+'x'.repeat(512)+'.js'];
 for(const value of accepted)assert.equal(validMarriottResultsAssetUrl(value),true,value);for(const value of denied)assert.equal(validMarriottResultsAssetUrl(value),false,value);
 const f=fixture([...accepted,...denied].map(value=>resource(value)));try{const result=f.run();assert.deepEqual(result.entries.map(entry=>entry.url),[...accepted].sort());assert.equal(result.excludedEntryCount,denied.length);assert.equal(result.truncated,false);}finally{f.close();}
});
test('single-node 160-character markers identify inline JSON/Next/Flight without parsing, executing or joining scripts',()=>{
 const f=fixture([], [{id:'__NEXT_DATA__',type:'application/json',text:'{"PRIVATE":"never parsed"}'},{type:' Application/JSON ',text:'not valid JSON'}, {id:'__NEXT_DATA__',type:'text/plain',text:'unrelated'}, {text:' self.__next_f.push([1,"PRIVATE"])'}, {text:'(self.__next_f=self.__next_f||[]).push([0]);'}, {text:'window.__next_f.push([1,"PRIVATE"])'}, {text:'const quoted="self.__next_f.push("'}, {text:' '.repeat(160)+'self.__next_f.push([0])'}, {}, {text:'self.__next_f.push(',multiple:true}, {src:'/external.js',id:'__NEXT_DATA__',type:'application/json',text:'self.__next_f.push([0])'}]);
 try{const result=f.run();assert.deepEqual(result.scriptCounts,{inline:10,external:1,json:2,nextData:1,flightPush:2,unexaminedInline:2});assert.equal(result.excludedEntryCount,10);assert.doesNotMatch(JSON.stringify(result),/PRIVATE|never parsed|quoted/);}finally{f.close();}
});
test('dedup preserves resource metadata over DOM and sorts script priority before size and URL',()=>{
 const a=origin+'/a.js',b=origin+'/b.js',c=origin+'/c.js';const f=fixture([resource(a,'fetch',900,1200),resource(a,'script',100,1400),resource(b,'fetch',2000,3000),resource(c,'script',0,0),resource(origin+'/invalid-size.js',null,Infinity,-1)],[{src:a},{src:b}]);
 try{const result=f.run();assert.deepEqual(result.entries.map(entry=>entry.url),[a,c,b,origin+'/invalid-size.js']);assert.deepEqual(result.entries[0],{url:a,provenance:'both',initiatorType:'script',encodedBodySize:900,decodedBodySize:1400});assert.equal(result.entries[2]!.initiatorType,'fetch');assert.equal(result.entries[3]!.encodedBodySize,null);assert.equal(result.entries[3]!.decodedBodySize,null);assert.equal(result.entries[3]!.initiatorType,'unknown');}finally{f.close();}
});
test('all input scan caps are explicit and never inspect the first excluded resource, script or anchor',()=>{
 const resources=Array.from({length:513},()=>resource(origin+'/same.js'));Object.defineProperty(resources,512,{get(){throw Error('resource cap');}});
 const f=fixture(resources,Array.from({length:129},()=>({src:'/same.js'})),Array.from({length:513},()=>'/search/availabilityCalendar.mi'));
 Object.defineProperty(f.d.scripts[128]!,'src',{get(){throw Error('script cap');}});const anchors=f.d.querySelectorAll('a[href]');Object.defineProperty(anchors[512]!,'href',{get(){throw Error('link cap');}});
 try{const result=f.run();assert.deepEqual(result.scanTruncated,{resources:true,scripts:true,links:true});assert.equal(result.truncated,true);assert.equal(result.resourceEntryCount,513);assert.equal(result.scriptCounts.external,128);assert.equal(result.structure.availabilityLinks,512);assert.equal(result.entries.length,1);}finally{f.close();}
 const saturated=Array.from({length:512},()=>resource(origin+'/account.js'));saturated.length=70000;const other=fixture(saturated,Array.from({length:128},()=>({})));
 try{const result=other.run();assert.equal(result.resourceEntryCount,65535);assert.equal(result.excludedEntryCount,640);assert.equal(result.scriptCounts.unexaminedInline,128);assert.deepEqual(result.scanTruncated,{resources:true,scripts:false,links:false});}finally{other.close();}
});
test('dedup and sorting precede40-entry and12000-character output caps',()=>{
 const f=fixture(Array.from({length:42},(_,i)=>resource(origin+'/'+String(i).padStart(2,'0')+'.js','fetch',i,i)).concat(resource(origin+'/z.js','script',0,0)));
 try{const result=f.run();assert.equal(result.entries.length,40);assert.equal(result.entries[0]!.url,origin+'/z.js');assert.equal(result.entries[1]!.encodedBodySize,41);assert.equal(result.truncated,true);assert.deepEqual(result.scanTruncated,{resources:false,scripts:false,links:false});}finally{f.close();}
 const urls=Array.from({length:25},(_,i)=>origin+'/'+String(i).padStart(2,'0')+'x'.repeat(500-origin.length-6)+'.js');assert.equal(urls[0]!.length,500);const chars=fixture(urls.map(url=>resource(url)));
 try{const result=chars.run();assert.equal(result.entries.length,24);assert.equal(result.entries.reduce((sum,entry)=>sum+entry.url.length,0),12000);assert.equal(result.truncated,true);}finally{chars.close();}
});
test('serialized comparator matches existing public equivalence including only approved presentation changes',()=>{
 const cases=[href,href+'&deviceType=desktop-web&view=list#/0/',href.replace('tag=a&tag=b','tag=b&tag=a'),href+'&view=map',href+'&view=list&view=list',href+'#/1/',href+'#',href+'&extra=1',href.replace('roomCount=1','roomCount=2'),href.replace('/search/findHotels.mi','/account'),href.replace('www.marriott.com','elsewhere.invalid'),href+'&broken=%ZZ'];
 for(const current of cases){const f=fixture();try{f.navigate(current);assert.equal(f.run().state==='ready',marriottPublicPriceUrlsEquivalent(href,current),current);}finally{f.close();}}
});
test('context changes before or during the synchronous sample discard every field',()=>{
 for(const mode of ['loading','href','during','during-loading']){const f=fixture([resource(origin+'/public.js')]);try{if(mode==='loading')f.loading();if(mode==='href')f.navigate(href+'&changed=1');if(mode==='during')f.hooks.resources=()=>{f.navigate(href+'&changed=1');return [resource(origin+'/public.js')];};if(mode==='during-loading')f.hooks.resources=()=>{f.loading();return [resource(origin+'/public.js')];};const result=f.run();assert.equal(result.state,'context-changed');assert.equal(result.observedAt,null);assert.equal(result.readyState,null);assert.deepEqual(result.entries,[]);assert.equal(result.resourceEntryCount,0);assert.ok(Object.values(result.scriptCounts).every(value=>value===0));assert.ok(Object.values(result.scanTruncated).every(value=>value===false));if(mode==='loading'||mode==='href')assert.equal(f.reads(),0);}finally{f.close();}}
});
test('closed validator rejects private/extra fields, invalid ordering/counts/timing and inconsistent truncation',()=>{
 const f=fixture([resource(origin+'/a.js'),resource(origin+'/b.js')],[{text:'self.__next_f.push([0])'}]);try{const good=f.run();const reject=(change:(value:MarriottResultsCatalogPageResult)=>void)=>{const result=structuredClone(good);change(result);assert.equal(validMarriottResultsCatalogPage(result),false);};
 reject(value=>{(value as any).raw='PRIVATE';});reject(value=>{(value.scriptCounts as any).body='PRIVATE';});reject(value=>{value.entries[0]!.url=origin+'/account.js';});reject(value=>{value.entries.reverse();});reject(value=>{value.entries.push(value.entries[0]!);});reject(value=>{value.scriptCounts.nextData=2;});reject(value=>{value.scriptCounts.flightPush=2;});reject(value=>{value.scriptCounts.unexaminedInline=1;});reject(value=>{value.structure.destinationControls=3;});reject(value=>{value.structure.availabilityLinks=513;});reject(value=>{value.readyState='loading' as any;});reject(value=>{value.observedAt=null;});reject(value=>{value.state='context-changed';});reject(value=>{value.scanTruncated.links=true;});reject(value=>{value.scanTruncated.resources=true;value.truncated=true;});reject(value=>{value.scanTruncated.scripts=true;value.truncated=true;});reject(value=>{value.resourceEntryCount=0;});
 for(const bad of [-1,NaN,Infinity,0.5,65536])reject(value=>{value.resourceEntryCount=bad;});for(const bad of [0,-1,NaN,Infinity,1.5])reject(value=>{value.observedAt=bad;});for(const bad of [-1,Infinity,16*1024*1024+1])reject(value=>{value.entries[0]!.encodedBodySize=bad;});
 }finally{f.close();}
});
