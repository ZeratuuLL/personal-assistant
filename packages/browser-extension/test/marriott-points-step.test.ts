import test from 'node:test';
import assert from 'node:assert/strict';
import {marriottPointsLabel,marriottPairedPoints,performMarriottPointsStep} from '../src/hotel/marriott-points-step.js';
import {marriottNativePointsPage} from '../src/hotel/marriott-points-native-page.js';
import {marriottPointsRenderedPage} from '../src/hotel/marriott-points-rendered-page.js';
import {buildMarriottDirectResultsUrl} from '../src/hotel/marriott-public-query.js';
import {buildMarriottPointsUrl} from '../src/hotel/marriott-points-url.js';
import {emptyMarriottPublicPrices,marriottPublicPricesMatch,validMarriottPublicPriceRequest,validMarriottPointsPart,type MarriottPublicPriceRequest} from '../src/hotel/marriott-public-price-protocol.js';
import {HotelFlowError,type HotelActivationPin} from '../src/hotel/tabs.js';

const query={destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:3};
const cashHref=buildMarriottDirectResultsUrl(query)!,pointsHref=buildMarriottPointsUrl(query)!;
const cash:HotelActivationPin={documentId:'cash-doc',href:cashHref},names=['JW Marriott Miami','Miami Marriott'];
const evidence=(candidates:{name:string|null;tokens:any[]}[],candidateCount=candidates.length)=>({destination:'equal',checkIn:'equal',checkOut:'equal',guests:'equal',candidateCount,noNumberCount:0,truncated:false,candidates,region:'main',anchorFamilies:{availabilityCalendar:candidateCount,property:0,search:0,other:0},unanchored:{count:0,truncated:false,labels:[]},messages:{noResults:0,unavailable:0}});

test('points labels are strict: one integer and a points word, per night only when stated',()=>{
 assert.deepEqual(marriottPointsLabel([60000,'points','/','night']),{points:60000,unit:'per-night'});
 assert.deepEqual(marriottPointsLabel(['from',45000,'pts']),{points:45000,unit:'unverified'});
 assert.deepEqual(marriottPointsLabel([30000,'point','per','night']),{points:30000,unit:'per-night'});
 for(const tokens of [['cash','+','points',30000,'+','$',150],[60000,'points','/','stay'],[60000,'points','total'],['avg',60000,'points'],[60000],[0,'points'],[1.5,'points'],[60000,'points','/','night','W'],['W',60000,'points'],[60000,'USD']])assert.equal(marriottPointsLabel(tokens as any),null,JSON.stringify(tokens));
});
test('pairing keeps only verified cash names and drops a name with conflicting labels',()=>{
 assert.deepEqual(marriottPairedPoints([{name:'JW Marriott Miami',tokens:[60000,'points','/','night']},{name:'Unverified Hotel',tokens:[1,'points']},{name:null,tokens:[2,'points']},{name:'Miami Marriott',tokens:[40000,'points']},{name:'Miami Marriott',tokens:[41000,'points']}],names),[{name:'JW Marriott Miami',points:60000,unit:'per-night'}]);
 assert.deepEqual(marriottPairedPoints([{name:'JW Marriott Miami',tokens:['cash','+','points',1]},{name:'JW Marriott Miami',tokens:[60000,'points']}],names),[]);
});
test('protocol: points ride only on direct requests and pair only with verified cash names',()=>{
 const direct:MarriottPublicPriceRequest={source:'marriott',profile:'personal',action:'search-public-prices-direct-v1',query,scanLimit:40,points:true};
 assert.equal(validMarriottPublicPriceRequest(direct),true);assert.equal(validMarriottPublicPriceRequest({...direct,action:'search-public-prices-v1'}),false);assert.equal(validMarriottPublicPriceRequest({...direct,points:false}),false);
 const empty=emptyMarriottPublicPrices(direct,'timeout');assert.deepEqual(empty.points,{status:'unverified',reason:'cash-not-ready',properties:[]});assert.equal(marriottPublicPricesMatch(empty,direct),true);
 assert.equal(marriottPublicPricesMatch({...empty,points:{status:'unverified',reason:'readiness-expired',properties:[]}},direct),false,'without cash, only cash-not-ready');
 const {points:_points,...withoutPoints}=empty;assert.equal(marriottPublicPricesMatch(withoutPoints,direct),false);assert.equal(marriottPublicPricesMatch(empty,{...direct,points:undefined} as any),false);
 assert.equal(validMarriottPointsPart({status:'captured',reason:null,properties:[{name:'JW Marriott Miami',points:60000,unit:'per-night'}]},names),true);
 for(const part of [{status:'captured',reason:null,properties:[]},{status:'captured',reason:null,properties:[{name:'Other',points:1,unit:'per-night'}]},{status:'captured',reason:null,properties:[{name:'JW Marriott Miami',points:1,unit:'stay'}]},{status:'unverified',reason:'PRIVATE',properties:[]},{status:'unverified',reason:'site-changed',properties:[{name:'JW Marriott Miami',points:1,unit:'per-night'}]},{status:'captured',reason:null,properties:[{name:'JW Marriott Miami',points:1,unit:'per-night',raw:'x'}]}])
  assert.equal(validMarriottPointsPart(part,names),false,JSON.stringify(part));
});

