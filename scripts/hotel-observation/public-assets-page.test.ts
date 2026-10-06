import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {validPublicAssetEntry,validPublicAssetsPage,validPublicAssetUrl,type PublicAssetsPageResult} from './public-assets-protocol.js';

const origin='https://www.hyatt.com',href=origin+'/search/Miami?checkinDate=2099-11-23&checkoutDate=2099-11-26';
const bundle=buildSync({entryPoints:[fileURLToPath(new URL('./public-assets-page.ts',import.meta.url))],write:false,bundle:true,platform:'browser',format:'iife',globalName:'probe',logLevel:'silent'});
const isolated=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,isolated);const serialized=vm.runInContext('probe.publicAssetsPage.toString()',isolated) as string;assert.doesNotMatch(serialized,/__name|probe\./);
const resource=(name:string,initiatorType:unknown='script',encodedBodySize:unknown=100,decodedBodySize:unknown=200)=>({name,initiatorType,encodedBodySize,decodedBodySize});
function fixture(resources:any[]=[],sources:(string|null)[]=[],url=href){
 const dom=new JSDOM('<!doctype html><html><head></head><body>PRIVATE PAGE DATA<input value="PRIVATE"></body></html>',{url,runScripts:'outside-only'}),w=dom.window,d=w.document;
 for(const src of sources){const script=d.createElement('script');if(src!==null)script.setAttribute('src',src);script.textContent='PRIVATE INLINE';d.head.append(script);}
 const scripts=d.scripts;let reads=0,scriptReads=0,ready='complete';
 const hooks={resources:()=>resources,scripts:()=>scripts};
 Object.defineProperty(d,'readyState',{get:()=>ready});Object.defineProperty(d,'scripts',{get:()=>{scriptReads++;return hooks.scripts();}});
 Object.defineProperty(w.performance,'getEntriesByType',{value:(type:string)=>{assert.equal(type,'resource');reads++;return hooks.resources();}});
 for(const key of ['localStorage','sessionStorage','fetch','XMLHttpRequest'])Object.defineProperty(w,key,{get(){throw Error('No private state or network');}});
 for(const key of ['cookie','body'])Object.defineProperty(d,key,{get(){throw Error('No private document reads');},configurable:true});
 for(const element of Array.from(scripts))for(const key of ['text','textContent','innerHTML','outerHTML','getAttribute'])Object.defineProperty(element,key,{get(){throw Error('Only reflected src is allowed');}});
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());
 return {w,hooks,navigate:(url:string)=>dom.reconfigure({url}),ready:(state:string)=>{ready=state;},counts:()=>({reads,scriptReads}),run:(expected=href):PublicAssetsPageResult=>JSON.parse(JSON.stringify(fn(expected))),close:()=>{for(const key of ['cookie','body'])Reflect.deleteProperty(d,key);w.close();}};
}
const empty:PublicAssetsPageResult={state:'context-changed',entries:[],resourceEntryCount:0,excludedEntryCount:0,truncated:false};

