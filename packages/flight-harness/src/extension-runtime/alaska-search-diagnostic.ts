import {exactKeys} from '../../../browser-extension/src/protocol.js';
import {validAlaskaDateCategory,type AlaskaDateCategory,alaskaDateDiagnostics,validAlaskaAirportGuard,type AlaskaAirportGuard,validAlaskaAirportFacts,type AlaskaAirportFacts,alaskaSearchFailures,type AlaskaSearchFailure} from '../providers/alaska/protocol.js';
import {alaskaPageSteps} from '../../../flight-transport/src/operations/alaska.js';

export const alaskaSearchStages=['request-validation','tab-open','account-check','airport-origin-control-refused','airport-destination-control-refused','pick-airport-origin-no-match','pick-airport-destination-no-match','pick-airport-origin-ambiguous','pick-airport-destination-ambiguous',...alaskaPageSteps,...alaskaDateDiagnostics.map(value=>`dates-${value}` as const),'results-observer','results-fallback','results-form','results-route-other','returns-observer','capture-limit'] as const;
export type AlaskaSearchStage=typeof alaskaSearchStages[number];
export interface AlaskaSearchFailureDiagnostic {stage:AlaskaSearchStage;reason:AlaskaSearchFailure;airport?:AlaskaAirportFacts;guard?:AlaskaAirportGuard;dateCategory?:AlaskaDateCategory}
// A guard needs no airport facts: the primitive flow (providers/alaska/search.ts) reports the
// guard alone, and live r5 lost it when the facts were required.
export function validAlaskaSearchFailureDiagnostic(value:unknown):value is AlaskaSearchFailureDiagnostic {
 const category=!!value&&typeof value==='object'&&Object.hasOwn(value,'dateCategory');
 const guard=!!value&&typeof value==='object'&&Object.hasOwn(value,'guard');
 const airport=!!value&&typeof value==='object'&&Object.hasOwn(value,'airport');
 return exactKeys(value,['stage','reason',...(airport?['airport']:[]),...(guard?['guard']:[]),...(category?['dateCategory']:[])])&&typeof value.stage==='string'&&(alaskaSearchStages as readonly string[]).includes(value.stage)&&typeof value.reason==='string'&&(alaskaSearchFailures as readonly string[]).includes(value.reason)&&(!airport||validAlaskaAirportFacts(value.airport)&&['pick-airport-origin-no-match','pick-airport-destination-no-match','pick-airport-origin-ambiguous','pick-airport-destination-ambiguous'].includes(value.stage))&&(!guard||validAlaskaAirportGuard(value.guard)&&value.reason==='page-unrecognized'&&['pick-airport-origin-ambiguous','pick-airport-destination-ambiguous'].includes(value.stage))&&(!category||!airport&&!guard&&value.stage==='dates-value'&&value.reason==='page-unrecognized'&&validAlaskaDateCategory(value.dateCategory));
}