// A scripted page: the native actuator, the tab's documents, and the rendered reader.
// `cashPin`: the pre-action cash pin read throws; `readError`: the rendered read script throws.
function page(options:{select?:string|Error;confirm?:string;submit?:string;transition?:'points'|'cash'|'other'|'never';reads?:any[];rewrite?:string;pointsUrl?:string;cashPin?:Error;readError?:Error}={}){
 const calls:string[]=[];let transitioned=false,rendered=0;const reads=[...(options.reads??[{state:'read',evidence:evidence([{name:'JW Marriott Miami',tokens:[60000,'points','/','night']}])}])];
 const api:any={scripting:{executeScript:async(o:any)=>{
  if(o.func===marriottNativePointsPage){const mode=o.args[2];calls.push(mode);assert.deepEqual(o.target.documentIds,[cash.documentId]);const reply=mode==='select-points'?options.select??'issued':mode==='confirm-points'?options.confirm??'confirmed':options.submit??'issued';if(reply instanceof Error)throw reply;if(mode==='submit'&&options.transition!=='never')transitioned=true;return [{documentId:cash.documentId,result:{outcome:reply}}];}
  if(o.func===marriottPointsRenderedPage){calls.push('rendered');rendered++;if(options.readError)throw options.readError;assert.deepEqual(o.target.documentIds,['points-doc']);assert.equal(o.args[0],options.pointsUrl??pointsHref);return [{documentId:'points-doc',result:reads.length>1?reads.shift():reads[0]}];}
  throw Error('unexpected injection');
 }}};
 // `rewrite`: the points document's own URL after its first rendered read (same document).
 let pins=0;
 const tabs:any={marriottDestinationDocument:async(_id:number,expected?:HotelActivationPin,_stage?:string,_observe?:unknown,sameUrl:(a:string,b:string)=>boolean=(a,b)=>a===b)=>{
  if(++pins===1&&options.cashPin){calls.push('cash-pin');throw options.cashPin;}
  const current=transitioned&&options.transition!=='cash'?options.transition==='other'?{documentId:'other-doc',href:'https://www.marriott.com/sign-in.mi'}:{documentId:'points-doc',href:rendered&&options.rewrite?options.rewrite:options.pointsUrl??pointsHref}:{documentId:cash.documentId,href:cashHref};
  if(expected&&(expected.documentId!==current.documentId||!sameUrl(expected.href,current.href)))throw new HotelFlowError('site-changed');return current;
 }};
 return {api,tabs,calls};
}
const run=(p:ReturnType<typeof page>,end=Date.now()+60000,signal=new AbortController().signal)=>performMarriottPointsStep(p.tabs,p.api,1,cash,query,names,end,signal);

