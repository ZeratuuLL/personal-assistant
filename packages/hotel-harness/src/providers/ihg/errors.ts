import { errorCodes,methods,pageChecks } from '../../../../browser-extension/src/hotel/connector/contract.js';
import { urlRefusalClasses } from '../../../../browser-extension/src/hotel/connector/url-policy.js';
import { ihgPricePhases,ihgRewardStatuses } from './protocol.js';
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
// A results read refused document-changed may carry its value-free classification
// (ihg-rewrite-1): the url.compare relation and the tab.state document. Then (2.7.1) the
// original refusal's class and pair facts, in exactly one of two positions: after that
// classification, or directly after -code-document-changed.
const refusalClass='-class-'+any(urlRefusalClasses)+'-added-only-'+any(['yes','no','unknown'])+'-registered-'+any(['same','not-established','unknown']);
// Then the connector's value-free channel facts (connector/reload.ts refusalChannelText).
const channelFacts='-channel-origin-same-(?:yes|no)_path-same-(?:yes|no)_route-[a-z0-9.-]+>[a-z0-9.-]+_fragment-(?:yes|no)>(?:yes|no)_added-[A-Za-z0-9_.+-]+-n[0-9]+_removed-[A-Za-z0-9_.+-]+-n[0-9]+(?:_page-check-'+any(pageChecks)+')?|-channel-page-check-'+any(pageChecks);
const searchSuffix=new RegExp('^(?:-at-'+any(Object.keys(methods).map(method=>method.replace('.','-')))+')?(?:-code-'+any(errorCodes)+'|-code-document-changed(?:-url-'+any(['equal','equivalent','different'])+'-tab-'+any(['same','absent','other'])+')?(?:'+refusalClass+')?(?:'+channelFacts+')?)$');
// Results acquisition refusals (B3-I): one fixed, value-free exit label after the
// results-navigation stage. Closed vocabulary; the window-end exits name the last sample.
const lastSamples=['none','absent','root','route','observed','timeout','document-changed','document-changed-absent','document-changed-same'];
const navigationExit=new RegExp('^-exit-(?:'+any(['observe-route','observe-stay','compare-different','replaced','late'])+'|'+any(['no-results-document','unobserved','unsettled'])+'-'+any(lastSamples)+')$');
// Results continuity refusals (live round 4): one fixed, value-free reason before a results-page
// read or after the catalog response; the allowance-end exits name the last sample.
const continuityPhases=['catalog-destination-request','results-request','results-response-document'];
const continuityExit=new RegExp('^-exit-continuity-(?:'+any(['late','compare-different','timeout','replaced'])+'|ended-'+any(['none','not-ready','document-changed','document-changed-same','document-changed-absent'])+')$');
export function ihgErrorDisplay(step:string|undefined):string[]{
 if(step==='ihg-host-timeout')return ['Browser connection: request timed out; search stage unavailable.'];
 if(step==='ihg-host-cancelled')return ['Browser connection: request cancelled; search stage unavailable.'];
 if(!step||step.length>2048)return [];
 const matches:string[][]=[];
 for(const phase of ihgPricePhases){
  const prefix='ihg-'+phase;
  if(!step.startsWith(prefix))continue;
  const rest=step.slice(prefix.length);
  for(const suffix of suffixes.get(rest)??[])matches.push(['Stage: '+phase,...suffix]);
  if(searchSuffix.test(rest))matches.push(['Stage: '+phase,'Step: '+step]);
  // Operation rotation re-acquires the results document with the same acquisition.
  if((phase==='results-navigation'||phase==='offers-rotation')&&navigationExit.test(rest))matches.push(['Stage: '+phase,'Step: '+step]);
  if(continuityPhases.includes(phase)&&continuityExit.test(rest))matches.push(['Stage: '+phase,'Step: '+step]);
 }
 return matches.length===1?matches[0]!:[];
}

// A lost session after retrieval starts is terminal, never permission to submit a password.
export class IhgRetrievalError extends HotelError {}
