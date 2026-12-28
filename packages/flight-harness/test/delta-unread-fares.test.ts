// Live 2026-12-27: one First panel in twelve showed a card that was not recognised, and the
// search lost every flight. Known input to known output for the parts that now label such a cell.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {SearchCache,cachedSearch} from '../src/cache.js';
import {applyFilters,productFilter} from '../src/filters.js';
import {normalizeDeltaDomCapture} from '../src/providers/delta-normalize.js';
import {deltaSearchFailure} from '../src/providers/delta-dom-search.js';
import {deltaDomSearchFailures,validDeltaDomOption,type DeltaCellNotRead,type DeltaDomOption,type DeltaDomPageResult} from '../src/providers/delta/dom-protocol.js';
import {cellOutcome,nothingRead,PanelClock,panelLeastMs,panelPassedOver,panelSettledMs,panelsTotalMs,partialFares,refusedSelection,restrictionStep,selectFare,soldOutBasic,unreadProducts,type BasicCard} from '../src/providers/delta/fare-panels.js';
import {unreadCardWords} from '../src/providers/delta/results-page.js';
import {chosenFare} from '../src/providers/delta/search.js';
import {renderResults} from '../src/render.js';
import type {FlightSearch} from '../src/types.js';

const query:FlightSearch={provider:'delta',profile:'',origin:'SEA',destination:'LAX',depart:'2099-01-20',adults:1,children:0,points:false};
const flight=(n:number,changes:Partial<DeltaDomOption>):DeltaDomOption=>{
 const leg={origin:'SEA',destination:'LAX',departureTime:`0${n}:00`,arrivalTime:`0${n+2}:45`,arrivalDate:'2099-01-20',durationMinutes:165};
 return {key:`flight-${n}`,...leg,stops:0,flightNumbers:[`DL10${n}`],cabins:['CMAIN','CFIRST'],
  segments:[{...leg,departureDate:'2099-01-20',connectionMinutes:null,flightNumber:`DL10${n}`,operatingAirline:null}],fares:[],...changes};
};
const main={product:'Main Classic',available:true,amount:120,from:false} as const,first={product:'First Classic',available:true,amount:300,from:false} as const;
// Cells as the flow records them: nothing read, or everything but `products`.
const unreadCell=(cabin:'CMAIN'|'CFIRST'):DeltaCellNotRead=>({cabin,products:cabin==='CMAIN'?['Main Basic','Main Classic','Main Extra']:['First Basic','First Classic','First Extra']});
const partly=(cabin:'CMAIN'|'CFIRST',...products:DeltaCellNotRead['products']):DeltaCellNotRead=>({cabin,products,partial:true});
const search=(...options:DeltaDomOption[])=>normalizeDeltaDomCapture({phase:'outbound',options,selectedOutbound:null},query);
const lines=(text:string,flightNumber:string)=>{const all=text.split('\n'),at=all.findIndex(l=>l.includes(flightNumber));return {at,fares:all[at+2]};};

test('only the ten states of one flight\'s own fare panel may be passed over',()=>{
 assert.deepEqual(deltaDomSearchFailures.filter(panelPassedOver).sort(),['fare-panel-card-count','fare-panel-family','fare-panel-host-containment','fare-panel-item-card','fare-panel-item-count',
  'fare-panel-item-host','fare-panel-list-absent','fare-panel-list-hidden','fare-panel-list-multiple','fare-panel-skeleton']);
 for(const reason of ['fare-panel-count','fare-drawer-card','fare-return-cell','fare-currency-miles','fare-currency-tabs-absent','fare-price-disclaimer','query-mismatch','results-changed','row-count-mismatch',
  'provider-error','timed-out','cancelled','page-unrecognized','selection-unavailable','unsupported-products','invalid-response','execution-read-fares-page-unrecognized'] as const)assert.equal(panelPassedOver(reason),false,reason);
});