test('serialized synchronous catalog reads resource metadata and reflected script src only; native relative resolution retains exact URLs',()=>{
 const f=fixture([resource(origin+'/assets/main.js','script',10,20)],[origin+'/assets/main.js','/assets/chunk.mjs','../assets/relative.js',origin+'/assets/query.js?secret=x',null]);
 try{const result=f.run();assert.ok(validPublicAssetsPage(result));assert.equal(result.state,'ready');assert.deepEqual(result.entries,[{url:origin+'/assets/main.js',provenance:'both',initiatorType:'script',encodedBodySize:10,decodedBodySize:20},{url:origin+'/assets/chunk.mjs',provenance:'script',initiatorType:'unknown',encodedBodySize:null,decodedBodySize:null},{url:origin+'/assets/relative.js',provenance:'script',initiatorType:'unknown',encodedBodySize:null,decodedBodySize:null}]);assert.equal(result.excludedEntryCount,2);assert.deepEqual(f.counts(),{reads:1,scriptReads:1});assert.doesNotMatch(JSON.stringify(result),/PRIVATE|secret|checkinDate/);}finally{f.close();}
});
test('URL predicate rejects unsafe or rewritten URLs in both serialized producer and closed protocol',()=>{
 const accepted=[origin+'/assets/a.js',origin+'/v2/a-b_c.d~e.mjs',origin+'/a//chunk.js',origin+'/'+'x'.repeat(487)+'.js'];
 const denied=['http://www.hyatt.com/a.js','https://hyatt.com/a.js','https://WWW.HYATT.COM/a.js',origin+':443/a.js','https://user@www.hyatt.com/a.js','https://www.hyatt.com.evil.invalid/a.js',origin+'/a.js?x=1',origin+'/a.js?',origin+'/a.js#x',origin+'/a.js#',origin+'/a%2Ejs',origin+'/a%2fchunk.js',origin+'/a\\chunk.js',origin+'/a/../chunk.js',origin+'/./chunk.js',origin+'/a b.js',origin+'/a\nb.js',origin+'/a\tb.js',origin+'/é.js',origin+'/a@b.js',origin+'/a.js/','/a.js','//www.hyatt.com/a.js',origin+'/a.css',origin+'/a.JS','data:text/javascript,1',...['account','AUTH','login','member','profile','reservation','booking','payment','checkout','session','token','admin','private'].map(value=>origin+'/assets/prefix-'+value+'-suffix.js'),origin+'/'+ 'x'.repeat(490)+'.js'];
 for(const value of accepted)assert.equal(validPublicAssetUrl(value),true,value);for(const value of denied)assert.equal(validPublicAssetUrl(value),false,value);
 const f=fixture([...accepted,...denied].map(value=>resource(value)));try{const result=f.run();assert.ok(validPublicAssetsPage(result));assert.deepEqual(result.entries.map(value=>value.url),accepted.sort());assert.equal(result.excludedEntryCount,denied.length);assert.equal(result.truncated,false);}finally{f.close();}
});
test('dedup merges provenance and resource priorities before ranking, keeping timing metadata across DOM duplicates',()=>{
 const a=origin+'/a.js',b=origin+'/b.js',c=origin+'/c.js',d=origin+'/d.js',e=origin+'/e.js';
 const f=fixture([resource(a,'fetch',500,800),resource(a,'script',100,1000),resource(b,'fetch',999,999),resource(c,'script',0,0),resource(d,'img',null,null),resource(e,null,null,null),resource(a,'other',NaN,-1)],[a,b,d]);
 try{const result=f.run();assert.ok(validPublicAssetsPage(result));assert.deepEqual(result.entries.map(value=>[value.url,value.provenance,value.initiatorType,value.encodedBodySize,value.decodedBodySize]),[[a,'both','script',500,1000],[c,'resource','script',0,0],[b,'both','fetch',999,999],[d,'both','other',null,null],[e,'resource','unknown',null,null]]);assert.equal(result.resourceEntryCount,7);assert.equal(result.excludedEntryCount,0);}finally{f.close();}
});
test('only integer finite body sizes up to sixteen MiB survive; unknown initiators and zero remain distinct from unavailable sizes',()=>{
 const values=[null,undefined,-1,NaN,Infinity,0.5,16*1024*1024+1,'2',0,16*1024*1024];
 const rows=values.map((value,index)=>({...resource(origin+'/size-'+index+'.js',index%2?'':null),encodedBodySize:value,decodedBodySize:value}));
 const f=fixture(rows);try{const result=f.run();assert.ok(validPublicAssetsPage(result));for(const [index,value] of values.entries()){const entry=result.entries.find(entry=>entry.url===origin+'/size-'+index+'.js')!;assert.equal(entry.initiatorType,'unknown');assert.equal(entry.encodedBodySize,index>=8?value:null);assert.equal(entry.decodedBodySize,index>=8?value:null);}assert.equal(result.entries[0]!.encodedBodySize,16*1024*1024);}finally{f.close();}
});
test('sorting happens before result count cap and duplicate resources do not count as output loss',()=>{
 const f=fixture([...Array.from({length:42},(_,index)=>resource(origin+'/asset-'+String(index).padStart(2,'0')+'.js','fetch',index,index)),resource(origin+'/z.js','script',0,0),resource(origin+'/z.js','script',0,0)]);
 try{const result=f.run();assert.ok(validPublicAssetsPage(result));assert.equal(result.entries.length,40);assert.equal(result.entries[0]!.url,origin+'/z.js');assert.equal(result.entries[1]!.encodedBodySize,41);assert.equal(result.truncated,true);assert.equal(result.resourceEntryCount,44);}finally{f.close();}
 const duplicate=fixture(Array.from({length:40},()=>resource(origin+'/single.js')));try{const result=duplicate.run();assert.equal(result.entries.length,1);assert.equal(result.truncated,false);assert.ok(validPublicAssetsPage(result));}finally{duplicate.close();}
});
test('URL character cap retains sorted prefix without cutting or rewriting an entry',()=>{
 const names=Array.from({length:30},(_,index)=>origin+'/'+String(index).padStart(2,'0')+'x'.repeat(473)+'.js');assert.equal(names[0]!.length,500);
 const f=fixture(names.map(name=>resource(name)));try{const result=f.run();assert.ok(validPublicAssetsPage(result));assert.equal(result.entries.length,24);assert.equal(result.entries.reduce((sum,entry)=>sum+entry.url.length,0),12000);assert.equal(result.truncated,true);assert.deepEqual(result.entries.map(entry=>entry.url),names.slice(0,24));}finally{f.close();}
});
test('input scans stop at 512 resources and 128 scripts; counts describe availability and inspected URL exclusions',()=>{
 const rows=Array.from({length:513},(_,index)=>resource(index===512?origin+'/beyond.js':origin+'/same.js'));Object.defineProperty(rows,512,{get(){throw Error('Must not scan resource 513');}});
 const sources=Array.from({length:129},()=>origin+'/same.js');const f=fixture(rows,sources);const scripts=f.hooks.scripts();Object.defineProperty(scripts[128]!,'src',{get(){throw Error('Must not scan script 129');}});
 try{const result=f.run();assert.ok(validPublicAssetsPage(result));assert.equal(result.resourceEntryCount,513);assert.equal(result.entries.length,1);assert.equal(result.entries[0]!.provenance,'both');assert.equal(result.truncated,true);assert.equal(result.excludedEntryCount,0);}finally{f.close();}
 const excluded=fixture(Array.from({length:70000},()=>resource(origin+'/account.js')),Array.from({length:129},()=>origin+'/login.js'));
 try{const result=excluded.run();assert.ok(validPublicAssetsPage(result));assert.equal(result.resourceEntryCount,65535);assert.equal(result.excludedEntryCount,640);assert.equal(result.entries.length,0);assert.equal(result.truncated,true);}finally{excluded.close();}
});
test('original href, origin and readiness guard before and after the scan; exceptions never export partial results',()=>{
 for(const mode of ['href','origin','loading','late-url','late-loading','error']){const f=fixture([resource(origin+'/main.js')]);try{if(mode==='href')f.navigate(href+'&other=1');if(mode==='origin')f.navigate('https://example.invalid/search');if(mode==='loading')f.ready('loading');if(mode==='late-url')f.hooks.resources=()=>{f.navigate(href+'&changed=1');return [resource(origin+'/main.js')];};if(mode==='late-loading')f.hooks.scripts=()=>{f.ready('loading');return [] as any;};if(mode==='error')f.hooks.resources=()=>{throw Error('PRIVATE');};const result=f.run();assert.deepEqual(result,empty);assert.ok(validPublicAssetsPage(result));if(['href','origin','loading'].includes(mode))assert.deepEqual(f.counts(),{reads:0,scriptReads:0});}finally{f.close();}}
});
test('closed validators reject extra fields, non-public URLs, duplicates, wrong ordering and every output bound',()=>{
 const f=fixture([resource(origin+'/a.js','script',20,30),resource(origin+'/b.js','fetch',10,20)]);try{const valid=f.run();assert.ok(validPublicAssetsPage(valid));assert.ok(validPublicAssetEntry(valid.entries[0]));const invalid=(edit:(value:PublicAssetsPageResult)=>void)=>{const value=structuredClone(valid);edit(value);assert.equal(validPublicAssetsPage(value),false,JSON.stringify(value));};
  invalid(value=>{(value as any).private='secret';});invalid(value=>{(value.entries[0] as any).text='secret';});invalid(value=>{value.state='unknown' as any;});invalid(value=>{value.entries[0]!.url=origin+'/account.js';});invalid(value=>{value.entries.push(value.entries[0]!);});invalid(value=>{value.entries.reverse();});invalid(value=>{value.entries[0]!.provenance='other' as any;});invalid(value=>{value.entries[0]!.initiatorType='xmlhttprequest' as any;});invalid(value=>{value.entries[0]!.provenance='script';});invalid(value=>{value.resourceEntryCount=0;});invalid(value=>{value.resourceEntryCount=513;});invalid(value=>{value.entries=Array.from({length:41},(_,index)=>({...value.entries[0]!,url:origin+'/'+String(index).padStart(2,'0')+'.js'}));value.resourceEntryCount=41;});
  invalid(value=>{value.entries=Array.from({length:25},(_,index)=>({...value.entries[0]!,url:origin+'/'+String(index).padStart(2,'0')+'x'.repeat(473)+'.js'}));value.resourceEntryCount=25;});
  for(const bad of [-1,65536,NaN,Infinity,0.5]){invalid(value=>{value.resourceEntryCount=bad;});invalid(value=>{value.excludedEntryCount=bad;});}
  for(const bad of [-1,16*1024*1024+1,NaN,Infinity,0.5]){invalid(value=>{value.entries[0]!.encodedBodySize=bad;});invalid(value=>{value.entries[0]!.decodedBodySize=bad;});}
  assert.equal(validPublicAssetsPage({...empty,resourceEntryCount:1}),false);assert.equal(validPublicAssetsPage({...empty,excludedEntryCount:1}),false);assert.equal(validPublicAssetsPage({...empty,truncated:true}),false);assert.equal(validPublicAssetsPage({...empty,entries:valid.entries}),false);
 }finally{f.close();}
});

