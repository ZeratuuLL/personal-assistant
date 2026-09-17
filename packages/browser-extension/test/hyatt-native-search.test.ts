import test from 'node:test';
import assert from 'node:assert/strict';
import {performHyattNativeSearch} from '../src/hotel/hyatt-native-search-flow.js';
import {hyattNativeSearchPage} from '../src/hotel/hyatt-native-search-page.js';
import {hyattNativeResultDocument} from '../src/hotel/hyatt-native-result-document.js';
import {hotelDiscoveryPage} from '../src/hotel/discovery-page.js';
import {hotelEntryDocument,type HotelBrowserApi} from '../src/hotel/tabs.js';
import {hyattSettlingStates,hyattNativeSearchVersion,hyattNativeSearchAction,hyattNativeSearchMatches,validHyattNativeSearchRequest,validHyattNativeSearchResult,validHyattNativePageResult,emptyHyattNativeSearch,type HyattNativeSearchRequest} from '../src/hotel/hyatt-native-search-protocol.js';
import {projectHyattUrl,validHyattUrlProjection,publicHyattPath,publicHyattUrl,publicHyattResultPath,publicHyattResultUrl} from '../src/hotel/hyatt-native-search-url.js';
const request:HyattNativeSearchRequest={source:'hyatt',profile:'synthetic',action:hyattNativeSearchAction,destination:'Miami, FL, USA',tabId:37};
const evidence=()=>({readyState:'complete' as const,controls:[{tag:'button' as const,type:null,name:null,id:null,role:null,testId:null,label:'Check-in Date September 16, 2026',relevance:'search' as const}],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]}});
const selection={provenance:'typed-text' as const,selectedLabel:null};
function fixture(){
 const calls:string[]=[],targets:unknown[]=[],forbidden:string[]=[];let href='https://www.hyatt.com/loyalty/en-US?unknown=redacted#only',doc='original-doc',gets=0,pins=0;
 const forbid=(name:string)=>()=>{forbidden.push(name);throw Error('forbidden '+name);};
 const hooks={permission:async()=>true,get:async(_count:number)=>({id:37,url:href,status:'complete',pendingUrl:undefined as string|undefined}),pin:async(_count:number)=>[{documentId:doc,result:'ready'}],resultPin:async(_href:string,_count:number)=>[{documentId:doc,result:'ready'}],select:async()=>[{documentId:doc,result:{outcome:'selection-ready',reason:null,selection,choices:[]}}],submit:async()=>{href='https://www.hyatt.com/public-result?destination=Miami%2C+FL%2C+USA&checkinDate=2026-09-16&adults=2&opaque=private#discarded';doc='result-doc';return [{documentId:'original-doc',result:{outcome:'submission-acknowledged',reason:null,selection,choices:[]}}];},collect:async()=>[{documentId:doc,result:{state:'ready',evidence:evidence()}}]};
 const api:HotelBrowserApi={permissions:{contains:async opts=>{calls.push('permission');assert.deepEqual(opts,{permissions:['scripting'],origins:['https://www.hyatt.com/*']});return hooks.permission();}},windows:{getAll:forbid('windows.getAll'),update:forbid('windows.update')},
  tabs:{get:async id=>{calls.push('get');assert.equal(id,37);return hooks.get(++gets);},create:forbid('tabs.create'),query:forbid('tabs.query'),update:forbid('tabs.update'),remove:forbid('tabs.remove'),onCreated:{addListener:forbid('listener.add'),removeListener:forbid('listener.remove')}},
  runtime:{id:'synthetic',getURL:forbid('runtime.getURL'),onMessage:{addListener:forbid('message.add'),removeListener:forbid('message.remove')}},
  scripting:{executeScript:async opts=>{assert.equal(opts.world,'ISOLATED');assert.equal(opts.injectImmediately,true);assert.equal(opts.target.tabId,37);targets.push(opts.target);
   if(opts.func===hotelEntryDocument){calls.push('pin');assert.deepEqual(opts.args,['hyatt']);return hooks.pin(++pins) as any;}
   if(opts.func===hyattNativeResultDocument){calls.push('result-pin');assert.equal(opts.args.length,1);assert.equal(typeof opts.args[0],'string');return hooks.resultPin(opts.args[0],++pins) as any;}
   if(opts.func===hotelDiscoveryPage){calls.push('collector');assert.deepEqual(opts.args,['hyatt']);return hooks.collect() as any;}
   assert.equal(opts.func,hyattNativeSearchPage);assert.equal(opts.args[0],request.destination);assert.equal(opts.args[1],'https://www.hyatt.com/loyalty/en-US?unknown=redacted#only');calls.push(opts.args[3]);return (opts.args[3]==='select'?hooks.select():hooks.submit()) as any;
  }}
 };
 const run=async(signal=new AbortController().signal)=>{const outcome=await performHyattNativeSearch(request,api,signal);assert.equal(outcome.cleanupComplete,true);assert.ok(hyattNativeSearchMatches(outcome.result,request),JSON.stringify(outcome.result));assert.deepEqual(forbidden,[]);assert.ok(calls.filter(x=>x==='select').length<=1);assert.ok(calls.filter(x=>x==='submit').length<=1);assert.ok(calls.filter(x=>x==='collector').length<=1);assert.doesNotMatch(JSON.stringify(outcome.result),/original-doc|result-doc|tabId|opaque.*private|#discarded/);return outcome.result;};
 return {hooks,calls,targets,run,api,navigate:(url:string,identity=doc)=>{href=url;doc=identity;}};
}
test('native flow acts only on supplied document, settles actual result and reads collector once',async()=>{
 const f=fixture(),r=await f.run();assert.equal(r.outcome,'native-contract');assert.deepEqual(r.selection,selection);assert.equal(r.submission,'acknowledged');assert.equal(r.navigation,'observed');assert.equal(r.contract?.pathname,'/public-result');assert.equal(r.contract?.parameters.find(p=>p.name==='opaque')?.value,null);assert.deepEqual(r.evidence,evidence());assert.equal(f.calls.filter(x=>x==='collector').length,1);assert.deepEqual(f.targets.filter((_,i)=>['select','submit'].includes(f.calls.filter(c=>!['get','permission'].includes(c))[i]!)),[{tabId:37,documentIds:['original-doc']},{tabId:37,documentIds:['original-doc']}]);
 assert.ok(f.calls.indexOf('submit')>f.calls.indexOf('select'));assert.ok(f.targets.some((t:any)=>t.documentIds?.[0]==='result-doc'));
});
test('retained original document is finite retained-form, never native contract or price success',async()=>{
 const f=fixture();f.hooks.submit=async()=>[{documentId:'original-doc',result:{outcome:'submission-acknowledged',reason:null,selection,choices:[]}}];const r=await f.run();assert.equal(r.outcome,'retained-form');assert.equal(r.navigation,'retained-form');assert.equal(r.phase,'completed');assert.equal(r.submission,'acknowledged');assert.equal(f.calls.filter(x=>x==='submit').length,1);
});
test('lost acknowledgement remains unconfirmed and is observed without replay',async()=>{
 for(const navigate of [true,false]){const f=fixture();f.hooks.submit=async()=>{if(navigate)f.navigate('https://www.hyatt.com/public-result','new-doc');throw Error('ack lost');};const r=await f.run();assert.equal(r.submission,'unconfirmed');assert.equal(r.outcome,navigate?'native-contract':'retained-form');assert.equal(f.calls.filter(x=>x==='submit').length,1);}
});
test('offered labels without match and failed selection never submit, repin or read results',async()=>{
 const f=fixture();f.hooks.select=async()=>[{documentId:'original-doc',result:{outcome:'selection-unverified',reason:'choices-unmatched',selection:null,choices:['Miami Beach, FL, USA']}}] as any;const r=await f.run();assert.equal(r.outcome,'selection-unverified');assert.deepEqual(r.choices,['Miami Beach, FL, USA']);assert.equal(r.diagnostic?.stage,'selection');assert.equal(f.calls.includes('submit'),false);assert.equal(f.calls.includes('collector'),false);
});
test('wrong origins, initial public paths, loading, pending and missing tabs fail before filling',async()=>{
 for(const bad of ['https://www.marriott.com/','https://user:secret@www.hyatt.com/','https://www.hyatt.com/account/','https://www.hyatt.com/other-public']){const f=fixture();f.navigate(bad);assert.equal((await f.run()).outcome,'site-changed');assert.equal(f.calls.includes('select'),false);}
 for(const kind of ['missing','pending','loading']){const f=fixture(),get=f.hooks.get;f.hooks.get=async n=>kind==='missing'?undefined as any:{...await get(n),...(kind==='pending'?{pendingUrl:'https://www.hyatt.com/'}:{status:'loading'})};assert.equal((await f.run()).outcome,'site-changed');assert.equal(f.calls.includes('select'),false);}
});
test('pre-submit full href and document checks prevent click after replacement',async()=>{
 for(const kind of ['href','document']){const f=fixture(),select=f.hooks.select;f.hooks.select=async()=>{const r=await select();f.navigate(kind==='href'?'https://www.hyatt.com/loyalty/en-US?changed=yes':'https://www.hyatt.com/loyalty/en-US?unknown=redacted#only',kind==='document'?'replacement':'original-doc');return r;};const r=await f.run();assert.equal(r.outcome,'site-changed');assert.equal(r.submission,'not-attempted');assert.equal(f.calls.includes('submit'),false);}
});
test('pending navigation samples reset settling and cannot become settled collector evidence',async()=>{
 const f=fixture(),get=f.hooks.get;f.hooks.get=async n=>{const r=await get(n);return n===7?{...r,status:'loading',pendingUrl:'https://www.hyatt.com/public-result'}:r;};const r=await f.run();assert.equal(r.outcome,'native-contract');assert.ok(f.calls.filter(c=>c==='get').length>10);
});
test('changed result identity and malformed/private collector payload discard all evidence',async()=>{
 for(const kind of ['document','private','source-specific']){const f=fixture(),collect=f.hooks.collect;f.hooks.collect=async()=>{const r=await collect();if(kind==='document')f.navigate('https://www.hyatt.com/public-result','replacement');else(r[0]!.result.evidence as any)[kind==='private'?'rawHTML':'pageText']=kind==='private'?'private':[{kind:'heading',text:'Find hotels'}];return r;};const r=await f.run();assert.equal(r.outcome,'site-changed');assert.equal(r.evidence,null);assert.equal(r.contract,null);assert.equal(f.calls.filter(c=>c==='collector').length,1);}
});
test('permission, invalid requests and cancellation do not touch unintended browser APIs',async()=>{
 const denied=fixture();denied.hooks.permission=async()=>false;const r=await denied.run();assert.equal(r.outcome,'permission-required');assert.deepEqual(denied.calls,['permission']);
 const aborted=fixture(),controller=new AbortController();controller.abort();assert.equal((await aborted.run(controller.signal)).outcome,'cancelled');assert.deepEqual(aborted.calls,[]);
 for(const tabId of [0,2147483648])await assert.rejects(performHyattNativeSearch({...request,tabId},aborted.api,new AbortController().signal));
 const f=fixture(),select=f.hooks.select,c=new AbortController();f.hooks.select=async()=>{const r=await select();c.abort();return r;};assert.equal((await f.run(c.signal)).outcome,'cancelled');assert.equal(f.calls.includes('submit'),false);
});
test('overall deadline and hung selection obey finite bounds without submission replay',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);const f=fixture();f.hooks.select=async()=>{now+=60000;return [{documentId:'original-doc',result:{outcome:'selection-ready',reason:null,selection,choices:[]}}];};const r=await f.run();assert.equal(r.outcome,'timeout');assert.equal(r.diagnostic?.elapsedMs,60000);assert.equal(f.calls.includes('submit'),false);
 now=1000;t.mock.timers.enable({apis:['setTimeout']});const hung=fixture();hung.hooks.select=()=>new Promise(()=>{});const pending=hung.run();for(let i=0;i<100;i++)await Promise.resolve();t.mock.timers.tick(18000);assert.equal((await pending).outcome,'timeout');assert.equal(hung.calls.includes('submit'),false);
});
test('strict protocol independently gates source/id, provenance, finite diagnostics and evidence',()=>{
 assert.ok(validHyattNativeSearchRequest(request));for(const extra of [{tabId:0},{tabId:'37'},{source:'marriott'},{url:'https://www.hyatt.com/'},{destination:'person@example.com'}])assert.equal(validHyattNativeSearchRequest({...request,...extra}),false);
 const failure=emptyHyattNativeSearch(request,'timeout','selection','deadline',18000);assert.ok(hyattNativeSearchMatches(failure,request));
 for(const extra of [{inspection:null},{tabId:37},{context:'authenticated'},{diagnostic:{stage:'selection',reason:'invented',elapsedMs:18000}},{diagnostic:null},{choices:['person@example.com']},{selection:{provenance:'typed-text',selectedLabel:'Miami'}}])assert.equal(validHyattNativeSearchResult({...failure,...extra}),false);
 assert.equal(hyattNativeSearchMatches(failure,{...request,profile:'other'}),false);
 const ready={...failure,outcome:'native-contract',phase:'completed',diagnostic:null,selection,submission:'unconfirmed',navigation:'observed',contract:projectHyattUrl('https://www.hyatt.com/public-result?q=Miami%2C+FL%2C+USA',request.destination),evidence:evidence()};assert.ok(validHyattNativeSearchResult(ready));
 for(const extra of [{selection:{provenance:'offered-option',selectedLabel:'Orlando'}},{navigation:'retained-form'},{evidence:{...evidence(),pageText:[]}},{contract:{...ready.contract,rawHref:'private'}}])assert.equal(validHyattNativeSearchResult({...ready,...extra}),false);
 assert.equal(validHyattNativePageResult({outcome:'selection-ready',reason:null,selection,choices:['Miami']},'select'),false);
 assert.equal(validHyattNativePageResult({outcome:'submission-acknowledged',reason:null,selection,choices:[]},'select'),false);
});
test('URL projection keeps actual public path and only classified safe values, with no invented route',()=>{
 const p=projectHyattUrl('https://www.hyatt.com/whatever-public?q=Miami%2C+FL%2C+USA&checkinDate=2026-02-29&checkoutDate=2028-02-29&adults=2&opaque=email%40example.com#private',request.destination)!;
 assert.equal(p.pathname,'/whatever-public');assert.deepEqual(p.parameters.map(row=>row.kind),['submitted-destination','omitted','date','count','omitted']);assert.ok(validHyattUrlProjection(p,request.destination));assert.doesNotMatch(JSON.stringify(p),/email@example|#private|https:/);
 for(const href of ['http://www.hyatt.com/public','https://foreign.example/public','https://user:password@www.hyatt.com/public','https://www.hyatt.com/confirmation','https://www.hyatt.com/res/en-US/find'])assert.equal(projectHyattUrl(href,request.destination),null);
 for(const name of ['checkoutDate','checkOutDate','check_out_date','check-out-date']){const date=projectHyattUrl('https://www.hyatt.com/public?'+name+'=2026-09-17',request.destination)!;assert.equal(date.parameters[0]?.kind,'date');assert.ok(validHyattUrlProjection(date,request.destination));}
 const redacted=projectHyattUrl('https://www.hyatt.com/public?checkinDate=2026-09-16&checkoutDate=2026-09-17&sessionToken=private&loyalty=private&checkoutToken=private&checkout=private&bad%5Bname%5D=secret',request.destination)!;
 assert.deepEqual(redacted.parameters.map(p=>p.name),['checkinDate','checkoutDate']);assert.equal(redacted.rowsOmitted,5);assert.ok(validHyattUrlProjection(redacted,request.destination));assert.doesNotMatch(JSON.stringify(redacted),/sessionToken|loyalty|checkoutToken|bad|private|secret/);
 const onlyPrivate=projectHyattUrl('https://www.hyatt.com/public?sessionToken=secret',request.destination)!;assert.deepEqual(onlyPrivate.parameters,[]);assert.equal(onlyPrivate.rowsOmitted,1);assert.ok(validHyattUrlProjection(onlyPrivate,request.destination));assert.equal(validHyattUrlProjection({...onlyPrivate,rowsOmitted:257},request.destination),false);assert.equal(validHyattUrlProjection({...redacted,rowsOmitted:255},request.destination),false);
 assert.ok(publicHyattPath('/loyalty/en-US'));assert.equal(publicHyattPath('/loyalty/other'),false);assert.equal(publicHyattPath('/%61ccount'),false);
 assert.equal(validHyattUrlProjection({...p,parameters:[{name:'opaque',kind:'count',value:'1234567'}]},request.destination),false);
});

const observedResultPath='/search/hotels/en-US/Miami,%20FL,%20USA';
test('r2 result-only projection accepts observed comma/space destination and full normalized own match',()=>{
 for(const pathname of [observedResultPath,'/search/hotels/en-US/Miami%2C%20FL%2C%20USA','/search/hotels/en-US/miami-fl-usa']){
  assert.ok(publicHyattResultPath(pathname,request.destination));
  const href='https://www.hyatt.com'+pathname+'?sessionToken=secret#discarded';
  assert.ok(publicHyattResultUrl(href,request.destination));
  const projected=projectHyattUrl(href,request.destination)!;
  assert.equal(projected.pathname,pathname);assert.equal(projected.rowsOmitted,1);
  assert.ok(validHyattUrlProjection(projected,request.destination));assert.doesNotMatch(JSON.stringify(projected),/sessionToken|secret|discarded/);
 }
 assert.equal(publicHyattPath(observedResultPath),false);assert.equal(publicHyattUrl('https://www.hyatt.com'+observedResultPath),null);
 for(const pathname of ['/','/loyalty/en-US','/public-result'])assert.ok(publicHyattResultPath(pathname,request.destination));
});
test('r2 observed route rejects mismatches, malformed encoding, extra segments, private text and unverified locales',()=>{
 const bad=['/search/hotels/en-US/Other','/search/hotels/en-US/Miami','/search/hotels/fr-FR/MiamiFLUSA','/search/hotels/en-US/',observedResultPath+'/extra','/search/hotels/en-US/Miami%2FFLUSA','/search/hotels/en-US/Miami%5CFLUSA','/search/hotels/en-US/Miami%252C%2520FL%252C%2520USA','/search/hotels/en-US/Miami%00FLUSA','/search/hotels/en-US/Miami%7FFLUSA','/search/hotels/en-US/Miami%C2%85FLUSA','/search/hotels/en-US/Miami%C2%9FFLUSA','/search/hotels/en-US/Miami%ZZFLUSA','/search/hotels/en-US/Miami%FLUSA','/search/hotels/en-US/Miami%FFFLUSA','/search/hotels/en-US/Miami%20FL%20USA%25','/search/hotels/en-US/account','/account/','/payment/','/res/confirmation','/search/hotels/en-US/'+('M'.repeat(161))];
 for(const pathname of bad){assert.equal(publicHyattResultPath(pathname,request.destination),false,pathname);assert.equal(projectHyattUrl('https://www.hyatt.com'+pathname,request.destination),null,pathname);assert.equal(validHyattUrlProjection({pathname,parameters:[],rowsOmitted:0},request.destination),false,pathname);}
 for(const href of ['http://www.hyatt.com'+observedResultPath,'https://other.hyatt.com'+observedResultPath,'https://user:secret@www.hyatt.com'+observedResultPath])assert.equal(publicHyattResultUrl(href,request.destination),null);
});
test('r2 observed result settles after one offered submit with exact result pins and strict protocol',async()=>{
 const f=fixture(),offered={provenance:'offered-option' as const,selectedLabel:request.destination};
 f.hooks.select=async()=>[{documentId:'original-doc',result:{outcome:'selection-ready',reason:null,selection:offered,choices:[]}}] as any;
 f.hooks.submit=async()=>{f.navigate('https://www.hyatt.com'+observedResultPath,'result-doc');return [{documentId:'original-doc',result:{outcome:'submission-acknowledged',reason:null,selection:offered,choices:[]}}] as any;};
 const r=await f.run();assert.equal(r.outcome,'native-contract');assert.equal(r.submission,'acknowledged');assert.deepEqual(r.selection,offered);assert.equal(r.contract?.pathname,observedResultPath);assert.equal(f.calls.filter(x=>x==='submit').length,1);assert.equal(f.calls.filter(x=>x==='collector').length,1);
 assert.ok(validHyattNativeSearchResult(r));assert.equal(validHyattNativeSearchResult({...r,contract:{...r.contract,pathname:'/search/hotels/en-US/Other'}}),false);
 assert.equal(validHyattNativeSearchResult({...r,contract:{...r.contract,pathname:'/search/hotels/fr-FR/MiamiFLUSA'}}),false);
 for(const destination of ['Miami Beach, FL, USA','New York, NY, USA'])assert.equal(validHyattNativeSearchResult({...r,destination,selection:{provenance:'typed-text',selectedLabel:null}}),false);
});
test('r2 entry/pre-submit guards reject result routes; post-submit and collector guards keep matching destination',async()=>{
 const href='https://www.hyatt.com'+observedResultPath;
 const initial=fixture();initial.navigate(href);const r=await initial.run();assert.equal(r.diagnostic?.stage,'initial-pin');assert.equal(initial.calls.includes('select'),false);
 const before=fixture(),select=before.hooks.select;before.hooks.select=async()=>{const selected=await select();before.navigate(href,'original-doc');return selected;};const b=await before.run();assert.equal(b.diagnostic?.stage,'pre-submit-pin');assert.equal(b.submission,'not-attempted');assert.equal(before.calls.includes('submit'),false);
 for(const path of ['/search/hotels/en-US/Other','/search/hotels/fr-FR/MiamiFLUSA']){const after=fixture();after.hooks.submit=async()=>{after.navigate('https://www.hyatt.com'+path,'result-doc');return [{documentId:'original-doc',result:{outcome:'submission-acknowledged',reason:null,selection,choices:[]}}];};const a=await after.run();assert.equal(a.diagnostic?.stage,'settling');assert.equal(a.diagnostic?.reason,'public-url');assert.equal(after.calls.includes('collector'),false);}
 const changed=fixture(),collect=changed.hooks.collect;changed.hooks.submit=async()=>{changed.navigate(href,'result-doc');return [{documentId:'original-doc',result:{outcome:'submission-acknowledged',reason:null,selection,choices:[]}}];};changed.hooks.collect=async()=>{const e=await collect();changed.navigate('https://www.hyatt.com/search/hotels/en-US/Other','result-doc');return e;};const c=await changed.run();assert.equal(c.diagnostic?.stage,'result-evidence');assert.equal(c.evidence,null);assert.equal(c.contract,null);assert.equal(changed.calls.filter(x=>x==='collector').length,1);
});

test('r3 loading tab with ready committed result passes two samples and both evidence guards',async()=>{
 const f=fixture(),get=f.hooks.get;f.hooks.get=async n=>({...await get(n),status:f.calls.includes('submit')?'loading':'complete'});
 const r=await f.run();assert.equal(r.outcome,'native-contract');assert.equal(r.diagnostic,null);assert.equal(f.calls.filter(c=>c==='result-pin').length,4);assert.equal(f.calls.filter(c=>c==='collector').length,1);assert.equal(f.calls.filter(c=>c==='submit').length,1);
 assert.ok(f.targets.slice(-3).every((target:any)=>target.documentIds?.[0]==='result-doc'));
});
test('r3 initial and pre-submit loading remain strict and diagnostics outside settling are null',async()=>{
 for(const beforeSelection of [true,false]){const f=fixture(),get=f.hooks.get;f.hooks.get=async n=>({...await get(n),status:beforeSelection||f.calls.includes('select')?'loading':'complete'});const r=await f.run();assert.equal(r.outcome,'site-changed');assert.equal(r.diagnostic?.stage,beforeSelection?'initial-pin':'pre-submit-pin');assert.equal(r.diagnostic?.settlingState,null);assert.equal(f.calls.includes('submit'),false);}
});
test('r3 transient injected href disagreement resets stability, while committed guard disagreement is terminal',async()=>{
 const transient=fixture(),pin=transient.hooks.resultPin;let count=0;transient.hooks.resultPin=async(h,n)=>{const r=await pin(h,n);if(++count===2)r[0]!.result='untrusted';return r;};const r=await transient.run();assert.equal(r.outcome,'native-contract');assert.equal(count,6);assert.equal(transient.calls.filter(c=>c==='collector').length,1);
 for(const when of [3,4]){const terminal=fixture(),ready=terminal.hooks.resultPin;let pins=0;terminal.hooks.resultPin=async(h,n)=>{const r=await ready(h,n);if(++pins===when)r[0]!.result='untrusted';return r;};const failure=await terminal.run();assert.equal(failure.outcome,'site-changed');assert.equal(failure.diagnostic?.stage,'result-evidence');assert.equal(failure.diagnostic?.settlingState,null);assert.equal(failure.evidence,null);assert.equal(terminal.calls.filter(c=>c==='collector').length,when===3?0:1);}
});
test('r3 loop tab snapshot disagreement resets, committed changed document never repins',async()=>{
 const transient=fixture(),get=transient.hooks.get;let switched=false;transient.hooks.resultPin=async(h)=>{if(!switched){switched=true;transient.navigate(h+'?changed=yes','result-doc');}return [{documentId:'result-doc',result:'ready'}];};const r=await transient.run();assert.equal(r.outcome,'native-contract');assert.ok(transient.calls.filter(c=>c==='result-pin').length>=5);
 for(const guard of [3,4]){const f=fixture(),pin=f.hooks.resultPin;let n=0;f.hooks.resultPin=async(h,count)=>{const r=await pin(h,count);if(++n===guard)r[0]!.documentId='changed-doc';return r;};const failure=await f.run();assert.equal(failure.diagnostic?.stage,'result-evidence');assert.equal(failure.evidence,null);assert.equal(failure.contract,null);assert.equal(f.calls.filter(c=>c==='collector').length,guard===3?0:1);}
});
test('r3 bounded settling retains total last observations without collector or action replay',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);
 for(const state of ['pending-navigation','tab-unavailable','document-loading','awaiting-stability'] as const){
  now=1000;const f=fixture(),get=f.hooks.get,pin=f.hooks.resultPin;let results=0;
  f.hooks.get=async n=>{const r=await get(n);if(f.calls.includes('submit')){if(state==='pending-navigation'||state==='tab-unavailable'){now+=2000;return state==='pending-navigation'?{...r,pendingUrl:'https://www.hyatt.com/public-result'}:undefined as any;}}return r;};
  f.hooks.resultPin=async(h,n)=>{now+=2000;const r=await pin(h,n);if(state==='document-loading')r[0]!.result='loading';if(state==='awaiting-stability')r[0]!.documentId='candidate-'+(++results%2);return r;};
  const r=await f.run();assert.equal(r.outcome,'timeout');assert.equal(r.diagnostic?.reason,'deadline');assert.equal(r.diagnostic?.settlingState,state);assert.equal(f.calls.includes('collector'),false);assert.equal(f.calls.filter(c=>c==='submit').length,1);
 }
});
test('r3 only actual bounded read timeout supersedes the prior settling observation',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const f=fixture();let count=0;f.hooks.resultPin=async()=>++count===1?[{documentId:'result-doc',result:'loading'}]:new Promise(()=>{});
 const pending=f.run();for(let i=0;i<100;i++)await Promise.resolve();assert.equal(count,1);t.mock.timers.tick(250);for(let i=0;i<100;i++)await Promise.resolve();assert.equal(count,2);t.mock.timers.tick(2500);const r=await pending;assert.equal(r.outcome,'timeout');assert.equal(r.diagnostic?.reason,'deadline');assert.equal(r.diagnostic?.settlingState,'read-timeout');assert.equal(f.calls.includes('collector'),false);
});
test('r3 settling diagnostics require nullable closed state and reject wrong phases or stale shapes',()=>{
 assert.equal(hyattNativeSearchVersion,2);
 for(const settlingState of [null,...hyattSettlingStates]){const r=emptyHyattNativeSearch(request,'timeout','settling','deadline',12000,settlingState);assert.ok(validHyattNativeSearchResult(r));}
 const r=emptyHyattNativeSearch(request,'timeout','settling','deadline',12000);
 for(const state of ['invented','https://www.hyatt.com/private',{},1])assert.equal(validHyattNativeSearchResult({...r,diagnostic:{...r.diagnostic,settlingState:state}}),false);
 const diagnostic={...r.diagnostic};delete (diagnostic as any).settlingState;assert.equal(validHyattNativeSearchResult({...r,diagnostic}),false);
 assert.equal(validHyattNativeSearchResult({...r,phase:'selection',diagnostic:{...r.diagnostic,stage:'selection',settlingState:'document-loading'}}),false);
});