test('an unread panel is given up after 5 s in one state, 20 s for all of them, then 2 s each',()=>{
 assert.deepEqual([panelSettledMs,panelsTotalMs,panelLeastMs],[5000,20000,2000]);
 const clock=new PanelClock();
 assert.equal(clock.start(0),20000);
 assert.equal(clock.settled('skeleton',0),false);assert.equal(clock.settled('skeleton',4999),false);
 // A panel that changes starts again; the longest readable wait seen (1.3 s) is far inside.
 assert.equal(clock.settled('family',5000),false);assert.equal(clock.settled('family',9999),false);assert.equal(clock.settled('family',10000),true);
 clock.unread(10000);
 assert.equal(clock.start(50000),60000,'time between panels does not count');
 assert.equal(clock.settled('family',50000),false);assert.equal(clock.settled('family',55000),true);clock.unread(57000);
 // 17 s are spent: 3 s are left, then the least time.
 assert.equal(clock.start(60000),63000);assert.equal(clock.settled('family',60000),false);assert.equal(clock.settled('family',62999),false);assert.equal(clock.settled('family',63000),true);clock.unread(63000);
 for(const at of [70000,80000]){assert.equal(clock.start(at),at+2000);assert.equal(clock.settled('family',at),false);assert.equal(clock.settled('family',at+2000),true);clock.unread(at+2000);}
});

test('the last look at a panel leaves its cell unread only for the panel\'s own states',()=>{
 assert.deepEqual(cellOutcome({state:'waiting',reason:'fare-panel-family'},'CFIRST','outbound'),{fares:[],notRead:unreadCell('CFIRST')});
 assert.deepEqual(cellOutcome({state:'waiting',reason:'fare-panel-skeleton'},'CFIRST','return'),{fares:[],notRead:{cabin:'CFIRST',products:['First Classic']}});
 // The page's own states stop the search, waiting or not.
 for(const reason of ['results-filter-missing','row-count-mismatch','fare-cell-missing'] as const)assert.deepEqual(cellOutcome({state:'waiting',reason},'CFIRST','outbound'),{failure:reason});
 assert.deepEqual(cellOutcome({state:'error',reason:'query-mismatch'},'CFIRST','outbound'),{failure:'query-mismatch'});
 assert.deepEqual(cellOutcome({state:'waiting'},'CFIRST','outbound'),{failure:'invalid-response'});assert.deepEqual(cellOutcome({state:'acted'},'CFIRST','outbound'),{failure:'invalid-response'});
 assert.deepEqual(cellOutcome({state:'fares',fares:[first],unread:['First Basic']},'CFIRST','outbound'),{fares:[first],notRead:partly('CFIRST','First Basic')});
 assert.deepEqual(cellOutcome({state:'fares',fares:[first]},'CFIRST','outbound'),{fares:[first]});
});

test('a partly read panel counts only with the cabin\'s own fare, and names the fares that may be missing',()=>{
 const extra={...first,product:'First Extra'} as const;
 assert.deepEqual(partialFares([first,extra],'First Classic'),[first,extra]);
 assert.equal(partialFares([extra],'First Classic'),undefined,'First Classic without an amount: the whole cell is unread');
 assert.deepEqual(unreadProducts('CFIRST',['First Classic','First Extra'],[],true),['First Basic']);
 assert.deepEqual(unreadProducts('CMAIN',['Main Basic'],[],true),['Main Classic','Main Extra']);
 // A recognised card without an amount is exactly that fare; a panel read in full misses none.
 assert.deepEqual(unreadProducts('CMAIN',['Main Basic','Main Classic','Main Extra'],['Main Extra'],false),['Main Extra']);
 assert.deepEqual(unreadProducts('CMAIN',['Main Classic','Main Extra'],[],false),[]);
 // Every fare of the cabin is named and one more card is not recognised: it may be any.
 assert.deepEqual(unreadProducts('CDPS',['Premium Select Classic','Premium Select Extra'],[],true),['Premium Select Classic','Premium Select Extra']);
});

test('a search that read no fare at all fails with the panel\'s reason; one fare read is enough',()=>{
 assert.equal(nothingRead(12,0,'fare-panel-family'),'fare-panel-family');
 assert.deepEqual(deltaSearchFailure('fare-panel-family'),{code:'SITE_CHANGED',detail:'RESULTS_UNREADABLE'});
 assert.equal(nothingRead(12,0,undefined),'results-not-loaded');
 assert.equal(nothingRead(12,1,'fare-panel-family'),undefined);assert.equal(nothingRead(0,0,undefined),undefined);
});

