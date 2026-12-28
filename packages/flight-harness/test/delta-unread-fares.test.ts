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
import {deltaDomSearchFailures,validDeltaDomOption,type DeltaDomOption} from '../src/providers/delta/dom-protocol.js';
import {nothingRead,PanelClock,panelLeastMs,panelPassedOver,panelSettledMs,panelsTotalMs} from '../src/providers/delta/fare-panels.js';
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

test('a search that read no fare at all fails with the panel\'s reason; one fare read is enough',()=>{
 assert.equal(nothingRead(12,0,'fare-panel-family'),'fare-panel-family');
 assert.deepEqual(deltaSearchFailure('fare-panel-family'),{code:'SITE_CHANGED',detail:'RESULTS_UNREADABLE'});
 assert.equal(nothingRead(12,0,undefined),'results-not-loaded');
 assert.equal(nothingRead(12,1,'fare-panel-family'),undefined);assert.equal(nothingRead(0,0,undefined),undefined);
});

test('a chosen outbound fare that was not read is not one that is no longer offered',()=>{
 const sold={product:'First Extra',available:false,amount:null,from:true} as const;
 const partly={fares:[first,sold],faresNotRead:[{cabin:'CFIRST',partial:true}]} satisfies Pick<DeltaDomOption,'fares'|'faresNotRead'>;
 assert.equal(chosenFare(partly,'First Classic'),'offered');assert.equal(chosenFare(partly,'First Extra'),'not-offered');assert.equal(chosenFare(partly,'First Basic'),'not-read');
 assert.equal(chosenFare(partly,'Main Classic'),'not-offered','another cabin\'s panel says nothing about this one');
 assert.equal(chosenFare({fares:[],faresNotRead:[{cabin:'CFIRST'}]},'First Classic'),'not-read');
});

test('an unread cell is labelled in the result and in its text, and never as sold out',()=>{
 const result=applyFilters(search(flight(1,{fares:[main,first]}),flight(2,{fares:[main,first],faresNotRead:[{cabin:'CFIRST',partial:true}]}),flight(3,{fares:[main],faresNotRead:[{cabin:'CFIRST'}]})));
 assert.equal(result.outbound.length,3);assert.equal(result.outbound[0]!.faresNotRead,undefined);
 assert.deepEqual(result.outbound[1]!.faresNotRead,[{cabin:'First',tiers:[['First']],partial:true}]);
 assert.deepEqual(result.outbound[2]!.faresNotRead,[{cabin:'First',tiers:[['First']]}]);
 const text=renderResults(result);
 assert.match(lines(text,'DL102').fares!,/First Classic: \$300\.00.*; First: another fare not read$/);
 assert.match(lines(text,'DL103').fares!,/^   Main Classic.*; First: not read$/);
 assert.doesNotMatch(text,/unavailable/);
 assert.ok(text.includes('Note: First fares could not be read, or not all of them, on 2 flights (marked "not read"). That does not mean they are sold out or not offered; check them on the airline\'s site.'));
 assert.doesNotMatch(text,/price limit/);assert.match(text,/Fetched live for this request; not saved/);
});