test('native select, confirm and submit run once each, then paired labels are captured on the exact points document',async()=>{
 const p=page(),part=await run(p);
 assert.deepEqual(part,{status:'captured',reason:null,properties:[{name:'JW Marriott Miami',points:60000,unit:'per-night'}]});
 assert.deepEqual(p.calls,['select-points','confirm-points','submit','rendered']);
});
test('unverified controls stop before any further action; a lost selection only observes the transition',async()=>{
 const controls=page({select:'controls-unverified'});assert.deepEqual(await run(controls),{status:'unverified',reason:'controls-unverified',properties:[]});assert.deepEqual(controls.calls,['select-points']);
 const unconfirmed=page({confirm:'unverified'});assert.deepEqual(await run(unconfirmed),{status:'unverified',reason:'actuation-unverified',properties:[]});assert.equal(unconfirmed.calls.includes('submit'),false);
 const lost=page({select:Error('PRIVATE lost acknowledgement'),transition:'never'});assert.deepEqual(await run(lost,Date.now()+1500),{status:'unverified',reason:'transition-unverified',properties:[]});assert.deepEqual(lost.calls,['select-points']);
});
test('a foreign transition, no paired label or a changed rendered context keeps cash with a finite reason',async()=>{
 assert.deepEqual(await run(page({transition:'other'})),{status:'unverified',reason:'transition-unverified',properties:[]});
 assert.deepEqual(await run(page({reads:[{state:'read',evidence:evidence([{name:'Unverified Hotel',tokens:[60000,'points']}])}]}),Date.now()+3000),{status:'unverified',reason:'no-paired-points',properties:[]});
 assert.deepEqual(await run(page({reads:[{state:'read',evidence:evidence([])}]}),Date.now()+3000),{status:'unverified',reason:'readiness-expired',properties:[]});
 // A rejected context on the unchanged document is a read failure; an actual refused change is a page change.
 assert.deepEqual(await run(page({reads:[{state:'context-changed'}]})),{status:'unverified',reason:'points-read-failed',properties:[]});
 assert.deepEqual(await run(changing([{state:'context-changed'}],[{documentId:'points-doc-2',href:cashHref}])),{status:'unverified',reason:'points-page-changed',properties:[]});
 assert.deepEqual(await run(page({reads:[{state:'read',evidence:{...evidence([{name:'JW Marriott Miami',tokens:[60000,'points']}]),checkIn:'not-equal'}}]})),{status:'unverified',reason:'header-mismatch',properties:[]});
 assert.deepEqual(await run(page({reads:[{state:'read',evidence:{secret:'PRIVATE'}}]})),{status:'unverified',reason:'site-changed',properties:[]});
});
test('a presentation-only rewrite of the settled points URL still captures; a semantic change never does',async()=>{
 const paired={state:'read',evidence:evidence([{name:'JW Marriott Miami',tokens:[60000,'points','/','night']}])};
 for(const rewrite of [pointsHref+'#/0/',pointsHref+'&deviceType=desktop-web&view=list#/0/']){
  const p=page({rewrite,reads:[{state:'read',evidence:evidence([])},paired]});
  assert.deepEqual(await run(p),{status:'captured',reason:null,properties:[{name:'JW Marriott Miami',points:60000,unit:'per-night'}]},rewrite);
  assert.deepEqual(p.calls,['select-points','confirm-points','submit','rendered','rendered']);
 }
 const at=(key:string,value:string)=>{const u=new URL(pointsHref);u.searchParams.set(key,value);return u.href;};
 for(const rewrite of [at('useRewardsPoints','false'),at('fromDate','11/24/2026'),at('t-end','2026-11-27'),at('numAdultsPerRoom','1'),pointsHref+'&unknown=x',pointsHref+'&view=map']){
  const p=page({rewrite});
  assert.deepEqual(await run(p),{status:'unverified',reason:'final-pin-changed',properties:[]},rewrite);
  assert.deepEqual(p.calls,['select-points','confirm-points','submit','rendered']);
 }
});
test('cancellation is the only error the points step throws',async()=>{
 const controller=new AbortController();controller.abort();await assert.rejects(run(page({select:Error('cancel')}),Date.now()+60000,controller.signal));
});

