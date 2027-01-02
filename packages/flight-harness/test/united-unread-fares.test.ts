import test from 'node:test';
import assert from 'node:assert/strict';
import {unitedCapturedOption,unitedChosenFare,unitedLeftUnread,unitedNamedRow,unitedPanelFares,unitedNothingRead,unitedUnreadColumn,unitedUnreadInScope} from '../src/page-policy/united-fares.js';
import {validUnitedOption,validUnitedRows,type UnitedCapture,type UnitedColumn,type UnitedFare,type UnitedPageRow,type UnitedSegment} from '../src/providers/united/protocol.js';
import {normalizeUnitedCapture} from '../src/providers/united-normalize.js';
import {SearchFailure,unitedColumnReader} from '../src/providers/united/search-flow.js';
import {unitedCodesSeen,unitedCodeWords} from '../src/providers/united/search-page.js';
import {applyFilters,productFilter} from '../src/filters.js';
import {renderResults} from '../src/render.js';
import type {FlightSearch} from '../src/types.js';

// Seen live on 2026-12-28 (one way): an available First Base column, which the search did not support, refused
// the whole list. Its panel, seen later that day, holds First Base, Standard and Flexible.
const firstBase='MIN-BUSINESS-OR-FIRST-BASIC';
const column=(code:string,state:UnitedColumn['state']='available'):UnitedColumn=>({code,state});
const pageRow=(n:number,...columns:UnitedColumn[]):UnitedPageRow=>({key:`flight-${n}`,origin:'SEA',destination:'EWR',departureTime:`0${n}:00`,arrivalTime:`1${n}:00`,arrivalDate:'2099-01-20',durationMinutes:420,stops:0,columns});
const segments=(n:number):UnitedSegment[]=>[{origin:'SEA',destination:'EWR',departureTime:`0${n}:00`,arrivalTime:`1${n}:00`,arrivalDayOffset:0,durationMinutes:420,connectionMinutes:null,flightNumber:`UA10${n}`,operatingAirline:null}];
const economy:UnitedFare={product:'Economy Standard',amount:200,from:false},firstFare:UnitedFare={product:'First Standard',amount:700,from:false};
const query:FlightSearch={provider:'united',profile:'',origin:'SEA',destination:'EWR',depart:'2099-01-20',adults:1,children:0,points:false};
/** The named row, with a First Base column left unread as after a panel that showed something else. */
const unreadRow=(n:number,...columns:UnitedColumn[])=>{const row=unitedNamedRow(pageRow(n,...columns),false)!;return row.cabins.includes('MIN-BUSINESS-OR-FIRST')&&columns.some(c=>c.code===firstBase)?unitedLeftUnread(row,firstBase):row;};
const option=(n:number,columns:UnitedColumn[],fares:UnitedFare[],scope?:Parameters<typeof unitedCapturedOption>[3])=>unitedCapturedOption(unreadRow(n,...columns),segments(n),fares,scope,false)!;
const capture=(...options:UnitedCapture['options']):UnitedCapture=>({phase:'outbound',options,selectedOutbound:null});

// The panel seen live, one way.
const seen=[{code:firstBase,amount:439,from:false},{code:'MIN-BUSINESS-OR-FIRST',amount:514,from:false},{code:'MIN-BUSINESS-OR-FIRST-UNRESTRICTED',amount:684,from:false}];
const oneWay={origin:'SEA',destination:'EWR',depart:'2099-01-20',returnDate:null,outboundFlight:null,outboundFare:null};
const panel=(groups:typeof seen,cellCode=firstBase)=>unitedPanelFares({query:oneWay,phase:'outbound',cabin:'MIN-BUSINESS-OR-FIRST',cellCode,groups});

test('the First Base column gives its three fares, all of tier First',()=>{
 const read=panel(seen);assert.ok(read.state==='fares');
 assert.deepEqual(read.fares.map(f=>[f.product,f.amount]),[['First Base',439],['First Standard',514],['First Flexible',684]]);
 const row=unitedNamedRow(pageRow(1,column('ECO-BASIC'),column(firstBase)),false)!;
 assert.deepEqual([row.cabins,row.columnsNotRead],[['ECO-BASIC','MIN-BUSINESS-OR-FIRST'],undefined]);
 const result=normalizeUnitedCapture(capture(unitedCapturedOption(row,segments(1),[economy,...read.fares],undefined,false)!),query);
 assert.deepEqual(result.outbound[0]!.fares.map(f=>[f.product,f.tier]),[['Economy Standard','Main'],['First Base','First'],['First Standard','First'],['First Flexible','First']]);
 const shown=(filter:string)=>applyFilters(result,{product:productFilter(filter)}).outbound.map(o=>o.fares.map(f=>f.product));
 assert.deepEqual(shown('=First'),[['First Base','First Standard','First Flexible']]);
 assert.deepEqual(shown('<=Main'),[['Economy Standard']]);assert.deepEqual(shown('=Saver'),[]);
 // Neither another set of fares nor the same panel in a normal First column is taken for it.
 assert.equal(panel(seen.slice(1)).state,'error');assert.equal(panel(seen.slice(0,2)).state,'error');assert.equal(panel(seen,'MIN-BUSINESS-OR-FIRST').state,'error');
 assert.equal(panel(seen.slice(1),'MIN-BUSINESS-OR-FIRST').state,'fares');
});