test('shared r3 corpus admits exact route syntax only beneath the search chunk prefix without decoding or normalizing',()=>{
 const prefix=origin+'/search/hotels/_next/static/chunks/';
 const accepted=[
  prefix+'app/[locale]/(search)/@slot/page-a.js',
  prefix+'app/[[...parts]]/(group)/page-b.mjs',
  prefix+'app/%5Blocale%5D/%28search%29/%40slot/page-c.js',
  prefix+'app/%5blocale%5d/%28search%29/%40slot/page-d.js',
  prefix+'app/%5Blocale%5d/(search)/@slot/page-e.js',
  prefix+'app/%5blocale%5D/%28search%29/[part]/page-f.js',
  prefix+'app/(.)/[part]/page-g.js',
 ];
 const denied=[
  ...['%2f','%2F','%5c','%5C','%2e','%2E','%3f','%3F','%23','%00','%25','%41','%20','%255B','%5','%5E','%'].map(code=>prefix+'app/'+code+'chunk.js'),
  ...['[locale]','%5Blocale%5D','(group)','%28group%29','@slot','%40slot'].flatMap(segment=>[origin+'/assets/'+segment+'/page.js',origin+'/search/hotels/_next/static/chunks-other/'+segment+'/page.js']),
  prefix+'app/[locale]/../page.js',prefix+'app/(group)/../../page.js',prefix+'app/%5Bpart%5D/../page.js',prefix+'app/./[part]/page.js',
  prefix+'app/%2e%2e/[part]/page.js',prefix+'app/..%2f[part]/page.js',prefix+'app/[part]/page.js?x=1',prefix+'app/(group)/page.js#x',
  prefix+'app/[part]/page.js\u0000',prefix+'app/[part]/page.JS',prefix+'app/[account]/page.js',prefix+'app/%5BLOGIN%5D/page.js',
  prefix.replace('https://www.hyatt.com','https://WWW.HYATT.COM')+'app/[part]/page.js',prefix.replace('/search/','/Search/')+'app/[part]/page.js',
  prefix.replace('www.hyatt.com','www.hyatt.com:443')+'app/[part]/page.js',prefix.replace('/chunks/','/chunks')+'[part]/page.js',
 ];
 for(const value of accepted)assert.equal(validPublicAssetUrl(value),true,value);for(const value of denied)assert.equal(validPublicAssetUrl(value),false,value);
 const f=fixture([...accepted,...denied].map(value=>resource(value)));
 try{const result=f.run();assert.ok(validPublicAssetsPage(result));assert.deepEqual(result.entries.map(entry=>entry.url),[...accepted].sort());assert.equal(result.resourceEntryCount,accepted.length+denied.length);assert.equal(result.excludedEntryCount,denied.length);assert.equal(result.truncated,false);}finally{f.close();}
});