test('a chosen outbound fare that was not read is not one that is no longer offered',()=>{
 const sold={product:'First Extra',available:false,amount:null,from:true} as const;
 const read={fares:[first,sold],faresNotRead:[partly('CFIRST','First Basic')]};
 assert.equal(chosenFare(read,'First Classic'),'offered');assert.equal(chosenFare(read,'First Extra'),'not-offered');assert.equal(chosenFare(read,'First Basic'),'not-read');
 assert.equal(chosenFare(read,'Main Classic'),'not-offered','another cabin\'s panel says nothing about this one');
 assert.equal(chosenFare({fares:[],faresNotRead:[unreadCell('CFIRST')]},'First Classic'),'not-read');
 // The page's reason at the click itself: only its own refusal says that the fare is gone.
 assert.equal(refusedSelection({state:'waiting',reason:'fare-panel-family'}),'fare-panel-family');assert.equal(refusedSelection({state:'error',reason:'results-not-loaded'}),'results-not-loaded');
 assert.equal(refusedSelection({state:'error',reason:'selection-unavailable'}),'selection-unavailable');assert.equal(refusedSelection({state:'waiting'}),'invalid-response');
});

test('choosing a Basic fare stops at an acknowledgement that could not read its panel, with that reason',async()=>{
 const gone={state:'error',reason:'selection-unavailable'} as const,acted={state:'acted'} as const;
 const run=async(product:'Main Basic'|'Main Classic',...answers:DeltaDomPageResult[])=>{
  const steps:string[]=[],refused=await selectFare(product,async action=>{steps.push(action);return answers.shift()!;},async()=>{steps.push('settle');});
  return {steps,refused:refused&&refusedSelection(refused)};
 };
 assert.deepEqual(await run('Main Basic',{state:'waiting',reason:'fare-panel-skeleton'},gone),{steps:['acknowledge-basic'],refused:'fare-panel-skeleton'});
 assert.deepEqual(await run('Main Basic',gone),{steps:['acknowledge-basic'],refused:'selection-unavailable'});
 assert.deepEqual(await run('Main Basic',{state:'waiting'},acted),{steps:['acknowledge-basic','select'],refused:undefined});
 assert.deepEqual(await run('Main Basic',acted,acted),{steps:['acknowledge-basic','settle','select'],refused:undefined});
 assert.deepEqual(await run('Main Classic',gone),{steps:['select'],refused:'selection-unavailable'});
});

test('a Basic restriction box that is missing or stays unticked is a page not understood, not a fare that is gone',()=>{
 const box=(checked:boolean,type='checkbox')=>({tag:'input',props:{type,checked}});
 assert.equal(restrictionStep('acknowledge-basic',box(false)),'click');assert.equal(restrictionStep('acknowledge-basic',box(true)),'ticked');assert.equal(restrictionStep('select',box(true)),'ticked');
 for(const answer of [restrictionStep('select',box(false)),restrictionStep('select',null),restrictionStep('acknowledge-basic',null),restrictionStep('acknowledge-basic',box(false,'radio'))])assert.equal(answer,'unrecognized');
 assert.equal(deltaSearchFailure('execution-select-page-unrecognized').code,'SITE_CHANGED');
});

test('an unread cell is labelled in the result and in its text, and never as sold out',()=>{
 const result=applyFilters(search(flight(1,{fares:[main,first]}),flight(2,{fares:[main,first],faresNotRead:[partly('CFIRST','First Basic')]}),flight(3,{fares:[main],faresNotRead:[unreadCell('CFIRST')]})));
 assert.equal(result.outbound.length,3);assert.equal(result.outbound[0]!.faresNotRead,undefined);
 assert.deepEqual(result.outbound[1]!.faresNotRead,[{cabin:'First',tiers:[['First']],partial:true}]);
 assert.deepEqual(result.outbound[2]!.faresNotRead,[{cabin:'First',tiers:[['First']]}]);
 const text=renderResults(result);
 assert.match(lines(text,'DL102').fares!,/First Classic: \$300\.00.*; First: another fare not read$/);
 assert.match(lines(text,'DL103').fares!,/^   Main Classic.*; First: not read$/);
 assert.doesNotMatch(text,/unavailable/);
 assert.ok(text.includes('Note: First fares could not be read, or not all of them, on 2 flights (marked "not read"). That does not mean they are sold out or not offered; check them on the airline\'s site.'));
 assert.doesNotMatch(text,/price limit/);
});

