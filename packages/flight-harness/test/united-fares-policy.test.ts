import test from 'node:test';import assert from 'node:assert/strict';
import {unitedCabinColumn,unitedCellCabin,unitedExpectedFareCodes,unitedFareFrom,unitedFareProduct,unitedFareSelection,unitedPanelFares,unitedRowCabins,unitedFirstExcluded,type UnitedCellFact} from '../src/page-policy/united-fares.js';
import {unitedCabins,type UnitedSearchQuery} from '../src/providers/united/protocol.js';

const roundTrip:UnitedSearchQuery={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
const oneWay:UnitedSearchQuery={...roundTrip,returnDate:null};
const afterBasic:UnitedSearchQuery={...roundTrip,outboundFlight:'UA123',outboundFare:'Economy Basic'};
const afterStandard:UnitedSearchQuery={...roundTrip,outboundFlight:'UA123',outboundFare:'Economy Standard'};

test('United cell codes map to canonical cabins only for observed codes',()=>{
 assert.equal(unitedCellCabin('ECONOMY'),'ECO-BASIC');assert.equal(unitedCellCabin('ECO-BASIC'),'ECO-BASIC');
 assert.equal(unitedCellCabin('MIN-BUSINESS-OR-FIRST-UNRESTRICTED'),'MIN-BUSINESS-OR-FIRST');
 for(const c of unitedCabins)assert.equal(unitedCellCabin(c),c);
 for(const c of ['ECO-PREMIUM-BASIC','ECO-PREMIUM-UNRESTRICTED','ECONOMY-UNRESTRICTED','UNOBSERVED',''])assert.equal(unitedCellCabin(c),null);
});

const cell=(code:string,state:UnitedCellFact['state']='available'):UnitedCellFact=>({code,state});
const unsupported={state:'error',reason:'unsupported-products'};

test('United rows keep supported cabins and exclude only proven unavailable Premium Plus Basic',()=>{
 // united-search-fixture 'fare-variants' rows 0-2.
 const standard=[cell('ECO-BASIC'),cell('ECONOMY-MERCH-EPLUS'),cell('MIN-BUSINESS-OR-FIRST')];
 assert.deepEqual(unitedRowCabins([...standard,cell('ECO-PREMIUM-BASIC','not-available')]),{state:'cabins',cabins:['ECO-BASIC','ECONOMY-MERCH-EPLUS','MIN-BUSINESS-OR-FIRST']});
 assert.deepEqual(unitedRowCabins([cell('ECONOMY'),cell('ECONOMY-MERCH-EPLUS'),cell('MIN-BUSINESS-OR-FIRST'),cell('ECO-PREMIUM')]),{state:'cabins',cabins:['ECO-BASIC','ECONOMY-MERCH-EPLUS','MIN-BUSINESS-OR-FIRST','ECO-PREMIUM']});
 assert.deepEqual(unitedRowCabins([cell('ECO-BASIC'),cell('ECONOMY-MERCH-EPLUS','not-available'),cell('MIN-BUSINESS-OR-FIRST'),cell('ECO-PREMIUM')]),{state:'cabins',cabins:['ECO-BASIC','MIN-BUSINESS-OR-FIRST','ECO-PREMIUM']});
 // united-flexible-summary: a flexible-only First cell is the First cabin.
 assert.deepEqual(unitedRowCabins([cell('ECO-BASIC'),cell('MIN-BUSINESS-OR-FIRST-UNRESTRICTED')]),{state:'cabins',cabins:['ECO-BASIC','MIN-BUSINESS-OR-FIRST']});
});

test('United rows refuse every unsupported-product variant the page refused',()=>{
 const base=[cell('ECO-BASIC'),cell('ECONOMY-MERCH-EPLUS'),cell('MIN-BUSINESS-OR-FIRST')];
 const cases:Record<string,UnitedCellFact[]>={
  unknown:[...base,cell('UNOBSERVED','not-available')],
  'unknown-available':[...base,cell('UNOBSERVED')],
  // marker-button-conflict, missing-marker, duplicate-marker and wrong-marker are summarized as malformed.
  malformed:[...base,cell('ECO-PREMIUM-BASIC','malformed')],
  'malformed-supported':[cell('ECO-BASIC','malformed'),cell('MIN-BUSINESS-OR-FIRST')],
  'selectable-premium-basic':[...base,cell('ECO-PREMIUM-BASIC')],
  'duplicate-economy':[cell('ECONOMY'),cell('ECO-BASIC'),cell('MIN-BUSINESS-OR-FIRST')],
  'duplicate-first':[cell('ECO-BASIC'),cell('MIN-BUSINESS-OR-FIRST'),cell('MIN-BUSINESS-OR-FIRST-UNRESTRICTED','not-available')],
  'duplicate-unknown':[cell('ECO-BASIC'),cell('ECO-PREMIUM-BASIC','not-available'),cell('ECO-PREMIUM-BASIC','not-available')],
  'none-available':[cell('ECO-BASIC','not-available'),cell('ECO-PREMIUM-BASIC','not-available')],
  empty:[],
 };
 for(const [mode,cells] of Object.entries(cases))assert.deepEqual(unitedRowCabins(cells),unsupported,mode);
});

test('United cabin columns resolve only to one available native column',()=>{
 const cells=[cell('ECONOMY'),cell('ECONOMY-MERCH-EPLUS','not-available'),cell('MIN-BUSINESS-OR-FIRST-UNRESTRICTED')];
 assert.equal(unitedCabinColumn(cells,'ECO-BASIC'),'ECONOMY');assert.equal(unitedCabinColumn(cells,'MIN-BUSINESS-OR-FIRST'),'MIN-BUSINESS-OR-FIRST-UNRESTRICTED');
 assert.equal(unitedCabinColumn(cells,'ECONOMY-MERCH-EPLUS'),null);assert.equal(unitedCabinColumn(cells,'ECO-PREMIUM'),null);
 assert.equal(unitedCabinColumn([cell('ECONOMY'),cell('ECO-BASIC')],'ECO-BASIC'),null);
});

test('United expected fare groups follow the cell code, phase and selected outbound',()=>{
 const expected=(query:UnitedSearchQuery,phase:'outbound'|'return',cabin:Parameters<typeof unitedExpectedFareCodes>[0]['cabin'],cellCode:string)=>unitedExpectedFareCodes({query,phase,cabin,cellCode});
 assert.deepEqual(expected(roundTrip,'outbound','ECO-BASIC','ECO-BASIC'),['ECO-BASIC','ECONOMY','ECONOMY-UNRESTRICTED']);
 assert.deepEqual(expected(oneWay,'outbound','ECO-BASIC','ECO-BASIC'),['ECO-BASIC','ECONOMY','ECONOMY-UNRESTRICTED']);
 assert.deepEqual(expected(roundTrip,'outbound','ECO-BASIC','ECONOMY'),['ECONOMY','ECONOMY-UNRESTRICTED']);
 assert.deepEqual(expected(afterBasic,'return','ECO-BASIC','ECO-BASIC'),['ECO-BASIC','ECONOMY','ECONOMY-UNRESTRICTED']);
 assert.deepEqual(expected(afterStandard,'return','ECO-BASIC','ECO-BASIC'),['ECONOMY','ECONOMY-UNRESTRICTED']);
 assert.deepEqual(expected(afterBasic,'return','ECO-BASIC','ECONOMY'),['ECONOMY','ECONOMY-UNRESTRICTED']);
 assert.deepEqual(expected(afterStandard,'return','ECONOMY-MERCH-EPLUS','ECONOMY-MERCH-EPLUS'),['ECONOMY-MERCH-EPLUS','ECONOMY-UNRESTRICTED-MERCH-EPLUS']);
 assert.deepEqual(expected(roundTrip,'outbound','ECO-PREMIUM','ECO-PREMIUM'),['ECO-PREMIUM','ECO-PREMIUM-UNRESTRICTED']);
 assert.deepEqual(expected(roundTrip,'outbound','MIN-BUSINESS-OR-FIRST','MIN-BUSINESS-OR-FIRST'),['MIN-BUSINESS-OR-FIRST','MIN-BUSINESS-OR-FIRST-UNRESTRICTED']);
 assert.deepEqual(expected(roundTrip,'outbound','MIN-BUSINESS-OR-FIRST','MIN-BUSINESS-OR-FIRST-UNRESTRICTED'),['MIN-BUSINESS-OR-FIRST-UNRESTRICTED']);
 // A cell that is not this cabin never yields expectations.
 assert.equal(expected(roundTrip,'outbound','ECO-PREMIUM','ECO-PREMIUM-BASIC'),null);
 assert.equal(expected(roundTrip,'outbound','ECO-BASIC','ECONOMY-MERCH-EPLUS'),null);
 assert.equal(expected(roundTrip,'outbound','ECO-BASIC','UNOBSERVED'),null);
});

test('United price scope: only round-trip outbound fares are From prices',()=>{
 assert.equal(unitedFareFrom(roundTrip,'outbound'),true);assert.equal(unitedFareFrom(roundTrip,'return'),false);
 assert.equal(unitedFareFrom(afterBasic,'return'),false);assert.equal(unitedFareFrom(oneWay,'outbound'),false);
});

test('United complete panels become labelled fares in observed order',()=>{
 const groups=[{code:'ECONOMY-UNRESTRICTED',amount:412,from:true},{code:'ECO-BASIC',amount:252,from:true},{code:'ECONOMY',amount:332.5,from:true}];
 assert.deepEqual(unitedPanelFares({query:roundTrip,phase:'outbound',cabin:'ECO-BASIC',cellCode:'ECO-BASIC',groups}),{state:'fares',fares:[{product:'Economy Flexible',amount:412,from:true},{product:'Economy Basic',amount:252,from:true},{product:'Economy Standard',amount:332.5,from:true}]});
 assert.deepEqual(unitedPanelFares({query:afterStandard,phase:'return',cabin:'ECO-BASIC',cellCode:'ECO-BASIC',groups:[{code:'ECONOMY',amount:0,from:false},{code:'ECONOMY-UNRESTRICTED',amount:1000000,from:false}]}),{state:'fares',fares:[{product:'Economy Standard',amount:0,from:false},{product:'Economy Flexible',amount:1000000,from:false}]});
 assert.deepEqual(unitedPanelFares({query:oneWay,phase:'outbound',cabin:'MIN-BUSINESS-OR-FIRST',cellCode:'MIN-BUSINESS-OR-FIRST-UNRESTRICTED',groups:[{code:'MIN-BUSINESS-OR-FIRST-UNRESTRICTED',amount:900,from:false}]}),{state:'fares',fares:[{product:'First Flexible',amount:900,from:false}]});
});

test('United panels that differ from the expected groups or price scope are fare-unrecognized',()=>{
 const refused={state:'error',reason:'fare-unrecognized'};
 const premium=(groups:{code:string;amount:number;from:boolean}[],query=roundTrip,phase:'outbound'|'return'='outbound',cellCode='ECO-PREMIUM')=>unitedPanelFares({query,phase,cabin:'ECO-PREMIUM',cellCode,groups});
 const ok=[{code:'ECO-PREMIUM',amount:500,from:true},{code:'ECO-PREMIUM-UNRESTRICTED',amount:700,from:true}];
 assert.equal(premium(ok).state,'fares');
 const cases:Record<string,ReturnType<typeof premium>>={
  missing:premium(ok.slice(0,1)),
  extra:premium([...ok,{code:'ECO-PREMIUM-BASIC',amount:400,from:true}]),
  duplicate:premium([ok[0]!,ok[0]!]),
  foreign:premium([ok[0]!,{code:'ECONOMY',amount:700,from:true}]),
  'from-on-return':premium(ok,afterStandard,'return'),
  'missing-from':premium(ok.map(g=>({...g,from:false}))),
  'one-way-from':premium(ok,oneWay),
  'wrong-cell':premium(ok,roundTrip,'outbound','ECO-PREMIUM-BASIC'),
  empty:premium([]),
 };
 for(const [mode,result] of Object.entries(cases))assert.deepEqual(result,refused,mode);
 // Basic is not a return fare after a non-Basic outbound, even when shown.
 assert.deepEqual(unitedPanelFares({query:afterStandard,phase:'return',cabin:'ECO-BASIC',cellCode:'ECO-BASIC',groups:[{code:'ECO-BASIC',amount:1,from:false},{code:'ECONOMY',amount:2,from:false},{code:'ECONOMY-UNRESTRICTED',amount:3,from:false}]}),refused);
});

test('United fare selection targets the native group and acknowledges only Basic',()=>{
 assert.deepEqual(unitedFareSelection('Economy Basic'),{cabin:'ECO-BASIC',code:'ECO-BASIC',acknowledge:true});
 assert.deepEqual(unitedFareSelection('Economy Standard'),{cabin:'ECO-BASIC',code:'ECONOMY',acknowledge:false});
 assert.deepEqual(unitedFareSelection('Economy Plus Flexible'),{cabin:'ECONOMY-MERCH-EPLUS',code:'ECONOMY-UNRESTRICTED-MERCH-EPLUS',acknowledge:false});
 assert.deepEqual(unitedFareSelection('Premium Plus Standard'),{cabin:'ECO-PREMIUM',code:'ECO-PREMIUM',acknowledge:false});
 assert.deepEqual(unitedFareSelection('First Flexible'),{cabin:'MIN-BUSINESS-OR-FIRST',code:'MIN-BUSINESS-OR-FIRST-UNRESTRICTED',acknowledge:false});
});


test('First-excluded rows exclude observed First Basic without assigning it a product or cabin',()=>{
 const first=cell('MIN-BUSINESS-OR-FIRST-BASIC'),main=cell('ECONOMY');
 for(const state of ['available','not-available'] as const){
  const cells=[main,{...first,state}];
  assert.deepEqual(unitedRowCabins(cells,true),{state:'cabins',cabins:['ECO-BASIC']});
  assert.deepEqual(unitedRowCabins(cells),unsupported);
 }
 assert.equal(unitedCellCabin(first.code),null);assert.equal(unitedFareProduct(first.code),null);
 assert.equal(unitedCabinColumn([first],'MIN-BUSINESS-OR-FIRST'),null);
 for(const cells of [
  [main,{...first,state:'malformed' as const}], [main,first,first],
  [main,first,cell('MIN-BUSINESS-OR-FIRST')], [main,first,cell('MIN-BUSINESS-OR-FIRST-UNRESTRICTED','not-available')],
  [main,first,cell('UNKNOWN','not-available')], [main,first,cell('ECO-PREMIUM-BASIC')],
  [cell('ECONOMY','not-available'),{...first,state:'not-available' as const}],
 ])assert.deepEqual(unitedRowCabins(cells,true),unsupported);
 // A valid row whose only inventory is First contributes no candidate instead of
 // refusing the page; the caller skips cabins outside the capture.
 assert.deepEqual(unitedRowCabins([first],true),{state:'cabins',cabins:[]});
 assert.deepEqual(unitedRowCabins([cell('ECONOMY','not-available'),first],true),{state:'cabins',cabins:[]});
 assert.deepEqual(unitedRowCabins([cell('ECONOMY','not-available'),first,cell('MIN-BUSINESS-OR-FIRST-UNRESTRICTED')],true),unsupported);
 assert.deepEqual(unitedRowCabins([cell('ECONOMY','not-available'),cell('MIN-BUSINESS-OR-FIRST')],true),{state:'cabins',cabins:['MIN-BUSINESS-OR-FIRST']});
});

// real-fl2 (r33): step 2 with UA1189 Economy Standard refused its outbound control row with
// outbound-state-run.cabinless-code and main-only 0, because the First Basic column was
// excluded only without a selected outbound. The traced row: 3 cells, all available.
test('the real-fl2 control row and return row keep economy with the First Basic column present',()=>{
 const traced=[cell('ECO-BASIC'),cell('ECONOMY-MERCH-EPLUS'),cell('MIN-BUSINESS-OR-FIRST-BASIC')];
 assert.deepEqual(unitedRowCabins(traced,true),{state:'cabins',cabins:['ECO-BASIC','ECONOMY-MERCH-EPLUS']});
 // A First-inclusive or unrestricted search keeps refusing the unsupported column.
 assert.deepEqual(unitedRowCabins(traced,false),unsupported);
 assert.deepEqual(unitedRowCabins(traced),unsupported);
});
