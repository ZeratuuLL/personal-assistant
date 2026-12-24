import test from 'node:test';
import assert from 'node:assert/strict';
import {deltaDomNativeCatalog,deltaDomProducts,deltaCabinProducts,deltaFamilyTiers,deltaProductFamily,deltaProductTiers,validDeltaDomRow,validDeltaDomFare,validDeltaDomQuery,type DeltaDomRow} from '../src/providers/delta/dom-protocol.js';
const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:null,outboundFlight:null,outboundFare:null};
const base:DeltaDomRow={key:'fixture-row',origin:'SEA',destination:'SFO',departureTime:'17:54',arrivalTime:'20:17',arrivalDate:'2026-11-09',durationMinutes:143,stops:0,flightNumbers:['DL3991'],cabins:['BMAIN','CD1']};
test('native Delta One inventory remains separate from exact products and includes all mixed tiers',()=>{
 for(const [product,code] of Object.entries(deltaDomProducts)){assert.deepEqual(deltaDomNativeCatalog[code],{family:deltaProductFamily(product as keyof typeof deltaDomProducts),product});assert.ok(deltaCabinProducts(code,'return').includes(product as keyof typeof deltaDomProducts));}
 assert.deepEqual(deltaDomNativeCatalog.CD1,{family:'One',product:null});assert.deepEqual(deltaCabinProducts('CD1','outbound'),[]);assert.deepEqual(deltaCabinProducts('CD1','return'),[]);
 assert.ok(validDeltaDomRow(base));assert.ok(validDeltaDomRow({...base,stops:1,flightNumbers:['DL3991','DL111'],mixedCabins:{CD1:['First','One']}}));
 for(const mixed of [['First','Main'],['One','One'],['One','PRIVATE']])assert.equal(validDeltaDomRow({...base,stops:1,flightNumbers:['DL3991','DL111'],mixedCabins:{CD1:mixed}}),false);
 assert.equal(validDeltaDomRow({...base,cabins:['CD1','CD1']}),false);assert.equal(validDeltaDomRow({...base,cabins:['ED1']}),false);
 assert.deepEqual(deltaFamilyTiers('One',['First','One']),['First']);assert.deepEqual(deltaFamilyTiers('One',['Main','One']),['Main','First']);assert.deepEqual(deltaProductTiers('Main Basic',['Main','One']),['Saver','Main','First']);
 for(const product of ['One Classic','Delta One','First','CD1']){assert.equal(validDeltaDomFare({product,available:true,amount:100,from:true}),false);assert.equal(validDeltaDomQuery({...query,returnDate:'2026-11-11',outboundFlight:'DL3991',outboundFare:product}),false);}
});