test('a cabin filter keeps the label only where the unread cell may match; a price limit cannot confirm it',()=>{
 const result=search(flight(1,{fares:[main],faresNotRead:[unreadCell('CFIRST')]}),flight(2,{fares:[main,first]}),flight(3,{fares:[],faresNotRead:[unreadCell('CMAIN')]}));
 const shown=(filter:string)=>applyFilters(result,{product:productFilter(filter)}).outbound.map(o=>[o.segments[0]!.flightNumber,o.faresNotRead?.map(c=>c.cabin)]);
 // A confirmed match comes first, a flight known only by an unread cell after it.
 assert.deepEqual(shown('=First'),[['DL102',undefined],['DL101',['First']]]);
 // A Main cell may hold Main Basic (Saver) or Main Classic and Extra: it stays under either exact filter.
 assert.deepEqual(result.outbound[2]!.faresNotRead,[{cabin:'Main',tiers:[['Saver'],['Main']]}]);
 assert.deepEqual(shown('=Saver'),[['DL103',['Main']]]);
 assert.deepEqual(shown('=Main'),[['DL101',undefined],['DL102',undefined],['DL103',['Main']]]);
 // Main Basic was read at $120, so the unread Main fare is not a Saver fare: nothing is left to confirm.
 const known=search(flight(1,{fares:[{...main,product:'Main Basic'}],faresNotRead:[partly('CMAIN','Main Classic','Main Extra')]}));
 assert.equal(applyFilters(known,{product:productFilter('=Saver'),maxCash:100}).outbound.length,0);assert.equal(applyFilters(known,{product:productFilter('=Main'),maxCash:100}).outbound.length,1);
 // The fares of a mixed cell must match with every cabin it names.
 const mixed=search(flight(1,{cabins:['CFIRST'],mixedCabins:{CFIRST:['First','Comfort']},flightNumbers:['DL101','DL201'],stops:1,detailsNotRead:true,segments:[],fares:[],faresNotRead:[unreadCell('CFIRST')]}));
 assert.deepEqual(mixed.outbound[0]!.faresNotRead,[{cabin:'First',tiers:[['Main','First']]}]);
 assert.equal(applyFilters(mixed,{product:productFilter('=First')}).outbound.length,0);assert.equal(applyFilters(mixed,{product:productFilter('>=Main')}).outbound.length,1);
 // DL101's Main fare is above the limit; its First fare may not be: listed, apart, and said.
 const text=renderResults(applyFilters(result,{maxCash:100,sort:'departure'}));
 assert.match(text,/Not confirmed to match, as their fares were not read:\n1\. DL101/);assert.match(text,/ Their prices could not be checked against the price limit\./);
 const both=renderResults(applyFilters(result,{maxCash:150,product:productFilter('=Main'),sort:'departure'})).split('\n');
 assert.ok(both.findIndex(l=>l.includes('DL102'))<both.indexOf('Not confirmed to match, as their fares were not read:'));
 assert.ok(both.indexOf('Not confirmed to match, as their fares were not read:')<both.findIndex(l=>l.includes('DL103')));
});

test('on a selected return the label is the return cell\'s, never the outbound\'s',()=>{
 const out=flight(1,{fares:[{...first,from:true}],faresNotRead:[partly('CFIRST','First Basic')]});
 const back=(n:number,changes:Partial<DeltaDomOption>)=>{const leg={origin:'LAX',destination:'SEA',departureTime:`1${n}:00`,arrivalTime:`1${n+2}:45`,arrivalDate:'2099-01-22',durationMinutes:165};
  return flight(n,{key:`return-${n}`,...leg,flightNumbers:[`DL20${n}`],segments:[{...leg,departureDate:'2099-01-22',connectionMinutes:null,flightNumber:`DL20${n}`,operatingAirline:null}],...changes});};
 const result=applyFilters(normalizeDeltaDomCapture({phase:'return',selectedOutbound:out,options:[back(1,{fares:[first]}),back(2,{fares:[main],faresNotRead:[{cabin:'CFIRST',products:['First Classic']}]})]},
  {...query,returnDate:'2099-01-22',outboundFlight:'DL101',outboundFare:'First Classic'}));
 assert.deepEqual(result.outbound.map(o=>[o.returnSegments![0]!.flightNumber,o.faresNotRead]).sort(),[['DL201',undefined],['DL202',[{cabin:'First Classic',tiers:[['First']]}]]]);
 assert.match(renderResults(result),/First Classic: not read/);
});