test('an unchanged accepted mobile points URL remains readable but its presentation value cannot drift',async()=>{
 const url=new URL(pointsHref);url.searchParams.set('t-start',query.checkIn);url.searchParams.set('t-end',query.checkOut);url.searchParams.set('deviceType','mobile-web');const mobile=url.href;
 assert.equal((await run(page({pointsUrl:mobile}))).status,'captured');
 assert.deepEqual(await run(page({pointsUrl:mobile,rewrite:mobile.replace('mobile-web','desktop-web')})),{status:'unverified',reason:'final-pin-changed',properties:[]});
});
// A page whose points document may change after a rendered read reports `context-changed`:
// each such read applies the next queued document to the tab. Records every pin deadline.
function changing(reads:any[],changes:HotelActivationPin[]=[]){
 const calls:string[]=[],deadlines:number[]=[],queue=[...reads];let current:HotelActivationPin|null=null;
 const api:any={scripting:{executeScript:async(o:any)=>{
  if(o.func===marriottNativePointsPage){const mode=o.args[2];calls.push(mode);if(mode==='submit')current={documentId:'points-doc',href:pointsHref};return [{documentId:cash.documentId,result:{outcome:mode==='confirm-points'?'confirmed':'issued'}}];}
  if(o.func===marriottPointsRenderedPage){const doc=o.target.documentIds[0];calls.push('rendered:'+doc);assert.equal(o.args[0],current!.documentId===doc?current!.href:o.args[0]);const result=queue.length?queue.shift():{state:'read',evidence:evidence([])};if(result.state==='context-changed'&&changes.length)current=changes.shift()!;return [{documentId:doc,result}];}
  throw Error('unexpected injection');
 }}};
 const tabs:any={marriottDestinationDocument:async(_id:number,expected?:HotelActivationPin,_stage?:string,_observe?:unknown,sameUrl:(a:string,b:string)=>boolean=(a,b)=>a===b,deadline?:number)=>{
  if(deadline!==undefined)deadlines.push(deadline);const now=current??{documentId:cash.documentId,href:cashHref};
  if(expected&&(expected.documentId!==now.documentId||!sameUrl(expected.href,now.href)))throw new HotelFlowError('site-changed');return now;
 }};
 return {api,tabs,calls,deadlines};
}
const accepted=(()=>{const u=new URL(pointsHref);u.searchParams.set('t-start',query.checkIn);u.searchParams.set('t-end',query.checkOut);u.searchParams.set('searchType','InCity');return u.href;})();
const actions=['select-points','confirm-points','submit'];
test('a reader context rejection on an unchanged document and address is a read failure, never retried',async()=>{
 const p=changing([{state:'context-changed'}]),part=await run(p);
 assert.deepEqual(part,{status:'unverified',reason:'points-read-failed',properties:[]});
 assert.deepEqual(p.calls,[...actions,'rendered:points-doc']);
});
test('one actual change to a stable accepted points document is adopted once and read again without repeating actions',async()=>{
 const paired={state:'read',evidence:evidence([{name:'JW Marriott Miami',tokens:[60000,'points','/','night']}])};
 const p=changing([{state:'context-changed'},paired],[{documentId:'points-doc-2',href:accepted}]),part=await run(p);
 assert.deepEqual(part,{status:'captured',reason:null,properties:[{name:'JW Marriott Miami',points:60000,unit:'per-night'}]});
 assert.deepEqual(p.calls,[...actions,'rendered:points-doc','rendered:points-doc-2']);
});
test('a changed document at a wrong query, cash or foreign address, or a second change, is refused',async()=>{
 const wrong=(()=>{const u=new URL(accepted);u.searchParams.set('fromDate','11/24/2026');return u.href;})(),fewer=(()=>{const u=new URL(accepted);u.searchParams.set('numAdultsPerRoom','2');return u.href;})();
 for(const href of [wrong,fewer,cashHref,'https://www.marriott.com/sign-in.mi']){
  const p=changing([{state:'context-changed'}],[{documentId:'points-doc-2',href}]);
  assert.deepEqual(await run(p),{status:'unverified',reason:'points-page-changed',properties:[]},href);
  assert.deepEqual(p.calls,[...actions,'rendered:points-doc'],href);
 }
 const twice=changing([{state:'context-changed'},{state:'context-changed'}],[{documentId:'points-doc-2',href:accepted},{documentId:'points-doc-3',href:accepted}]);
 assert.deepEqual(await run(twice),{status:'unverified',reason:'points-page-changed',properties:[]});
 assert.deepEqual(twice.calls,[...actions,'rendered:points-doc','rendered:points-doc-2']);
 // A stable second rejection after the one adoption is still only a read failure.
 const stable=changing([{state:'context-changed'},{state:'context-changed'}],[{documentId:'points-doc-2',href:accepted}]);
 assert.deepEqual(await run(stable),{status:'unverified',reason:'points-read-failed',properties:[]});
 assert.deepEqual(stable.calls,[...actions,'rendered:points-doc','rendered:points-doc-2']);
});
test('re-pinning never extends the original budget or read deadline',async()=>{
 const end=Date.now()+1500,started=Date.now(),p=changing([{state:'context-changed'}],[{documentId:'points-doc-2',href:accepted}]);
 assert.deepEqual(await run(p,end),{status:'unverified',reason:'readiness-expired',properties:[]});
 assert.ok(Date.now()-started<2500);assert.ok(p.deadlines.length>0&&p.deadlines.every(deadline=>deadline<=end));
 assert.deepEqual(p.calls.filter(call=>actions.includes(call)),actions);assert.ok(p.calls.filter(call=>call==='rendered:points-doc').length===1);
});
test('each points failure location has its own finite reason, never the generic one, and no action is replayed',async()=>{
 const paired={state:'read',evidence:evidence([{name:'JW Marriott Miami',tokens:[60000,'points','/','night']}])};
 const cases:[string,()=>ReturnType<typeof page>,string[]][]=[
  ['cash-pin-changed',()=>page({cashPin:new HotelFlowError('site-changed')}),['cash-pin']],
  ['points-read-failed',()=>page({readError:Error('PRIVATE frame removed')}),['select-points','confirm-points','submit','rendered']],
  ['points-page-changed',()=>changing([{state:'context-changed'}],[{documentId:'points-doc-2',href:'https://www.marriott.com/sign-in.mi'}]),['select-points','confirm-points','submit','rendered:points-doc']],
  ['header-mismatch',()=>page({reads:[{state:'read',evidence:{...paired.evidence,guests:'not-equal'}}]}),['select-points','confirm-points','submit','rendered']],
  ['final-pin-changed',()=>page({rewrite:pointsHref+'&unknown=x',reads:[paired]}),['select-points','confirm-points','submit','rendered']]];
 const reasons=new Set<string>();
 for(const [reason,make,calls] of cases){
  const p=make(),part=await run(p);
  assert.deepEqual(part,{status:'unverified',reason,properties:[]},reason);assert.deepEqual(p.calls,calls,reason);
  for(const action of ['select-points','confirm-points','submit'])assert.ok(p.calls.filter(call=>call===action).length<=1,reason+' '+action);
  assert.doesNotMatch(JSON.stringify(part),/PRIVATE|https?:/);reasons.add(part.reason!);
 }
 assert.equal(reasons.size,5);assert.equal(reasons.has('context-changed'),false);
 // A timeout in any region still reports expired readiness, not a location reason.
 assert.deepEqual(await run(page({readError:new HotelFlowError('timeout')})),{status:'unverified',reason:'readiness-expired',properties:[]});
 assert.deepEqual(await run(page({cashPin:new HotelFlowError('timeout')})),{status:'unverified',reason:'readiness-expired',properties:[]});
 // The legacy generic reason stays readable on the wire.
 assert.equal(validMarriottPointsPart({status:'unverified',reason:'context-changed',properties:[]},names),true);
 for(const reason of reasons){assert.equal(validMarriottPointsPart({status:'unverified',reason,properties:[]},names),true);assert.equal(validMarriottPointsPart({status:'unverified',reason,properties:[{name:'JW Marriott Miami',points:1,unit:'per-night'}]},names),false);}
});

test('a failed metadata read does not authorize rereading the same settled points document',async()=>{
 const p=changing([{state:'context-changed'}]),original=p.tabs.marriottDestinationDocument;let failed=false;
 p.tabs.marriottDestinationDocument=async(...args:any[])=>{if(!failed&&args[1]&&p.calls.includes('rendered:points-doc')){failed=true;throw new HotelFlowError('site-changed');}return original(...args);};
 assert.deepEqual(await run(p),{status:'unverified',reason:'points-read-failed',properties:[]});
 assert.equal(failed,true);
 assert.deepEqual(p.calls,[...actions,'rendered:points-doc']);
});