test('a cabin filter keeps the label only where the unread cell may match; a price limit cannot confirm it',()=>{
 const result=search(flight(1,{fares:[main],faresNotRead:[{cabin:'CFIRST'}]}),flight(2,{fares:[main,first]}),flight(3,{fares:[],faresNotRead:[{cabin:'CMAIN'}]}));
 const shown=(filter:string)=>applyFilters(result,{product:productFilter(filter)}).outbound.map(o=>[o.segments[0]!.flightNumber,o.faresNotRead?.map(c=>c.cabin)]);
 // A confirmed match comes first, a flight known only by an unread cell after it.
 assert.deepEqual(shown('=First'),[['DL102',undefined],['DL101',['First']]]);
 // A Main cell may hold Main Basic (Saver) or Main Classic and Extra: it stays under either exact filter.
 assert.deepEqual(result.outbound[2]!.faresNotRead,[{cabin:'Main',tiers:[['Saver'],['Main']]}]);
 assert.deepEqual(shown('=Saver'),[['DL103',['Main']]]);
 assert.deepEqual(shown('=Main'),[['DL101',undefined],['DL102',undefined],['DL103',['Main']]]);
 // The fares of a mixed cell must match with every cabin it names.
 const mixed=search(flight(1,{cabins:['CFIRST'],mixedCabins:{CFIRST:['First','Comfort']},flightNumbers:['DL101','DL201'],stops:1,detailsNotRead:true,segments:[],fares:[],faresNotRead:[{cabin:'CFIRST'}]}));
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
 const out=flight(1,{fares:[{...first,from:true}],faresNotRead:[{cabin:'CFIRST',partial:true}]});
 const back=(n:number,changes:Partial<DeltaDomOption>)=>{const leg={origin:'LAX',destination:'SEA',departureTime:`1${n}:00`,arrivalTime:`1${n+2}:45`,arrivalDate:'2099-01-22',durationMinutes:165};
  return flight(n,{key:`return-${n}`,...leg,flightNumbers:[`DL20${n}`],segments:[{...leg,departureDate:'2099-01-22',connectionMinutes:null,flightNumber:`DL20${n}`,operatingAirline:null}],...changes});};
 const result=applyFilters(normalizeDeltaDomCapture({phase:'return',selectedOutbound:out,options:[back(1,{fares:[first]}),back(2,{fares:[main],faresNotRead:[{cabin:'CFIRST'}]})]},
  {...query,returnDate:'2099-01-22',outboundFlight:'DL101',outboundFare:'First Classic'}));
 assert.deepEqual(result.outbound.map(o=>[o.returnSegments![0]!.flightNumber,o.faresNotRead]).sort(),[['DL201',undefined],['DL202',[{cabin:'First Classic',tiers:[['First']]}]]]);
 assert.match(renderResults(result),/First Classic: not read/);
});

test('a flight without a fare is valid only with a cell that was not read, and the label only for its own cabins',()=>{
 assert.equal(validDeltaDomOption(flight(1,{})),false);assert.equal(validDeltaDomOption(flight(1,{faresNotRead:[{cabin:'CFIRST'}]})),true);
 for(const faresNotRead of [[],[{cabin:'CDCP'}],[{cabin:'CFIRST'},{cabin:'CFIRST'}],[{cabin:'CFIRST',partial:false}],[{cabin:'CFIRST',price:1}]])
  assert.equal(validDeltaDomOption({...flight(1,{fares:[main]}),faresNotRead}),false,JSON.stringify(faresNotRead));
});

test('a result with an unread cell is given but not saved',async t=>{
 const scratch=path.resolve(import.meta.dirname,'../../../.dev/flight-cache-tests');fs.mkdirSync(scratch,{recursive:true});
 const root=fs.mkdtempSync(path.join(scratch,'unread-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const cache=new SearchCache(root,Date.now,()=>'signed-out','signed_out');
 const gap=search(flight(1,{fares:[main],faresNotRead:[{cabin:'CFIRST'}]})),whole=search(flight(1,{fares:[main,first]}));
 assert.equal((await cachedSearch(query,{},cache,async()=>gap)).outbound[0]!.faresNotRead!.length,1);
 assert.deepEqual(fs.readdirSync(root),[]);
 assert.equal((await cachedSearch(query,{},cache,async()=>whole)).cache!.source,'live');assert.equal(fs.readdirSync(root).length,1);
});

test('a card that is not recognised is described by its fixed words, never by an amount',()=>{
 assert.equal(unreadCardWords('','Basic'),'brand-absent.heading-basic');
 assert.equal(unreadCardWords('Delta One\u00ae','$1,234 One-Way'),'brand-delta.one-.heading--n-nnn.one-way');
 const long=unreadCardWords('x'.repeat(90),'y '.repeat(90));assert.match(long,/^[a-z][a-z0-9.-]{0,63}$/);
});
