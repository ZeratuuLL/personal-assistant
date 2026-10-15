import { errorCodes,methods } from '../../../../browser-extension/src/hotel/connector/contract.js';
import { ihgPricePhases,ihgRewardStatuses } from '../../../../browser-extension/src/hotel/providers/ihg/protocol.js';
import { hotelAccountStages } from '../../../../browser-extension/src/hotel/protocol.js';
import { HotelError } from '../../errors.js';

// Only complete protocol-generated steps may reach plain-text output. Retain
// ambiguity instead of guessing a decomposition of hyphenated enum values.
const suffixes=new Map<string,string[][]>();
for(const account of [null,...hotelAccountStages])for(const reward of [null,...ihgRewardStatuses]){
 const suffix=(account?'-'+account:'')+(reward?'-rewards-'+reward:'');
 const lines=[...(account?['Account stage: '+account]:[]),...(reward?['Rewards: '+reward]:[])];
 suffixes.set(suffix,[...(suffixes.get(suffix)??[]),lines]);
}
// A search failure suffix: the connector code, after the method in flight when
// the error escaped. Closed grammar: connector method and error-code enums only.
const any=(values:readonly string[])=>'(?:'+values.join('|')+')';
const searchSuffix=new RegExp('^(?:-at-'+any(Object.keys(methods).map(method=>method.replace('.','-')))+')?-code-'+any(errorCodes)+'$');
export function ihgErrorDisplay(step:string|undefined):string[]{
 if(step==='ihg-host-timeout')return ['Browser connection: request timed out; search stage unavailable.'];
 if(step==='ihg-host-cancelled')return ['Browser connection: request cancelled; search stage unavailable.'];
 if(!step||step.length>512)return [];
 const matches:string[][]=[];
 for(const phase of ihgPricePhases){
  const prefix='ihg-'+phase;
  if(!step.startsWith(prefix))continue;
  const rest=step.slice(prefix.length);
  for(const suffix of suffixes.get(rest)??[])matches.push(['Stage: '+phase,...suffix]);
  if(searchSuffix.test(rest))matches.push(['Stage: '+phase,'Step: '+step]);
 }
 return matches.length===1?matches[0]!:[];
}

// A lost session after retrieval starts is terminal, never permission to submit a password.
export class IhgRetrievalError extends HotelError {}