test('an open First Base panel that is not understood is left unread once; anything else stops the search',async()=>{
 const left:unknown[]=[],read=unitedColumnReader((reason,codes)=>left.push([reason,...codes]));let opened=0;
 const fails=(reason:SearchFailure['reason'])=>async():Promise<UnitedFare[]>=>{opened++;throw new SearchFailure(reason);};
 assert.deepEqual(await read(firstBase,async()=>[firstFare],async()=>null),[firstFare]);
 // The click failed, the panel is not open, or it is another cabin's.
 await assert.rejects(read(firstBase,fails('query-mismatch'),async()=>[]),{reason:'query-mismatch'});
 await assert.rejects(read(firstBase,fails('timed-out'),async()=>null),{reason:'timed-out'});
 await assert.rejects(read(firstBase,fails('timed-out'),async()=>{throw Error('gone');}),{reason:'timed-out'});
 await assert.rejects(read('MIN-BUSINESS-OR-FIRST',fails('timed-out'),async()=>[]),{reason:'timed-out'});
 await assert.rejects(read(firstBase,async()=>{throw Error('lost');},async()=>[]),{message:'lost'});
 assert.equal(await read(firstBase,fails('timed-out'),async()=>['MIN-BUSINESS-OR-FIRST']),firstBase);
 const before=opened;assert.equal(await read(firstBase,fails('timed-out'),async()=>[]),firstBase);assert.equal(opened,before);
 assert.deepEqual(await read('ECO-BASIC',async()=>[economy],async()=>null),[economy]);
 assert.deepEqual(left,[['timed-out','MIN-BUSINESS-OR-FIRST']]);
 assert.deepEqual(unitedCodesSeen([firstBase,'MIN-BUSINESS-OR-FIRST']),{groups:2,'seen.min-business-or-first-basic':1,'seen.min-business-or-first':2});
});

