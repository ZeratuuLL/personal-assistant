import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogPayload,offersPayload} from './fixtures/ihg-payloads.js';
import {endpoints} from '../src/hotel/connector/security-registry.js';
import {projectCapture} from '../src/hotel/connector/primitives/projection.js';

const id='1'.repeat(32),salt='a'.repeat(64);
async function project(value:unknown,source:'ihg.offers'|'ihg.catalog'|'ihg.destinations'='ihg.offers') {
    const rule=endpoints[source];return (await projectCapture({value,facts:[],complete:true,limit:null,capturedAt:Date.now(),bytes:JSON.stringify(value).length},{source,projection:rule.projection,identities:[],facts:rule.facts},salt,{kind:'private-result',id})).observation;
}

test('R2 IHG canonicalizes only reviewed prose paths and never repairs correlation values',async()=>{
    // Exact clean() sites in de7e97e search-page; source-shaped reward prose also
    // has CRLF fixtures. Other fields must remain raw or privacy-incomplete.
    const value=offersPayload(),hotel=value.hotels[0],offer=hotel.rateDetails.offers[0];
    hotel.productDefinitions[0].description='  Ｒoom\r\n description  ';
    hotel.ratePlanDefinitions[0].name='  Flexible  Rate  ';
    hotel.ratePlanDefinitions[0].providerDescription='  Raw package  ';
    offer.policies.cancellationNoShow.description=' Cancel\r\n before arrival ';
    const r=await project(value);
    const leaf=(suffix:string)=>r.public.find(c=>c.path.join('.').endsWith(suffix))?.value;
    assert.equal(leaf('productDefinitions.0.description'),'Room description');
    assert.equal(leaf('ratePlanDefinitions.0.name'),'  Flexible  Rate  ');
    assert.equal(leaf('ratePlanDefinitions.0.providerDescription'),'  Raw package  ');
    assert.equal(leaf('policies.cancellationNoShow.description'),'Cancel before arrival');
    offer.productUses[0].period.start='2099-11-23\r\n';
    const invalid=await project(value);assert.equal(invalid.complete,false);assert.ok(!invalid.public.some(c=>c.path.join('.').endsWith('period.start')));
    const destination=await project([{clarifiedLocation:'  Miami  '}],'ihg.destinations');assert.equal(destination.public[0]?.value,'  Miami  ');
    const catalog=catalogPayload();catalog.data.getHotels.hotelInfo[0].profile.name='  Ｈoliday\r\n Inn  ';
    assert.equal((await project(catalog,'ihg.catalog')).public.find(c=>c.path.at(-1)==='name'&&c.path.includes('profile'))?.value,'Holiday Inn');
});
