import {parseArgs} from 'node:util';
import {investigateHyattPublicPrices,saveHyattPublicObservation} from '../../packages/hotel-harness/src/hyatt-public-search.js';
import {HotelError} from '../../packages/hotel-harness/src/errors.js';
try{
 const {values,tokens}=parseArgs({tokens:true,strict:true,allowPositionals:false,options:{source:{type:'string'},profile:{type:'string'},'connection-source':{type:'string'},'connection-profile':{type:'string'},destination:{type:'string'},'check-in':{type:'string'},'check-out':{type:'string'},adults:{type:'string'},'scan-limit':{type:'string'},'tab-id':{type:'string'}}});
 const names=tokens.filter(token=>token.kind==='option').map(token=>token.name),id=values['tab-id'],limit=values['scan-limit'];
 if(new Set(names).size!==names.length||['source','profile','connection-source','connection-profile','destination','check-in','check-out','adults'].some(name=>!values[name as keyof typeof values])||values.source!=='hyatt'||! /^[1-4]$/.test(values.adults??'')||limit!==undefined&&!/^(?:[1-9]|[1-3][0-9]|40)$/.test(limit)||id!==undefined&&(!/^[1-9][0-9]{0,9}$/.test(id)||Number(id)>2147483647))throw new HotelError('INVALID_HYATT_PUBLIC_INPUT');
 const result=await investigateHyattPublicPrices(values.source!,values.profile!,{destination:values.destination!,checkIn:values['check-in']!,checkOut:values['check-out']!,adults:Number(values.adults)},{source:values['connection-source']!,profile:values['connection-profile']!},{...(limit!==undefined?{scanLimit:Number(limit)}:{}),...(id!==undefined?{existingTabId:Number(id)}:{})});
 console.log(`Hyatt requested public prices: ${result.status}; ${result.inspection}. One room, no children, USD cash only.\nSanitized observation: ${saveHyattPublicObservation(result)}`);
 if(result.diagnostic)console.log(`Stage: ${result.diagnostic.stage}; reason: ${result.diagnostic.reason}; elapsed ${result.diagnostic.elapsedMs} ms.`);
 for(const [name,operation] of Object.entries(result.operations))if(operation)console.log(`${name==='currency'?'Currency':'Guests'}: ${operation.outcome}${operation.reason?' ('+operation.reason+')':''}.`);
 if(result.operations.currency?.preferenceMayPersist)console.log('USD selection was attempted; the currency preference may persist for later browsing.');
 else if(result.diagnostic?.stage==='currency'&&result.operations.currency===null)console.log('The currency step was interrupted; its preference may have changed.');
 if(result.bindingEvidence)console.log(`Pre-selection binding evidence: ${result.bindingEvidence.propertyCount} associated properties from ${result.bindingEvidence.candidateCount} priced labels; not accepted prices.`);
 if(result.page){
  console.log('Proof: '+Object.entries(result.page.proof).map(([name,state])=>`${name} ${state}`).join('; ')+'.');
  console.log(`Public labels: ${result.page.candidateCount} priced; ${result.page.unavailableCount} Unavailable; ${result.page.ratesLinkCount} View Rates links.`);
  for(const failure of result.page.failures)console.log(`Card proof: ${failure.reason} ${failure.count}.`);
 }
 if(result.status==='ready')for(const property of result.page!.properties){const modifier={none:'',from:', from',average:', average','from-average':', from average'}[property.modifier];console.log(`${property.name}: ${property.currency} ${property.amount.toFixed(2)} per room/night${modifier}; unit proof ${property.unitSource}. Reference: ${property.reference}`);}
 else {console.log('No requested prices are claimed.');process.exitCode=1;}
 console.log('Account identity, rate audience, stay totals, taxes, fees, room types and cancellation remain unverified. Reference links are not booking links or reproducible quote guarantees.');
 if(result.status==='permission-required')console.error('Allow Hyatt site access in the Hotels extension in the selected ordinary Chrome profile.');
}catch(error){console.error(error instanceof HotelError?`${error.code}: ${error.message}`:'HYATT_PUBLIC_FAILED: Check the fixed arguments and private artifact directory.');process.exitCode=1;}