test('a First Base column left unread costs only its own fares: the flight and the rest of the list stay',()=>{
 const odd=option(1,[column('ECO-BASIC'),column('ECONOMY-MERCH-EPLUS'),column(firstBase)],[economy]);
 assert.deepEqual(odd.cabins,['ECO-BASIC','ECONOMY-MERCH-EPLUS']);assert.deepEqual(odd.columnsNotRead,[firstBase]);assert.equal(validUnitedOption(odd),true);
 const result=normalizeUnitedCapture(capture(odd,option(2,[column('ECO-BASIC'),column('MIN-BUSINESS-OR-FIRST')],[economy,firstFare])),query);
 assert.deepEqual(result.outbound.map(o=>o.faresNotRead),[[{cabin:'First',tiers:[['First']]}],undefined]);
 const shown=applyFilters(result,{});
 assert.equal(shown.outbound.length,2);
 const note=shown.warnings.find(w=>w.includes('not read'))!;
 assert.match(note,/^First fares could not be read, .* on 1 flight .*not mean they are sold out or not offered; check them on United's site\.$/);
 assert.match(renderResults(shown),/First: not read/);
 // A First search keeps the flight, after the confirmed one; a Main search does not mention First.
 const first=applyFilters(result,{product:productFilter('=First'),maxCash:800});
 assert.deepEqual(first.outbound.map(o=>[o.segments[0]!.flightNumber,o.fares.length]),[['UA102',1],['UA101',0]]);
 assert.ok(first.warnings.some(w=>w.includes('could not be checked against the price limit')));
 assert.ok(applyFilters(result,{product:productFilter('=Main')}).outbound.every(o=>!o.faresNotRead));
});

test('what an unread United column may hold follows its code, and an unknown one claims no cabin',()=>{
 assert.deepEqual(unitedUnreadColumn(firstBase),{cabin:'First',products:['First Base','First Standard','First Flexible'],tiers:[['First']]});
 assert.equal(unitedUnreadColumn('ECO-PREMIUM-BASIC').cabin,'Premium Plus');
 assert.equal(unitedUnreadColumn('UNOBSERVED').cabin,'Other cabin');
 const all={columnsNotRead:[firstBase,'ECO-PREMIUM-BASIC','UNOBSERVED']};
 assert.deepEqual(unitedUnreadInScope(all,undefined),all.columnsNotRead);
 assert.deepEqual(unitedUnreadInScope(all,{tiers:['First']}),[firstBase,'UNOBSERVED']);
 assert.deepEqual(unitedUnreadInScope(all,{tiers:['Saver','First']}),all.columnsNotRead);
 assert.deepEqual(unitedUnreadInScope({},undefined),[]);
 // Not available is no fare to read, whatever the code.
 for(const code of [firstBase,'ECO-PREMIUM-BASIC','UNOBSERVED'])assert.equal(unitedNamedRow(pageRow(1,column('ECO-BASIC'),column(code,'not-available')),false)!.columnsNotRead,undefined,code);
 // A search that excludes First is as before: an unknown code stops it.
 assert.equal(unitedNamedRow(pageRow(1,column('ECO-BASIC'),column('UNOBSERVED')),true),null);
 assert.equal(unitedNamedRow(pageRow(1,column('ECO-BASIC'),column(firstBase)),true)!.columnsNotRead,undefined);
});

test('a flight without a wanted or unread fare is left out, and a list without one read fare fails',()=>{
 const row=unreadRow(1,column('ECO-BASIC'),column(firstBase));
 const only=unitedCapturedOption(row,segments(1),[economy],{tiers:['First']},false)!;
 assert.deepEqual([only.fares,only.columnsNotRead],[[],[firstBase]]);
 assert.equal(unitedCapturedOption(row,segments(1),[economy],{tiers:['Saver']},false),null);
 assert.equal(unitedNothingRead(0,[only]),true);assert.equal(unitedNothingRead(1,[only]),false);assert.equal(unitedNothingRead(0,[]),false);
 // Only an unread column on sale: an option with no named cabin.
 const bare=unitedCapturedOption(unreadRow(1,column('ECO-BASIC','not-available'),column(firstBase)),segments(1),[],undefined,false)!;
 assert.deepEqual(bare.cabins,[]);assert.equal(validUnitedOption(bare),true);
 const {columnsNotRead:_none,...empty}=bare;assert.equal(validUnitedOption(empty),false);
 for(const columnsNotRead of [[],['lower-case'],[firstBase,firstBase]])assert.equal(validUnitedOption({...bare,columnsNotRead}),false);
 // The response path takes no row that has an unread column, so it cannot lose the label.
 assert.equal(validUnitedRows([row]),false);
});

test('a chosen fare that may be in an unread column is not one that is no longer offered',()=>{
 const chosen=unitedCapturedOption(unreadRow(1,column('ECO-BASIC'),column(firstBase)),segments(1),[economy],{tiers:['Main']},true)!;
 assert.equal(unitedChosenFare(chosen,'Economy Standard'),'offered');
 for(const product of ['First Base','First Standard'] as const)assert.equal(unitedChosenFare(chosen,product),'not-read');
 assert.equal(unitedChosenFare(chosen,'Economy Basic'),'not-offered');
 assert.equal(unitedChosenFare({fares:[],columnsNotRead:['UNOBSERVED']},'Economy Basic'),'not-read');
});

test('an unread return column labels the return, never the chosen outbound',()=>{
 const roundTrip:FlightSearch={...query,returnDate:'2099-01-25',outboundFlight:'UA101',outboundFare:'Economy Standard'};
 const outbound={...option(1,[column('ECO-BASIC'),column(firstBase)],[{...economy,from:true}])};
 const back=(columns:UnitedColumn[])=>({...option(2,columns,[economy]),origin:'EWR',destination:'SEA',arrivalDate:'2099-01-25',segments:[{...segments(2)[0]!,origin:'EWR',destination:'SEA'}]});
 const read=(columns:UnitedColumn[])=>normalizeUnitedCapture({phase:'return',options:[back(columns)],selectedOutbound:outbound},roundTrip).outbound[0]!.faresNotRead;
 assert.equal(read([column('ECO-BASIC')]),undefined);
 assert.deepEqual(read([column('ECO-BASIC'),column(firstBase)]),[{cabin:'First',tiers:[['First']]}]);
});

test('a column is traced by its code and public name, bounded and without an amount',()=>{
 assert.equal(unitedCodeWords(firstBase,'First (lowest)'),'min-business-or-first-basic.first.-lowest-');
 assert.equal(unitedCodeWords('X','From $1,234'),'x.from.-n-nnn');
 assert.equal(unitedCodeWords('A',''),'a.absent');
 assert.match(unitedCodeWords('A'.repeat(64),'y'.repeat(90)),/^[a-z][a-z0-9.-]{0,63}$/);
});