test('r3 unavailable wrong-ID/non-string tabs map to tab-unavailable and unobserved settling stays null',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);
 for(const variant of ['id','url']){now=1000;const f=fixture(),get=f.hooks.get;f.hooks.get=async n=>{const r=await get(n);if(f.calls.includes('submit')){now+=2000;return {...r,...(variant==='id'?{id:38}:{url:undefined})} as any;}return r;};const r=await f.run();assert.equal(r.diagnostic?.settlingState,'tab-unavailable');assert.equal(r.outcome,'timeout');assert.equal(f.calls.includes('collector'),false);}
 now=1000;const f=fixture(),get=f.hooks.get;f.hooks.get=async n=>{if(f.calls.includes('submit'))throw Error('Read failed');return get(n);};const r=await f.run();assert.equal(r.diagnostic?.stage,'settling');assert.equal(r.diagnostic?.settlingState,null);assert.equal(r.diagnostic?.reason,'read-failed');
});

test('r3 bounded pause expiry preserves the last real settling observation rather than claiming read-timeout',async t=>{
 let now=1000,inPause=false;t.mock.method(Date,'now',()=>now);t.mock.timers.enable({apis:['setTimeout']});const schedule=setTimeout;
 t.mock.method(globalThis,'setTimeout',((callback:()=>void,ms:number)=>{const timer=schedule(callback,ms);if(inPause&&ms===250)now=13000;return timer;}) as typeof setTimeout);
 const f=fixture(),get=f.hooks.get;f.hooks.get=async n=>{const r=await get(n);if(f.calls.includes('submit')){inPause=true;return {...r,pendingUrl:'https://www.hyatt.com/public-result'};}return r;};
 const pending=f.run();for(let i=0;i<100;i++)await Promise.resolve();assert.equal(now,13000);t.mock.timers.tick(1);const r=await pending;assert.equal(r.outcome,'timeout');assert.equal(r.diagnostic?.reason,'deadline');assert.equal(r.diagnostic?.settlingState,'pending-navigation');assert.equal(f.calls.includes('collector'),false);assert.equal(f.calls.filter(c=>c==='submit').length,1);
});