test('a flight without a fare is valid only with a cell that was not read, and the label only for its own cabins',()=>{
 assert.equal(validDeltaDomOption(flight(1,{})),false);assert.equal(validDeltaDomOption(flight(1,{faresNotRead:[unreadCell('CFIRST')]})),true);
 for(const faresNotRead of [[],[{cabin:'CDCP',products:['Comfort Basic']}],[unreadCell('CFIRST'),unreadCell('CFIRST')],[{...unreadCell('CFIRST'),partial:false}],[{...unreadCell('CFIRST'),price:1}],[{cabin:'CFIRST',products:[]}],[{cabin:'CFIRST',products:['Main Basic']}]])
  assert.equal(validDeltaDomOption({...flight(1,{fares:[main]}),faresNotRead}),false,JSON.stringify(faresNotRead));
});

test('a result with an unread cell is given but not saved',async t=>{
 const scratch=path.resolve(import.meta.dirname,'../../../.dev/flight-cache-tests');fs.mkdirSync(scratch,{recursive:true});
 const root=fs.mkdtempSync(path.join(scratch,'unread-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const cache=new SearchCache(root,Date.now,()=>'signed-out','signed_out');
 const gap=search(flight(1,{fares:[main],faresNotRead:[unreadCell('CFIRST')]})),whole=search(flight(1,{fares:[main,first]}));
 const live=/Fetched live for this request; not saved, because some fares were not read\./;
 const given=await cachedSearch(query,{},cache,async()=>gap);assert.equal(given.outbound[0]!.faresNotRead!.length,1);assert.match(renderResults(given),live);
 // Said also when the filters leave no flight that shows the unread fare.
 const kept=await cachedSearch(query,{filters:{product:productFilter('=main')}},cache,async()=>gap);
 assert.equal(kept.outbound.length,1);assert.equal(kept.outbound[0]!.faresNotRead,undefined);assert.match(renderResults(kept),live);
 assert.deepEqual(fs.readdirSync(root),[]);
 assert.equal((await cachedSearch(query,{},cache,async()=>whole)).cache!.source,'live');assert.equal(fs.readdirSync(root).length,1);
});

// Live 2026-12-28: eight of twelve First panels began with this card and waited 2 to 5 s each.
test('a sold-out First Basic card is a sold-out fare, not one that could not be read',()=>{
 const card:BasicCard={family:'First',at:0,cards:3,headings:1,headingVisible:true,headingChildren:0,headingDisabled:true,labelsElsewhere:0,soldOut:1,soldOutVisible:true,markersElsewhere:0,next:['First Classic','First Extra']};
 assert.equal(soldOutBasic(card),true);
 for(const family of ['Main','Comfort'])assert.equal(soldOutBasic({...card,family,next:[family+' Classic',family+' Extra']}),true,family);
 const other:Partial<BasicCard>[]=[{family:'Premium Select',next:['Premium Select Classic','Premium Select Extra']},{at:1},{cards:2},{headings:2},{headingVisible:false},{headingChildren:1},{headingDisabled:false},{labelsElsewhere:1},
  {soldOut:0},{soldOut:2},{soldOutVisible:false},{markersElsewhere:1},{next:['Main Classic','Main Extra']},{next:['First Extra','First Classic']},{next:['First Classic']}];
 for(const change of other)assert.equal(soldOutBasic({...card,...change}),false,JSON.stringify(change));
 // Without that card the panel is complete: nothing of the cell is unread.
 assert.deepEqual(unreadProducts('CFIRST',['First Classic','First Extra'],[],false),[]);
});

test('a card that is not recognised is described by its fixed words, never by an amount',()=>{
 assert.equal(unreadCardWords('','Basic'),'brand-absent.heading-basic');
 assert.equal(unreadCardWords('Delta One\u00ae','$1,234 One-Way'),'brand-delta.one-.heading--n-nnn.one-way');
 const long=unreadCardWords('x'.repeat(90),'y '.repeat(90));assert.match(long,/^[a-z][a-z0-9.-]{0,63}$/);
});
